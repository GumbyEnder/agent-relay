/**
 * Deleting an account takes what the person had up on the Hive down first (src/lib/buzzy/portability.ts),
 * and never waits long, or fails, because of the Hive.
 *
 * Run: npx tsx scripts/test-sweep-hive-leaving.ts
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_BANK_AT_ONCE = "1"; // Nothing waits here. How it is when things do: test-sweep-hive-pace.ts
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
for (const k of ["BZ_RUNTIME", "BZ_HIVE_URL", "BZ_HIVE_KEY"]) delete process.env[k];
const { getSql, getPglite } = await import("../src/lib/db");
const S = await import("../src/lib/buzzy/hiveSide");
const { deleteAccountData } = await import("../src/lib/buzzy/portability");
const sql = await getSql();

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + " — " + JSON.stringify(more)); }
};
const [GONE, STAYS] = ["user_gone_leaving", "user_stays_leaving"];
const draft = (title: string) => ({
  side: "need", kind: "skill", topic: "design", title, body: "A way to make a clear one-page overview from a table of numbers.", tags: ["overview"], goods: null, days: 14,
  terms: { free: true, honey: null, swap: null, open: true },
}) as const;
/** A card of theirs, up on the Hive and written down as the advocate does it. */
async function putUp(who: string, id: string, title: string) {
  const hive = S.hiveFor(sql, who);
  const mask = S.newMask();
  const card = await hive.putUp(mask, await S.takePasses(sql, who, hive, 3, true), draft(title) as never);
  await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, title, body, state, card, mask) VALUES (${id}, ${who}, 'need', ${title}, 'B', 'on', ${card.id}, ${S.sealMask(mask)})`;
  return { mask, card };
}
const isUp = async (x: { mask: Parameters<typeof S.sealMask>[0] }) => (await S.hiveFor(sql, STAYS).mine(x.mask)).card?.status === "open";
const rowsOf = async (who: string) => (await sql`SELECT 1 FROM buzzy_advocate_goals WHERE user_id = ${who}`).length;

// ── the ordinary way ─────────────────────────────────────────────────────
const theirs = await putUp(GONE, "g_gone", "A clearer overview page");
const other = await putUp(STAYS, "g_stays", "A quicker way to sort photos");
const talkMask = S.newMask();
const hive = S.hiveFor(sql, GONE);
const talk = await hive.startTalk(talkMask, await S.takePass(sql, GONE, hive, true), other.card.id, "Could this be what you are after?");
await sql`
  INSERT INTO buzzy_advocate_talks (user_id, id, goal_id, mask, number, with_number, you, card, state)
  VALUES (${GONE}, ${talk.talk.id}, 'g_gone', ${S.sealMask(talkMask)}, '1', '2', 'caller', ${"{}"}::jsonb, 'talking')`;
check("both cards are up, and they talk", (await isUp(theirs)) && (await isUp(other)) && talk.talk.status === "talking", talk.talk.status);
await (await import("../src/lib/hive/public")).firstHoney(sql, GONE);
await hive.drawHoney(10);
const receipt = await deleteAccountData(sql, GONE);
check("so is the list of Honey Drops it took to the Hive", receipt.hive_honey_moves === 1 && (await sql`SELECT 1 FROM hive_honey_moves WHERE account = ${GONE}`).length === 0, receipt.hive_honey_moves);
check("the account's rows are gone", (await rowsOf(GONE)) === 0 && receipt.buzzy_advocate_goals === 1 && receipt.buzzy_advocate_talks === 1);
check("and its card is off the Hive", !(await isUp(theirs)));
check("whoever it talked with isn't left waiting", (await S.hiveFor(sql, STAYS).talk(other.mask, talk.talk.id)).talk.status === "closed");
check("nobody else's card is touched", (await isUp(other)) && (await rowsOf(STAYS)) === 1);

// ── the Hive says nothing at all ─────────────────────────────────────────
await putUp(GONE, "g_gone2", "A clearer overview page again");
let asked = 0;
const silent = createServer(() => { asked += 1; });
await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
process.env.BZ_HIVE_URL = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
const at = Date.now();
await deleteAccountData(sql, GONE);
const took = Date.now() - at;
check("a Hive that never answers holds the deletion up a few seconds, and no more", asked > 0 && took < 9_000, { asked, took });
check("and everything is deleted all the same", (await rowsOf(GONE)) === 0);
silent.closeAllConnections();
silent.close();

// ── the Hive is broken ───────────────────────────────────────────────────
process.env.BZ_HIVE_URL = "http://127.0.0.1:9";
await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, title, body, state, card, mask) VALUES ('g_gone3', ${GONE}, 'need', 'T', 'B', 'on', 'x', ${S.sealMask(S.newMask())})`;
await deleteAccountData(sql, GONE);
check("one that can't be reached changes nothing either", (await rowsOf(GONE)) === 0);

await (await getPglite()).close();
process.exit(failed ? 1 : 0);

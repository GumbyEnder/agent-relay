/**
 * What an answer means to BeeZilla's own work: advocate.ts reads it on its next round. A yes goes ahead,
 * anything else says truthfully why it didn't, and no question is left about something that is over.
 * The Hive itself can't be reached here on purpose: only the person's side is looked at.
 *
 * Run: npx tsx scripts/test-sweep-approvals-advocate.ts
 */
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/approvals");
const V = await import("../src/lib/buzzy/advocate");
const S = await import("../src/lib/buzzy/hiveSide");
const { HiveNo } = S;
const sql = await getSql();
let bad = 0; const check = (n: string, ok: unknown, m: unknown = "") => { console.log((ok ? "ok   " : "FAIL ") + n + (ok ? "" : " " + JSON.stringify(m))); if (!ok) bad++; };
const hive = new Proxy({}, { get: (_t, k) => k === "then" ? undefined : async () => { throw new HiveNo("unreachable", "no hive", 502); } }) as never;
let n = 0;
const goal = async (u: string, state: string, o: { approval?: string; ago?: string; side?: string } = {}) => { const id = "g" + ++n; await sql`INSERT INTO buzzy_advocate_goals (id,user_id,side,title,body,state,approval_id,created_at) VALUES (${id},${u},${o.side ?? "need"},'T','B',${state},${o.approval ?? null}, now() - ${o.ago ?? "1 hour"}::interval)`; return id; };
const talk = async (u: string, g: string, approval: string) => { const mask = S.sealMask(S.newMask()); await sql`INSERT INTO buzzy_advocate_talks (user_id,id,goal_id,mask,number,with_number,you,card,state,approval_id) VALUES (${u},${"t" + ++n},${g},${mask},'1','2','caller',${"{}"}::jsonb,'asking',${approval})`; };
const ask = (u: string, more = {}) => A.askFirst(sql, u, { category: "ask_hive", title: "Q?", why: "", does: "advocate.go", ...more });
const state = async (u: string, id: string) => (await V.goalById(sql, u, id))!;
for (const [name, want, says, fn] of [
  ["yes", "on", "", async (u: string, id: string) => A.answerAsk(sql, u, id, "yes")], ["no", "stopped", "You said no.", async (u: string, id: string) => A.answerAsk(sql, u, id, "no")],
  ["never", "stopped", "You said never to things like this.", async (u: string) => A.approvalsRoute(sql, u, "PUT", "rules", { category: "ask_hive", rule: "never" }, new URLSearchParams())],
  ["ran out", "stopped", "You didn't answer, so I let it go.", async (_u: string, id: string) => sql`UPDATE buzzy_approvals SET expires_at = now() WHERE id=${id}`],
] as const) {
  const u = "u_" + name; const a = await ask(u); const g = await goal(u, "asking", { approval: a.id });
  await fn(u, a.id);
  if (name === "yes") check("yes wakes it", (await A.askById(sql, u, a.id))!.outcome === "I'm on it." && (await sql`SELECT 1 FROM buzzy_advocate WHERE user_id=${u} AND next_at<=now()`).length === 1);
  await V.advocateRound(sql, u, { hive });
  const s = await state(u, g); check(name, s.state === want && s.outcome === says, s);
}
{ const u = "u_stop"; const g = await goal(u, "on"); const a = await ask(u); await talk(u, g, a.id); await V.stopGoal(sql, u, g); const k = (await A.askById(sql, u, a.id))!; check("stop takes the talk's question back", k.status === "expired" && /You stopped/.test(k.outcome), k); }
{ const u = "u_lock"; const g = await goal(u, "on"); const a = await ask(u); await talk(u, g, a.id); await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${u}, 'lockdown')`; await V.advocateRound(sql, u, { hive }); const k = (await A.askById(sql, u, a.id))!; check("lockdown too", k.status === "expired" && /talk is over/.test(k.outcome), k); }
{ const u = "u_new"; const g = await goal(u, "asking", { ago: "5 seconds", side: "have" }); const old = await goal(u, "asking", { ago: "1 hour", side: "have" }); await V.advocateRound(sql, u, { hive }); check("just written stays, an old one ends", (await state(u, g)).state === "asking" && (await state(u, old)).state === "stopped"); }
{ const u = "u_ask"; const g = await goal(u, "asking"); await V.advocateRound(sql, u, { hive }); const s = await state(u, g); const k = await A.askById(sql, u, s.approvalId!); check("never asked: asked now, word for word", s.state === "asking" && k?.status === "waiting" && k.leaves.length === 1, k); }
{ const u = "u_auto"; await A.approvalsRoute(sql, u, "PUT", "rules", { category: "ask_hive", rule: "auto" }, new URLSearchParams()); const g = await goal(u, "asking"); await V.advocateRound(sql, u, { hive }); await V.advocateRound(sql, u, { hive }); const s = await state(u, g); check("Always yes: on by the next round", s.state === "on", s); }
await (await getPglite()).close(); process.exit(bad ? 1 : 0);

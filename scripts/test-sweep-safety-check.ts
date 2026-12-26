/**
 * The safety check (src/lib/buzzy/safetyCheck.ts) on the real schema: each thing it can find, there and not
 * there; other people's things never seen; no private word ever in a finding; the month between two checks;
 * the standing answers; and that nothing leaves: no model, no network, nothing changed.
 *
 * Decided 2026-12-23: BeeZilla offers to check a person's set-up. They agree to one check or to all that
 * follow, and those run in the background.
 *
 * The page it shows on: scripts/test-sweep-privacy-page.mjs.   Run: npx tsx scripts/test-sweep-safety-check.ts
 */
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
delete process.env.BZ_RUNTIME;
delete process.env.BETTER_AUTH_SECRET; delete process.env.AUTH_SECRET;
process.env.BZ_KEY_SEAL_SECRET = "a-secret-of-this-install-0123456789"; // keys are sealed with it, as on a real server
import { createCipheriv, createHash, randomBytes } from "node:crypto";
const { sealSecret } = await import("../src/lib/buzzy/userKeys");
const { getSql, getPglite } = await import("../src/lib/db");
const S = await import("../src/lib/buzzy/safetyCheck");
const A = await import("../src/lib/buzzy/approvals");
const V = await import("../src/lib/buzzy/advocate");
const { setShare } = await import("../src/lib/buzzy/advocateShare");
const { HiveNo } = await import("../src/lib/buzzy/hiveSide");
const { AI_TERMS } = await import("../src/lib/buzzy/aiTerms");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more === "" ? "" : " — " + JSON.stringify(more))); }
};
const sql = await getSql();

// ── nothing leaves: every way out is watched from here on ────────────────
const calls: string[] = [];
globalThis.fetch = (async (to: unknown) => { calls.push("fetch " + String(to)); throw new Error("no network here"); }) as never;
for (const [lib, name] of [[http, "http"], [https, "https"]] as const) {
  for (const f of ["request", "get"] as const) (lib as never as Record<string, unknown>)[f] = () => { calls.push(`${name}.${f}`); throw new Error("no network here"); };
}

type Env = Record<string, string | undefined>;
const WEB: Env = { BZ_CHAT_KEY: "k", BZ_CHAT_BASE_URL: "https://inference-api.nousresearch.com/v1" };
const APP: Env = { ...WEB, BZ_RUNTIME: "local" };
const NOW = new Date();
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const found = async (who: string, env = WEB) => S.lookOver(sql, who, NOW, env);
const ids = async (who: string, env = WEB) => (await found(who, env)).map((f) => f.id);
const one = async (who: string, id: string, env = WEB) => (await found(who, env)).find((f) => f.id === id);

let n = 0;
const card = (title: string, body = "", kind = "note") => ({ id: "c" + ++n, kind, title, body, x: 0, y: 0 });
const board = async (who: string, title: string, cards: unknown[]) => {
  const id = "sess_" + ++n;
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${id}, ${who}, ${title})`;
  await sql`INSERT INTO buzzy_whiteboards (user_id, session_id, state, card_count) VALUES (${who}, ${id}, ${JSON.stringify({ v: 2, cards, links: [] })}::jsonb, ${cards.length})`;
  return id;
};
const share = (who: string, id: string, world: string | null, business: string | null = null) =>
  sql`INSERT INTO buzzy_board_sharing (user_id, session_id, world_at, business_at, handle) VALUES (${who}, ${id}, ${world}::timestamptz, ${business}::timestamptz, ${"oh_" + String(++n).padStart(20, "0")})`;
const link = (who: string, title: string, at: string, o: { cards?: unknown[]; messages?: unknown[]; search?: boolean; revoked?: boolean } = {}) =>
  sql`INSERT INTO buzzy_page_shares (id, user_id, board_id, token, title, search_blocked, snapshot, created_at, updated_at, revoked_at)
    VALUES (${"pgs_" + ++n}, ${who}, ${"b" + n}, ${"ps_" + n}, ${title}, ${!o.search}, ${JSON.stringify({ v: 1, title, cards: o.cards ?? [card("A plan")], lines: 0, messages: o.messages ?? [] })}::jsonb, ${at}::timestamptz, ${at}::timestamptz, ${o.revoked ? at : null}::timestamptz)`;
const mode = (who: string, m: string) => sql`
  INSERT INTO buzzy_privacy_mode (user_id, mode, open_since, open_handle, updated_at) VALUES (${who}, ${m}, ${m === "open" ? ago(1) : null}::timestamptz, ${m === "open" ? "oh_" + who : null}, ${ago(400)}::timestamptz)
  ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode, open_since = EXCLUDED.open_since, open_handle = EXCLUDED.open_handle`;
const document = async (who: string, title: string, content: string) => {
  const id = "doc_" + ++n;
  await sql`INSERT INTO buzzy_documents (id, user_id, title) VALUES (${id}, ${who}, ${title})`;
  await sql`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${id}, 1, ${content})`;
  return id;
};
const documentLink = (who: string, doc: string, days = 5) =>
  sql`INSERT INTO buzzy_share_links (id, user_id, doc_id, version, token, expires_at) VALUES (${"shl_" + ++n}, ${who}, ${doc}, 1, ${"sh_" + n}, now() + ${days}::int * interval '1 day')`;
const KEY = "sk-" + "abcdEFGH1234".repeat(3);

// ── a new account ────────────────────────────────────────────────────────
{
  const f = await found("nobody");
  check("a new account: everything is fine, and it says what was looked at", f.length > 0 && f.every((x) => x.level === "fine") && S.inShort(f) === "Nothing to fix.", f);
  check("each finding has its words and one link on this site", f.every((x) => x.title && x.says && x.link.label && x.link.href.startsWith("/buzzy/")));
}

// ── what looks like a secret ─────────────────────────────────────────────
for (const [text, want] of [
  [`Here is the key: ${KEY}`, true], ["password: hunter2", true], ["The wifi password is Bluebird77", true], ["pin code: 4471", true], ["card 4111 1111 1111 1111", true], ["her number is 078-05-1120", true],
  ["-----BEGIN RSA PRIVATE KEY-----", true], ["A page to reset your password", false], ["password is required", false], ["Call 555-123-4567", false], ["const password = getPassword2()", false], ["M 100 200 300 400 500 600", false], ["4111 1111 1111 1112", false],
] as const) check(`${want ? "a secret" : "no secret"}: ${text.slice(0, 40)}`, S.holdsSecret(text) === want);

// ── what others can see ──────────────────────────────────────────────────
{
  const w = "ann";
  const b = await board(w, "Van wrap", [card("Colours", "Blue and white")]);
  check("a board nobody can see is no finding", (await ids(w)).includes("not-shared") && !(await ids(w)).includes("world"));
  await share(w, b, ago(3));
  const f = await one(w, "world");
  check("one shared with everyone is, by its name", f?.level === "look" && f.title === "1 board is shared with everyone" && f.says.includes("“Van wrap”"), f);
  check("and nothing says that nothing is shared", !(await ids(w)).includes("not-shared"));
  await mode(w, "lockdown");
  check("Lockdown closes it, so it is no finding there", !(await ids(w)).includes("world"));
  await mode(w, "open");
  const o = await found(w);
  check("in Open it says that all of them are shared, once", o.some((x) => x.id === "open" && x.level === "look") && !o.some((x) => x.id === "world"));
  check("in the app there is nobody to share a board with", !(await ids(w, APP)).includes("world"));
}
{
  const w = "bea";
  const b = await board(w, "My chemotherapy schedule", [card("Week one", "I was diagnosed with cancer in May")]);
  await share(w, b, "2026-12-03T10:00:00Z");
  const f = await one(w, "shared-private");
  check("a shared board that looks private has to be looked at first", f?.level === "fix" && (await found(w))[0]!.level === "fix", await found(w));
  check("no private word is in any finding, not even its name: the day says which one", !/chemo|cancer|diagnos/i.test(JSON.stringify(await found(w))) && f!.says.includes("the one of 3 December 2026"), f);
  await mode(w, "open");
  check("Open with a private-looking board: the same", (await one(w, "shared-private"))?.level === "fix");
}
{
  const w = "cas";
  await share(w, await board(w, "Shop", [card("Login", `Use ${KEY}`)]), ago(1));
  await share(w, await board(w, "Help page", [card("Reset", "How to change your password")]), ago(1));
  const f = await found(w);
  check("a key on a shared board has to be fixed", f.find((x) => x.id === "shared-secret")?.level === "fix" && f.find((x) => x.id === "shared-secret")!.says.includes("“Shop”"));
  check("the mere word is only a look", f.find((x) => x.id === "shared-mention")?.level === "look" && f.find((x) => x.id === "shared-mention")!.says.includes("“Help page”") && !f.find((x) => x.id === "shared-mention")!.says.includes("Shop"));
  check("the key itself is never repeated", !JSON.stringify(f).includes("abcdEFGH"));
  await share("cas2", await board("cas2", "Client", [card("Who it serves", `Use ${KEY}`, "person"), card("Plan")]), ago(1));
  check("a card that others never see is no finding", !(await ids("cas2")).includes("shared-secret"));
}
{
  const w = "dee";
  await share(w, await board(w, "Rota", [card("Monday")]), null, ago(5));
  check("shared with the business and nobody in it: fine, and it says so", (await one(w, "business"))?.level === "fine" && (await one(w, "business"))!.says.startsWith("Nobody is in your business now"));
  await sql`INSERT INTO buzzy_team_members (id, owner_user_id, member_user_id, email, role, status) VALUES ('tm1', ${w}, 'eve', 'eve@example.test', 'member', 'active'), ('tm2', ${w}, NULL, 'later@example.test', 'admin', 'invited')`;
  const t = await one(w, "team");
  check("one person in the team who can't send anything: fine", t?.level === "fine" && t.title.startsWith("1 person in your team") && (await one(w, "business"))!.says.startsWith("1 person can see"), t);
  await sql`INSERT INTO buzzy_delegations (id, member_id, owner_user_id, action) VALUES ('dl1', 'tm1', ${w}, 'send_outbound')`;
  check("allowed to send in their name: a look", (await one(w, "team"))?.level === "look");
  await sql`UPDATE buzzy_delegations SET revoked_at = now()`;
  await sql`UPDATE buzzy_team_members SET role = 'admin' WHERE id = 'tm1'`;
  check("an admin too", (await one(w, "team"))?.level === "look");
  check("the address of a teammate is not repeated", !JSON.stringify(await found(w)).includes("example.test"));
  check("being in somebody else's team is no finding of your own", !(await ids("eve")).includes("team") && !(await ids("eve")).includes("business"));
}
{
  const w = "fay";
  await mode(w, "advocate");   // chosen long ago, so a link of months ago still opens (pageShare.ts OPENS)
  await link(w, "Price list", ago(4));
  check("a new link: fine", (await one(w, "links"))?.level === "fine" && !(await ids(w)).includes("links-old"));
  await link(w, "Summer menu", ago(200));
  check("one that has been open for months: a look", (await one(w, "links-old"))?.level === "look" && (await one(w, "links-old"))!.says.includes("“Summer menu”") && !(await one(w, "links-old"))!.says.includes("Price"));
  await link(w, "Poster", ago(2), { search: true });
  check("one that search engines may list: a look", (await one(w, "links-search"))?.says.includes("“Poster”"));
  await link(w, "Old and off", ago(300), { revoked: true });
  check("one that was turned off is no finding", !JSON.stringify(await found(w)).includes("Old and off"));
  await link(w, "Notes", ago(2), { messages: [{ who: "Owner", text: "my wife and I are separating", at: "" }] });
  check("private words in a shared conversation: fix", (await one(w, "shared-private"))?.says.includes("“Notes”") && !JSON.stringify(await found(w)).includes("separating"));
  await link(w, "Setup", ago(2), { messages: [{ who: "BeeZilla", text: `Then put in ${KEY}`, at: "" }] });
  check("a key that BeeZilla repeated there counts too", (await one(w, "shared-secret"))?.says.includes("“Setup”"));
  await mode(w, "lockdown");
  check("in Lockdown links are closed", !(await ids(w)).some((i) => i.startsWith("links") || i.startsWith("shared")), await ids(w));
}
{
  const w = "gil";
  const d = await document(w, "Offer for Mills", "Ten signs for 400.");
  await documentLink(w, d);
  check("a link to a document: fine, it stops by itself", (await one(w, "links"))?.level === "fine" && (await one(w, "links"))!.link.href === "/buzzy/library");
  await mode(w, "lockdown");
  check("but Lockdown doesn't stop it, so there it has to be fixed", (await one(w, "lockdown-documents"))?.level === "fix" && !(await ids(w)).includes("links"));
  await sql`UPDATE buzzy_share_links SET revoked_at = now() WHERE user_id = ${w}`;
  check("turned off, it is gone", !(await ids(w)).includes("lockdown-documents"));
}

// ── what they made ───────────────────────────────────────────────────────
{
  const w = "hal";
  await document(w, "Letter", "Dear all, the password page is ready.");
  check("an ordinary document: fine", (await one(w, "made"))?.level === "fine");
  await document(w, "Game", `<html><script src="https://cdn.example.test/x.js"></script></html>`);
  await document(w, "Booking page", `<form action="http://forms.example.test/in"><input></form>`);
  await document(w, "Map page", `<script>const k = "${KEY}"</script>`);
  const f = await found(w);
  check("a page that loads a program from another site: a look", f.find((x) => x.id === "made-outside")?.level === "look" && f.find((x) => x.id === "made-outside")!.says.includes("“Game”") && !f.find((x) => x.id === "made-outside")!.says.includes("Booking"));
  check("a form over http: fix", f.find((x) => x.id === "made-open-line")?.level === "fix" && f.find((x) => x.id === "made-open-line")!.says.includes("“Booking page”"));
  check("a key in a page: fix, without the key", f.find((x) => x.id === "made-secret")?.says.includes("“Map page”") && !JSON.stringify(f).includes("abcdEFGH"));
  check("and then it isn't said to be fine", !f.some((x) => x.id === "made"));
  await sql`UPDATE buzzy_document_versions SET content = 'Nothing' WHERE doc_id IN (SELECT id FROM buzzy_documents WHERE user_id = ${w})`;
  check("changed, they are gone", (await one(w, "made"))?.level === "fine");
  await sql`INSERT INTO buzzy_skills (id, user_id, title, body, source, cautions) VALUES ('sk1', ${w}, 'Mine', ${"Log in with password: hunter22"}, 'yours', '[]'), ('sk2', ${w}, 'Theirs', 'See https://x.example', 'hive', '["It has links in it."]')`;
  check("a password in a skill of their own, and a caution on one from the Hive", (await one(w, "skill-secret"))?.level === "fix" && (await one(w, "skill-cautions"))?.level === "look");
  await sql`UPDATE buzzy_skills SET active = false WHERE id = 'sk2'`;
  check("one that is off needs no look", !(await ids(w)).includes("skill-cautions"));
}

// ── their AI, and what gets in ───────────────────────────────────────────
{
  const w = "ida";
  const ai = (url: string, at: string) => sql`INSERT INTO buzzy_user_ai_keys (user_id, base_url, key_sealed, key_hint, updated_at) VALUES (${w}, ${url}, ${sealSecret(KEY)}, '1234', ${at}::timestamptz)
    ON CONFLICT (user_id) DO UPDATE SET base_url = EXCLUDED.base_url, updated_at = EXCLUDED.updated_at`;
  check("BeeZilla's own AI: nothing to say", !(await ids(w)).some((i) => i.startsWith("ai")));
  await ai("https://generativelanguage.googleapis.com/v1beta/openai", ago(3));
  const g = await one(w, "ai-terms");
  check("an outside AI: what we believe its company does, in the words somebody checked", g?.level === "look" && g.title === "You plugged in Google" && g.says.startsWith(AI_TERMS[0]!.believe) && /as we read/i.test(g.says), g);
  await ai("https://api.openai.com/v1", ago(3));
  check("a company nobody read the terms of: nothing is said about it", (await one(w, "ai"))?.level === "fine" && !(await ids(w)).includes("ai-terms"));
  await ai("https://api.openai.com/v1", ago(500));
  check("a key of more than a year: a look", (await one(w, "ai-key-old"))?.level === "look");
}
{
  const w = "kay";
  /** Sealed as userKeys.ts seals, with a secret of the caller's choosing. */
  const sealedWith = (secret: string) => {
    const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", createHash("sha256").update("bz-user-ai-key:" + secret, "utf8").digest(), iv);
    const ct = Buffer.concat([c.update(KEY, "utf8"), c.final()]);
    return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
  };
  const ai = (sealed: string, url = "https://api.openai.com/v1") => sql`INSERT INTO buzzy_user_ai_keys (user_id, base_url, key_sealed, key_hint) VALUES (${w}, ${url}, ${sealed}, '1234')
    ON CONFLICT (user_id) DO UPDATE SET base_url = EXCLUDED.base_url, key_sealed = EXCLUDED.key_sealed`;
  const about = async (env = WEB) => (await ids(w, env)).filter((i) => i.startsWith("ai"));
  await ai(sealSecret(KEY));
  check("a key locked with this server's own secret: fine", (await about()).join() === "ai", await about());
  await ai(sealedWith("a-secret-of-this-install-0123456789"));
  check("(the seal in this test is the real one)", (await about()).join() === "ai");
  await ai(sealedWith("beezilla-dev-key-seal-not-for-prod"));
  const p = await one(w, "ai-key-printed");
  check("one locked with a secret that anybody can read in the public code: fix, and it isn't called locked away", p?.level === "fix" && /public code/.test(p.says) && !(await about()).includes("ai"), p);
  await ai(sealedWith("the secret of a server that is gone"));
  const s = await one(w, "ai-key-shut");
  check("one that doesn't open any more: fix, save it again", s?.level === "fix" && /Save it again/.test(s.says), s);
  await ai(sealSecret(KEY), "http://ai.example.test/v1");
  check("one whose address has no https: fix", (await one(w, "ai-key-plain"))?.level === "fix" && !(await about()).includes("ai"), await about());
  await ai(sealSecret(KEY), "http://127.0.0.1:11434/v1");
  check("the same computer is no network", (await about(APP)).join() === "ai", await about(APP));
  await ai(sealSecret(KEY), "http://192.168.1.7:11434/v1");
  check("another computer in the house is", (await about(APP)).includes("ai-key-plain"));
  delete process.env.BZ_KEY_SEAL_SECRET;
  await ai(sealedWith("beezilla-dev-key-seal-not-for-prod"));
  check("no secret on the server: it doesn't tell them to save it again, which can't work", !/Save your key again/.test((await one(w, "ai-key-printed"))?.says ?? "") && /BZ_KEY_SEAL_SECRET/.test((await one(w, "ai-key-printed"))?.says ?? ""), await one(w, "ai-key-printed"));
  process.env.BZ_KEY_SEAL_SECRET = "a-secret-of-this-install-0123456789";
  check("the key and its last letters are never repeated", !JSON.stringify(await found(w)).includes("abcdEFGH"));
}
{
  const w = "lea";
  await sql`INSERT INTO buzzy_graphs (id, user_id, title, spec) VALUES ('g1', ${w}, 'Send the news', ${JSON.stringify({ nodes: [{ config: { headers: "Bearer " + KEY } }] })}::jsonb), ('g2', ${w}, 'Plain', '{}'::jsonb)`;
  await sql`INSERT INTO buzzy_board_recipes (id, user_id, name, graph) VALUES ('r1', ${w}, 'Flyer', ${JSON.stringify({ steps: [`use ${KEY}`] })}::jsonb)`;
  await sql`INSERT INTO buzzy_agents (id, user_id, creature, name, color, instructions) VALUES ('ag1', ${w}, 'bee', ${"Bo " + KEY}, 'yellow', 'Be kind'), ('ag2', ${w}, 'bee', 'Al', 'yellow', 'Use my password manager')`;
  await sql`INSERT INTO buzzy_scheduled_jobs (id, user_id, name, prompt, enabled) VALUES ('j9', ${w}, 'Digest', ${"Read it with " + KEY}, false)`;
  const f = (await found(w)).filter((x) => x.id.startsWith("key-in-"));
  check("a key in a flow, a recipe, an agent's notes and a repeating job: each is said, to be fixed", f.length === 4 && f.every((x) => x.level === "fix"), f);
  const says = (id: string) => f.find((x) => x.id === id)!;
  check("by name, with the place where it is changed", says("key-in-flow").says.includes("“Send the news”") && says("key-in-flow").link.href === "/buzzy/orchestrate?graph=g1" && says("key-in-recipe").says.includes("“Flyer”") && says("key-in-job").link.href === "/buzzy/planner" && says("key-in-agent").link.href === "/buzzy/talk?agent=ag1", f);
  check("never the key, not even when it is in the name", !JSON.stringify(f).includes("abcdEFGH") && says("key-in-agent").says.includes("the one of "), says("key-in-agent"));
  check("nobody else's", !(await ids("nobody")).some((i) => i.startsWith("key-in-")));
  const page = readFileSync(new URL("../public/buzzy/key-check.js", import.meta.url), "utf8");
  const shapes = page.slice(page.indexOf("var STARTS = "), page.indexOf('].join("|")')).match(/"(?:[^"\\]|\\.)*"/g)!.slice(1).map((x) => JSON.parse(x) as string);
  check("the same shapes as in the page that holds a typed key back", shapes.length > 30 && JSON.stringify(shapes) === JSON.stringify(S.KEY_SHAPES), [shapes.length, S.KEY_SHAPES?.length]);
}
{
  const w = "moe";
  const invite = (id: string, days: number, until: number | null, status = "invited") => sql`INSERT INTO buzzy_team_members (id, owner_user_id, email, role, status, invited_at) VALUES (${id}, ${w}, ${id + "@example.test"}, 'member', ${status}, ${ago(days)}::timestamptz)`
    .then(() => until === null ? undefined : sql`INSERT INTO buzzy_team_invites (token, member_id, expires_at) VALUES (${"t" + id}, ${id}, ${ago(-until)}::timestamptz)`);
  check("no invitation: nothing to say", !(await ids(w)).includes("invitations"));
  await invite("i1", 3, 4);
  const f = await one(w, "invitations");
  check("one that nobody answered yet and that still works: a look", f?.level === "look" && /^1 invitation to your team is waiting/.test(f.title) && !JSON.stringify(f).includes("example.test"), f);
  await invite("i3", 60, -30);
  await invite("i4", 60, 5, "revoked");
  check("one that has run out, or was taken back, is no way in", (await one(w, "invitations"))?.title === f!.title);
  await sql`UPDATE buzzy_team_invites SET expires_at = now() - interval '1 day'`;
  check("only ones that have run out: nothing to do", (await one(w, "invitations"))?.level === "fine" && /^2 invitations to your team were never answered/.test((await one(w, "invitations"))!.title), await one(w, "invitations"));
}
{
  const w = "jon";
  const key = (hint: string, made: string, used: string | null) => sql`INSERT INTO buzzy_hive_agent_keys (id, user_id, name, key_hash, hint, created_at, last_used_on) VALUES (${"hk_" + ++n}, ${w}, 'My agent', ${"h" + n}, ${hint}, ${made}::timestamptz, ${used}::date)`;
  check("nothing linked: only they get in", (await one(w, "ways-in"))?.title === "No keys, computers or servers are linked");
  await key("aaaa", ago(300), ago(2));
  await key("bbbb", ago(5), null);
  check("keys in use, and a new one: fine", (await one(w, "ways-in"))?.title === "2 keys can use your account" && !(await ids(w)).includes("agent-keys"));
  await key("cccc", ago(300), ago(100));
  await key("dddd", ago(90), null);
  const k = await one(w, "agent-keys");
  check("not used for long, or never: a look, by their last four", k?.level === "look" && k.title.startsWith("2 keys") && k.says.includes("cccc and dddd") && !k.says.includes("aaaa"), k);
  check("with the way to where they are removed", k!.link.href === "/buzzy/privacy#agents");
  await sql`INSERT INTO buzzy_sync_devices (id, user_id, name, token_hash, last_seen_at) VALUES ('d1', ${w}, 'Laptop', 't1', ${ago(1)}::timestamptz)`;
  check("a computer seen yesterday is no finding", !(await ids(w)).includes("computers"));
  await sql`INSERT INTO buzzy_sync_devices (id, user_id, name, token_hash, last_seen_at) VALUES ('d2', ${w}, 'Old one', 't2', ${ago(200)}::timestamptz)`;
  check("one not seen for months: a look", (await one(w, "computers"))?.title.startsWith("1 linked computer hasn't"));
  await sql`UPDATE buzzy_sync_devices SET revoked_at = now() WHERE id = 'd2'`;
  check("unlinked, it is gone", !(await ids(w)).includes("computers"));
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${w}, 'Jon', 'jon@example.test', true)`;
  await sql`INSERT INTO device_grants (id, user_code, device_code_hash, status, user_id, created_at, redeemed_at, expires_at) VALUES ('g1', 'BBBB-BBBB', 'h1', 'redeemed', ${w}, ${ago(200)}::timestamptz, ${ago(200)}::timestamptz, ${ago(199)}::timestamptz)`;
  check("a server that can use the account and hasn't: a look", (await one(w, "servers"))?.link.href === "/buzzy/device");
  check("none of these are in the app on a computer", !(await ids(w, APP)).some((i) => ["agent-keys", "computers", "servers", "ways-in"].includes(i)));
}

// ── what happens without asking ──────────────────────────────────────────
{
  const w = "kim";
  const rule = (body: Record<string, unknown>) => A.approvalsRoute(sql, w, "PUT", "rules", body, new URLSearchParams());
  check("nothing bigger goes ahead at the start", (await one(w, "standing"))?.level === "fine");
  await rule({ category: "look", rule: "auto" });
  check("Always yes to something small is fine", (await one(w, "standing"))?.level === "fine");
  await rule({ category: "spend_honey", rule: "auto" });
  check("paying without a roof is a look", (await one(w, "standing"))?.says.includes("Pay Honey Drops"));
  await rule({ category: "spend_honey", rule: "ask" });
  await rule({ upTo: 7 });
  await rule({ category: "swap", rule: "never" });
  const f = await one(w, "standing");
  check("so is fine up to 7: what it covers, without what is on Never or never comes up", f?.level === "look" && f.says.includes("Offer what you're good at") && !f.says.includes("Share a board") && !f.says.includes("Swap") && !f.says.includes("private life") && !f.says.includes("Hand over a file"), f);
  await sql`INSERT INTO buzzy_scheduled_jobs (id, user_id, name, prompt) VALUES ('j1', ${w}, 'Weekly', 'x')`;
  check("a job that runs by itself is said, and that it only makes a draft", (await one(w, "jobs"))?.level === "fine" && (await one(w, "jobs"))!.says.includes("draft"));
  const web = await one(w, "jobs-web");
  check("and that it can go on the web while they are away: a look", web?.level === "look" && /1 repeating job can use the web/.test(web.title) && /Lockdown/.test(web.says) && web.link.href === "/buzzy/planner", web);
  await mode(w, "lockdown");
  check("in Lockdown it runs without the web, so that isn't said", (await ids(w)).includes("jobs") && !(await ids(w)).includes("jobs-web"));
  await mode(w, "advocate");
  await sql`UPDATE buzzy_scheduled_jobs SET enabled = false`;
  check("switched off, both are gone", !(await ids(w)).some((i) => i.startsWith("jobs")));
}

// ── other people's things ────────────────────────────────────────────────
check("after all that, a new account still sees none of it", JSON.stringify(await found("nobody2")) === JSON.stringify(await found("nobody")));

// ── one part that can't be read ──────────────────────────────────────────
{
  await sql.query("ALTER TABLE buzzy_scheduled_jobs RENAME TO gone_for_now");
  const f = await found("nobody");
  check("a part that can't be read is said, never called fine, and the rest goes on", f.find((x) => x.id === "unread")?.says.includes("your jobs") && f.length > 1, f);
  await sql.query("ALTER TABLE gone_for_now RENAME TO buzzy_scheduled_jobs");
}

// ── Check now ────────────────────────────────────────────────────────────
type View = { checkedAt: string | null; says: string; findings: Array<{ level: string }>; rhythm: string };
const get = async (who: string) => (await S.safetyRoute(sql, who, "GET", "safety", {}, new URLSearchParams())).body as never as View;
const post = async (who: string) => (await S.safetyRoute(sql, who, "POST", "safety", {}, new URLSearchParams())).body as never as View;
{
  const w = "cas";
  let v = await get(w);
  check("before the first one: no day, nothing found", v.checkedAt === null && v.findings.length === 0 && v.says === "" && v.rhythm.includes("only when you press Check now"));
  v = await post(w);
  check("Check now works at share 0, and the worst comes first", !!v.checkedAt && v.findings[0]!.level === "fix" && /^1 thing to fix, and \d to look at\.$/.test(v.says), v);
  check("what it found is kept", JSON.stringify(await get(w)) === JSON.stringify(v));
  check("and it is in what BeeZilla did", (await sql<{ says: string }>`SELECT says FROM buzzy_advocate_log WHERE user_id = ${w}`)[0]?.says.startsWith("Checked your set-up for safety. 1 thing to fix"));
  check("somebody else's last check is not shown", (await get("ann")).checkedAt === null);
  const shared = await sql`SELECT 1 FROM buzzy_board_sharing WHERE user_id = ${w} AND world_at IS NOT NULL`;
  check("it changed nothing: the boards are still shared", shared.length === 2);
  check("other ways to call it are refused", (await S.safetyRoute(sql, w, "PUT", "safety", {}, new URLSearchParams())).status === 405);
}

// ── once a month, with a yes ─────────────────────────────────────────────
const hive = new Proxy({}, { get: (_t, k) => (k === "then" ? undefined : async () => { throw new HiveNo("unreachable", "no hive", 502); }) }) as never;
const round = (who: string) => V.advocateRound(sql, who, { hive });
const asks = async (who: string) => (await sql<{ id: string; status: string }>`SELECT id, status FROM buzzy_approvals WHERE user_id = ${who} AND category = 'security_check' ORDER BY created_at, id`);
/** They chose a share, some days ago. */
const chose = async (who: string, share: number) => { await setShare(sql, who, { share }); await sql`UPDATE buzzy_advocate SET chosen_at = now() - interval '3 days' WHERE user_id = ${who}`; };
const later = async (who: string, days: number) => {
  await sql`UPDATE buzzy_approvals SET created_at = created_at - ${days}::int * interval '1 day', expires_at = expires_at - ${days}::int * interval '1 day' WHERE user_id = ${who}`;
  await sql`UPDATE buzzy_advocate SET checked_on = checked_on - ${days}::int WHERE user_id = ${who}`;
};
{
  const w = "lou";
  await sql`INSERT INTO buzzy_advocate (user_id) VALUES (${w})`;
  await round(w);
  check("at 0 it is never brought up", (await asks(w)).length === 0 && !(await S.safetyIsDue(sql, w)));
  await setShare(sql, w, { share: 7 });
  await round(w);
  check("nor on the day they choose a share: that day has enough questions", (await asks(w)).length === 0);
  await chose(w, 7);
  await sql`UPDATE buzzy_advocate SET paused = true WHERE user_id = ${w}`;
  await round(w);
  check("nor when paused", (await asks(w)).length === 0);
  await setShare(sql, w, { paused: false });
  check("then it is worth a round", await V.worthARound(sql, w));
  await round(w);
  const q = (await A.waitingAsks(sql, w)).find((a) => a.category === "security_check");
  check("it asks, though the Hive can't be reached: nothing leaves, and it says so", q?.risk === 2 && q.leaves.length === 0 && q.why.includes("nothing leaves your account") && q.remembers, q);
  check("nothing was checked before the yes", (await get(w)).checkedAt === null && (await get(w)).rhythm.includes("asks you"));
  await round(w);
  check("it asks once", (await asks(w)).length === 1);
  const said = await A.answerAsk(sql, w, q!.id, "yes");
  check("the yes does it at once, and says what came of it", said.ok && said.ask.status === "done" && said.ask.outcome.includes("Safety check") && !!(await get(w)).checkedAt, said);
  check("a plain yes covers the next ones", said.ok && said.rule?.rule === "auto" && (await get(w)).rhythm.includes("by itself, once a month"));
  await later(w, 29);
  await round(w);
  check("after 29 days nothing happens", (await asks(w)).length === 1);
  await later(w, 2);
  const did = await round(w);
  check("a month later it is done by itself", (await asks(w)).map((a) => a.status).join() === "done,done" && did.did.some((d) => d.includes("safety")) && (await sql`SELECT 1 FROM buzzy_advocate WHERE user_id = ${w} AND checked_on = CURRENT_DATE`).length === 1, await asks(w));
  await round(w);
  check("once", (await asks(w)).length === 2);
  await later(w, 31);
  await mode(w, "lockdown");
  check("in Lockdown it is still worth a round", await V.worthARound(sql, w));
  await round(w);
  check("and goes on, since nothing leaves", (await asks(w)).length === 3 && (await asks(w))[2]!.status === "done");
}
{
  const w = "mia";
  await chose(w, 3);
  await round(w);
  await A.answerAsk(sql, w, (await asks(w))[0]!.id, "no");
  await round(w);
  check("a no is a no for a month", (await asks(w)).length === 1 && (await get(w)).checkedAt === null);
  await later(w, 31);
  await round(w);
  check("then it asks again", (await asks(w)).length === 2 && (await asks(w))[1]!.status === "waiting");
  await post(w);
  check("who presses Check now meanwhile isn't asked any more", (await asks(w))[1]!.status === "expired");
  await later(w, 31);
  await round(w);
  await A.answerAsk(sql, w, (await asks(w))[2]!.id, "never");
  await later(w, 31);
  await round(w);
  check("Never is never", (await asks(w)).length === 3 && (await get(w)).rhythm.includes("you said Never"));
  check("but the person can still press it", !!(await post(w)).checkedAt);
}
{
  const w = "ned";
  await chose(w, 3);
  await A.approvalsRoute(sql, w, "PUT", "rules", { upTo: 2 }, new URLSearchParams());
  await Promise.all([S.safetyRound(sql, w), S.safetyRound(sql, w)]);
  check("fine up to 2 covers it too", !!(await get(w)).checkedAt);
}

// ── nothing leaves ───────────────────────────────────────────────────────
check("in all of this no request went out", calls.length === 0, calls);
check("and no AI was used", (await sql<{ n: number }>`SELECT count(*)::int AS n FROM bz_usage`)[0]!.n === 0 && (await sql<{ n: number }>`SELECT COALESCE(sum(calls), 0)::int AS n FROM buzzy_advocate_use`)[0]!.n === 0);
const source = readFileSync(new URL("../src/lib/buzzy/safetyCheck.ts", import.meta.url), "utf8");
check("its code has no way to a model or the web", !/advocateThinks|chatCompletion|\bfetch\(|from "\.\/(?:llm|search|webpage|website)"/.test(source));
check("and writes only its own last result", (source.match(/\b(?:INSERT INTO|UPDATE|DELETE FROM)\s+\w+/g) ?? []).filter((w) => w !== "UPDATE SET").join() === "INSERT INTO buzzy_advocate", source.match(/\b(?:INSERT INTO|UPDATE|DELETE FROM)\s+\w+/g));

await (await getPglite()).close();
process.exit(failed ? 1 : 0);

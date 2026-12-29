// npx tsx scripts/test-sweep-lockdown-push.ts
// Lockdown and the cloud: in Lockdown the app sends nothing up, also when Lockdown comes on in the
// middle of a push, and the website takes nothing for an account that is in Lockdown there.
// No database: a stand-in answers the few statements a push needs, and the network only records.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import type { Sql } from "../src/lib/db";

process.env.BZ_KEY_SEAL_SECRET = "test-only-seal-secret-for-lockdown-push";

const { sealSecret } = await import("../src/lib/buzzy/userKeys");
const { acceptOffer, linkStatus, offerPush, pushUnits } = await import("../src/lib/buzzy/cloudSyncLocal");
const { receiveFile, receiveRows } = await import("../src/lib/buzzy/cloudSyncCloud");

const L = "local_owner";
const words = (n: number) => new TextEncoder().encode(`file number ${n}`);
const sum = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** A question's frozen copy: a conversation with this many messages, and this many files. */
function manifest(messages: number, files = 0) {
  return {
    units: [{ kind: "conversation", id: "sess_1" }],
    rows: Array.from({ length: messages }, (_, i) => ({
      kind: "message", local: JSON.stringify([String(i + 1)]), key: [null], base: null, hash: null,
      values: { session_id: "sess_1", role: "user", content: `line ${i + 1}`, model: null },
    })),
    files: Array.from({ length: files }, (_, i) => ({
      id: i + 1, unit: "conversation sess_1", sha256: sum(words(i + 1)), filename: `f${i + 1}.txt`, relPath: `f${i + 1}.txt`,
      contentType: "text/plain", sessionId: "sess_1", jobId: null,
    })),
    at: null,
  };
}

/** One account on a computer, linked. `mode` can change while a push runs. */
function computer(mode: string, offer?: unknown) {
  const link = { user_id: L, cloud_url: "https://cloud.test", device_id: "dev_1", token_sealed: sealSecret("bzd1.key"), cloud_email: "sam@example.com" };
  const me = { mode, statements: [] as string[], sent: [] as string[], paired: 0, used: 0 };
  const answer = (q: string, params: unknown[]): unknown[] => {
    me.statements.push(q);
    if (q.includes("FROM buzzy_privacy_mode")) return [{ mode: me.mode }];
    if (q.includes("SELECT * FROM buzzy_sync_link")) return [link];
    if (q.includes("UPDATE buzzy_sync_offers")) { me.used++; return [{ items: offer }]; }
    if (q.includes("INSERT INTO buzzy_sync_map")) { me.paired++; return []; }
    if (q.includes("SELECT 1 FROM buzzy_chat_messages")) return [{ "?column?": 1 }];
    if (q.includes("FROM buzzy_assets WHERE id =")) {
      const id = Number(params[0]);
      return [{ id, body: words(id), sha256: sum(words(id)), filename: `f${id}.txt` }];
    }
    if (q.includes("SELECT title AS n FROM buzzy_sessions")) return [{ n: "Long chat" }];
    return [];
  };
  const sql = (async (parts: TemplateStringsArray, ...values: unknown[]) => answer(parts.join("?"), values)) as unknown as Sql;
  sql.query = (async (q: string, params: unknown[] = []) => answer(q, params)) as unknown as Sql["query"];
  /** The cloud: records every request and says yes. `then` runs after each one, before the answer. */
  const deps = (then: () => void = () => {}) => ({
    fetch: (async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname.replace("/api/buzzy/sync/", "");
      me.sent.push(path);
      then();
      if (path === "file") return Response.json({ ok: true, id: 900 + me.sent.length });
      const rows = JSON.parse(String(init.body ?? "{}")).rows as Array<{ local: string }>;
      return Response.json({ ok: true, results: rows.map((r) => ({ local: r.local, ok: true, key: ["9" + JSON.parse(r.local)[0]], stamp: "s" })) });
    }) as unknown as typeof fetch,
  });
  return { me, sql, deps };
}

test("in Lockdown a push with the yes is refused, and nothing is requested", async () => {
  const c = computer("lockdown");
  const r = await pushUnits(c.sql, L, { manifest: manifest(3, 1) }, { confirm: true }, c.deps());
  assert.equal(r.ok, false);
  assert.deepEqual([(r as { status: number }).status, (r as { code: string }).code], [403, "lockdown"]);
  assert.match((r as { error: string }).error, /Lockdown is on/);
  assert.deepEqual(c.me.sent, []);
});

test("outside Lockdown the same push goes up", async () => {
  const c = computer("advocate");
  const r = await pushUnits(c.sql, L, { manifest: manifest(3, 1) }, { confirm: true }, c.deps());
  assert.equal(r.ok, true);
  assert.deepEqual(c.me.sent, ["file", "push"]);
  assert.match((r as { said: string }).said, /^Pushed to the cloud: “Long chat”/);
});

test("in Lockdown BeeZilla says why instead of asking, and keeps no question", async () => {
  const c = computer("lockdown");
  const o = await offerPush(c.sql, L, { sessionId: "sess_1", everything: false }, c.deps());
  assert.match(o.text, /Lockdown is on/);
  assert.match(o.text, /still comes down/);
  assert.equal(o.options, undefined);
  assert.deepEqual(c.me.sent, []);
  assert.ok(!c.me.statements.some((q) => /INSERT|UPDATE|DELETE/.test(q)), "nothing is written");
});

test("a Yes to a question asked before Lockdown sends nothing", async () => {
  const c = computer("lockdown", { manifest: manifest(3) });
  const o = await acceptOffer(c.sql, L, "off_0123456789abcdef01234567", c.deps());
  assert.match(o.text, /Lockdown is on/);
  assert.doesNotMatch(o.text, /Pushed/);
  assert.equal(c.me.used, 1);
  assert.deepEqual(c.me.sent, []);
});

test("Lockdown switched on during a long push: the next batch never goes, and the answer says so", async () => {
  const c = computer("advocate");
  const r = await pushUnits(c.sql, L, { manifest: manifest(1200) }, { confirm: true }, c.deps(() => { c.me.mode = "lockdown"; }));
  assert.deepEqual(c.me.sent, ["push"], "one batch of three");
  assert.equal(r.ok, true);
  const done = r as { pushed: number; said: string; refused: Array<{ code: string }> };
  assert.equal(done.pushed, 500);
  assert.equal(c.me.paired, 500, "what went is still paired");
  assert.deepEqual(done.refused.map((x) => x.code), ["lockdown"]);
  assert.match(done.said, /Only part of “Long chat” went/);
  assert.match(done.said, /Lockdown/);
});

test("the same after a Yes in a conversation: Lockdown is given as the reason, not a later change", async () => {
  const c = computer("advocate", { manifest: manifest(1200) });
  const o = await acceptOffer(c.sql, L, "off_0123456789abcdef01234567", c.deps(() => { c.me.mode = "lockdown"; }));
  assert.match(o.text, /Only part of/);
  assert.match(o.text, /Lockdown came on/);
  assert.doesNotMatch(o.text, /changed after I asked/);
});

test("Lockdown switched on between two files: no second file, and no rows after it", async () => {
  const c = computer("advocate");
  const r = await pushUnits(c.sql, L, { manifest: manifest(2, 3) }, { confirm: true }, c.deps(() => { c.me.mode = "lockdown"; }));
  assert.deepEqual(c.me.sent, ["file"]);
  assert.equal(r.ok, true);
  assert.equal((r as { files: number }).files, 1);
  assert.deepEqual((r as { refused: Array<{ code: string }> }).refused.map((x) => x.code), ["lockdown"]);
});

test("the website in Lockdown: the computer stops at the first no and says which side it is", async () => {
  const c = computer("advocate");
  const sent: string[] = [];
  const no = (async (url: string) => {
    sent.push(new URL(url).pathname.split("/").pop()!);
    return Response.json({ ok: false, code: "lockdown", error: "Your account on the website is in Lockdown." }, { status: 403 });
  }) as unknown as typeof fetch;
  const r = await pushUnits(c.sql, L, { manifest: manifest(2, 3) }, { confirm: true }, { fetch: no });
  assert.deepEqual(sent, ["file"]);
  assert.equal(r.ok, false);
  assert.deepEqual([(r as { code: string }).code, (r as { error: string }).error], ["lockdown", "Your account on the website is in Lockdown."]);
});

test("the Cloud page is told: why Push is off in Lockdown, and nothing otherwise", async () => {
  const c = computer("lockdown");
  const off = await linkStatus(c.sql, L);
  assert.match(String(off.pushOff), /Lockdown is on/);
  c.me.mode = "advocate";
  assert.equal((await linkStatus(c.sql, L)).pushOff, null);
});

test("the website takes nothing for an account in Lockdown there, and writes nothing", async () => {
  const device = { id: "dev_1", userId: "u_sam", email: null, name: "Laptop" };
  const c = computer("lockdown");
  const row = { kind: "conversation", key: ["sess_1"], local: '["sess_1"]', values: { title: "Mine" }, base: null };
  const rows = await receiveRows(c.sql, device, [row], true);
  const file = await receiveFile(c.sql, device, { filename: "a.txt" }, words(1));
  for (const r of [rows, file]) {
    assert.ok(!Array.isArray(r) && !r.ok);
    assert.deepEqual([(r as { status: number }).status, (r as { code: string }).code], [403, "lockdown"]);
  }
  assert.ok(c.me.statements.every((q) => q.includes("FROM buzzy_privacy_mode")), "only the mode was read");
  c.me.mode = "advocate";
  assert.ok(Array.isArray(await receiveRows(c.sql, device, [])), "outside Lockdown it answers as before");
});

test("the Cloud page keeps its Push buttons, switched off with the reason, and back on after Lockdown", async () => {
  const page = readFileSync(fileURLToPath(new URL("../public/buzzy/cloud.html", import.meta.url)), "utf8");
  const from = page.lastIndexOf("<script>") + 8, script = page.slice(from, page.indexOf("</script>", from));   // its own one; nav.js comes after it
  const element = () => {
    const classes = new Set<string>();
    const on: Record<string, () => void> = {};
    const el = {
      children: [] as unknown[], text: "", disabled: false, title: "", className: "", on, hidden: () => classes.has("hidden"),
      get textContent() { return el.text; },
      set textContent(v: string) { el.text = v; el.children = []; },
      classList: { add: (n: string) => classes.add(n), remove: (n: string) => classes.delete(n), contains: (n: string) => classes.has(n), toggle: (n: string, v: boolean) => { if (v) classes.add(n); else classes.delete(n); } },
      appendChild: (kid: unknown) => { el.children.push(kid); },
      addEventListener: (name: string, fn: () => void) => { on[name] = fn; },
      focus() {},
    };
    return el;
  };
  type El = ReturnType<typeof element>;
  const byId = new Map<string, El>();
  const get = (id: string) => { if (!byId.has(id)) byId.set(id, element()); return byId.get(id)!; };
  let pushOff: string | null = "Why it is off";
  const status = () => ({
    ok: true, local: true, linked: true, email: "sam@example.com", words: {}, bothChanged: [], pushOff,
    onlyHere: [{ kind: "conversation", id: "a", name: "A" }, { kind: "file", id: "1", name: "B" }],
  });
  const settle = () => new Promise((r) => setTimeout(r, 5));
  runInNewContext(script, {
    document: { getElementById: get, createElement: element, addEventListener() {} },
    fetch: async () => ({ status: 200, json: async () => status() }),
    location: { search: "" }, URLSearchParams, setInterval, clearInterval, Date,
  });
  await settle();
  const buttons = () => [...(get("hereList").children as El[]).map((li) => (li.children[1] as El).children[0] as El), get("pushAll")];
  assert.equal(buttons().length, 3);
  assert.ok(buttons().every((b) => b.disabled), "all three are off");
  assert.ok(!get("pushAll").hidden(), "and still there");
  assert.equal(get("pushNote").text, "Why it is off");
  pushOff = null;
  get("pullNow").on.click!();
  await settle();
  assert.ok(buttons().every((b) => !b.disabled), "all three are on");
  assert.equal(get("pushNote").text, "", "and the reason is gone");
});

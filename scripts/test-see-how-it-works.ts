/**
 * See how it works (owner, 2026-12-08, docs/decisions/see-how-it-works.md):
 *   "whenever you use Bzilla … it shows the orchestration behind that command in real time in a
 *    small box … You would also see the inference flowing in and which model it is … cloud provider
 *    or local provider … the thing that shows up at the start should be chat, not conversation."
 *   "a model selector … the proportions you want, 1:1, 16:9 …"
 *   "You should be able to change the card color on each card."
 *   "right click it and show in a folder … everything in memory as well is going to be on a folder
 *    in your computer."
 *
 *   - boardTrace.ts: the turn's own steps in order, Chat first, "Sent to chat" last; every model
 *     call (llm.ts) with its model, who served it and whether that was this computer or the cloud;
 *     tools under the step that called them; the board's live steps drawn once; nothing outside a turn.
 *   - board-trace.js (the box's data): commands kept, events merged by id, the size kept.
 *   - whiteboards.ts: the box's details and a card's colour survive the account's cleaning, nothing else.
 *   - art.ts: models offered, a shape kept by trimming from the centre.
 *   - localFolder.ts: names every computer accepts, the folder laid out like Memory, a chat as text,
 *     Show in folder refused on the website and never opening a window in a test.
 *
 *   npx tsx scripts/test-see-how-it-works.ts
 */
import vm from "node:vm";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync, symlinkSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import type { TraceEvent } from "../src/lib/buzzy/boardTrace";

// llm.ts reads its provider's address once, when it is first loaded: the stand-in must be up and
// named before ANY module that reaches llm.ts is imported, or a test call would go to the real
// provider. Every BeeZilla module is therefore imported below, inside main(), after this.
const standIn = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: "stand-in-served", choices: [{ message: { role: "assistant", content: "Sunny, 21°C." }, finish_reason: "stop" }], usage: { prompt_tokens: 321, completion_tokens: 7, total_tokens: 328 } }));
  });
});

let pass = 0;
let fail = 0;
const pending: Array<Promise<void>> = [];
const ok = (name: string, fn: () => void | Promise<void>) => {
  const run = async () => {
    try { await fn(); pass++; console.log(`  ok   ${name}`); }
    catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
  };
  pending.push(run());
};
const truthy = (v: unknown, msg = "expected truthy") => { if (!v) throw new Error(msg); };
const eq = (a: unknown, b: unknown, msg = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

let withBoardTrace: typeof import("../src/lib/buzzy/boardTrace").withBoardTrace;
async function collect(fn: () => Promise<void>, message = "what's the weather like?"): Promise<TraceEvent[]> {
  const got: TraceEvent[] = [];
  await withBoardTrace((e) => got.push({ ...e }), { message, surface: "text" }, fn);
  return got;
}
/** One entry per step id (a step that runs then finishes sends its id twice). */
const ids = (evs: TraceEvent[], pick: (e: TraceEvent) => boolean) => new Set(evs.filter(pick).map((e) => e.id)).size;
const last = (evs: TraceEvent[], id: string) => [...evs].reverse().find((e) => e.id === id)!;

async function main() {
  await new Promise<void>((r) => standIn.listen(0, "127.0.0.1", () => r()));
  process.env.BZ_CHAT_BASE_URL = `http://127.0.0.1:${(standIn.address() as { port: number }).port}/v1`;
  process.env.BZ_CHAT_KEY = "stand-in";
  process.env.BZ_CHAT_MODEL = "stand-in";
  const tt = await import("../src/lib/buzzy/boardTrace");
  const { TRACE_MAX_STEPS, argsLine, providerOf, traceFlow, traceMark, traceModel, traceOutput, traceStep, traceTool, traceToolAfter, tracing } = tt;
  withBoardTrace = tt.withBoardTrace;
  const { checkTrace, cleanWhiteboard } = await import("../src/lib/buzzy/whiteboards");
  const { fitAspect, imageModels, imageSize, modelWords, nearestAspect, pickImageModel, ratioOf } = await import("../src/lib/buzzy/art");
  const { chatText, extensionFor, folderRoot, inside, mirror, planFiles, revealCommand, safeName, showInFolder, thingId } = await import("../src/lib/buzzy/localFolder");
  // ── boardTrace.ts ───────────────────────────────────────────────────────────
  console.log("The turn's own steps (boardTrace.ts)");
  await (async () => {
    const evs = await collect(async () => {
      traceMark("Read the chat so far", "12 earlier messages");
      const s = traceStep("Look it up on the web", "needs live facts");
      traceToolAfter("web_search", "web_search · query “weather Austin”", true, 812);
      const m = traceModel({ model: "x-ai/grok-4.7", url: "https://openrouter.ai/api/v1/chat/completions", purpose: "reply" });
      m.done("140 chars", { served: "x-ai/grok-4.7-0312", tokensIn: 1200, tokensOut: 96 });
      s.done("Read theweathernetwork.com");
      traceOutput("140 chars back to the Chat card");
    });
    ok("Chat is the first thing in the box, with the words that came in", () => {
      eq(evs[0]!.kind, "chat"); eq(evs[0]!.label, "Chat"); truthy(/what's the weather like\?/.test(String(evs[0]!.detail)), evs[0]!.detail);
    });
    ok("steps follow one another (each one's line comes from the step before)", () => {
      const read = evs.find((e) => e.label === "Read the chat so far")!;
      const web = evs.find((e) => e.label === "Look it up on the web")!;
      eq(read.after, "s0"); eq(web.after, read.id);
    });
    ok("a tool hangs under the step that used it, with the time it took", () => {
      const tool = evs.find((e) => e.kind === "tool")!;
      eq(tool.under, evs.find((e) => e.label === "Look it up on the web")!.id); eq(tool.ms, 812); eq(tool.label, "Search the web");
    });
    ok("a model call goes into the running step, says who served it, cloud, served model and tokens", () => {
      const m = last(evs, evs.find((e) => e.kind === "model")!.id);
      eq(m.into, evs.find((e) => e.label === "Look it up on the web")!.id);
      eq(m.provider, "OpenRouter"); eq(m.where, "cloud"); eq(m.served, "x-ai/grok-4.7-0312"); eq(m.tokensIn, 1200); eq(m.tokensOut, 96); eq(m.state, "done");
    });
    ok("the last thing is Sent to chat, after the last step", () => {
      const out = evs[evs.length - 1]!;
      eq(out.kind, "output"); eq(out.label, "Sent to chat"); eq(out.after, evs.find((e) => e.label === "Look it up on the web")!.id);
    });
    ok("every event names the same turn", () => truthy(new Set(evs.map((e) => e.turn)).size === 1));
  })();

  await (async () => {
    const evs = await collect(async () => {
      traceStep("Write the reply");
      traceModel({ model: "qwen3.8-27b", url: "http://127.0.0.1:11434/v1/chat/completions" });
    });
    ok("a model on this computer is 'local', Ollama by its port; anything left open is closed at the end", () => {
      const m = last(evs, evs.find((e) => e.kind === "model")!.id);
      eq(m.where, "local"); eq(m.provider, "Ollama"); eq(m.state, "failed");
      eq(last(evs, evs.find((e) => e.label === "Write the reply")!.id).state, "done");
    });
  })();

  ok("providers by address: Nous, a LAN server, an unknown cloud host, a bad address", () => {
    eq(providerOf("https://inference-api.nousresearch.com/v1/chat/completions"), { provider: "Nous Research", where: "cloud" });
    eq(providerOf("http://192.168.1.20:8000/v1/chat/completions"), { provider: "a server on 192.168.1.20:8000", where: "local" });
    eq(providerOf("https://llm.example.com/v1/chat/completions"), { provider: "llm.example.com", where: "cloud" });
    eq(providerOf("not a url").provider, "unknown");
  });

  await (async () => {
    const outside: unknown[] = [];
    traceStep("nothing is listening");
    traceModel({ model: "m", url: "https://x.ai/v1" });
    outside.push(tracing());
    ok("outside a turn nothing is traced and nothing throws", () => eq(outside, [false]));
  })();

  await (async () => {
    const evs = await collect(async () => {
      traceFlow({ kind: "agent", id: "agent", title: "agent.md", detail: "BeeZilla core" });
      traceFlow({ kind: "agent", id: "agent", title: "agent.md", detail: "again" });
      traceFlow({ kind: "skill", id: "board", title: "Your board", detail: "3 cards", state: "done" });
      traceFlow({ kind: "skill", id: "tool:web_search", title: "Search", state: "running" });
      traceFlow({ kind: "skill", id: "skill:art", title: "Picture maker", state: "running", detail: "a bee" });
      traceFlow({ kind: "skill", id: "skill:art", title: "Picture maker", state: "done" });
      traceFlow({ kind: "output", id: "out:12", title: "art.png", contentType: "image/png", state: "done" });
      traceFlow({ kind: "output", id: "out:video:j1", title: "Video (about 4 min)", contentType: "video/mp4", state: "running" });
      traceFlow({ kind: "output", id: "out:video:j2", title: "Video", state: "failed", detail: "Today's limit is used up" });
      traceFlow({ kind: "skill", id: "browser:task-1", title: "Browser: weather", state: "running", detail: "Opening BeeZilla's browser…" });
      traceFlow({ kind: "skill", id: "browser:task-1", title: "Browser: weather", state: "running", detail: "Going to theweathernetwork.com" });
      traceFlow({ kind: "skill", id: "browser:task-1", title: "Browser: weather", state: "done" });
      traceTool({ name: "use_browser", state: "running", detail: "task: “check the weather”" });
      traceTool({ name: "use_browser", state: "done", ms: 9000 });
    });
    const labels = evs.filter((e) => e.state !== "running" || e.kind === "chat").map((e) => e.label);
    ok("agent.md and the board are drawn once; a board tool step is left to traceTool", () => {
      eq(ids(evs, (e) => e.label === "Load agent.md"), 1);
      eq(ids(evs, (e) => e.label === "Read your board"), 1);
      truthy(!evs.some((e) => e.label === "Search"), "tool: flows are not drawn");
    });
    ok("a maker runs, then is done; a file it made is a step", () => {
      truthy(labels.includes("Picture maker")); truthy(labels.includes("Made art.png"));
    });
    ok("a video only started, or one that could not be, is never called made", () => {
      truthy(labels.includes("Started Video (about 4 min)"), JSON.stringify(labels));
      const no = evs.find((e) => e.label === "Video was not made")!;
      eq(no.state, "failed"); truthy(/limit is used up/.test(String(no.detail)), JSON.stringify(no));
      truthy(!labels.some((l) => /^Made Video/.test(String(l))), JSON.stringify(labels));
    });
    ok("a browser job is one step with each action under it", () => {
      const job = evs.find((e) => e.label === "Browser: weather")!;
      const acts = evs.filter((e) => e.kind === "tool" && e.under === job.id).map((e) => e.label);
      truthy(acts.includes("Opening BeeZilla's browser…") && acts.includes("Going to theweathernetwork.com"), JSON.stringify(acts));
      eq(last(evs, job.id).state, "done");
    });
    ok("a tool the model called, with its arguments, closed when it ends", () => {
      const t = evs.find((e) => e.label === "Use the browser")!;
      truthy(/task: “check the weather”/.test(String(t.detail))); eq(last(evs, t.id).state, "done");
    });
  })();

  await (async () => {
    const evs = await collect(async () => { for (let i = 0; i < TRACE_MAX_STEPS + 20; i++) traceMark("step " + i); });
    ok(`at most ${TRACE_MAX_STEPS} steps are drawn for one turn`, () => truthy(ids(evs, (e) => e.kind === "step") <= TRACE_MAX_STEPS && ids(evs, (e) => e.kind === "step") > 30));
  })();

  ok("anything that looks like a secret comes out of the box's words", () => {
    const { scrub } = tt;
    const w = scrub("provider 401: Bearer sk-abc123def456ghi · url https://x.io/v1?key=SECRETKEY&q=1 · {\"api_key\": \"abcdef123456\"} · ghp_1234567890abcdef");
    truthy(!/sk-abc123|SECRETKEY|abcdef123456|ghp_1234567890/.test(w), w);
    truthy(/q=1/.test(w) && /Bearer …/.test(w), w);
  });
  await (async () => {
    const evs = await collect(async () => { const m = traceModel({ model: "x", url: "https://openrouter.ai/api/v1/chat/completions" }); m.fail("provider 401: Bearer sk-live-0123456789abcdef"); });
    ok("a failed model call never carries a key into the box", () => truthy(!evs.some((e) => /0123456789abcdef/.test(String(e.detail))), JSON.stringify(evs)));
  })();
  ok("a tool's arguments in one line, secrets hidden", () => {
    const line = argsLine({ query: "weather in Austin", api_key: "sk-123", password: "hunter2", max: 5, tags: ["a", "b"] });
    truthy(/query: “weather in Austin”/.test(line), line);
    truthy(!/sk-123|hunter2/.test(line), line);
    truthy(/api_key: \(hidden\)/.test(line) && /max: 5/.test(line) && /tags: 2 items/.test(line), line);
  });

  // A real model call through llm.ts, against the stand-in on this computer (never the real provider).
  await (async () => {
    const llm = await import("../src/lib/buzzy/llm");
    const evs = await collect(async () => {
      traceStep("Write the reply");
      await llm.chatCompletionFull([{ role: "user", content: "weather?" }], { model: "stand-in" });
    });
    ok("llm.ts reports its own call: model, this computer, served model, tokens", () => {
      const m = last(evs, evs.find((e) => e.kind === "model")!.id);
      eq([m.model, m.where, m.served, m.tokensIn, m.tokensOut, m.state], ["stand-in", "local", "stand-in-served", 321, 7, "done"]);
      eq(m.into, evs.find((e) => e.label === "Write the reply")!.id);
    });
  })();

  // ── board-trace.js: the box's data ────────────────────────────────────────────
  console.log("The box's data (board-trace.js)");
  const ctx: Record<string, unknown> = { window: {}, console };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL("../public/buzzy/board-trace.js", import.meta.url), "utf8"), ctx);
  const T = (ctx.window as { BeeZillaTrace: Record<string, (...a: unknown[]) => unknown> }).BeeZillaTrace;
  ok("events merge by id; a new turn starts a new command that the box shows", () => {
    const d = T.parse!("") as { i: number; t: Array<{ id: string; q: string; e: Array<Record<string, unknown>> }> };
    T.add!(d, { turn: "t1", id: "s0", kind: "chat", label: "Chat", detail: "Typed · 5 chars · “hello”", state: "done", at: 0 });
    T.add!(d, { turn: "t1", id: "s1", kind: "step", label: "Read", state: "running", at: 3 });
    T.add!(d, { turn: "t1", id: "s1", kind: "step", label: "Read", state: "done", at: 3, ms: 40 });
    eq(d.t.length, 1); eq(d.t[0]!.q, "hello"); eq(d.t[0]!.e.length, 2); eq(d.t[0]!.e[1]!.s, "d"); eq(d.t[0]!.e[1]!.ms, 40);
    d.i = 0;
    T.add!(d, { turn: "t2", id: "s0", kind: "chat", label: "Chat", detail: "Typed · 2 chars · “hi”", state: "done", at: 0 });
    eq(d.t.length, 2); eq(d.i, -1);
  });
  ok("a model event keeps its model, provider and where in short keys", () => {
    const d = T.parse!("") as { t: Array<{ e: Array<Record<string, unknown>> }> };
    T.add!(d, { turn: "t", id: "m1", kind: "model", label: "grok", model: "x-ai/grok-4.7", provider: "OpenRouter", where: "cloud", into: "s2", state: "running", at: 9, stream: true });
    const e = d.t[0]!.e[0]!;
    eq([e.k, e.m, e.p, e.w, e.n, e.s, e.st], ["m", "x-ai/grok-4.7", "OpenRouter", "c", "s2", "r", 1]);
  });
  ok("at most 12 commands, and the text stays under what a card may hold", () => {
    const d = T.parse!("") as { t: unknown[] };
    for (let k = 0; k < 15; k++) {
      for (let j = 0; j < 140; j++) T.add!(d, { turn: "t" + k, id: "s" + j, kind: "step", label: "step " + j, detail: "x".repeat(300), state: "done", at: j });
    }
    const text = T.text!(d) as string;
    truthy(d.t.length <= 12, "turns " + d.t.length); truthy(text.length <= 46000, "length " + text.length);
    truthy(checkTrace(text), "the account keeps what the page writes");
  });
  ok("the box in words, for a chat that asks about it: steps, tools and models in order", () => {
    const d = T.parse!("") as { t: unknown[] };
    T.add!(d, { turn: "t", id: "s0", kind: "chat", label: "Chat", detail: "Typed · 9 chars · “weather?”", state: "done", at: 0 });
    T.add!(d, { turn: "t", id: "s1", kind: "step", label: "Look it up on the web", detail: "needs live facts", after: "s0", state: "done", at: 5, ms: 900 });
    T.add!(d, { turn: "t", id: "s2", kind: "tool", label: "Search the web", detail: "web_search · “weather Austin”", under: "s1", state: "done", at: 6, ms: 700 });
    T.add!(d, { turn: "t", id: "m3", kind: "model", label: "grok", model: "x-ai/grok-4.7", provider: "OpenRouter", where: "cloud", into: "s1", state: "done", at: 7, ms: 1200, tokensIn: 900, tokensOut: 40 });
    const words = T.explain!(T.turnAt!(d)) as string;
    truthy(/The command: “weather\?”/.test(words) && /2\. Look it up on the web \[900 ms\]: needs live facts/.test(words), words);
    truthy(/tool Search the web \(web_search · “weather Austin”\)/.test(words) && /model x-ai\/grok-4\.7 served by OpenRouter in the cloud \[1\.2 s\] 900 tokens in, 40 out/.test(words), words);
  });
  ok("a full command: the oldest finished tool gives way, so Sent to chat still shows", () => {
    const d = T.parse!("") as { t: Array<{ e: Array<Record<string, unknown>> }> };
    for (let j = 0; j < 140; j++) T.add!(d, { turn: "t", id: "x" + j, kind: "tool", label: "act " + j, state: "done", at: j });
    T.add!(d, { turn: "t", id: "out", kind: "output", label: "Sent to chat", state: "done", at: 999 });
    const e = d.t[0]!.e;
    eq(e.length, 140); eq(e[e.length - 1]!.id, "out"); truthy(!e.some((x) => x.id === "x0"), "the oldest tool gave way");
  });
  ok("trimming old commands keeps the box on the command being looked at", () => {
    const d = T.parse!("") as { i: number; t: Array<{ id: string }> };
    for (let k = 0; k < 12; k++) T.add!(d, { turn: "t" + k, id: "s0", kind: "chat", label: "Chat", detail: "Typed · “" + "x".repeat(200) + "”", state: "done", at: 0 });
    for (let k = 0; k < 12; k++) for (let j = 1; j < 30; j++) T.add!(d, { turn: "t" + k, id: "s" + j, kind: "step", label: "step " + j, detail: "y".repeat(280), state: "done", at: j });
    d.i = 9;
    const looking = d.t[9]!.id;
    T.text!(d);
    truthy(d.t.length < 12, "old commands were trimmed");
    truthy(d.i >= 0 && d.t[d.i]!.id === looking, `looking at ${looking}, shown ${d.i >= 0 && d.t[d.i] ? d.t[d.i]!.id : "newest"}`);
  });
  ok("models in words: maker from the id or the name", () => {
    eq(T.makerOf!("x-ai/grok-4.7"), "xAI"); eq(T.makerOf!("grok-4.7"), "xAI"); eq(T.makerOf!("z-ai/glm-5.3-flash"), "Z.ai");
    eq(T.makerOf!("qwen3.8-27b"), "Alibaba (Qwen)"); eq(T.shortModel!("google/gemini-3-pro-image"), "gemini-3-pro-image");
  });

  // ── whiteboards.ts ───────────────────────────────────────────────────────────
  console.log("Saved with the board (whiteboards.ts)");
  ok("the box's details and a colour survive; bad colours, stray keys and a box on another kind do not", () => {
    const trace = JSON.stringify({ v: 1, i: 0, t: [{ id: "t1", q: "hi", at: "2026-12-08", to: "cAsk1", evil: 1, e: [{ id: "s0", k: "c", l: "Chat", s: "d", t: 0, x: "drop me" }] }] });
    const r = cleanWhiteboard({ cards: [
      { id: "howitworks", kind: "trace", title: "How it works", x: 0, y: 0, trace, color: "#2f80ed" },
      { id: "n1", kind: "note", title: "Note", x: 0, y: 0, trace, color: "red; background:url(x)" },
    ], links: [] }) as { ok: true; state: { cards: Array<Record<string, unknown>> } };
    truthy(r.ok, "board refused");
    const box = r.state.cards[0]!, note = r.state.cards[1]!;
    eq(box.color, "#2f80ed");
    const kept = JSON.parse(String(box.trace));
    eq(kept.t[0].e[0], { id: "s0", k: "c", l: "Chat", s: "d", t: 0 });
    eq(kept.t[0].to, "cAsk1");
    truthy(!("evil" in kept.t[0]), "stray key kept");
    truthy(!("trace" in note) && !("color" in note), JSON.stringify(note));
  });

  // ── art.ts ───────────────────────────────────────────────────────────────────
  console.log("Pictures: models and shapes (art.ts)");
  const png = (w: number, h: number) => { const p = new PNG({ width: w, height: h }); p.data.fill(200); return PNG.sync.write(p); };
  ok("a picture's size from its bytes", () => eq(imageSize(png(30, 20)), { w: 30, h: 20 }));
  ok("a phone's upright photo counts as upright (EXIF turned a quarter)", () => {
    // SOI, APP1 Exif (little-endian, one entry: Orientation = n), then SOF0 4032 x 3024.
    const jpeg = (n: number) => Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x22]), Buffer.from("Exif\0\0II*\0", "latin1"),
      Buffer.from([8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, n, 0, 0, 0, 0, 0, 0, 0]),
      Buffer.from([0xff, 0xc0, 0x00, 0x11, 8, 0x0b, 0xd0, 0x0f, 0xc0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    ]);
    eq(imageSize(jpeg(6)), { w: 3024, h: 4032 }); eq(imageSize(jpeg(1)), { w: 4032, h: 3024 });
  });
  await (async () => {
    const out = await fitAspect(png(200, 200), "image/png", ratioOf("16:9"));
    ok("a square picture asked for 16:9 is trimmed from its centre to 16:9", () => {
      eq(out.trimmed, true); eq(imageSize(out.bytes), { w: 200, h: 113 });
    });
    const same = await fitAspect(png(160, 90), "image/png", ratioOf("16:9"));
    ok("a picture already the right shape is left alone", () => eq(same.trimmed, false));
  })();
  ok("shapes: nearest offered one within 3%, else none", () => { eq(nearestAspect(1536 / 1024), "3:2"); eq(nearestAspect(1.9), null); });
  ok("models offered: the one set up by default; a listed one only", () => {
    const one = imageModels();
    eq(one.length, 1);
    eq(pickImageModel("evil/model"), one[0]!.id);
    process.env.BZ_IMAGE_MODELS = JSON.stringify([{ model: "google/gemini-3-pro-image" }, { model: "black-forest-labs/flux-kontext", label: "Kontext" }, { model: "bad model id!" }]);
    const two = imageModels();
    delete process.env.BZ_IMAGE_MODELS;
    eq(two.map((m) => m.id), ["google/gemini-3-pro-image", "black-forest-labs/flux-kontext"]);
    eq(two[1]!.label, "Kontext"); truthy(/keep/i.test(two[1]!.note), two[1]!.note);
    eq(modelWords("google/gemini-3-pro-image"), "Gemini 3 Pro Image");
  });

  // ── localFolder.ts ───────────────────────────────────────────────────────────
  console.log("The BeeZilla folder (localFolder.ts)");
  ok("names every computer accepts", () => {
    eq(safeName('a/b:c*?"<>|d'), "a b c d"); eq(safeName("CON"), "CON_"); eq(safeName("  ...  "), "Untitled"); eq(safeName("ends with dot."), "ends with dot");
    truthy(safeName("x".repeat(200)).length <= 80);
  });
  ok("file endings from the kind or the name", () => {
    eq(extensionFor("image/png", "art"), ".png"); eq(extensionFor("", "report.PDF"), ".pdf"); eq(extensionFor("weird/type", "noext"), "");
  });
  ok("nothing is written or shown outside the folder", () => {
    truthy(inside("/a/BeeZilla", "/a/BeeZilla/x/y.md")); truthy(!inside("/a/BeeZilla", "/a/BeeZilla/../etc/passwd")); truthy(!inside("/a/BeeZilla", "/a/BeeZilla"));
  });
  ok("the folder is laid out like Memory, in its words; two of one name are told apart", () => {
    const plan = planFiles({
      folders: [{ path: "knowledge", label: "Knowledge" }, { path: "knowledge/programming", label: "Programming" }, { path: "assets", label: "Assets" }, { path: "assets/pictures", label: "Pictures" }] as never,
      items: [
        { id: "chat:sess_aaaaaa", kind: "conversation", path: "knowledge/programming", title: "Fix the site" },
        { id: "chat:sess_bbbbbb", kind: "conversation", path: "knowledge/programming", title: "Fix the site" },
        { id: "file:12", kind: "file", path: "assets/pictures", title: "bee.png", contentType: "image/png" },
        { id: "bot:x:avatar", kind: "avatar", path: "systems/bots/x", title: "avatar" },
        { id: "bot:x:agent.md", kind: "agent-md", path: "systems/bots/x", title: "agent.md" },
      ] as never,
    });
    eq(plan.get("bot:x:agent.md"), "Systems/Bots/X/agent.md");
    eq(plan.get("chat:sess_aaaaaa"), "Knowledge/Programming/Fix the site.md");
    truthy(/^Knowledge\/Programming\/Fix the site \([0-9a-f]{6}\)\.md$/.test(String(plan.get("chat:sess_bbbbbb"))), String(plan.get("chat:sess_bbbbbb")));
    eq(plan.get("file:12"), "Assets/Pictures/bee.png");
    truthy(!plan.has("bot:x:avatar"), "avatars are pictures of the site, not kept here");
  });
  ok("a chat reads as who said what, when", () => {
    const t = chatText("Weather", [{ role: "user", content: "what's the weather?", created_at: new Date("2026-12-08T10:00:00Z") }, { role: "assistant", content: "Sunny." }, { role: "system", content: "hidden" }]);
    truthy(/^# Weather/.test(t) && /\*\*You\*\* · 2026-12-08 10:00/.test(t) && /\*\*BeeZilla\*\*/.test(t) && !/hidden/.test(t), t);
  });
  ok("what the page may name", () => {
    eq(thingId("/api/buzzy/assets/42"), "file:42"); eq(thingId("https://beezilla.net/api/buzzy/assets/42"), "file:42"); eq(thingId("sess_abcdef12"), "chat:sess_abcdef12"); eq(thingId("root"), "root");
    eq(thingId("../../etc/passwd"), null); eq(thingId("file:../1"), null);
  });
  ok("the file window per computer: Finder picks it, Explorer selects it, Linux opens its folder", () => {
    eq(revealCommand("/Users/a/Documents/BeeZilla/x.png", "darwin"), { cmd: "open", args: ["-R", "/Users/a/Documents/BeeZilla/x.png"] });
    eq(revealCommand("C:\\Users\\a\\Documents\\BeeZilla\\x.png", "win32").args, ['/select,"C:\\Users\\a\\Documents\\BeeZilla\\x.png"']);
    eq(revealCommand("/home/a/BeeZilla/k/x.md", "linux"), { cmd: "xdg-open", args: ["/home/a/BeeZilla/k"] });
    eq(revealCommand("/home/a/BeeZilla", "linux", true), { cmd: "xdg-open", args: ["/home/a/BeeZilla"] });
    eq(revealCommand("/Users/a/Documents/BeeZilla", "darwin", true), { cmd: "open", args: ["/Users/a/Documents/BeeZilla"] });
  });
  ok("the folder: BZ_FILES_DIR, else Documents/BeeZilla", () => {
    eq(folderRoot({ BZ_FILES_DIR: "/tmp/bz-files" }), "/tmp/bz-files");
    truthy(/BeeZilla$/.test(folderRoot({}, "/nonexistent-home")), folderRoot({}, "/nonexistent-home"));
  });
  await (async () => {
    const r = await showInFolder((() => { throw new Error("no database on the website"); }) as never, "u1", "root", { BZ_RUNTIME: "cloud" });
    ok("on the website Show in folder is refused, and the database is not touched", () => eq([r.ok, (r as { code: string }).code], [false, "not_local"]));
  })();
  await (async () => {
    const dir = mkdtempSync(join(tmpdir(), "bz-folder-"));
    const env = { BZ_RUNTIME: "local", BZ_FILES_DIR: join(dir, "BeeZilla"), BZ_REVEAL_LOG: join(dir, "reveal.log") };
    const brain = {
      folders: [{ path: "knowledge", label: "Knowledge" }, { path: "knowledge/home", label: "Home" }, { path: "assets", label: "Assets" }, { path: "assets/pictures", label: "Pictures" }],
      items: [
        { id: "chat:sess_weather1", kind: "conversation", path: "knowledge/home", title: "The weather", sessionId: "sess_weather1" },
        { id: "file:7", kind: "file", path: "assets/pictures", title: "sky.png", contentType: "image/png" },
        { id: "fact::city", kind: "memory", path: "knowledge/home", title: "City", body: "Austin", sub: "Something you told BeeZilla" },
      ],
    } as never;
    const pic = png(4, 4);
    const sql = ((strings: TemplateStringsArray) => {
      const q = strings.join("?");
      if (/FROM buzzy_assets/.test(q)) return Promise.resolve([{ body: pic }]);
      if (/FROM buzzy_chat_messages/.test(q)) return Promise.resolve([{ role: "user", content: "what's the weather?", created_at: new Date("2026-12-08T09:00:00Z") }, { role: "assistant", content: "Sunny, 21°C." }]);
      return Promise.resolve([]);
    }) as never;
    const done = await mirror(sql, "u1", { env, brain });
    const chatFile = join(dir, "BeeZilla", "Knowledge", "Home", "The weather.md");
    const picFile = join(dir, "BeeZilla", "Assets", "Pictures", "sky.png");
    const factFile = join(dir, "BeeZilla", "Knowledge", "Home", "City.md");
    ok("mirror writes the chat as text, the picture as itself, the memory as words", () => {
      eq(done.written, 3);
      truthy(/Sunny, 21°C\./.test(readFileSync(chatFile, "utf8")));
      truthy(readFileSync(picFile).equals(pic));
      truthy(/Austin/.test(readFileSync(factFile, "utf8")));
    });
    const again = await mirror(sql, "u1", { env, brain });
    ok("a second pass writes nothing that is already the same", () => eq(again.written, 0));
    // The person changes a file in the folder: BeeZilla leaves their version alone.
    writeFileSync(chatFile, "my own notes about the weather\n");
    const third = await mirror(sql, "u1", { env, brain });
    ok("a file the person changed is kept, not overwritten", () => {
      eq(third.kept, 1); eq(readFileSync(chatFile, "utf8"), "my own notes about the weather\n");
    });
    // A link inside the folder pointing somewhere else is not followed.
    const away = mkdtempSync(join(tmpdir(), "bz-away-"));
    const env2 = { ...env, BZ_FILES_DIR: join(dir, "BeeZilla2") };
    mkdirSync(env2.BZ_FILES_DIR, { recursive: true });
    symlinkSync(away, join(env2.BZ_FILES_DIR, "Knowledge"));
    const linked = await mirror(sql, "u1", { env: env2, brain });
    ok("nothing is written through a link out of the folder", () => {
      eq(readdirSync(away).length, 0);
      truthy(!linked.paths.has("chat:sess_weather1"), "the chat's place is outside, so it has no file");
      truthy(existsSync(join(env2.BZ_FILES_DIR, "Assets", "Pictures", "sky.png")), "the rest is written");
    });
    rmSync(away, { recursive: true, force: true });
    ok("Show the BeeZilla folder opens the folder itself (logged in tests: no window ever opens)", async () => {
      // showInFolder builds the Memory tree itself; here the tree comes from the stand-in database.
      const r = await showInFolder(sql, "u1", "root", env);
      truthy(r.ok, JSON.stringify(r));
      const last = JSON.parse(readFileSync(env.BZ_REVEAL_LOG, "utf8").trim().split("\n").pop()!);
      truthy(/BeeZilla$/.test(last.path) && last.folder === true, JSON.stringify(last));
    });
    // A picture older than what the Memory tree reads: still shown, written under Assets by its kind.
    const oldPic = png(3, 3);
    const sqlOld = ((strings: TemplateStringsArray) => {
      const q = strings.join("?");
      if (/SELECT filename, content_type, body FROM buzzy_assets/.test(q)) return Promise.resolve([{ filename: "old sky.png", content_type: "image/png", body: oldPic }]);
      return Promise.resolve([]);
    }) as never;
    const shown = await showInFolder(sqlOld, "u1", "/api/buzzy/assets/99", env);
    ok("a picture older than the Memory tree reads is still written and shown", () => {
      truthy(shown.ok, JSON.stringify(shown));
      const path = (shown as { path: string }).path;
      truthy(/Assets\/Pictures\/old sky\.png$/.test(path) && readFileSync(path).equals(oldPic), path);
    });
    await Promise.all(pending.splice(0));
    rmSync(dir, { recursive: true, force: true });
  })();

  await Promise.all(pending);
  standIn.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });

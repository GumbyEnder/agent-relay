/**
 * A model that refuses a system message after the person's still answers the turn
 * (docs/beezilla/CODE-MONKEY.md "Not done yet", 2026-11-25: "A model that refuses a system
 * message there (local Qwen: "system message must be at the beginning"; some people's own
 * AI keys) fails the whole turn … Folding those notes into the person's message for such
 * models would fix all of them at once").
 *
 *   - The pure parts: which messages are late, how they fold, which errors mean "refused".
 *   - Against a stand-in provider that refuses late system messages the way Ollama's Qwen
 *     template does: the buffered and the streamed lane both answer, the second request
 *     carries the note inside the person's message, and that endpoint and model are sent
 *     the folded shape from then on.
 *   - A model that takes the late note is sent exactly what it was sent before; any other
 *     error is not retried; a person's own key gets the same help on their endpoint.
 *
 * Hermetic: a local HTTP stand-in, no keys, no network.
 *   npx tsx scripts/test-late-system.ts
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

let pass = 0;
let fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
};
const truthy = (v: unknown, msg = "expected truthy") => { if (!v) throw new Error(msg); };
const eq = (a: unknown, b: unknown, msg = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

// ── A stand-in provider ──────────────────────────────────────────────────────
// Models named strict-* refuse a system message after the first message, with Ollama's
// words (strict500-* with a 500, as some servers answer a template error); bad-key gives
// an unrelated 400; every other model answers.
type Msg = { role: string; content: unknown };
type Seen = { path: string; auth: string; model: string; stream: boolean; roles: string[]; messages: Msg[]; tools: unknown; toolChoice: unknown; modalities: unknown };
const seen: Seen[] = [];
const REPLY = "plain answer";
const late = (ms: Msg[]) => { let past = false; for (const m of ms) { if (m.role !== "system") past = true; else if (past) return true; } return false; };
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let parsed: { model?: string; stream?: boolean; messages?: Msg[]; tools?: unknown; tool_choice?: unknown; modalities?: unknown } = {};
    try { parsed = JSON.parse(body || "{}"); } catch { /* not JSON */ }
    const model = String(parsed.model || "");
    const messages = parsed.messages ?? [];
    seen.push({ path: String(req.url), auth: String(req.headers.authorization || ""), model, stream: !!parsed.stream, roles: messages.map((m) => m.role), messages, tools: parsed.tools ?? null, toolChoice: parsed.tool_choice ?? null, modalities: parsed.modalities ?? null });
    if (model === "bad-key") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid API key provided." } }));
      return;
    }
    if (model.startsWith("gateway-") && late(messages)) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ request: { echo: "y".repeat(800) }, error: { message: "System message must be at the beginning." } }));
      return;
    }
    if ((model.startsWith("strict-") || model.startsWith("strict500-")) && late(messages)) {
      res.writeHead(model.startsWith("strict500-") ? 500 : 400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "System message must be at the beginning.", type: "api_error" } }));
      return;
    }
    if (parsed.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const part of ["plain ", "answer"]) res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: { content: part } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model, choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }] }));
  });
});

(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  process.env.BZ_CHAT_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.BZ_CHAT_KEY = "deployment-key";
  process.env.BZ_CHAT_MODEL = "deployment-model";
  const llm = await import("../src/lib/buzzy/llm");

  const NOTE = "A picture was already made for this request and is attached to this reply.";
  const turn = (): Msg[] => [
    { role: "system", content: "You are BeeZilla." },
    { role: "user", content: "draw me a house" },
    { role: "system", content: NOTE },
  ];
  const since = (n: number) => seen.slice(n);

  console.log("\nA. The pure parts");
  await ok("a system message anywhere but first is late (the refusing templates check the first message only)", () => {
    eq(llm.hasLateSystem([{ role: "system" }, { role: "user" }]), false, "system, user");
    eq(llm.hasLateSystem([{ role: "system" }, { role: "system" }, { role: "user" }]), true, "a second system message before the person's");
    eq(llm.hasLateSystem([{ role: "system" }, { role: "user" }, { role: "system" }]), true, "system after the person");
    eq(llm.hasLateSystem([{ role: "user" }, { role: "system" }]), true, "no leading system");
    eq(llm.hasLateSystem([]), false, "empty");
  });
  await ok("folding puts the note on the end of the person's message, in order, and leaves the input alone", () => {
    const input = turn();
    const before = JSON.stringify(input);
    const out = llm.foldLateSystem(input);
    eq(out.map((m) => m.role), ["system", "user"], "roles");
    eq(out[1]!.content, "draw me a house\n\n" + NOTE, "the person's message");
    eq(out[0]!.content, "You are BeeZilla.", "the leading system message");
    eq(JSON.stringify(input), before, "input unchanged");
  });
  await ok("two late notes both fold, in order; an empty one is dropped", () => {
    const out = llm.foldLateSystem([...turn(), { role: "system", content: "Second note." }, { role: "system", content: "  " }]);
    eq(out.map((m) => m.role), ["system", "user"]);
    eq(out[1]!.content, "draw me a house\n\n" + NOTE + "\n\nSecond note.");
  });
  await ok("in a tool loop the note goes onto the person's message before it; the assistant and tool messages stay in place", () => {
    const out = llm.foldLateSystem([
      { role: "system", content: "S" },
      { role: "user", content: "U" },
      { role: "system", content: "N" },
      { role: "assistant", content: "", tool_calls: [{ id: "t1" }] } as Msg,
      { role: "tool", content: "result", tool_call_id: "t1" } as Msg,
    ]);
    eq(out.map((m) => m.role), ["system", "user", "assistant", "tool"]);
    eq(out[1]!.content, "U\n\nN");
    eq((out[2] as unknown as { tool_calls: unknown[] }).tool_calls.length, 1, "the tool call is kept");
  });
  await ok("a summarised history: its marker folds onto the earlier message, this turn's note onto this one", () => {
    // context.ts compactHistory puts a system marker in the middle of the history.
    const out = llm.foldLateSystem([
      { role: "system", content: "S" },
      { role: "user", content: "old ask" },
      { role: "system", content: "[Earlier conversation summarized]" },
      { role: "assistant", content: "old answer" },
      { role: "user", content: "new ask" },
      { role: "system", content: "N" },
    ]);
    eq(out.map((m) => m.role), ["system", "user", "assistant", "user"]);
    eq(out[1]!.content, "old ask\n\n[Earlier conversation summarized]");
    eq(out[3]!.content, "new ask\n\nN");
  });
  await ok("with no person's message before it, the note joins the first system message", () => {
    const out = llm.foldLateSystem([{ role: "system", content: "S" }, { role: "system", content: "N" }, { role: "user", content: "U" }]);
    eq(out.map((m) => m.role), ["system", "user"]);
    eq(out[0]!.content, "S\n\nN");
    const out2 = llm.foldLateSystem([{ role: "system", content: "S" }, { role: "assistant", content: "A" }, { role: "system", content: "N" }]);
    eq(out2.map((m) => m.role), ["system", "assistant"]);
    eq(out2[0]!.content, "S\n\nN");
  });
  await ok("with neither, it is sent as a person's message", () => {
    const out = llm.foldLateSystem([{ role: "assistant", content: "A" }, { role: "system", content: "N" }]);
    eq(out.map((m) => m.role), ["assistant", "user"]);
    eq(out[1]!.content, "N");
    eq(llm.hasLateSystem(out), false, "nothing late is left");
  });
  await ok("a message with pictures keeps them and gets the note as one more text part", () => {
    const out = llm.foldLateSystem([
      { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: "data:," } }] },
      { role: "system", content: "N" },
    ]);
    eq(out.length, 1);
    eq(out[0]!.content, [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: "data:," } }, { type: "text", text: "N" }]);
  });
  await ok("the refusals are recognised (Ollama/Qwen, Mistral) and other errors are not", () => {
    for (const t of [
      'LLM request failed (400): {"error":{"message":"System message must be at the beginning.","type":"api_error"}}',
      "LLM request failed (500): System message must be at the beginning.",
      "LLM request failed (400): Expected last role User or Tool (or Assistant with prefix True) for serving but got system",
      "LLM request failed (400): system messages are only allowed at the beginning of the conversation",
      "LLM request failed (400): Conversation roles must alternate user/assistant/user/assistant/...",
      "Voice request failed (400): System message must be at the beginning.",
      "LLM request failed (400): Expected last role User or Tool\n(or Assistant with prefix True) for serving but got system",
    ]) eq(llm.refusesLateSystem(t), true, t);
    for (const t of [
      'LLM request failed (401): {"error":{"message":"Invalid API key provided."}}',
      "LLM request failed (404): model not found",
      "LLM request failed (503): the system is overloaded, try again",
      "LLM request failed (429): rate limit reached",
      "LLM returned no content in first choice",
    ]) eq(llm.refusesLateSystem(t), false, t);
  });

  await ok("the refusal is found after the first 500 characters of the provider's answer too", () => {
    const e = llm.requestFailed("LLM", 400, '{"echo":"' + "x".repeat(700) + '","error":"System message must be at the beginning."}');
    eq(llm.refusesLateSystem(e.message), false, "the message alone is cut at 500");
    eq(llm.refusesLateSystem(llm.providerWords(e)), true, "the kept body has it");
  });

  console.log("\nB. A provider that refuses a late system message");
  llm.__resetLateSystemForTests?.();
  await ok("the buffered lane answers: refused once, then sent with the note inside the person's message", async () => {
    const n = seen.length;
    const full = await llm.chatCompletionFull(turn(), { model: "strict-qwen" });
    eq(full.content, REPLY, "reply");
    const calls = since(n);
    eq(calls.length, 2, "requests");
    eq(calls[0]!.roles, ["system", "user", "system"], "first request as before");
    eq(calls[1]!.roles, ["system", "user"], "second request has no late system message");
    eq(calls[1]!.messages[1]!.content, "draw me a house\n\n" + NOTE, "the note reached the model");
  });
  await ok("…and the same model is sent the folded shape at once from then on", async () => {
    const n = seen.length;
    eq((await llm.chatCompletionFull(turn(), { model: "strict-qwen" })).content, REPLY);
    const calls = since(n);
    eq(calls.length, 1, "requests");
    eq(calls[0]!.roles, ["system", "user"]);
  });
  await ok("the streamed lane answers too, and every word arrives exactly once", async () => {
    const n = seen.length;
    let words = "";
    const full = await llm.chatCompletionStream(turn(), { model: "strict-stream" }, (d) => { words += d; });
    eq(words, REPLY, "words on the page");
    eq(full.content, REPLY, "reply");
    const calls = since(n);
    eq(calls.length, 2, "requests");
    truthy(calls.every((c) => c.stream), "both streamed");
    eq(calls[1]!.roles, ["system", "user"]);
    eq(calls[1]!.messages[1]!.content, "draw me a house\n\n" + NOTE, "the note reached the streamed model");
  });
  await ok("a server that says it with a 500 is not asked a third time", async () => {
    const n = seen.length;
    eq((await llm.chatCompletionFull(turn(), { model: "strict500-qwen" })).content, REPLY);
    eq(since(n).length, 2, "requests");
  });
  await ok("…nor on the streamed lane", async () => {
    const n = seen.length;
    let words = "";
    await llm.chatCompletionStream(turn(), { model: "strict500-stream" }, (d) => { words += d; });
    eq(words, REPLY);
    eq(since(n).length, 2, "requests");
  });
  await ok("a tool turn keeps its tools and its tool choice on the folded resend", async () => {
    const n = seen.length;
    const tools = [{ type: "function", function: { name: "render_document", parameters: { type: "object", properties: {} } } }];
    eq((await llm.chatCompletionFull(turn(), { model: "strict-tools", tools, toolChoice: "auto" })).content, REPLY);
    const calls = since(n);
    eq(calls.length, 2, "requests");
    eq(calls[1]!.roles, ["system", "user"]);
    eq(calls[1]!.tools, tools, "tools");
    eq(calls[1]!.toolChoice, "auto", "tool choice");
  });
  await ok("the spoken lane (voice.ts) answers too, once, with the note inside the person's message", async () => {
    const voice = await import("../src/lib/buzzy/voice");
    const n = seen.length;
    let words = "";
    const said = await voice.voiceCompletion(turn() as Array<{ role: string; content: string }>, { model: "strict-voice" }, { onText: (d) => { words += d; } });
    eq(words, REPLY, "words on the page");
    eq(said.text, REPLY, "the reply");
    const calls = since(n);
    eq(calls.length, 2, "requests");
    truthy(calls.every((c) => Array.isArray(c.modalities)), "both asked for audio");
    eq(calls[1]!.roles, ["system", "user"]);
  });
  await ok("a gateway that puts the reason after an 800-character echo is understood too", async () => {
    const n = seen.length;
    eq((await llm.chatCompletionFull(turn(), { model: "gateway-qwen" })).content, REPLY);
    eq(since(n).length, 2, "requests");
  });
  await ok("a turn with no late note goes once, unchanged, even to a strict model", async () => {
    const n = seen.length;
    eq((await llm.chatCompletionFull(turn().slice(0, 2), { model: "strict-fresh" })).content, REPLY);
    const calls = since(n);
    eq(calls.length, 1);
    eq(calls[0]!.roles, ["system", "user"]);
  });

  console.log("\nC. Everyone else");
  await ok("a model that takes the late note is sent exactly what it was sent before", async () => {
    const n = seen.length;
    const msgs = turn();
    eq((await llm.chatCompletionFull(msgs, { model: "open-model" })).content, REPLY);
    let words = "";
    await llm.chatCompletionStream(msgs, { model: "open-model" }, (d) => { words += d; });
    eq(words, REPLY);
    const calls = since(n);
    eq(calls.length, 2, "one request per lane");
    eq(calls[0]!.messages, msgs, "buffered request");
    eq(calls[1]!.messages, msgs, "streamed request");
  });
  await ok("any other error is thrown as before, with no folded second try", async () => {
    const n = seen.length;
    let err = "";
    try { await llm.chatCompletionFull(turn(), { model: "bad-key" }); } catch (e) { err = (e as Error).message; }
    truthy(/Invalid API key/.test(err), `error: ${err}`);
    eq(since(n).length, 1, "requests");
  });
  await ok("a person's own key gets the same help on their own endpoint, with their key", async () => {
    const n = seen.length;
    const full = await llm.withLlmOverride(
      { baseUrl: `http://127.0.0.1:${port}/own/v1`, apiKey: "their-key", model: "strict-their-model" },
      () => llm.chatCompletionFull(turn()),
    );
    eq(full.content, REPLY);
    const calls = since(n);
    eq(calls.length, 2, "requests");
    truthy(calls.every((c) => c.path === "/own/v1/chat/completions" && c.auth === "Bearer their-key" && c.model === "strict-their-model"), JSON.stringify(calls.map((c) => [c.path, c.auth, c.model])));
    eq(calls[1]!.roles, ["system", "user"]);
  });
  await ok("the deployment's own endpoint with the same model name is not affected by their refusal", async () => {
    const n = seen.length;
    // The override's folding is keyed by THEIR endpoint: the deployment's own endpoint, same
    // model name, is first sent the turn as it is, and learns for itself.
    eq((await llm.chatCompletionFull(turn(), { model: "strict-their-model" })).content, REPLY);
    const calls = since(n);
    eq(calls.length, 2, "requests");
    truthy(calls.every((c) => c.path === "/v1/chat/completions" && c.auth === "Bearer deployment-key"), "the deployment's endpoint and key");
    eq(calls[0]!.roles, ["system", "user", "system"], "first sent as it is");
    eq(calls[1]!.roles, ["system", "user"], "then folded");
  });

  server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();

// A stand-in chat model for the built-server probes. No key, no network, no cost.
//
// Why this exists: scripts/probe-new-conversation.mjs drives real chat turns — the
// seed card, the late answer, a second tab, a conversation reopened from History —
// so without a chat model the server answers nothing. That meant the probe could
// only be run by hand, signed in, against a live account, which is exactly how the
// behaviour it pins reached live QA in the first place. CI gets this instead.
//
// Point BeeZilla at it with:
//   BZ_CHAT_BASE_URL=http://127.0.0.1:<port>/v1
//   BZ_CHAT_KEY=stand-in BZ_CHAT_MODEL=stand-in BZ_EXTRACT_MODEL=stand-in
//
// It echoes the ask back ("Stand-in reply: <the ask>"), which is what the probe
// looks for when it checks that a reply shows in a tab that did not ask for it, or
// that a reply arrives after the conversation was reopened.
//
// The delay matters: 3.5 s is slow enough that "New conversation" is pressed while
// the answer is still on its way (probe step 5) and fast enough that the probe's
// 11 s wait sees it land.
//
// usage: node scripts/stand-in-model.mjs [--port 8246] [--delay 3500]
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import pngjs from "pngjs";

const num = (flag, env, fallback) => {
  const i = process.argv.indexOf(flag);
  if (i > 0 && process.argv[i + 1]) return Number(process.argv[i + 1]);
  return Number(process.env[env] || fallback);
};
const PORT = num("--port", "STAND_IN_PORT", 8246);
const DELAY = num("--delay", "STAND_IN_DELAY_MS", 3500);

const asText = (part) => (typeof part === "string" ? part : String(part?.text || ""));
const contentOf = (m) => (typeof m?.content === "string" ? m.content
  : Array.isArray(m?.content) ? m.content.map(asText).join(" ") : "");

// Bots asking each other (probe-agent-talk.mjs): a turn that is offered ask_bzilla or
// ask_agent calls it — that is what one bot asking another looks like from the server's
// side — and the completion that follows the tool's result is the one the person sees, so it
// says "Fake model reply" (the words the probe waits for). Everything else keeps echoing the
// ask, which the new-conversation and colonies probes assert on. make_agent is here for
// probe-brain.mjs: BeeZilla is offered it only on a turn whose words ask for an agent, so the
// same words get the call back — the probe's last check is that the new agent reaches the strip.
const AFTER_TOOL = /^(ask_bzilla answered|ask_agent answered|make_agent made |tool_refused \()/;

function replyTo(messages, tools) {
  const list = messages || [];
  const lastUser = [...list].reverse().find((m) => m?.role === "user");
  const ask = contentOf(lastUser).trim().slice(0, 300);
  const names = (tools || []).map((t) => String(t?.function?.name || ""));
  const afterTool = list.some((m) => m?.role === "user" && AFTER_TOOL.test(contentOf(m).trim()));
  if (afterTool) return { content: `Fake model reply: ${ask || "done"}` };
  // The nested completion inside a delegation is one party asking the other: answer it in words.
  if (/ asks you: /.test(ask)) return { content: `Fake model reply: ${ask.slice(0, 160)}` };
  if (names.includes("ask_bzilla") && /\bask\s+beezilla\b/i.test(ask)) {
    const question = ask.replace(/^.*?\bask\s+beezilla\b[\s,:—-]*/i, "").trim() || ask;
    return { toolCalls: [{ name: "ask_bzilla", args: { question } }] };
  }
  if (names.includes("ask_agent")) {
    const named = ask.match(/^.*?\bask\s+(.+?)\s+(?:what|which|if|about|how|to)\b/i);
    if (named) return { toolCalls: [{ name: "ask_agent", args: { agent: named[1].trim(), question: ask } }] };
  }
  // A Zilla agent's own conversation that is not a delegation (its system prompt says
  // "You are <name>, one of the person's Zilla agents"): answer in words, with the greeting
  // the .ts suites' fake model uses — the line probe-brain.mjs waits for after talking to
  // Code Monkey. Delegations above keep their tool calls; this only catches the ordinary turn.
  const system = list.filter((m) => m?.role === "system").map(contentOf).join("\n");
  if (/one of the person's Zilla agents/.test(system)) return { content: "Happy to help with that." };
  // BeeZilla makes an agent (probe-brain.mjs asks "Can you make me an agent for my taxes?").
  // The server only offers make_agent when the words ask for one, so the words are the cue.
  if (names.includes("make_agent") && /\b(?:make|create|add)\b[^?]*\bagent\b/i.test(ask)) {
    const job = (ask.match(/\bfor\s+(.+?)\s*\?*\s*$/i) || [])[1] || "my taxes";
    return { toolCalls: [{ name: "make_agent", args: { name: "Tax Owl", job, subjects: ["money"] } }] };
  }
  return { content: ask ? `Stand-in reply: ${ask}` : "Stand-in reply." };
}

// What the server actually sent. probe-agent-colonies.mjs reads GET /last to
// assert BeeZilla's system prompt names the colony it is working inside; a probe
// that cannot see the prompt only looks like it checks that. Bounded so a long
// probe cannot grow this without limit.
const seen = [];
function remember(messages) {
  const list = messages || [];
  const system = list.filter((m) => m?.role === "system").map(contentOf).join("\n");
  const user = contentOf([...list].reverse().find((m) => m?.role === "user")).trim();
  seen.push({ at: Date.now(), system, user: user.slice(0, 300) });
  if (seen.length > 50) seen.splice(0, seen.length - 50);
}

// The picture maker (art.ts asks with modalities ["image", …]): a square picture, its colour from the
// words, always 200 x 200 whatever shape was asked — so a probe sees BeeZilla trim it to the shape
// (probe-see-how-it-works.mjs). What was asked is kept for GET /images.
const images = [];
function pictureFor(body) {
  const text = (body.messages || []).map(contentOf).join(" ");
  const refs = (body.messages || []).flatMap((m) => (Array.isArray(m?.content) ? m.content : [])).filter((p) => p && p.type === "image_url").length;
  images.push({ at: Date.now(), model: body.model || "", aspect: body.image_config?.aspect_ratio || "", refs, words: text.slice(0, 300) });
  if (images.length > 50) images.splice(0, images.length - 50);
  const h = createHash("sha1").update(text).digest();
  const png = new pngjs.PNG({ width: 200, height: 200 });
  for (let i = 0; i < 200 * 200; i++) {
    const x = i % 200, y = Math.floor(i / 200);
    const edge = x < 6 || y < 6 || x > 193 || y > 193;
    png.data[i * 4] = edge ? 255 : h[0];
    png.data[i * 4 + 1] = edge ? 193 : h[1];
    png.data[i * 4 + 2] = edge ? 7 : h[2];
    png.data[i * 4 + 3] = 255;
  }
  return "data:image/png;base64," + pngjs.PNG.sync.write(png).toString("base64");
}

const server = createServer((req, res) => {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "stand-in", object: "model" }] }));
    return;
  }
  if (req.method === "GET" && /\/images$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(images));
    return;
  }
  if (req.method === "GET" && /\/last$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(seen));
    return;
  }
  if (req.method !== "POST" || !(req.url || "").includes("chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    let body = {};
    try { body = JSON.parse(raw); } catch { body = {}; }
    if (Array.isArray(body.modalities) && body.modalities.includes("image")) {
      const url = pictureFor(body);
      console.log(`[stand-in] picture ${body.model || "?"} ${body.image_config?.aspect_ratio || "(no shape)"}`);
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "stand-in", object: "chat.completion", model: body.model || "stand-in",
          choices: [{ index: 0, message: { role: "assistant", content: "Here it is.", images: [{ type: "image_url", image_url: { url } }] }, finish_reason: "stop" }],
        }));
      }, DELAY);
      return;
    }
    if (body.messages) remember(body.messages);
    const reply = replyTo(body.messages, body.tools);
    const text = reply.content || "";
    console.log(`[stand-in] ${body.stream ? "stream" : "buffered"} ${body.model || "?"} -> ${reply.toolCalls ? "tool:" + reply.toolCalls[0].name : text.slice(0, 70)}`);
    if (body.stream && !reply.toolCalls) return stream(res, text);
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "stand-in", object: "chat.completion", model: "stand-in",
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: text,
            ...(reply.toolCalls ? {
              tool_calls: reply.toolCalls.map((t, i) => ({
                id: `call_${Date.now()}_${i}`, type: "function",
                function: { name: t.name, arguments: JSON.stringify(t.args) },
              })),
            } : {}),
          },
          finish_reason: reply.toolCalls ? "tool_calls" : "stop",
        }],
        usage: { prompt_tokens: 10, completion_tokens: text.length, total_tokens: 10 + text.length },
      }));
    }, DELAY);
  });
});
function stream(res, text) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  const send = (delta, finish = null) => res.write("data: " + JSON.stringify({
    id: "stand-in", object: "chat.completion.chunk", model: "stand-in",
    choices: [{ index: 0, delta, finish_reason: finish }],
  }) + "\n\n");
  setTimeout(async () => {
    send({ role: "assistant", content: "" });
    for (let i = 0; i < text.length; i += 16) {
      send({ content: text.slice(i, i + 16) });
      await new Promise((r) => setTimeout(r, 25));
    }
    send({}, "stop");
    res.write(String.fromCharCode(100,97,116,97,58,32) + "[" + "DONE]" + String.fromCharCode(10,10));
    res.end();
  }, DELAY);
}
server.listen(PORT, "127.0.0.1", () => {
  console.log("[stand-in] listening on http://127.0.0.1:" + PORT + "/v1 (" + DELAY + " ms delay)");
});

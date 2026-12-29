// #20304: when the model provider refuses or reaches its limit, every
// surface says whose side it is on, keeps the person's text, and never
// shows raw provider JSON. Mocked tests: no network, no real key.
//
// Covers the three lanes that failed during the Dec 29 outage (HTTP 402
// key_spend_limit_reached):
//   1. dictation  — transcribeAudio (asr.ts) classification
//   2. voice/chat — server.ts catch maps spend-limit to provider_outage
//   3. chat       — chat.nitro.ts transcribe route + llm.ts helpers
//
// Run: npx tsx scripts/test-provider-error-classify.ts
process.env.BZ_CHAT_KEY ||= "test-key-not-real";
process.env.BZ_API_BASE ||= "https://api.test.invalid/v1";

let failures = 0;
function assert(cond: boolean, label: string, extra = ""): void {
  if (cond) console.log(`  PASS  ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}${extra ? " — " + extra : ""}`);
  }
}

interface StubResponse {
  status: number;
  body: string;
  contentType?: string;
}

function stubFetchOnce(resp: StubResponse): { calls: number } {
  const state = { calls: 0 };
  (globalThis as unknown as { fetch: unknown }).fetch = async () => {
    state.calls++;
    return {
      ok: resp.status >= 200 && resp.status < 300,
      status: resp.status,
      text: async () => resp.body,
      headers: { get: (h: string) => (h.toLowerCase() === "content-type" ? resp.contentType ?? "application/json" : null) },
    };
  };
  return state;
}

async function main(): Promise<void> {
  const { transcribeAudio } = await import("../src/lib/buzzy/asr.ts");
  const { isProviderSpendLimit, personFacingLlmError } = await import("../src/lib/buzzy/llm.ts");
  const wav = Buffer.from("RIFF....WAVEfmt ....data....", "binary");

  console.log("\n#1 transcribeAudio — provider 402 spend limit (the Dec 29 outage)");
  {
    const rawBody = JSON.stringify({
      error: { message: "This API key reached its spend limit", type: "spend_limit", code: "key_spend_limit_reached" },
    });
    stubFetchOnce({ status: 402, body: rawBody });
    let err: Error | null = null;
    try {
      await transcribeAudio(wav);
    } catch (e) {
      err = e as Error;
    }
    assert(err !== null, "throws instead of returning junk");
    const flagged = err as unknown as { providerOutage?: boolean } | null;
    assert(flagged?.providerOutage === true, "carries providerOutage=true so the route can map it");
    assert(
      err?.message === "Transcription is temporarily unavailable — the AI key has reached its spend limit.",
      "person-facing sentence, says it is on BeeZilla's side",
      err?.message,
    );
    assert(!err?.message.includes("key_spend_limit_reached"), "no raw provider code in the message");
    assert(!err?.message.includes("{"), "no raw provider JSON in the message");
  }

  console.log("\n#2 transcribeAudio — other provider errors stay generic and leak nothing");
  {
    stubFetchOnce({ status: 429, body: JSON.stringify({ error: { code: "rate_limit_exceeded" } }) });
    let err: Error | null = null;
    try {
      await transcribeAudio(wav);
    } catch (e) {
      err = e as Error;
    }
    assert(err !== null, "throws");
    const flagged = err as unknown as { providerOutage?: boolean } | null;
    assert(!flagged?.providerOutage, "NOT flagged as provider outage");
    assert(err?.message === "Transcription failed (429).", "generic status sentence", err?.message);
    assert(!err?.message.includes("rate_limit_exceeded"), "no raw provider code in the message");
  }
  {
    stubFetchOnce({ status: 500, body: "<html>gateway exploded</html>", contentType: "text/html" });
    let err: Error | null = null;
    try {
      await transcribeAudio(wav);
    } catch (e) {
      err = e as Error;
    }
    assert(err !== null, "throws");
    const flagged = err as unknown as { providerOutage?: boolean } | null;
    assert(!flagged?.providerOutage, "NOT flagged as provider outage");
    assert(err?.message === "Transcription failed (500).", "generic status sentence", err?.message);
    assert(!err?.message.includes("gateway exploded"), "no raw provider body in the message");
  }
  {
    // 402 with no parsable body is still a provider-side refusal.
    stubFetchOnce({ status: 402, body: "" });
    let err: Error | null = null;
    try {
      await transcribeAudio(wav);
    } catch (e) {
      err = e as Error;
    }
    const flagged = err as unknown as { providerOutage?: boolean } | null;
    assert(flagged?.providerOutage === true, "bare 402 (empty body) is still provider outage");
  }

  console.log("\n#3 llm.ts — spend-limit classification (voice + chat lanes)");
  {
    assert(isProviderSpendLimit(new Error('{"status":402,"code":"key_spend_limit_reached"}')), "402 key_spend_limit_reached → true");
    assert(isProviderSpendLimit(new Error("key reached its spend limit")), "spend limit phrasing → true");
    assert(!isProviderSpendLimit(new Error("429 rate limited")), "rate limit → false");
    assert(!isProviderSpendLimit(new Error("timeout after 30s")), "timeout → false");
    assert(!isProviderSpendLimit(null), "null → false");
  }

  console.log("\n#4 llm.ts — person-facing text never leaks provider internals");
  {
    const spendErr = new Error('{"error":{"code":"key_spend_limit_reached","message":"spend limit"}}');
    const line = personFacingLlmError(spendErr);
    assert(typeof line === "string" && line.length > 0, "returns a sentence");
    assert(!line.includes("key_spend_limit_reached"), "no raw provider code");
    assert(!line.includes("{"), "no raw provider JSON");
    const refused = Object.assign(new Error("bad request"), { status: 400 });
    const line2 = personFacingLlmError(refused);
    assert(!line2.includes("bad request"), "refusal details stay in the log");
  }

  console.log("\n#5 route wiring — transcribe maps providerOutage to 503 + code");
  {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf-8");
    assert(src.includes("const outage = !!(e as Error & { providerOutage?: boolean })?.providerOutage;"), "route reads the flag");
    assert(src.includes("setResponseStatus(event, outage ? 503 : 502);"), "provider outage → 503, not a 4xx client fault");
    assert(src.includes('code: outage ? "provider_outage" : "transcribe_failed",'), "reply carries code provider_outage so talk.html keeps the text");
    const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf-8");
    assert(server.includes('code: "provider_outage"'), "voice/chat lane maps spend limit to provider_outage");
    assert(server.includes("out of budget right now"), "voice/chat lane says whose side it is on");
    assert(server.includes("Your message wasn't lost"), "voice/chat lane tells the person the text is kept");
  }

  console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILURES"}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
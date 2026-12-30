// #20304/#20315: when the model provider refuses, limits or goes down, every
// surface says whose side it is on, keeps the person's text, and never shows
// raw provider JSON. Mocked tests: no network, no real key.
//
// Covers the three lanes that failed during the Dec 29 outage (HTTP 402
// key_spend_limit_reached) and the #20315 follow-up (429/5xx/refusals):
//   1. dictation  — transcribeAudio (asr.ts) classification
//   2. voice/chat — classifyProviderFailure (llm.ts) is the one policy the
//                   server.ts catch reads for every transport/4xx failure
//   3. chat       — transcribeErrorPayload (asr.ts) maps the transcribe
//                   route's failure to status + code without leaking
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
  const { transcribeAudio, transcribeErrorPayload } = await import("../src/lib/buzzy/asr.ts");
  const { isProviderSpendLimit, personFacingLlmError, classifyProviderFailure, LlmTransportError } = await import(
    "../src/lib/buzzy/llm.ts"
  );
  const wav = Buffer.from("RIFF....WAVEfmt ....data....", "binary");

  console.log("\n#1 transcribeAudio — provider 402 spend limit (the Dec 29 outage)");
  {
    const rawBody = JSON.stringify({
      error: { message: "This API key reached its spend limit", type: "spend_limit", code: "key_spend_limit_reached" },
    });
    stubFetchOnce({ status: 402, body: rawBody });
    let err: Error | null = null;
    try {
      await transcribeAudio(wav, "wav");
    } catch (e) {
      err = e as Error;
    }
    assert(err !== null, "throws instead of returning junk");
    const flagged = err as unknown as { providerOutage?: boolean; providerBusy?: boolean } | null;
    assert(flagged?.providerOutage === true, "carries providerOutage=true so the route can map it");
    assert(flagged?.providerBusy !== true, "a spend limit is an outage, not busy");
    assert(
      err?.message ===
        "Transcription is temporarily unavailable — the AI key has reached its spend limit. This is on BeeZilla's side, not yours; please try again later.",
      "person-facing sentence, says it is on BeeZilla's side",
      err?.message,
    );
    assert(!err?.message.includes("key_spend_limit_reached"), "no raw provider code in the message");
    assert(!err?.message.includes("{"), "no raw provider JSON in the message");
  }

  console.log("\n#2 transcribeAudio — busy (429) is told apart from outage (5xx), neither leaks");
  {
    stubFetchOnce({ status: 429, body: JSON.stringify({ error: { code: "rate_limit_exceeded" } }) });
    let err: Error | null = null;
    try {
      await transcribeAudio(wav, "wav");
    } catch (e) {
      err = e as Error;
    }
    assert(err !== null, "throws");
    const flagged = err as unknown as { providerOutage?: boolean; providerBusy?: boolean } | null;
    assert(flagged?.providerBusy === true, "429 carries providerBusy=true");
    assert(!flagged?.providerOutage, "429 is NOT an outage — it says 'in a moment', not 'not until we fix our side'");
    assert(
      err?.message ===
        "The transcription provider is busy right now — it is rate-limiting requests. This is not your side; try again in a moment.",
      "busy sentence, not the person's fault",
      err?.message,
    );
    assert(!err?.message.includes("rate_limit_exceeded"), "no raw provider code in the message");
  }
  {
    stubFetchOnce({ status: 500, body: "<html>gateway exploded</html>", contentType: "text/html" });
    let err: Error | null = null;
    try {
      await transcribeAudio(wav, "wav");
    } catch (e) {
      err = e as Error;
    }
    assert(err !== null, "throws");
    const flagged = err as unknown as { providerOutage?: boolean; providerBusy?: boolean } | null;
    assert(flagged?.providerOutage === true, "5xx carries providerOutage=true");
    assert(!flagged?.providerBusy, "5xx is an outage, not busy");
    assert(
      err?.message === "The transcription provider is having trouble right now — that's not your side. Try again in a moment.",
      "outage sentence, not the person's fault",
      err?.message,
    );
    assert(!err?.message.includes("gateway exploded"), "no raw provider body in the message");
  }
  {
    stubFetchOnce({ status: 402, body: "" });
    let err: Error | null = null;
    try {
      await transcribeAudio(wav, "wav");
    } catch (e) {
      err = e as Error;
    }
    const flagged = err as unknown as { providerOutage?: boolean } | null;
    assert(flagged?.providerOutage === true, "bare 402 (empty body) is still provider outage");
  }
  {
    // A 4xx that is not 402/429 stays a generic status sentence — the request
    // was the problem, and the status code is the whole useful detail.
    stubFetchOnce({ status: 400, body: "bad request" });
    let err: Error | null = null;
    try {
      await transcribeAudio(wav, "wav");
    } catch (e) {
      err = e as Error;
    }
    const flagged = err as unknown as { providerOutage?: boolean; providerBusy?: boolean } | null;
    assert(!flagged?.providerOutage && !flagged?.providerBusy, "400 is neither outage nor busy");
    assert(err?.message === "Transcription failed (400).", "generic status sentence", err?.message);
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

  console.log("\n#5 classifyProviderFailure — the one policy for chat, voice and the page");
  {
    const spend = classifyProviderFailure(new Error("key reached its spend limit"));
    assert(spend?.code === "provider_outage", "spend limit → provider_outage");
    assert(!!spend?.reply.includes("on BeeZilla's side"), "outage reply says whose side it is on");
    assert(!!spend?.reply.includes("Your message wasn't lost"), "outage reply promises the text is kept");

    const busy = classifyProviderFailure(Object.assign(new Error("slow down"), { status: 429 }));
    assert(busy?.code === "provider_busy", "429 → provider_busy (busy is not outage)");
    assert(!!busy?.reply.includes("too many requests"), "busy reply says the provider is getting too many requests");

    const down = classifyProviderFailure(Object.assign(new Error("boom"), { status: 503 }));
    assert(down?.code === "provider_outage", "5xx → provider_outage");
    assert(!!down?.reply.includes("server error"), "5xx reply names a server error");

    const timeout = classifyProviderFailure(Object.assign(new Error("too slow"), { name: "TimeoutError" }));
    assert(timeout?.code === "provider_outage", "timeout → provider_outage");

    const net = classifyProviderFailure(Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } }));
    assert(net?.code === "provider_outage", "dropped connection → provider_outage");

    const refused = classifyProviderFailure(Object.assign(new Error("bad model"), { status: 400 }));
    assert(refused?.code === "provider_refused", "4xx → provider_refused");
    assert(!!refused?.reply.includes("Settings"), "refusal reply points at the model in Settings");

    assert(classifyProviderFailure(new Error("something else")) === null, "unclassified error → null (generic path)");
    assert(classifyProviderFailure(null) === null, "null → null");

    // A suppressed retry keeps its code: the page still keeps the text, but the
    // server's call site swaps in the "check what you have" reply because this
    // turn's tools may already have run.
    const suppressed = new LlmTransportError("rate_limit", "slow down", { retrySuppressed: true });
    assert(classifyProviderFailure(suppressed)?.code === "provider_busy", "retrySuppressed 429 is still provider_busy");

    for (const fault of [spend, busy, down, timeout, net, refused]) {
      assert(!fault!.reply.includes("{") && !fault!.error.includes("{"), "no provider JSON in any sentence");
      assert(
        !/key_spend_limit_reached|api\.test\.invalid|429|503/.test(fault!.reply + fault!.error),
        "no raw provider internals in any sentence",
      );
    }
  }

  console.log("\n#6 transcribeErrorPayload — the route never answers with a raw exception message");
  {
    const outage = Object.assign(
      new Error("Transcription is temporarily unavailable — the AI key has reached its spend limit. This is on BeeZilla's side, not yours; please try again later."),
      { providerOutage: true },
    );
    const p1 = transcribeErrorPayload(outage);
    assert(p1.httpStatus === 503 && p1.code === "provider_outage", "outage → 503 + provider_outage");
    assert(p1.error === outage.message, "the classified sentence goes out as-is");

    const busy = Object.assign(new Error("busy sentence"), { providerBusy: true });
    const p2 = transcribeErrorPayload(busy);
    assert(p2.httpStatus === 503 && p2.code === "provider_busy", "busy → 503 + provider_busy");
    assert(p2.error === "busy sentence", "the busy sentence goes out as-is");

    const empty = Object.assign(new Error("no audio"), { userSafe: true });
    const p3 = transcribeErrorPayload(empty);
    assert(p3.httpStatus === 502 && p3.code === "transcribe_failed", "invalid audio → 502 + transcribe_failed");
    assert(p3.error === "no audio", "the useful invalid-audio message is kept");

    const raw = new Error('{"status":402,"code":"key_spend_limit_reached","host":"gw.internal"}');
    const p4 = transcribeErrorPayload(raw);
    assert(p4.httpStatus === 502 && p4.code === "transcribe_failed", "unclassified → transcribe_failed");
    assert(!p4.error.includes("key_spend_limit_reached"), "raw provider code never goes out");
    assert(!p4.error.includes("gw.internal"), "raw gateway host never goes out");
    assert(!p4.error.includes("{"), "raw provider JSON never goes out");

    const junk = transcribeErrorPayload("a string, not an Error");
    assert(junk.httpStatus === 502 && !junk.error.includes("string"), "non-Error junk gets the fixed sentence");
  }

  console.log("\n#7 wiring — the routes and the page read the policy, not their own copy");
  {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf-8");
    assert(route.includes("const payload = transcribeErrorPayload(e);"), "transcribe route maps failures through transcribeErrorPayload");
    assert(route.includes("setResponseStatus(event, payload.httpStatus);"), "route answers with the classified status");
    assert(!route.includes('e.message\n            : "transcription failed"'), "route no longer returns the raw exception message");

    const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf-8");
    assert(server.includes("classifyProviderFailure(err)"), "chat/voice catch reads the shared policy");
    assert(server.includes('code: "provider_refused"'), "refusal branch carries provider_refused so the page keeps the text");
    assert(server.includes("out of budget right now"), "voice/chat lane says whose side it is on");
    assert(server.includes("Your message wasn't lost"), "voice/chat lane tells the person the text is kept");
    assert(!server.includes('error: err instanceof Error ? err.message : "LLM request failed"'), "the final fallback never returns the raw err.message");

    const talk = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf-8");
    assert(talk.includes('data.code === "provider_busy"'), "page knows the busy code");
    assert(talk.includes('data.code === "provider_refused"'), "page knows the refusal code");
    assert(talk.includes("!input.value"), "restoration never overwrites newly typed text");
  }

  console.log(`\n${failures === 0 ? "ALL PASS" : failures + " FAILURES"}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
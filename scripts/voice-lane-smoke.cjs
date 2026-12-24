// Verifies the voice lane end to end: the model BeeZilla would speak with, streaming SSE parse,
// first text, first audio, PCM byte count. A real, paid call. Run from the repo root with the
// provider's settings in the environment (BZ_CHAT_KEY, BZ_CHAT_BASE_URL, BZ_VOICE_MODEL):
//   npx tsx scripts/voice-lane-smoke.cjs
(async () => {
  const { voiceCompletion } = await import("../src/lib/buzzy/voice.ts");
  const t0 = Date.now();
  let text = "";
  let audioChunks = 0;
  let firstTextAt = null;
  let firstAudioAt = null;
  const res = await voiceCompletion(
    [
      { role: "system", content: "You are BeeZilla, a no-nonsense project manager. One or two short sentences, ask one question." },
      { role: "user", content: "I run a fence company and lose quotes to slow decisions." },
    ],
    { maxTokens: 250 },
    {
      onText: (t) => { if (firstTextAt === null) firstTextAt = Date.now() - t0; text += t; },
      onAudio: () => { if (firstAudioAt === null) firstAudioAt = Date.now() - t0; audioChunks++; },
    },
  );
  console.log(JSON.stringify({
    ok: res.audioBytes > 0,
    model: res.model,
    wallMs: Date.now() - t0,
    firstTextMs: firstTextAt,
    firstAudioMs: firstAudioAt,
    audioChunks,
    resultTtft: res.ttftMs,
    resultTtfa: res.ttfaMs,
    totalMs: res.totalMs,
    text: res.text.slice(0, 120),
    transcript: res.transcript.slice(0, 120),
    audioBytes: res.audioBytes,
  }, null, 2));
})().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });

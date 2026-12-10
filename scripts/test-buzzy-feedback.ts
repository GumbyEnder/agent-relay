/**
 * CR-6 feedback — the rules that must not drift.
 *
 * Run: npx tsx scripts/test-buzzy-feedback.ts
 *
 * Covers: the diagnostic whitelist (unknown keys dropped, path-only URLs,
 * account id never taken from the client, list caps), the redaction list, the
 * WAV duration floor the 60 s cap depends on, the silence floor that keeps a
 * silent clip away from the speech model, and the ref shape.
 */
import { readFileSync } from "node:fs";
import {
  FEEDBACK_CONSOLE_MAX,
  LIMITS,
  anonIpHash,
  clientIp,
  ipHash,
  makeRef,
  pathOnly,
  redactText,
  sanitizeDiag,
  wavDurationSeconds,
  wavLoudestLevel,
  SILENCE_LEVEL,
} from "../src/lib/buzzy/feedback";

let failed = 0;
function ok(label: string, cond: boolean, detail?: unknown) {
  if (cond) {
    console.log(`ok   ${label}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${label}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}

// ── redaction ────────────────────────────────────────────────────────────
{
  const r = redactText("Authorization: Bearer abcdefghijklmnop and key sk-live-1234567890");
  ok("bearer redacted", !/abcdefghijklmnop/.test(r.text), r.text);
  ok("api key redacted", !/sk-live-1234567890/.test(r.text), r.text);
  ok("counts every hit", r.count >= 2, r.count);
  ok("kinds named", r.kinds.includes("bearer_token") && r.kinds.includes("api_key"), r.kinds);

  const q = redactText("GET /api/x?token=supersecret&ok=1");
  ok("query token value gone", !/supersecret/.test(q.text), q.text);
  ok("query param name kept", /token=\[redacted\]/.test(q.text), q.text);

  const aws = redactText("AKIAIOSFODNN7EXAMPLE");
  ok("aws key redacted", aws.text === "[redacted]", aws.text);
}

// ── path only ────────────────────────────────────────────────────────────
{
  ok("path strips query", pathOnly("https://beezilla.net/buzzy/talk?token=abc#x") === "/buzzy/talk");
  ok("relative path keeps slash", pathOnly("/buzzy/library?job=1") === "/buzzy/library");
  ok("bare host becomes path", pathOnly("beezilla.net/buzzy") === "/beezilla.net/buzzy", pathOnly("beezilla.net/buzzy"));
}

// ── diagnostic whitelist ─────────────────────────────────────────────────
{
  const raw = {
    captured_at: "2026-11-18T23:41:07.512Z",
    page: { url: "https://beezilla.net/buzzy/talk?token=leak#frag", route: "talk", extra: "drop me" },
    browser: { user_agent: "Mozilla/5.0", platform: "Linux", language: "en-US", cookies: "secret" },
    display: { screen: "1920x1080", viewport: "1280x720", device_pixel_ratio: 1 },
    account: { signed_in: true, user_id: "usr_forged", email: "leak@example.com" },
    console_errors: Array.from({ length: 80 }, (_, i) => ({
      at: "t",
      kind: "error",
      message: i === 0 ? "Authorization: Bearer abcdefghijklmnop" : `m${i}`,
      source: "s",
    })),
    failed_requests: Array.from({ length: 80 }, (_, i) => ({ at: "t", method: "POST", url: "/api/x?key=zzz", status: 500, ms: 1, body: "leak" })),
    cookie: "leak",
  };
  const { diag, redactions } = sanitizeDiag(raw);
  ok("diag produced", Boolean(diag));
  const d = diag as Record<string, any>;
  ok("page url is path only", d.page.url === "/buzzy/talk", d.page.url);
  ok("unknown page key dropped", !("extra" in d.page));
  ok("browser cookies dropped", !("cookies" in d.browser));
  ok("client user id ignored", d.account.user_id === null, d.account.user_id);
  ok("client email never stored", !("email" in d.account));
  ok("console capped", d.console_errors.length === FEEDBACK_CONSOLE_MAX, d.console_errors.length);
  ok("failed requests capped", d.failed_requests.length === FEEDBACK_CONSOLE_MAX);
  ok("request body dropped", !("body" in d.failed_requests[0]));
  ok("request url stripped", d.failed_requests.every((r: any) => !String(r.url).includes("?key=")));
  ok("top-level unknown dropped", !("cookie" in d));
  ok("redactions counted", redactions >= 1, redactions);
  ok("console message redacted", !/abcdefghijklmnop/.test(JSON.stringify(d.console_errors)), d.console_errors[0]);

  const none = sanitizeDiag(null);
  ok("null diag stays null", none.diag === null);
}

// ── WAV duration ─────────────────────────────────────────────────────────
function wav(seconds: number, rate = 16000): Uint8Array {
  const samples = Math.round(seconds * rate);
  const buf = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buf);
  const wr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i));
  };
  wr(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  wr(8, "WAVE");
  wr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wr(36, "data");
  view.setUint32(40, samples * 2, true);
  return new Uint8Array(buf);
}
{
  const two = wavDurationSeconds(wav(2));
  ok("2 s wav measures 2 s", two !== null && Math.abs(two - 2) < 0.01, two);
  const sixtyOne = wavDurationSeconds(wav(61));
  ok("61 s wav measures over the cap", sixtyOne !== null && sixtyOne > 60, sixtyOne);
  ok("garbage is not a wav", wavDurationSeconds(new Uint8Array(200)) === null);
  // Byte length alone is ambiguous: 8 s at 16 kHz and 64 s at 2 kHz are the same
  // byte count. The header decides, which is the whole point of the arm.
  const slow = wav(64, 2000);
  ok("low-rate 64 s is over the cap despite ordinary bytes", (wavDurationSeconds(slow) ?? 0) > 60, wavDurationSeconds(slow));
}

// ── WAV loudness: a silent clip never reaches the speech model ───────────
// 2026-12-07: pure zeros sent to the live transcriber came back as "I'm going to
// be a doctor." The route refuses a clip under SILENCE_LEVEL itself.
{
  const silent = wav(2);
  ok("pure zeros measure 0", wavLoudestLevel(silent) === 0, wavLoudestLevel(silent));
  ok("pure zeros are under the silence floor", (wavLoudestLevel(silent) ?? 1) < SILENCE_LEVEL);

  // One second of silence with a 100 ms tone at -20 dBFS RMS in the middle: one
  // spoken syllable is enough to be heard.
  const toned = wav(1);
  const tv = new DataView(toned.buffer);
  for (let i = 0; i < 1600; i += 1) {
    tv.setInt16(44 + (8000 + i) * 2, Math.round(Math.sin(i / 3) * 0.1 * Math.SQRT2 * 32767), true);
  }
  const heard = wavLoudestLevel(toned) ?? 0;
  ok("a -20 dBFS moment is heard", heard > 0.08 && heard > SILENCE_LEVEL, heard);

  // Hiss at about -60 dBFS (a live but empty microphone) is still silence.
  const hiss = wav(1);
  const hv = new DataView(hiss.buffer);
  for (let i = 0; i < 16000; i += 1) hv.setInt16(44 + i * 2, i % 2 ? 33 : -33, true);
  const hissLevel = wavLoudestLevel(hiss) ?? 1;
  ok("-60 dBFS hiss is under the silence floor", hissLevel < SILENCE_LEVEL, hissLevel);

  // Quiet speech with the browser's auto-gain sits near -35 dBFS: well above the floor.
  const quiet = wav(1);
  const qv = new DataView(quiet.buffer);
  for (let i = 0; i < 16000; i += 1) qv.setInt16(44 + i * 2, Math.round(Math.sin(i / 3) * 0.0178 * Math.SQRT2 * 32767), true);
  ok("-35 dBFS quiet speech is above the floor", (wavLoudestLevel(quiet) ?? 0) > SILENCE_LEVEL * 3, wavLoudestLevel(quiet));

  ok("garbage has no level", wavLoudestLevel(new Uint8Array(200)) === null);
  // Only 16-bit PCM is measured; anything else gets no level, so it is never
  // refused as silent by a misread (the route then asks the model as before).
  const eight = wav(1);
  new DataView(eight.buffer).setUint16(34, 8, true);
  ok("8-bit wav has no level", wavLoudestLevel(eight) === null);
  const float = wav(1);
  new DataView(float.buffer).setUint16(20, 3, true);
  ok("float wav has no level", wavLoudestLevel(float) === null);
  // A clip cut short mid-upload still measures what arrived.
  const cut = toned.slice(0, 44 + 9000 * 2);
  ok("a truncated clip measures what arrived", (wavLoudestLevel(cut) ?? 0) > 0.08, wavLoudestLevel(cut));

  // The page refuses to send a silent clip by the same number the route uses: if the two
  // drifted, one side would send what the other refuses, or refuse what it would accept.
  const navSrc = readFileSync(new URL("../public/buzzy/nav.js", import.meta.url), "utf8");
  const pageFloor = Number((navSrc.match(/var MIC_SILENT = ([0-9.]+);/) || [])[1]);
  ok("the page's silence floor is the route's", pageFloor === SILENCE_LEVEL, { page: pageFloor, route: SILENCE_LEVEL });
}

// ── the counted address: the edge hop, not the client's claim (F2) ──────
{
  const mk = (pairs: Record<string, string>) => new Headers(pairs);
  ok(
    "x-real-ip wins over a client-supplied X-Forwarded-For",
    clientIp(mk({ "x-forwarded-for": "6.6.6.6, 10.0.0.2", "x-real-ip": "203.0.113.9" })) === "203.0.113.9",
    clientIp(mk({ "x-forwarded-for": "6.6.6.6, 10.0.0.2", "x-real-ip": "203.0.113.9" })),
  );
  ok(
    "rightmost XFF is the edge hop when there is no x-real-ip",
    clientIp(mk({ "x-forwarded-for": "1.2.3.4, 10.0.0.2" })) === "10.0.0.2",
    clientIp(mk({ "x-forwarded-for": "1.2.3.4, 10.0.0.2" })),
  );
  ok("no address headers reads as empty", clientIp(mk({})) === "");
  // The spoofed-XFF arm: six requests, six fresh leftmost values, one edge hop.
  const seen = new Set<string>();
  for (let i = 1; i <= 6; i += 1) {
    seen.add(anonIpHash(clientIp(mk({ "x-forwarded-for": `${i}.${i}.${i}.${i}, 10.0.0.2` })), "pepper"));
  }
  ok("six distinct client XFF values collapse to one bucket", seen.size === 1, seen.size);
}

// ── the anonymous bucket is never null, so it never fails open (F1) ─────
{
  const a = anonIpHash("", "pepper");
  const b = anonIpHash("", "pepper");
  const c = anonIpHash("198.51.100.7", "pepper");
  ok("unknown address still yields a key", typeof a === "string" && a.length === 64, a.length);
  ok("unknown address is stable, so it shares one bucket", a === b);
  ok("a known address does not share the unknown bucket", a !== c);
  ok("a different pepper changes the key", a !== anonIpHash("", "other-pepper"));
  ok("ipHash still returns null for empty, so callers must pick a bucket deliberately", ipHash("", "pepper") === null);

  // The route-shaped arm: the limiter the handler runs, over the same key the
  // handler would compute. A header miss must hit the same wall as a known
  // address, or the public write door is unlimited.
  const hud = (headers: Headers) => anonIpHash(clientIp(headers), "pepper");
  const windows = new Map<string, number>();
  const attempt = (headers: Headers, limit = LIMITS.anonHour): 201 | 429 => {
    const key = hud(headers);
    const n = (windows.get(key) ?? 0) + 1;
    windows.set(key, n);
    return n > limit ? 429 : 201;
  };
  const codes: number[] = [];
  for (let i = 0; i < 6; i += 1) codes.push(attempt(new Headers()));
  ok("no-address submits are capped: 5 accepted, 6th is 429", codes.join(",") === "201,201,201,201,201,429", codes);

  // The spoofed-XFF arm: six requests, six fresh leftmost values, one edge hop.
  windows.clear();
  const spoofed: number[] = [];
  for (let i = 1; i <= 6; i += 1) {
    spoofed.push(attempt(new Headers({ "x-forwarded-for": `${i}.${i}.${i}.${i}, 10.0.0.2` })));
  }
  ok("six distinct client XFF values still 429 on the sixth", spoofed.join(",") === "201,201,201,201,201,429", spoofed);

  // And x-real-ip (the hop the edge writes) floors a rotating XFF outright.
  windows.clear();
  const floored: number[] = [];
  for (let i = 1; i <= 6; i += 1) {
    floored.push(attempt(new Headers({ "x-forwarded-for": `${i}.${i}.${i}.${i}`, "x-real-ip": "203.0.113.9" })));
  }
  ok("edge x-real-ip floors a rotating XFF", floored.join(",") === "201,201,201,201,201,429", floored);
}

// ── app_sha is server-stamped only (F3) ─────────────────────────────────
{
  const s = sanitizeDiag({ page: { url: "https://beezilla.net/buzzy/talk", route: "talk", app_sha: "client-forged" } });
  ok("client page.app_sha is dropped by the whitelist", (s.diag as any)?.page?.app_sha === undefined, (s.diag as any)?.page);
}

// ── ref shape ────────────────────────────────────────────────────────────
// 6 chars over a 32-char alphabet is 32^6 ≈ 1.07e9 values. 500 draws from
// that space collide by the birthday bound with probability ≈ 500·499 /
// (2·32^6) ≈ 1 in 8,600 — a real draw, not a bug, so asserting "all 500
// distinct" flaked CI into needless re-runs. Draw with replacement instead:
// still demand 500 reachable distinct refs (a stuck generator or a shrunken
// alphabet fails that), and tolerate at most 3 collisions, which is ~1e-11
// of the true birthday rate yet still catches a biased tail (~30 repeats
// over the same 500 if the alphabet ever shrank to 4 chars).
{
  const shape = /^BZ-FB-[A-HJ-NP-Z2-9]{6}$/;
  const refs = new Set<string>();
  const badShape: string[] = [];
  let draws = 0;
  let collisions = 0;
  while (refs.size < 500 && draws < 2000) {
    const r = makeRef();
    draws += 1;
    if (!shape.test(r)) badShape.push(r);
    if (refs.has(r)) {
      collisions += 1;
    } else {
      refs.add(r);
    }
  }
  ok("ref shape BZ-FB-<6 of A-HJ-NP-Z2-9>", badShape.length === 0, badShape.slice(0, 3));
  ok("500 distinct refs reachable", refs.size === 500, `${refs.size} distinct in ${draws} draws`);
  ok("ref collisions at birthday rate", collisions <= 3, `${collisions} collisions in ${draws} draws`);
}

// ── the route itself: a silent clip is answered "no_speech" and never reaches the model ──
// In-process (h3), no server and no database: the silence check runs before the hourly
// counter is touched, and with no BZ_CHAT_KEY a clip that slipped past it would reach the
// transcriber and fail with 502 instead.
{
  const before = process.env.BZ_FEEDBACK_PEPPER;
  process.env.BZ_FEEDBACK_PEPPER = before || "test-pepper";
  const { H3 } = await import("h3");
  const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
  const app = new H3();
  app.all("/**", chat);
  const post = (body: Uint8Array) =>
    app.fetch(new Request("http://127.0.0.1/api/buzzy/feedback/transcribe", { method: "POST", headers: { "content-type": "audio/wav" }, body }));
  const res = await post(wav(2));
  const j = (await res.json()) as { ok?: boolean; text?: string; code?: string };
  ok("the route answers a silent clip with no_speech, without the model", res.status === 200 && j.ok === true && j.text === "" && j.code === "no_speech", { status: res.status, j });
  if (before === undefined) delete process.env.BZ_FEEDBACK_PEPPER;
  else process.env.BZ_FEEDBACK_PEPPER = before;
}

if (failed) {
  console.error(`\nfeedback: FAILED — ${failed} case(s)`);
  process.exit(1);
}
console.log("\nfeedback: all checks passed");

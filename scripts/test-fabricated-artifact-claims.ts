/**
 * #847 — a file link or completion claim with no artifact behind it never ships.
 *
 * Live QA (2026-12-21, kimi-k3, sess_070052b1028f496aae39): "make me a
 * spreadsheet" answered with `[Items.xlsx](sandbox:/mnt/beezilla/library/Items.xlsx)`
 * and "I've created your spreadsheet" — but only calculate ran, no render tool,
 * response.document never set. This is the reply-path half of the fix; the
 * tool-selection half (why the model skips render tools) is the #847
 * follow-up brief — the gate gap.
 *
 * Run: npx tsx scripts/test-fabricated-artifact-claims.ts
 */
import { stripFabricatedArtifactClaims, hasFabricatedArtifactClaim, settleFabricatedArtifactClaims, ARTIFACT_CLAIM_FALLBACK } from "../src/lib/buzzy/replyGuards";

let failures = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (ok) {
    console.log(`  ok  ${name}`);
    return;
  }
  failures++;
  console.error(`  FAIL ${name}${detail !== undefined ? `\n       got: ${JSON.stringify(detail)}` : ""}`);
}

const NO = { artifactProduced: false };
const YES = { artifactProduced: true };

console.log("#847 stripFabricatedArtifactClaims");

// 1. The QA shape: harmless answer + completion claim + fabricated sandbox link.
const qa =
  "Your table has 3 items. I've created your spreadsheet. [Items.xlsx](sandbox:/mnt/beezilla/library/Items.xlsx) Your chart is ready.";
const qaOut = stripFabricatedArtifactClaims(qa, NO);
check("the harmless sentence survives", qaOut.includes("Your table has 3 items."), qaOut);
check("the completion claim is gone", !/created your spreadsheet/i.test(qaOut), qaOut);
check("the sandbox link is gone", !qaOut.includes("sandbox:"), qaOut);
check("the ready claim is gone", !/chart is ready/i.test(qaOut), qaOut);

// 2. Bare fabricated URLs (no markdown wrapper).
const bareSandbox = stripFabricatedArtifactClaims("You can find it at sandbox:/tmp/out.xlsx.", NO);
check("a bare sandbox:/ URL sentence is dropped", !bareSandbox.includes("sandbox:"), bareSandbox);
const bareFile = stripFabricatedArtifactClaims("Open file:///home/u/report.pdf to view it.", NO);
check("a bare file:// URL sentence is dropped", !bareFile.includes("file://"), bareFile);

// 3. Internal absolute-path links (markdown and Windows).
const wsLink = stripFabricatedArtifactClaims("[report](/workspace/out/report.pdf)", NO);
check("a /workspace/ absolute-path link is dropped", !wsLink.includes("/workspace/"), wsLink);
const winLink = stripFabricatedArtifactClaims("[f](C:\\Users\\me\\out.xlsx)", NO);
check("a C:\\ absolute-path link is dropped", !winLink.includes("C:\\Users"), winLink);

// 4. Real app routes are real links — untouched.
const real = "[Download](/api/buzzy/documents/abc123?format=xlsx) and your Library entry at /buzzy/library?job=abc.";
check("app routes (/api/, /buzzy/) are untouched", stripFabricatedArtifactClaims(real, NO) === real, stripFabricatedArtifactClaims(real, NO));

// 5. Claim phrasings fire only when an artifact noun is named.
check('"I\'ve made the chart." is dropped', stripFabricatedArtifactClaims("I've made the chart.", NO).trim() === "", "");
check('"your spreadsheet is ready" is dropped', !stripFabricatedArtifactClaims("Your spreadsheet is ready.", NO).includes("ready"), "");
check('"Here is the file." is dropped', !stripFabricatedArtifactClaims("Here is the file.", NO).includes("file"), "");
check('"here is the data" (no artifact noun) is untouched', stripFabricatedArtifactClaims("Here is the data you asked for.", NO) === "Here is the data you asked for.", "");
check('"I\'ve put together the numbers." is untouched', stripFabricatedArtifactClaims("I've put together the numbers.", NO) === "I've put together the numbers.", "");

// 6. The gate: a turn that DID produce an artifact is never cleaned here.
check("artifactProduced=true leaves the text byte-identical", stripFabricatedArtifactClaims(qa, YES) === qa, "");

// 7. Empty input.
check("empty and whitespace text are untouched", stripFabricatedArtifactClaims("", NO) === "" && stripFabricatedArtifactClaims("   ", NO) === "   ", "");

// 8. Idempotence — the guard never double-fires.
const once = stripFabricatedArtifactClaims(qa, NO);
check("the guard is idempotent", stripFabricatedArtifactClaims(once, NO) === once, once);

// ── #851 — the emptied reply settles on the honest line, never "" ─────────────
console.log("");
console.log("#851 hasFabricatedArtifactClaim / settleFabricatedArtifactClaims");

// 9. The predicate fires on exactly what the strip would touch.
check("the QA shape is a fabricated claim", hasFabricatedArtifactClaim(qa, NO) === true, qa);
check("artifactProduced=true: the predicate is inert", hasFabricatedArtifactClaim(qa, YES) === false, qa);
check("an honest answer is not a claim", hasFabricatedArtifactClaim("Your table has 3 items, and the total came to $120.", NO) === false);
check("empty text is not a claim", hasFabricatedArtifactClaim("", NO) === false && hasFabricatedArtifactClaim("   ", NO) === false);
check("a real app link is not a claim", hasFabricatedArtifactClaim("[Download](/api/buzzy/documents/abc123?format=xlsx)", NO) === false);

// 10. Every sentence a promise → the fallback line, never "".
const allPromise = "I've created your spreadsheet. [Items.xlsx](sandbox:/mnt/beezilla/library/Items.xlsx) Your chart is ready.";
const settledAll = settleFabricatedArtifactClaims(allPromise, NO);
check("a reply of pure promise settles on the fallback", settledAll.fallbackUsed === true && settledAll.text === ARTIFACT_CLAIM_FALLBACK, JSON.stringify(settledAll));
check("the fallback is an honest, non-empty line", ARTIFACT_CLAIM_FALLBACK.trim().length > 0 && !/sandbox:|file:\/\//.test(ARTIFACT_CLAIM_FALLBACK), ARTIFACT_CLAIM_FALLBACK);
const emptyText = settleFabricatedArtifactClaims("I've made the chart.", NO);
check("a one-sentence promise also settles on the fallback", emptyText.fallbackUsed === true && emptyText.text === ARTIFACT_CLAIM_FALLBACK, JSON.stringify(emptyText));

// 11. A partial strip keeps the surviving text — no fallback.
const partial = settleFabricatedArtifactClaims(qa, NO);
check("a partial strip does not use the fallback", partial.fallbackUsed === false && partial.changed === true, JSON.stringify(partial));
check("the harmless sentence survives the settle", partial.text.includes("Your table has 3 items."), JSON.stringify(partial));

// 12. Inert when an artifact was produced, or when there is nothing to strip.
check("artifactProduced=true: settle is byte-identical", settleFabricatedArtifactClaims(qa, YES).text === qa && settleFabricatedArtifactClaims(qa, YES).changed === false);
const honest = "Here is the data you asked for: 3 items, 120 dollars.";
check("an honest reply is untouched by settle", settleFabricatedArtifactClaims(honest, NO).changed === false && settleFabricatedArtifactClaims(honest, NO).text === honest);

// 13. The settle is idempotent — running it twice changes nothing the second time.
const twice = settleFabricatedArtifactClaims(settledAll.text, NO);
check("the fallback line survives a second settle unchanged", twice.text === ARTIFACT_CLAIM_FALLBACK && twice.changed === false, JSON.stringify(twice));

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("fabricated artifact claims: all checks passed");
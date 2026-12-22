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
import { stripFabricatedArtifactClaims } from "../src/lib/buzzy/replyGuards";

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

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("fabricated artifact claims: all checks passed");
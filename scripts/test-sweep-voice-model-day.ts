// npx tsx scripts/test-sweep-voice-model-day.ts [--today=YYYY-MM-DD]
// The voice model that ships must not be one its maker is about to switch off. From two weeks before
// that day this check fails, so it can't be missed. The day it checks is an argument with a fixed
// default, so the same code always gives the same answer in CI; run on a later day without it, it
// prints the warning. Before a release: --today=$(date +%F).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DEFAULT_VOICE_MODEL, voiceMinutePrice, voiceModelDue, voiceModelsFor, modelGone, modelSpoke, voiceRetirement, __resetVoiceModelForTests } from "../src/lib/buzzy/voiceModel";
import { priceTable } from "../src/lib/buzzy/videoBook";

const today = process.argv.find((a) => a.startsWith("--today="))?.slice(8) ?? "2026-12-24";
assert.match(today, /^\d{4}-\d\d-\d\d$/);
let checks = 0;
const ok = (name: string, fn: () => void) => { fn(); checks++; console.log("  ok  ", name); };

ok("the check itself: quiet until January 5, loud from January 6, 2027, and quiet for the replacement", () => {
  for (const model of ["openai/gpt-audio-mini", "openai/gpt-audio", "gpt-audio-mini-2025-12-15"]) {
    assert.equal(voiceModelDue(model, "2027-01-05"), null, model);
    for (const day of ["2027-01-06", "2027-01-20", "2028-03-01"]) assert.match(voiceModelDue(model, day) ?? "", /stops on 2027-01-20: set BZ_VOICE_MODEL .*gpt-audio-1\.5/, `${model} ${day}`);
  }
  for (const model of ["openai/gpt-audio-1.5", "gpt-audio-1.5", "someone/else"]) assert.equal(voiceModelDue(model, "2028-03-01"), null, model);
});
ok("the replacement comes from the same maker, by the same kind of name", () => {
  assert.equal(voiceRetirement("openai/gpt-audio-mini")?.next, "openai/gpt-audio-1.5");
  assert.equal(voiceRetirement("gpt-audio-mini-2025-12-15")?.next, "gpt-audio-1.5");
  assert.deepEqual(voiceModelsFor("https://a.example/v1", "k", "someone/else"), ["someone/else"], "a model nobody announced the end of has no stand-in");
});
ok("one file names the voice model", () => {
  const dir = "src/lib/buzzy";
  const names = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "voiceModel.ts").filter((f) =>
    /["'`][^"'`\n]*gpt-audio/.test(readFileSync(`${dir}/${f}`, "utf8").replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, "")));
  assert.deepEqual(names, []);
});
ok("a video book counts a minute of voice at the price of the model that speaks", () => {
  __resetVoiceModelForTests();
  const url = "https://a.example/v1", wanted = "openai/gpt-audio-mini", next = "openai/gpt-audio-1.5";
  if (DEFAULT_VOICE_MODEL === wanted) assert.equal(priceTable({}).voicePerMinute, 0.03);
  modelGone(url, "k", wanted);
  modelSpoke(url, "k", wanted, next, false);
  assert.equal(voiceMinutePrice(), DEFAULT_VOICE_MODEL === next ? 0.1 : 0.03, "somebody's own account changes nothing for BeeZilla's");
  modelSpoke(url, "k", wanted, next, true);
  assert.equal(priceTable({}).voicePerMinute, 0.1);
  assert.equal(priceTable({ BZ_VB_PRICE_VOICE_MINUTE: "0.05" }).voicePerMinute, 0.05, "the setting still decides");
});

const now = new Date().toISOString().slice(0, 10);
const warned = voiceModelDue(DEFAULT_VOICE_MODEL, now);
if (warned) console.warn(`\n  WARNING, on ${now}: ${warned}\n`);
ok(`the default voice model is good on ${today}`, () => assert.equal(voiceModelDue(DEFAULT_VOICE_MODEL, today), null));
console.log(`${checks} voice model checks passed`);

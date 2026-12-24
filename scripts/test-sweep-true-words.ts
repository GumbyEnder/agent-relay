// npx tsx scripts/test-sweep-true-words.ts
// What BeeZilla says about privacy and money has to be true. This reads the sentences in the pages
// and in the server's code (never the comments) and stops at claims that can't be kept:
//   · "nothing leaves BeeZilla": the AI that answers still gets what was written, in Lockdown too
//   · "you're anonymous", "nobody can see", "completely private"
//   · "we'll tell you", "we'll warn you": a privacy note can miss things, and nobody is written to
//   · "will save you money", "guaranteed savings"
// It then holds the modes' own words to what the other Lockdown tests measured.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { CONFIRM_OPEN, MODE_WORDS } from "../src/lib/buzzy/openBoards";
import { TELEMETRY_DISCLOSURE } from "../src/lib/buzzy/telemetry";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

let failed = 0;
const test = (name: string, fn: () => void): void => {
  try { fn(); console.log(`ok ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${(e as Error).message}`); }
};

const CLAIMS: ReadonlyArray<{ what: string; re: RegExp }> = [
  { what: "nothing leaves BeeZilla", re: /\b(?:nothing|none of it)\b[^."'`]{0,30}\bleaves? (?:beezilla|it until|your (?:computer|account)|this (?:computer|machine))(?![^."]{0,20} except)|\bnever leaves? (?:beezilla|your (?:computer|account)|this (?:computer|machine))/i },
  { what: "anonymous", re: /\b(?:you(?:'re| are|r \w+ (?:is|are|stays?))|stays?|completely|fully|remain) (?:\w+ )?anonymous(?:ly)?\b/i },
  { what: "nobody can see it", re: /\b(?:nobody|no one)(?: else)? (?:can|will|could) (?:ever )?(?:see|read|find|know|trace)\b/i },
  { what: "completely private", re: /\b(?:completely|totally|fully|100%|always|perfectly) (?:private|safe|secure|confidential)\b/i },
  { what: "we'll tell you", re: /\b(?:we|beezilla)(?:'|’|\\u2019)?(?:ll| will) (?:always )?(?:tell|let|warn|alert|notify|e-?mail) you\b/i },
  { what: "saves you money", re: /\b(?:will|guarantee[ds]? to) (?:always )?(?:save|earn|make) you\b|\bguaranteed (?:savings?|income|earnings?)\b/i },
];

/** The code without its comments, keeping the line numbers. A "//" inside a string or an address stays. */
const withoutComments = (src: string): string => src
  .replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "))
  .replace(/(^|[\s;{}(,])\/\*[\s\S]*?\*\//g, (c, before: string) => before + c.slice(before.length).replace(/[^\n]/g, " "))
  .replace(/(^|\s)\/\/.*$/gm, "$1");

/** Sentences that hold such words and are true, each with why. */
const LOOKS = "the safety check is plain code over the account's own rows: no AI and no network";
const FINE: ReadonlyArray<{ file: string; has: string; why: string }> = [
  { file: "public/buzzy/privacy.html", has: "It only looks: nothing leaves your account, and nothing is changed.", why: LOOKS },
  { file: "public/buzzy/options-data.js", has: "Press Check now any time. Nothing leaves your account, and nothing is changed.", why: LOOKS },
  { file: "src/lib/buzzy/safetyCheck.ts", has: "I only look: nothing leaves your account, and I change nothing.", why: LOOKS },
  { file: "src/lib/buzzy/approvals.ts", has: 'danger: "nothing leaves your account"', why: LOOKS },
  { file: "src/lib/buzzy/gettingStarted.ts", has: 'q: "Is Lockdown completely private?"', why: "a question, and its answer is no" },
  { file: "src/lib/buzzy/server.ts", has: "never say that nothing at all leaves BeeZilla", why: "tells the model not to claim it" },
];

function walk(dir: string): string[] {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const f = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === "vendor" || e.name === "node_modules" ? [] : walk(f);
    return /\.(?:js|html|ts|tsx|json)$/.test(e.name) && !/\.min\./.test(e.name) ? [f] : [];
  });
}
function claimsIn(file: string, src: string): string[] {
  const out: string[] = [];
  withoutComments(src).split("\n").forEach((line, i) => {
    for (const c of CLAIMS) {
      const m = c.re.exec(line);
      if (!m) continue;
      if (FINE.some((f) => f.file === file && line.includes(f.has))) continue;
      out.push(`${file}:${i + 1} says "${c.what}": …${line.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60).trim()}…`);
    }
  });
  return out;
}

test("no page and no answer of the server makes a promise that can't be kept", () => {
  const files = [...walk("public/buzzy"), ...walk("src/lib/buzzy")];
  assert.ok(files.length > 200, `only ${files.length} files read`);
  assert.deepEqual(files.flatMap((f) => claimsIn(f, read(f))), []);
});

test("the reader does stop at such a promise, and not at a comment or an honest sentence", () => {
  const bad = [
    'say("Lockdown is on, and nothing leaves BeeZilla in that mode.");', 'hint: "only models that run here; nothing leaves your computer",',
    "<p>You're anonymous in the Hive.</p>", "<p>Your name stays completely anonymous</p>", 'x = "Nobody can see your boards.";',
    'x = "Your work is always private.";', "x = \"We'll tell you when something is risky.\";", 'x = "BeeZilla will save you money.";', 'x = "Guaranteed savings";',
  ];
  for (const line of bad) assert.equal(claimsIn("a.js", line).length > 0, true, line);
  const good = [
    "// nothing leaves BeeZilla", "/* nothing leaves BeeZilla */", " * see https://example.com", 'x = "Nothing leaves the company until you approve this exact version.";',
    'img.crossOrigin = "anonymous";', 'x = "Your messages still go to the AI that answers you.";', 'x = "It won\'t catch everything.";',
  ];
  for (const line of good) assert.deepEqual(claimsIn("a.js", line), [], line);
  for (const f of FINE) assert.ok(read(f.file).includes(f.has), `${f.file} no longer says "${f.has}": take it off the list`);
});

test("Lockdown's own words name what still goes out", () => {
  const w = MODE_WORDS.lockdown;
  assert.match(w, /your messages still reach the AI provider that answers you/);
  assert.match(w, /voice goes through BeeZilla's speech AI; with your own AI key, yours, or it is off/);
  assert.match(w, /On the website, your work is already in your cloud account/);
});

test("Open says it isn't for a business, wherever it is chosen", () => {
  const page = createContext({});
  const kept = /var CONFIRM_FALLBACK = ([\s\S]*?);\n/.exec(read("public/buzzy/privacy.js"))?.[1];
  assert.equal(runInContext(kept ?? "''", page), CONFIRM_OPEN, "the page's copy and the server's are one sentence");
  assert.match(CONFIRM_OPEN, /isn't meant for a business, client work or anything private/);
});

test("outside Lockdown the page says that visits are counted by an outside service", () => {
  assert.match(TELEMETRY_DISCLOSURE.pageViews, /OpenPanel.*off while you are signed in with Lockdown on/);
  const advocate = read("public/buzzy/options-data.js").split("\n").find((l) => l.includes('name: "Advocate", what:')) ?? "";
  assert.match(advocate, /counts page visits with an outside service, OpenPanel/);
});

process.exit(failed ? 1 : 0);

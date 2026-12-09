#!/usr/bin/env node
/**
 * test-sketch-footer.mjs — #684: the phone layout for Sketch's footer, held to account.
 *
 * The defect (measured in a browser, see scripts/probe-cr684-footer.mjs): the footer was
 * one non-wrapping flex row whose min-content width is ~426px, against a 264px content box
 * at 360. The page clipped the overflow: the status hint sat at 361..409 on a 360px screen,
 * squeezed into a 48px column 153px tall, and Create was on the edge. Full screen on or off
 * made no difference — CR-51 did not cause it.
 *
 * The fix lives in the page's own phone block (@media (max-width: 640px)): the footer wraps,
 * the field and the hint take a full line each, and Create keeps the row with the Iterate
 * label, pushed right.
 *
 * Two things this file is careful about:
 *
 *  - It is a WIRING WITNESS, not a layout engine. It cannot prove pixels; the browser
 *    probe (scripts/probe-cr684-footer.mjs, run as its own verify step after Chromium is
 *    installed) does that. What this file can do is make a silent deletion go red early
 *    and cheaply, inside `test:ci`, before the browser steps run — the same trade
 *    test-fullscreen.mjs makes for CR-51.
 *  - The inline-style trap. #prompt carried `style="flex:1"` in the markup, and an inline
 *    declaration beats any stylesheet rule: the first version of this fix looked right in
 *    the file and left the field 35px wide at 360. So the markup is checked for it.
 *
 * The mutant this was written against: delete the `footer { flex-wrap: wrap; ... }` rule from
 * the phone block — PHONE-FOOTER-WRAPS goes red. The last check runs exactly that mutant, on a
 * doctored copy of the source, so a witness that stopped seeing the rules cannot pass quietly.
 *
 * Usage: node scripts/test-sketch-footer.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = readFileSync(join(ROOT, "public", "buzzy", "sketch.html"), "utf8");

/** The body of the first @media block whose condition contains `needle`. */
function mediaBlock(css, needle) {
  const at = css.indexOf(needle);
  if (at < 0) return "";
  const open = css.indexOf("{", at);
  if (open < 0) return "";
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return "";
}

/** The declaration body of `selector { ... }` inside `css`, or "" when absent. */
function rule(css, selector) {
  const re = new RegExp("(^|[}\\s;])" + selector.replace(/[.#]/g, "\\$&") + "\\s*\\{([^}]*)\\}", "m");
  const m = css.match(re);
  return m ? m[2] : "";
}

let pass = 0;
const fails = [];
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log("  ok   " + name); return; }
  fails.push(name + (detail ? " — " + detail : ""));
  console.log("  FAIL " + name + (detail ? " — " + detail : ""));
};

/* ── the rules, read out of the page ─────────────────────────────────────── */
const phone = mediaBlock(PAGE, "@media (max-width: 640px)");
const base = PAGE.slice(0, PAGE.indexOf("@media (max-width: 640px)"));
const footerPhone = rule(phone, "footer");
const promptPhone = rule(phone, "#prompt");
const statusPhone = rule(phone, "#status");
const createPhone = rule(phone, "#create");
const promptBase = rule(base, "#prompt");
const footerBase = rule(base, "footer");
const promptTag = (PAGE.match(/<input[^>]*id="prompt"[^>]*>/) || [""])[0];

console.log("sketch footer (#684)");

check("PHONE-BLOCK the page still has its phone block (@media (max-width: 640px))", phone.length > 200, phone.length + " chars");
check("PHONE-FOOTER-WRAPS the footer wraps on a phone", /flex-wrap\s*:\s*wrap/.test(footerPhone), footerPhone.trim() || "no rule");
check("PHONE-FOOTER-HOLDS the wrapped row has its own gap, not the desktop 0.6rem all round",
  /gap\s*:\s*[0-9.]+rem\s+[0-9.]+rem/.test(footerPhone), footerPhone.trim() || "no rule");
check("PHONE-PROMPT-FULL-LINE the field takes a line of its own",
  /flex\s*:\s*1\s+1\s+100%/.test(promptPhone), promptPhone.trim() || "no rule");
check("PHONE-STATUS-FULL-LINE the hint takes a line of its own",
  /flex\s*:\s*1\s+1\s+100%/.test(statusPhone), statusPhone.trim() || "no rule");
check("PHONE-STATUS-WRAPS ...and wraps there instead of being a 48px column",
  /white-space\s*:\s*normal/.test(statusPhone) && /min-width\s*:\s*0/.test(statusPhone), statusPhone.trim() || "no rule");
check("PHONE-CREATE-RIGHT Create keeps its row with the Iterate label, pushed right",
  /margin-left\s*:\s*auto/.test(createPhone) && /flex\s*:\s*none/.test(createPhone), createPhone.trim() || "no rule");

check("NO-INLINE-FLEX #prompt carries no inline flex — inline beats the stylesheet (it left the field 35px wide at 360)",
  promptTag !== "" && !/style\s*=\s*"[^"]*flex/.test(promptTag), promptTag.slice(0, 120) || "#prompt not found");
check("DESKTOP-FLEX the base rule still gives the field its flex (the inline style was the only one before)",
  /flex\s*:/.test(promptBase), promptBase.trim() || "no #prompt rule outside the phone block");
check("DESKTOP-ROW the footer is still one row above the phone breakpoint",
  !/flex-wrap\s*:\s*wrap/.test(footerBase), footerBase.trim() || "no footer rule outside the phone block");
check("SAME-BREAKPOINT the footer's phone rules sit in the same media query as the toolbar's",
  /#toolbar\s*\{[^}]*padding/.test(phone), "toolbar phone padding is not in this block");

/* ── the mutant: strip the wrap rule and require the witness to notice ───── */
const mutated = PAGE.replace(/footer\s*\{\s*flex-wrap\s*:\s*wrap[^}]*\}/, "footer { }");
const mutatedPhone = mediaBlock(mutated, "@media (max-width: 640px)");
const mutantCaught = !/flex-wrap\s*:\s*wrap/.test(rule(mutatedPhone, "footer"));
check("MUTANT deleting the footer's wrap rule is caught (not a vacuous witness)", mutantCaught && mutated !== PAGE);

console.log("\nRESULT: " + pass + " passed, " + fails.length + " failed");
process.exit(fails.length ? 1 : 0);

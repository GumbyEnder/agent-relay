/**
 * Bug 4 shape A pins (room 17343, re-called in 17372 and 17401).
 *
 * The bounded display subset for reply text paints node shapes and nothing
 * else: a line that is only *** or --- becomes hr, a ### line becomes h3,
 * **...** becomes strong, the W3 document-chip rule survives verbatim, and
 * reply text is NEVER parsed as HTML — a <script> in a reply stays text.
 *
 * The renderer is a browser IIFE, so this suite runs its real source in a vm
 * against a minimal DOM shim (createElement / createTextNode /
 * createDocumentFragment / appendChild / textContent / className / setAttribute —
 * everything it touches) and asserts the node tree by shape. Shapes serialize
 * as: text nodes as JSON strings, elements as <tag class=… href=… attr=…>inner</tag>.
 *
 * Run: npx tsx scripts/test-reply-markdown.ts
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";

let failures = 0;
function expect(label: string, actual: unknown, want: unknown) {
  if (actual === want) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label} — got ${JSON.stringify(actual)}, want ${JSON.stringify(want)}`);
  }
}

// ── the minimal DOM the renderer is allowed to touch ────────────────────────
type ShimNode = {
  nodeType: number; // 1 element, 3 text, 11 fragment
  tag?: string;
  text?: string;
  textContent?: string;
  children: ShimNode[];
  className: string;
  attrs: Record<string, string>;
  href?: string;
  appendChild(c: ShimNode): ShimNode;
  setAttribute(k: string, v: string): void;
};

function makeNode(nodeType: number, tag?: string): ShimNode {
  const n: ShimNode = {
    nodeType,
    tag,
    text: "",
    children: [],
    className: "",
    attrs: {},
    appendChild(c: ShimNode) {
      this.children.push(c);
      return c;
    },
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    },
  };
  // The passthrough rejection, enforced at runtime: any touch of innerHTML —
  // read or write — throws instead of silently painting markup.
  Object.defineProperty(n, "innerHTML", {
    get() {
      throw new Error("innerHTML touched — reply text must stay nodes");
    },
    set(_v: string) {
      throw new Error("innerHTML touched — reply text must stay nodes");
    },
  });
  return n;
}

const documentShim = {
  createElement: (tag: string) => makeNode(1, tag),
  createTextNode: (t: string) => {
    const n = makeNode(3);
    n.text = t;
    return n;
  },
  createDocumentFragment: () => makeNode(11),
};

const src = readFileSync(new URL("../public/buzzy/reply-markdown.js", import.meta.url), "utf8");
const win: Record<string, any> = {};
vm.runInNewContext(src, { window: win, document: documentShim });
const renderer = win.BeeZillaReplyMarkdown;
expect("the renderer defines window.BeeZillaReplyMarkdown", typeof renderer?.renderInto, "function");

function render(text: string): string {
  const host = makeNode(1, "div");
  renderer.renderInto(host, text);
  return host.children.map(shape).join("");
}

function shape(n: ShimNode): string {
  if (n.nodeType === 3) return JSON.stringify(n.text ?? "");
  const inner = n.children.length
    ? n.children.map(shape).join("")
    : n.textContent !== undefined
      ? JSON.stringify(n.textContent)
      : "";
  const cls = n.className ? ` class=${JSON.stringify(n.className)}` : "";
  const href = n.href ? ` href=${JSON.stringify(n.href)}` : "";
  const attrs = Object.entries(n.attrs)
    .map(([k, v]) => ` ${k}=${JSON.stringify(v)}`)
    .join("");
  return `<${n.tag}${cls}${href}${attrs}>${inner}</${n.tag}>`;
}

/** Every element tag in the tree, in order — the passthrough pins walk this. */
function tagsIn(host: ShimNode): string[] {
  const out: string[] = [];
  (function walk(n: ShimNode) {
    n.children.forEach((c) => {
      if (c.nodeType === 1 && c.tag) out.push(c.tag.toUpperCase());
      walk(c);
    });
  })(host);
  return out;
}

function hostOf(text: string): ShimNode {
  const host = makeNode(1, "div");
  renderer.renderInto(host, text);
  return host;
}

console.log("a line that is only *** or --- becomes hr:");
expect("*** alone", render("***"), "<hr></hr>");
expect("--- alone", render("---"), "<hr></hr>");
expect("surrounding spaces do not change it", render("  ***  "), "<hr></hr>");
expect("tabs do not change it", render("\t---\t"), "<hr></hr>");
expect("no blank line grows around the rule", render("a\n---\nb"), "\"a\"<hr></hr>\"b\"");
expect("a line of stars with letters is text", render("***x"), "\"***x\"");

console.log("a ### line becomes h3:");
expect("the QA complaint line", render("### Customer Complaint Reply"), "<h3>\"Customer Complaint Reply\"</h3>");
expect("inner spacing is kept", render("###  Two  spaces"), "<h3>\"Two  spaces\"</h3>");
expect("bold inside a heading still paints", render("### **Facts**"), "<h3><strong>\"Facts\"</strong></h3>");
expect("###x stays text", render("###x"), "\"###x\"");
expect("#### stays text — the subset is exactly ###", render("#### Facts"), "\"#### Facts\"");
expect("a bare ### stays text", render("### "), "\"### \"");

console.log("**...** becomes strong:");
expect("the QA complaint line", render("**Draft Reply**"), "<strong>\"Draft Reply\"</strong>");
expect("inline between text", render("a **b** c"), "\"a \"<strong>\"b\"</strong>\" c\"");
expect("two pairs on one line", render("**a** and **b**"), "<strong>\"a\"</strong>\" and \"<strong>\"b\"</strong>");
expect("an unclosed pair stays text", render("**unclosed"), "\"**unclosed\"");
expect("stray doubles stay text", render("a * b ** c"), "\"a * b ** c\"");
expect("four stars stay text", render("****"), "\"****\"");
expect("bold does not span lines", render("**a\nb**"), "\"**a\"\"\\n\"\"b**\"");

console.log("reply text is never parsed as HTML (the passthrough rejection):");
expect(
  "a script tag stays text",
  render("<script>alert(1)</script>"),
  "\"<script>alert(1)</script>\"",
);
expect("no element node exists for it", tagsIn(hostOf("<script>alert(1)</script>")).join(","), "");
expect("an img tag stays text", render("<img src=x onerror=alert(1)>"), "\"<img src=x onerror=alert(1)>\"");
expect("an anchor tag stays text", render("<a href=\"javascript:alert(1)\">x</a>"), "\"<a href=\\\"javascript:alert(1)\\\">x</a>\"");
expect("literal tags do not stop the subset", render("ok <b>bold?</b> **real**"), "\"ok <b>bold?</b> \"<strong>\"real\"</strong>");
{
  const h = hostOf("<script>x</script>\n### **t**\n***\n<img src=y> [c](/api/buzzy/documents/j?format=csv)");
  expect("the only elements are hr, h3, strong and the chip", tagsIn(h).join(","), "H3,STRONG,HR,A");
  const a = h.children.flatMap(function collect(n: ShimNode): ShimNode[] {
    return n.nodeType === 1 && n.tag === "a" ? [n] : n.children.flatMap(collect);
  })[0];
  expect("the chip is the same-origin doc-chip", `${a?.className}|${a?.href}`, "doc-chip|/api/buzzy/documents/j?format=csv");
}

console.log("the W3 document-chip rule survives verbatim:");
expect(
  "a same-origin document route is chipped",
  render("[qa.csv](/api/buzzy/documents/job_1?format=csv)"),
  "<a class=\"doc-chip\" href=\"/api/buzzy/documents/job_1?format=csv\">\"qa.csv\"</a>",
);
expect("an .ics chip downloads", /download=""/.test(shapeChip("[cal](/api/buzzy/documents/job_2?format=ics)")), true);
expect("ics detection needs the word boundary", /download=""/.test(shapeChip("[cal](/api/buzzy/documents/job_3?format=icsx)")), false);
expect(
  "a non-document route is left exactly as written",
  render("[x](https://evil.example)"),
  "\"[x](https://evil.example)\"",
);
expect("a javascript href is not a chip", render("[x](javascript:alert(1))"), "\"[x](javascript:alert(1))\"");
expect("a 90-char label is a chip", render(`[${"a".repeat(90)}](/api/buzzy/documents/j)`).startsWith("<a class=\"doc-chip\""), true);
expect("a 91-char label stays text", render(`[${"a".repeat(91)}](/api/buzzy/documents/j)`), "\"[" + "a".repeat(91) + "](/api/buzzy/documents/j)\"");

function shapeChip(text: string): string {
  const h = hostOf(text);
  return h.children.map(shape).join("");
}

console.log("line structure and the empty reply:");
expect("two plain lines keep their break", render("a\nb"), "\"a\"\"\\n\"\"b\"");
expect("a blank line stays a blank line", render("a\n\nb"), "\"a\"\"\\n\"\"\\n\"\"b\"");
expect(
  "a composed reply paints in order",
  render("### H\n***\n**b**\nplain"),
  "<h3>\"H\"</h3><hr></hr><strong>\"b\"</strong>\"\\n\"\"plain\"",
);
expect("the empty reply paints nothing", render(""), "");
expect("null paints nothing", render(null as unknown as string), "");
expect("CRLF is normalized", render("a\r\n***"), "\"a\"<hr></hr>");

console.log("the source keeps the property it states:");
// The header comment SAYS "never innerHTML" — the pin is that no code touches the
// property (the shim's trap above throws at runtime if anything ever does).
expect("no innerHTML property access", /\.innerHTML/.test(src), false);
expect("no outerHTML", /outerhtml/i.test(src), false);
expect("no insertAdjacentHTML", /insertadjacenthtml/i.test(src), false);
expect("no document.write", /document\.write/i.test(src), false);
expect("it builds with createElement", src.includes("createElement"), true);
expect("it sets textContent", src.includes("textContent"), true);

console.log("the wiring is in place:");
const talkSrc = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const chatSrc = readFileSync(new URL("../public/buzzy/chat.js", import.meta.url), "utf8");
expect("talk.html loads the renderer", talkSrc.includes('<script src="/buzzy/reply-markdown.js"></script>'), true);
expect("talk.html paints reply bodies through it", talkSrc.includes("data-bz-reply") && talkSrc.includes("BeeZillaReplyMarkdown.renderInto"), true);
expect("talk.html no longer defines the string chip renderer", /function documentLinkChips\(/.test(talkSrc), false);
expect("chat.js paints reply text through it", chatSrc.includes("BeeZillaReplyMarkdown.renderInto") && chatSrc.includes("paintReplyText"), true);
expect("the draft textarea is untouched", talkSrc.includes('<textarea id="chatInput"'), true);
for (const page of ["project.html", "studio.html"]) {
  const s = readFileSync(new URL(`../public/buzzy/${page}`, import.meta.url), "utf8");
  expect(`${page} loads the renderer before its chat bubbles`, s.includes('<script src="/buzzy/reply-markdown.js"></script>'), true);
}
expect("whiteboard.js names the renderer in its property", readFileSync(new URL("../public/buzzy/whiteboard.js", import.meta.url), "utf8").includes("reply-markdown.js"), true);

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("reply markdown: all checks passed");
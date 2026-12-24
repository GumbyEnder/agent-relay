/**
 * Reading a page from the web may not keep the server busy (src/lib/buzzy/webpage.ts). BeeZilla reads pages by itself now
 * (advocateWeb.ts), so whoever has a page that comes up in a search decides what is in it. 2 MB of "<svg <svg <svg" took
 * over an hour of the one thread that everybody's requests run on.
 *
 * Run: npx tsx scripts/test-sweep-page-text.ts
 */
import { htmlToText, pageLinks, pageTitle } from "../src/lib/buzzy/webpage";

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + JSON.stringify(more) : "")); }
};

const BIG = 150_000;
for (const s of ["<", "<svg ", "<script ", "<!--", "<style ", "<noscript ", "<br", "<title>", "<title", "<a ", "<a href='x'>", "\n ", " \n", "&#1;"]) {
  const page = s.repeat(BIG / s.length);
  const from = performance.now();
  htmlToText(page); pageLinks(page, "https://a.example/"); pageTitle(page);
  const ms = performance.now() - from;
  // The old one took from half a second to ten seconds for these, and a hundred times that for a whole page.
  check(`a page full of ${JSON.stringify(s)} is read at once`, ms < 400, Math.round(ms));
}

const page = `<!doctype html><html><head><title>Three &amp; more
 numbers</title><style>p{color:red}</style><script>var a = "<p>not this</p>"</script></head><body><!-- nor this -->
<h1>Weekly page</h1><p>Keep <b>three</b> numbers.</p><SVG><text>nor that</text></SVG><ul><li>One<li>Two</li></ul>
<a class="x" href="/more?a=1&amp;b=2#here">Read <i>more</i></a> <a href='https://b.example/'>B</a> <a href="/more?a=1&amp;b=2">again</a> <a href="mailto:a@b.example">mail</a> <a name="top">top</a> 1 &lt; 2</body>`;
check("the words of a page, without what isn't meant to be read", htmlToText(page).replace(/\s+/g, " ") === "Three & more numbers Weekly page Keep three numbers. One Two Read more B again mail top 1 < 2", htmlToText(page));
check("a block starts a new line", htmlToText(page).split("\n").includes("Weekly page"), htmlToText(page));
check("its title", pageTitle(page) === "Three & more numbers", pageTitle(page));
check("its links, whole and once", JSON.stringify(pageLinks(page, "https://a.example/x")) === '[{"href":"https://a.example/more?a=1&b=2","text":"Read more"},{"href":"https://b.example/","text":"B"}]', pageLinks(page, "https://a.example/x"));
check("a script that is never closed doesn't hide the rest", htmlToText("<p>One</p><script>two <b>three</b>").includes("three"));

console.log(failed ? `\n${failed} failed` : "\nall good");
process.exit(failed ? 1 : 0);

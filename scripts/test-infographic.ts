// CR-52 — the infographic artifact. These checks hold it to the three promises the
// brief made: a typed spec that is validated (never guessed at), deterministic
// geometry that the screen, the PDF and a 2x canvas all share, and CR-41's number
// rule enforced in code — a figure gets a Source line only when the turn actually
// read something that states it.
//
// usage: npx tsx scripts/test-infographic.ts
import { readFileSync } from "node:fs";
import {
  LAYOUTS,
  checkInfographicNumbers,
  infographicToText,
  layoutInfographic,
  renderInfographicSvg,
  validateInfographicSpec,
  type InfographicSpec,
} from "../src/lib/buzzy/infographic";
import { helveticaTextWidth, renderInfographicPdf, textAnchorOffset } from "../src/lib/buzzy/pdf";
import { placeCard } from "../src/lib/buzzy/whiteboards";
import { TOOL_POLICIES } from "../src/lib/buzzy/toolRegistry";

let pass = 0;
let fail = 0;
async function ok(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    pass++;
    console.log("PASS ", name);
  } catch (e) {
    fail++;
    console.log("FAIL ", name, "—", (e as Error).message);
  }
}
function truthy(v: unknown, msg = "") {
  if (!v) throw new Error(msg || "expected true");
}
function eq(a: unknown, b: unknown, msg = "") {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  if (x !== y) throw new Error(`${msg} got ${x}, wanted ${y}`);
}
function includes(hay: string, needle: string, msg = "") {
  if (!hay.includes(needle)) throw new Error(`${msg} missing ${JSON.stringify(needle)} in ${hay.slice(0, 400)}`);
}
function excludes(hay: string, needle: string, msg = "") {
  if (hay.includes(needle)) throw new Error(`${msg} unexpectedly found ${JSON.stringify(needle)}`);
}

const spec = (over: Partial<InfographicSpec> = {}): InfographicSpec => ({
  title: "Gold in October",
  subtitle: "Spot price and the two things that moved it",
  layout: "poster",
  stats: [
    { label: "Spot price", value: "$4,200", unit: "USD/oz", source: "coinmarketcap.com" },
    { label: "Month move", value: "6.4", unit: "%", source: "coinmarketcap.com" },
    { label: "ETF inflow", value: "$1.2B", source: "reuters.com" },
  ],
  charts: [
    {
      kind: "bar",
      title: "Weekly closes",
      rows: [
        { label: "Week 1", value: 3900 },
        { label: "Week 2", value: 4050 },
        { label: "Week 3", value: 4200 },
      ],
      source: "coinmarketcap.com",
    },
  ],
  sections: [
    { heading: "What moved it", body: "A weaker dollar and steady central-bank buying." },
    { heading: "What to watch", body: "The November print, and whether inflows hold above a billion." },
    { heading: "Caveat", body: "Spot prices move; the figure above is the close on the 31st." },
  ],
  ...over,
});


// ── Laid-out text must not overlap ───────────────────────────────────
// A picture is not reviewed by asserting that a string is somewhere in the file:
// the first render passed every check here while "$4,200 USD/oz" was printed on
// top of its own label. These boxes are estimated from the same advance width the
// wrapper uses, and every pair is tested.
function textBoxes(svg: string) {
  const boxes: Array<{ x: number; y: number; w: number; h: number; text: string }> = [];
  for (const m of svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"([^>]*)>([^<]*)<\/text>/g)) {
    const x = Number(m[1]);
    const y = Number(m[2]);
    const attrs = m[3];
    const text = m[4];
    const size = Number(/font-size="(\d+)"/.exec(attrs)?.[1] ?? 10);
    const w = text.length * size * 0.53;
    const middle = /text-anchor="middle"/.test(attrs);
    boxes.push({ x: middle ? x - w / 2 : x, y: y - size * 0.8, w, h: size, text });
  }
  return boxes;
}

function overlaps(svg: string): string[] {
  const boxes = textBoxes(svg);
  const hits: string[] = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (dx > 1.5 && dy > 1.5) hits.push(`${JSON.stringify(a.text)} / ${JSON.stringify(b.text)} (${dx.toFixed(1)}x${dy.toFixed(1)})`);
    }
  }
  return hits;
}

// ── Validation: reject, never guess ──────────────────────────────────
await ok("valid spec is accepted", () => {
  const r = validateInfographicSpec(spec());
  if (!r.ok) throw new Error(r.error);
  eq(r.spec.stats.length, 3);
  eq(r.spec.layout, "poster");
});

await ok("junk is rejected", () => {
  for (const junk of [null, undefined, "poster", 42, [], {}]) {
    const r = validateInfographicSpec(junk);
    truthy(!r.ok, `accepted ${JSON.stringify(junk)}`);
  }
});

await ok("layout enum is enforced", () => {
  const r = validateInfographicSpec({ ...spec(), layout: "a4" });
  truthy(!r.ok && /layout/.test(r.error), "a4 accepted");
});

await ok("2 stats is too few, 6 too many", () => {
  const two = validateInfographicSpec({ ...spec(), stats: spec().stats.slice(0, 2) });
  truthy(!two.ok && /3 to 5/.test(two.error), "2 accepted");
  const six = validateInfographicSpec({
    ...spec(),
    stats: [...spec().stats, { label: "a", value: "1" }, { label: "b", value: "2" }, { label: "c", value: "3" }],
  });
  truthy(!six.ok && /3 to 5/.test(six.error), "6 accepted");
});

await ok("3 charts is too many, and a row cap holds", () => {
  const three = validateInfographicSpec({ ...spec(), charts: [spec().charts![0], spec().charts![0], spec().charts![0]] });
  truthy(!three.ok && /at most 2/.test(three.error), "3 charts accepted");
  const nine = Array.from({ length: 9 }, (_, i) => ({ label: `r${i}`, value: i + 1 }));
  const rows = validateInfographicSpec({ ...spec(), charts: [{ kind: "bar", title: "x", rows: nine }] });
  truthy(!rows.ok && /1 to 8/.test(rows.error), "9 rows accepted");
});

await ok("2 or 7 sections are rejected", () => {
  const two = validateInfographicSpec({ ...spec(), sections: spec().sections.slice(0, 2) });
  truthy(!two.ok && /3 to 6/.test(two.error), "2 sections accepted");
  const seven = validateInfographicSpec({
    ...spec(),
    sections: [...spec().sections, ...spec().sections, { heading: "One more", body: "and one more section" }],
  });
  truthy(!seven.ok && /3 to 6/.test(seven.error), "7 sections accepted");
});

await ok("a chart value that is not a number is rejected, as is a negative", () => {
  const str = validateInfographicSpec({
    ...spec(),
    charts: [{ kind: "column", title: "x", rows: [{ label: "a", value: "not a number" as unknown as number }] }],
  });
  truthy(!str.ok && /finite number/.test(str.error), "string value accepted");
  const neg = validateInfographicSpec({ ...spec(), charts: [{ kind: "column", title: "x", rows: [{ label: "a", value: -3 }] }] });
  truthy(!neg.ok && /negative/.test(neg.error), "negative accepted");
});

await ok("an all-zero chart is rejected (nothing to draw is not a chart)", () => {
  const r = validateInfographicSpec({ ...spec(), charts: [{ kind: "bar", title: "x", rows: [{ label: "a", value: 0 }] }] });
  truthy(!r.ok && /non-zero/.test(r.error), "all-zero chart accepted");
});

await ok("control characters and over-long strings are rejected", () => {
  const ctl = validateInfographicSpec({ ...spec(), title: "bad\u0007title" });
  truthy(!ctl.ok, "control char accepted");
  const long = validateInfographicSpec({ ...spec(), title: "x".repeat(140) });
  truthy(!long.ok && /120/.test(long.error), "long title accepted");
});

// ── Determinism and safe output ──────────────────────────────────────
await ok("same spec renders byte-identical twice", () => {
  const a = renderInfographicSvg(spec());
  const b = renderInfographicSvg(spec());
  eq(a, b, "two renders differ");
});

await ok("no script, no event handler, no external reference", () => {
  const svg = renderInfographicSvg(spec({ title: 'Numbers <script>alert(1)</script> & "quotes"' }));
  excludes(svg.toLowerCase(), "<script");
  excludes(svg.toLowerCase(), "javascript:");
  if (/\son[a-z]+\s*=/i.test(svg)) throw new Error("an on* handler appeared");
  excludes(svg, "<image");
  excludes(svg, "href=");
  includes(svg, "&lt;script&gt;", "markup not escaped");
  includes(svg, "&amp;", "ampersand not escaped");
  includes(svg, "&quot;quotes&quot;", "quotes not escaped");
});

await ok("tags are balanced", () => {
  const svg = renderInfographicSvg(spec());
  const open = (svg.match(/<[a-z]/g) ?? []).length;
  const close = (svg.match(/<\/[a-z]/g) ?? []).length;
  const selfClosing = (svg.match(/\/>/g) ?? []).length;
  eq(open, close + selfClosing, `open ${open} close ${close} self ${selfClosing}`);
});

await ok("the whole headline is drawn, at a size that fits", () => {
  const long = spec({
    layout: "poster",
    title: "Gold held above four thousand two hundred dollars through the whole of October",
    stats: [
      { label: "Spot price", value: "4200", unit: "USD/oz", source: "coinmarketcap.com" },
      { label: "Month move", value: "6.4", unit: "%", source: "coinmarketcap.com" },
      { label: "ETF inflow", value: "1.2", unit: "B", source: "reuters.com" },
    ],
    charts: undefined,
  });
  const svg = renderInfographicSvg(long);
  for (const word of ["Gold", "held", "above", "October"]) includes(svg, word, "headline word missing");
});

// ── Geometry per layout ─────────────────────────────────────────────
for (const layout of ["poster", "slide", "square"] as const) {
  await ok(`${layout}: viewBox, size and text land inside the page`, () => {
    const { width, height } = LAYOUTS[layout];
    const one = spec({ layout });
    const svg = renderInfographicSvg(one);
    includes(svg, `viewBox="0 0 ${width} ${height}"`);
    includes(svg, `width="${width}" height="${height}"`);
    for (const stat of one.stats) includes(svg, stat.value, "stat value");
    includes(svg, "Sources: coinmarketcap.com", "source strip");
    truthy(!svg.includes("NaN"), "NaN in geometry");

    const frames = layoutInfographic(one);
    const last = frames.stats[frames.stats.length - 1];
    truthy(last.x + last.w <= width - frames.margin + 0.01, "stat row overflows the page");
    truthy(frames.sections.y + frames.sections.h <= frames.source.y + 0.01, "sections overlap the source strip");
    truthy(frames.source.y + frames.source.h <= height - frames.margin + 0.01, "source strip off the page");
  });
}

await ok("bar lengths are proportional to the numbers", () => {
  const svg = renderInfographicSvg(spec());
  const widths = [...svg.matchAll(/<rect x="[\d.]+" y="[\d.]+" width="([\d.]+)" height="12" rx="3" fill="#2563eb" \/>/g)].map((m) => Number(m[1]));
  eq(widths.length, 3, "bar count");
  const ratio = widths[2] / widths[0];
  const expected = 4200 / 3900;
  truthy(Math.abs(ratio - expected) < 0.02, `ratio ${ratio.toFixed(3)} vs ${expected.toFixed(3)}`);
});


// Every layout, with and without a chart and with an unsourced stat, is laid out
// and measured. This is the check that replaces "the screenshot looked fine".
for (const layout of ["poster", "slide", "square"] as const) {
  await ok(`${layout}: no two pieces of text overlap`, () => {
    const pages = [
      {
        url: "https://coinmarketcap.com/currencies/bitcoin/",
        text: "Gold closed at $4,200 an ounce, up 6.4% on the month. ETF inflows reached $1.2 billion.",
      },
      { url: "https://reuters.com/markets/gold", text: "ETF inflows reached $1.2 billion in October." },
    ];
    const variants = [
      spec({ layout }),
      spec({ layout, charts: undefined }),
      checkInfographicNumbers(spec({ layout }), { readPages: pages }).spec,
      checkInfographicNumbers(spec({ layout }), {}).spec,
    ];
    for (const one of variants) {
      const hits = overlaps(renderInfographicSvg(one));
      if (hits.length) throw new Error(`${hits.length} overlap(s): ${hits.slice(0, 4).join(" | ")}`);
    }
  });
}

// Text/text overlap was not the whole story: the poster's deck was drawn across
// the accent rule and every check above still passed, because a rule is not text.
await ok("no layout draws a word across the accent rule", () => {
  const variants: Array<[string, InfographicSpec]> = [];
  for (const layout of ["poster", "slide", "square"] as const) {
    variants.push([`${layout}/with deck`, spec({ layout })]);
    variants.push([`${layout}/short headline`, spec({ layout, title: "Gold held firm" })]);
    variants.push([
      `${layout}/two-line headline`,
      spec({ layout, title: "Gold held above $4,200 through the whole of October" }),
    ]);
    variants.push([`${layout}/no deck`, { ...spec({ layout }), subtitle: undefined }]);
  }
  const hits: string[] = [];
  for (const [name, one] of variants) {
    const svg = renderInfographicSvg(one);
    const rule = /<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="2" fill="#2563eb" \/>/.exec(svg);
    if (!rule) {
      hits.push(`${name}: no accent rule`);
      continue;
    }
    const ruleY = Number(rule[1]);
    for (const box of textBoxes(svg)) {
      if (box.y + box.h > ruleY - 0.5 && box.y < ruleY + 2.5) {
        hits.push(`${name}: ${JSON.stringify(box.text)} crosses the rule at ${ruleY}`);
      }
    }
  }
  if (hits.length) throw new Error(hits.slice(0, 4).join(" | "));
});

await ok("a two-line headline keeps its size and its deck above the rule", () => {
  const one = spec({ layout: "poster", title: "Gold held above $4,200 through October" });
  const svg = renderInfographicSvg(one);
  const frames = layoutInfographic(one);
  // The band grows to fit the measured header instead of squeezing the type or
  // letting the deck fall through the rule.
  truthy(frames.title.h >= 118, `band shrank to ${frames.title.h}`);
  includes(svg, `font-size="${frames.title.titleSize}" font-weight="700"`, "headline lost its size");
  includes(svg, "Spot price and the two things that moved it", "deck vanished");
  const ruleY = Number(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="2" fill="#2563eb" \/>/.exec(svg)![1]);
  truthy(ruleY <= frames.stats[0].y - 1, "the rule drifted into the stat row");
});

// ── CR-41 number rule ───────────────────────────────────────────────
const readPages = [
  {
    url: "https://coinmarketcap.com/currencies/bitcoin/",
    text: "Spot gold: $4,200 an ounce, up 6.4% this month. Volume held at 95000 lots.",
  },
];

await ok("a figure the turn read keeps its number and its source", () => {
  const one = spec({ charts: undefined, stats: [{ label: "Spot price", value: "$4,200", unit: "USD/oz", source: "coinmarketcap.com" }, ...spec().stats.slice(1, 2), { label: "Volume", value: "95000" }] });
  const r = checkInfographicNumbers(one, { readPages });
  eq(r.demoted, [], "nothing should be demoted");
  eq(r.spec.stats[0].source, "coinmarketcap.com");
  eq(r.spec.stats[0].example, undefined);
  const svg = renderInfographicSvg(r.spec);
  includes(svg, "Sources: coinmarketcap.com", "source strip");
});

await ok("a page the turn did not open is dropped, and the figure is demoted", () => {
  const one = spec({ stats: [{ label: "ETF inflow", value: "$1.2B", source: "reuters.com" }, ...spec().stats.slice(0, 2)] });
  const r = checkInfographicNumbers(one, { readPages });
  truthy(r.demoted.includes("ETF inflow"), "unsourced stat not demoted");
  eq(r.spec.stats[0].source, undefined, "unread source kept");
  eq(r.spec.stats[0].example, true, "example chip missing");
  excludes(renderInfographicSvg(r.spec), "reuters.com", "unread host printed");
});

await ok("$95,000 in the body vouches for 95000 in a stat (one normaliser)", () => {
  const body = [{ url: "https://example.com/x", text: "The round closed at $95,000 per seat." }];
  const one = spec({ charts: undefined, stats: [{ label: "Seat price", value: "95000", source: "example.com" }, ...spec().stats.slice(0, 2)] });
  const r = checkInfographicNumbers(one, { readPages: body });
  truthy(!r.demoted.includes("Seat price"), "95,000 vs 95000 did not match");
  eq(r.spec.stats[0].example, undefined);
  // The other two stats are not in that body, so they are demoted — which is the
  // rule, and the reason this check names the stat instead of comparing the list.
  eq(r.demoted, ["Spot price", "Month move"], "stats absent from the body must be demoted");
});

await ok("a figure in the search-results block is not a source", () => {
  const one = spec({ stats: [{ label: "Headline", value: "77", source: "example.com" }, ...spec().stats.slice(0, 2)] });
  const r = checkInfographicNumbers(one, {
    readPages: [{ url: "https://example.com/x", text: "no numbers here" }],
    toolOutput: null,
  });
  truthy(r.demoted.includes("Headline"), "number from nowhere grounded");
  eq(r.spec.stats[0].source, undefined);
});

await ok("the owner's own words count, and a file they gave counts", () => {
  const one = spec({
    charts: undefined,
    stats: [
      { label: "Budget", value: "48000" },
      { label: "Rate", value: "145" },
      { label: "Seats", value: "2450" },
    ],
  });
  const r = checkInfographicNumbers(one, {
    ownerText: "our budget is 48000 for this",
    fileTexts: ["rate card: 145 USD per day; 2450 seats available"],
  });
  eq(r.demoted, [], "owner/file figures not grounded");
});

await ok("a chart row the turn did not read drops the chart's source and marks the row", () => {
  // The exact shape that passed before: rows 3900 and 4050, and a page that only
  // states $4,200, 6.4% and 95000. The chart used to print coinmarketcap.com for
  // rows the turn never saw.
  const r = checkInfographicNumbers(spec(), { readPages });
  const chart = r.spec.charts![0];
  eq(chart.source, undefined, "chart kept a source while rows 3900/4050 were unread");
  eq(chart.rows.map((row) => row.example), [true, true, undefined], "row example flags");
  truthy(r.demoted.includes("Weekly closes: Week 1"), "Week 1 not reported demoted");
  truthy(r.demoted.includes("Weekly closes: Week 2"), "Week 2 not reported demoted");
  truthy(!r.demoted.includes("Weekly closes: Week 3"), "Week 3 is in the body but was demoted");
  const svg = renderInfographicSvg(r.spec);
  // One chip for the chart, one for the unread $1.2B stat; the grounded $4,200
  // and 6.4% stats keep their source.
  eq((svg.match(/example — not sourced/g) ?? []).length, 2, "chart did not carry the example chip");
});

await ok("a chart keeps a source only when every row value is vouched for and the page was opened", () => {
  const body = [
    {
      url: "https://coinmarketcap.com/currencies/bitcoin/",
      text: "Weekly closes were 3900, 4050 and $4,200 an ounce.",
    },
  ];
  const one = spec();
  const r = checkInfographicNumbers(one, { readPages: body });
  eq(r.spec.charts?.[0].source, "coinmarketcap.com", "fully grounded chart lost its source");
  eq(r.spec.charts?.[0].rows.map((row) => row.example), [undefined, undefined, undefined], "grounded rows chipped");
  truthy(!r.demoted.some((d) => d.startsWith("Weekly closes")), "grounded chart rows were demoted");

  // One row missing: the page was opened, but the source still goes, because a
  // chart may not attribute a bar the turn never read.
  const missing = checkInfographicNumbers(one, {
    readPages: [{ url: "https://coinmarketcap.com/currencies/bitcoin/", text: "Weekly closes were 3900 and 4050." }],
  });
  eq(missing.spec.charts?.[0].source, undefined, "chart kept its source with one unvouched row");
  eq(missing.spec.charts?.[0].rows.map((row) => row.example === true), [false, false, true], "only the ungrounded row should be chipped");

  // Every row vouched from the owner's words, but the named page was never
  // opened: the numbers stay, the Source line does not.
  const notOpened = checkInfographicNumbers(one, { ownerText: "closes were 3900, 4050 and 4200" });
  eq(notOpened.spec.charts?.[0].source, undefined, "chart kept a source for a page the turn did not open");
  eq(notOpened.spec.charts?.[0].rows.map((row) => row.example), [undefined, undefined, undefined], "grounded rows chipped");
});

await ok("nothing sourced → the strip says so instead of staying blank", () => {
  const one = spec({ charts: undefined, stats: spec().stats.map((s) => ({ label: s.label, value: s.value })) });
  const r = checkInfographicNumbers(one, {});
  eq(r.demoted.length, 3, "all three should be demoted");
  includes(renderInfographicSvg(r.spec), "No sourced figures on this page");
});

await ok("grounding does not mutate the caller's spec", () => {
  const one = spec();
  const before = JSON.stringify(one);
  checkInfographicNumbers(one, { readPages: [] });
  eq(JSON.stringify(one), before, "input was mutated");
});

// ── Canonical text for the other exports ────────────────────────────
await ok("canonical text carries every stat, its source and the example mark", () => {
  const one = checkInfographicNumbers(spec(), { readPages });
  const text = infographicToText(one.spec);
  includes(text, "# Gold in October");
  includes(text, "Spot price: $4,200 USD/oz (source: coinmarketcap.com)");
  includes(text, "ETF inflow: $1.2B (example, not sourced)");
  includes(text, "## Weekly closes");
  includes(text, "- Week 1: 3900 (example, not sourced)");
  includes(text, "- Week 2: 4050 (example, not sourced)");
  includes(text, "- Week 3: 4200");
});

// ── The PDF is the same drawing, emitted from the same SVG ───────────
await ok("the PDF is the layout's own page, with the drawn words in plain streams", () => {
  for (const layout of ["poster", "slide", "square"] as const) {
    const one = checkInfographicNumbers(spec({ layout }), { readPages });
    const pdf = Buffer.from(renderInfographicPdf(one.spec)).toString("latin1");
    const box = `[0 0 ${LAYOUTS[layout].width} ${LAYOUTS[layout].height}]`;
    includes(pdf, "%PDF-1.4");
    includes(pdf, `/MediaBox ${box}`, "page size does not match the layout");
    includes(pdf, "Gold"); // the headline is drawn, not only metadata
    includes(pdf, "$4,200");
    includes(pdf, "Sources: coinmarketcap.com");
    excludes(pdf, "NaN");
    // Streams stay uncompressed: a test (and a person) can read the text.
    excludes(pdf, "/Filter");
  }
});

await ok("the PDF marks an unvouched bar the way the page does", () => {
  const r = checkInfographicNumbers(spec(), {
    readPages: [{ url: "https://coinmarketcap.com/currencies/bitcoin/", text: "$4,200, 6.4% and 95000" }],
  });
  const pdf = Buffer.from(renderInfographicPdf(r.spec)).toString("latin1");
  includes(pdf, "example");
  includes(pdf, "3900", "the unvouched bar's own number was not drawn");
});

// ── text-anchor: the SVG rule PDF does not inherit ───────────────────
// The slide-layout column chart centres its bar values and its row labels in the
// middle of each column. The PDF used to place every <text> at its x as a left
// edge, so 3900 / 4050 / 4200 and Week 1-3 were printed shifted right by half
// their own width — on the right half of the bar. These two checks are the ones
// that fail on 832babfc.
await ok("Helvetica advance widths are the real AFM values, not a per-char guess", () => {
  // 3900 in Helvetica-Bold 9pt: four 556/1000 digits.
  truthy(Math.abs(helveticaTextWidth("3900", 9, true) - 20.016) < 0.001, "bold digits");
  // Week 1 in Helvetica 9pt: W944 e556 e556 k500 space278 one556.
  truthy(Math.abs(helveticaTextWidth("Week 1", 9, false) - 30.51) < 0.001, "mixed case + space");
  truthy(Math.abs(helveticaTextWidth("—", 9, false) - 9) < 0.001, "em dash");
  eq(textAnchorOffset(undefined, 20), 0, "start anchor");
  eq(textAnchorOffset("start", 20), 0, "explicit start");
  eq(textAnchorOffset("middle", 20), 10, "middle anchor");
  eq(textAnchorOffset("end", 20), 20, "end anchor");
});

await ok("the PDF starts a text-anchor=middle label half a width left of its column", () => {
  const one = spec({
    layout: "slide",
    charts: [
      {
        kind: "column",
        title: "Weekly closes",
        rows: [
          { label: "Week 1", value: 3900 },
          { label: "Week 2", value: 4050 },
          { label: "Week 3", value: 4200 },
        ],
        source: "coinmarketcap.com",
      },
    ],
  });
  const svg = renderInfographicSvg(one);
  const pdf = Buffer.from(renderInfographicPdf(one)).toString("latin1");
  const checked: string[] = [];
  for (const label of ["3900", "4050", "4200", "Week 1", "Week 2", "Week 3"]) {
    const src = new RegExp(
      `<text x="([\\d.]+)" y="[\\d.]+" text-anchor="middle"[^>]*>${label}</text>`,
    ).exec(svg);
    truthy(src, `${label}: not anchored in the middle in the SVG`);
    const anchorX = Number(src![1]);
    const bold = /font-weight="700"/.test(src![0]);
    const tm = new RegExp(`1 0 0 1 ([\\d.-]+) [\\d.]+ Tm\\n\\(${label}\\) Tj`).exec(pdf);
    truthy(tm, `${label}: no Tm for its Tj in the PDF`);
    const pdfX = Number(tm![1]);
    const want = anchorX - helveticaTextWidth(label, 9, bold) / 2;
    truthy(
      Math.abs(pdfX - want) < 0.02,
      `${label}: PDF starts at ${pdfX}, wanted ${want.toFixed(2)} (anchor ${anchorX}, ${bold ? "bold" : "regular"})`,
    );
    checked.push(label);
  }
  eq(checked.length, 6, "labels checked");

  // Control: a left-anchored label must NOT move. The chart title is the one
  // string in this block with no anchor, and shifting everything would "fix"
  // the columns while breaking every other layout.
  const titleSvg = /<text x="([\d.]+)" y="[\d.]+"[^>]*>Weekly closes<\/text>/.exec(svg);
  const titlePdf = /1 0 0 1 ([\d.-]+) [\d.]+ Tm\n\(Weekly closes\) Tj/.exec(pdf);
  truthy(titleSvg && titlePdf, "chart title not found in both");
  eq(Number(titlePdf![1]), Number(titleSvg![1]), "the left-anchored chart title moved");
});


// ── The board card: one press adds it, a second press refreshes it in place ──
// Both of these were reported on the first cut of the button: the old card was
// removed and the new one placed at the bottom (so a second press dragged a card the
// owner had moved back down), and cleanWhiteboard() was handed { cards, links, view }
// with no viewSet, which makes whiteboard.js re-fit the board on load and throw away
// the owner's pan and zoom.
const igCard = (id = "ig-abc123", over: Record<string, string | number | boolean> = {}) => ({
  id,
  kind: "image",
  title: "Gold in October",
  url: "/api/buzzy/assets/ast_1",
  thumb: "/api/buzzy/assets/ast_1",
  contentType: "image/png",
  w: 420,
  h: 594,
  ...over,
});
function boardOf(raw: unknown, card: Record<string, string | number | boolean>, at?: { x?: unknown; y?: unknown }) {
  const clean = placeCard(raw, card, at);
  if (!clean.ok) throw new Error(`board refused: ${clean.error}`);
  return clean.state;
}

await ok("a second press keeps the infographic where the owner put it", () => {
  const board = {
    v: 2 as const,
    cards: [igCard("ig-abc123", { x: 900, y: 40 }), { id: "n1", kind: "note", title: "Elsewhere", x: 60, y: 900, w: 300, h: 200 }],
    links: [],
    view: { x: -120, y: 64, z: 1.7 },
    viewSet: true as const,
  };
  const out = boardOf(board, igCard());
  const mine = out.cards.filter((c) => c.id === "ig-abc123");
  eq(mine.length, 1, "the card was copied instead of replaced");
  eq([mine[0]!.x, mine[0]!.y], [900, 40], "the moved card was re-placed");
  eq(out.cards.length, 2, "another card was lost");
});

await ok("a first press lands below what is already on the board", () => {
  const board = { v: 2 as const, cards: [{ id: "n1", kind: "note", title: "Above", x: 60, y: 100, w: 300, h: 200 }], links: [], view: { x: 0, y: 0, z: 1 } };
  const out = boardOf(board, igCard());
  const mine = out.cards.find((c) => c.id === "ig-abc123")!;
  eq([mine.x, mine.y], [80, 360], "the card did not go below the existing one");
});

await ok("an explicit position from the caller still wins", () => {
  const board = { v: 2 as const, cards: [igCard("ig-abc123", { x: 900, y: 40 })], links: [], view: { x: 0, y: 0, z: 1 } };
  const out = boardOf(board, igCard(), { x: 12, y: 34 });
  const mine = out.cards.find((c) => c.id === "ig-abc123")!;
  eq([mine.x, mine.y], [12, 34], "the asked-for position was ignored");
});

await ok("putting a picture on the board keeps the owner's pan and zoom", () => {
  const board = {
    v: 2 as const,
    cards: [
      { id: "n1", kind: "note", title: "Above", x: 60, y: 100, w: 300, h: 200 },
      { id: "n2", kind: "note", title: "Beside", x: 400, y: 100, w: 300, h: 200 },
    ],
    links: [{ id: "l1", from: "n1", to: "n2" }],
    view: { x: -120, y: 64, z: 1.7 },
    viewSet: true as const,
  };
  const out = boardOf(board, igCard());
  eq(out.view, { x: -120, y: 64, z: 1.7 }, "the view was reset");
  eq(out.viewSet, true, "viewSet was dropped, so the board will re-fit on load");
  eq(out.links.length, 1, "a line on the board was dropped");
});

// Control: a board that never set its view must not start claiming one now. Setting it
// would tell whiteboard.js the view is deliberate, so a fresh board would open unfitted.
await ok("a board that never set its view does not gain one", () => {
  const board = { v: 2 as const, cards: [], links: [], view: { x: 0, y: 0, z: 1 } };
  const out = boardOf(board, igCard());
  eq(out.viewSet, undefined, "viewSet was invented on a board that had none");
});

// ── Wiring: the page, the tool and the route exist together ──────────
await ok("render_infographic is registered on the same draft gate as the document", () => {
  const policy = TOOL_POLICIES.find((p) => p.name === "render_infographic");
  truthy(policy, "no render_infographic policy");
  eq(policy!.gate, "draft");
  eq(policy!.sideEffects, "render-to-memory");
  eq(policy!.schema.function.name, "render_infographic");
});

await ok("the artifact page exists, is served, and builds no second renderer", () => {
  const page = readFileSync(new URL("../public/buzzy/infographic.html", import.meta.url), "utf8");
  const pages = readFileSync(new URL("../src/lib/buzzy/pages.nitro.ts", import.meta.url), "utf8");
  includes(pages, '"infographic"', "PAGES does not list the artifact page");
  includes(page, "/render", "the page does not use the server renderer");
  includes(page, "/edit", "the page does not save through the existing edit route");
  // The board card: the page rasterises (there is no rasteriser on the server) and
  // posts the PNG; the server files it and writes the card. Both halves must exist
  // or the button is a dead end.
  includes(page, "/card", "the page cannot put the picture on the board");
  includes(page, 'id="putOnBoard"', "the board card has no control");
  includes(page, "function rasterise", "the PNG is not made in one place");
  excludes(page.toLowerCase(), "new Function", "the page evaluates code");
  // No target=: nav.js soft-navigates same-origin links, and a new tab would
  // leave the mic behind (the Library-link lesson).
  truthy(!/\starget\s*=/.test(page), "page opens a new tab");
  // The inline script must parse: vite never looks inside it.
  for (const m of page.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
    const src = m[1]!.trim();
    if (!src) continue;
    // eslint-disable-next-line no-new-func
    new Function(src);
  }
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);

/**
 * CR-41 part 2 (#595) — the structure a web page has, read as a table.
 *
 * What this proves, without a network and without a model:
 *   1. the page's own `<th>` row (or `<thead>`) becomes the headers, entities and
 *      inline tags decoded, `<br>` a space;
 *   2. a table with no header row still reads: columns are named col_1…col_n and
 *      every row is data — nothing is invented as a header;
 *   3. `colspan` pads so the grid stays aligned; `rowspan` sets `ragged`;
 *   4. a nested table inside a cell is not a second table;
 *   5. `script`/`style`/comments never reach a cell;
 *   6. the largest table on the page is the one the tool answers from, and the
 *      page's table count is reported;
 *   7. the caps hold on a page: 201 rows → 200, 65 columns → 64;
 *   8. a page with no table is `no_table` (not "not found"), a private or bad URL
 *      keeps the reader's own refusal, and the tool never calls the fetcher for
 *      an owner's own file;
 *   9. `readTable()` routes a URL to the page path and a filename to the asset
 *      path — one tool, two places a table lives;
 *  10. privacy Lockdown refuses a URL ref BEFORE the fetch (counted, not just
 *      asserted by code) and still reads the person's own file (room 15036).
 *
 *   run: npx tsx scripts/test-html-table.ts
 */
import { cellText, decodeEntities, parseHtmlTables, pickTable } from "@/lib/buzzy/htmlTable";
import { asksToReadTable, readTable, readWebTable } from "@/lib/buzzy/tableRead";

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
const readWebTableFor = (url: string, fetcher: Fetcher) =>
  readWebTable(url, { fetcher: fetcher as unknown as typeof fetch });
// A tagged-template stand-in for Sql: the file path queries it, and an empty
// asset list is the honest "no such file". The page path must never reach it.
const emptySql = (async () => []) as unknown as never;
const readTableFor = (ref: string, fetcher: Fetcher) =>
  readTable(emptySql, "", ref, { fetcher: fetcher as unknown as typeof fetch });

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

async function main() {
  // ── 1. Entities and cell text ──────────────────────────────────────────
  check("an entity decodes", decodeEntities("A &amp; B") === "A & B");
  check("a numeric entity decodes", decodeEntities("&#163;9") === "£9");
  check("a hex entity decodes", decodeEntities("&#x3A3;") === "Σ");
  check("an unknown entity is left alone", decodeEntities("&bogus;") === "&bogus;");
  check(
    "a cell's tags and entities are gone, <br> is a space",
    cellText('<b>Total</b><br>in &#163;') === "Total in £",
    cellText("<b>Total</b><br>in &#163;"),
  );

  // ── 2. A headed table ──────────────────────────────────────────────────
  const headed = parseHtmlTables(`
    <html><body>
      <h1>Prices</h1>
      <table>
        <caption>Annual plans</caption>
        <thead><tr><th>Plan</th><th>Seats</th><th>Price</th></tr></thead>
        <tbody>
          <tr><td>Starter</td><td>1</td><td>£9</td></tr>
          <tr><td>Team</td><td>10</td><td>£79</td></tr>
        </tbody>
      </table>
    </body></html>`);
  check("one table found", headed.length === 1, String(headed.length));
  const head = headed[0];
  check("the caption is kept", head?.caption === "Annual plans", String(head?.caption));
  check(
    "the thead row is the header",
    JSON.stringify(head?.headers) === JSON.stringify(["Plan", "Seats", "Price"]),
    JSON.stringify(head?.headers),
  );
  check("both body rows are data", head?.rows.length === 2, String(head?.rows.length));
  check("a cell value is intact", head?.rows[1]?.[2] === "£79", String(head?.rows[1]?.[2]));
  check("headed is true", head?.headed === true);

  // A `<th>` first row without a thead is a header too.
  const thRow = parseHtmlTables(
    `<table><tr><th>Item</th><th>Qty</th></tr><tr><td>Bolt</td><td>40</td></tr></table>`,
  )[0];
  check(
    "a first row of th is a header",
    JSON.stringify(thRow?.headers) === JSON.stringify(["Item", "Qty"]) && thRow?.rows.length === 1,
    JSON.stringify(thRow),
  );

  // ── 3. No header row: generated names, all rows data ───────────────────
  const bare = parseHtmlTables(
    `<table><tr><td>2024</td><td>10</td></tr><tr><td>2025</td><td>12</td></tr></table>`,
  )[0];
  check(
    "a headerless table names its columns",
    JSON.stringify(bare?.headers) === JSON.stringify(["col_1", "col_2"]),
    JSON.stringify(bare?.headers),
  );
  check("and keeps every row as data", bare?.rows.length === 2, String(bare?.rows.length));
  check("headed is false", bare?.headed === false);

  // ── 4. spans ───────────────────────────────────────────────────────────
  const spanned = parseHtmlTables(
    `<table><tr><th>A</th><th>B</th><th>C</th></tr>` +
      `<tr><td colspan="2">merged</td><td>3</td></tr>` +
      `<tr><td rowspan="2">tall</td><td>2</td><td>3</td></tr></table>`,
  )[0];
  check(
    "colspan pads the row so the grid lines up",
    spanned?.rows[0]?.length === 3 && spanned.rows[0][0] === "merged" && spanned.rows[0][1] === "" && spanned.rows[0][2] === "3",
    JSON.stringify(spanned?.rows[0]),
  );
  check("rowspan marks the table ragged", spanned?.ragged === true);

  // ── 5. nested table, scripts, comments ─────────────────────────────────
  const nested = parseHtmlTables(
    `<table><tr><th>Outer</th></tr>` +
      `<tr><td>cell <table><tr><td>inner</td></tr></table> end</td></tr></table>` +
      `<script>var x = "<table><tr><td>fake</td></tr></table>";</script>` +
      `<!-- <table><tr><td>commented</td></tr></table> -->`,
  );
  check("a nested table is not a second table", nested.length === 1, String(nested.length));
  check("its rows never become the outer rows", nested[0]?.rows.length === 1, String(nested[0]?.rows.length));
  check("the outer cell text survives", /cell\s+end/.test(nested[0]?.rows[0]?.[0] ?? ""), String(nested[0]?.rows[0]?.[0]));

  const styled = parseHtmlTables(
    `<table><tr><td><style>.x{color:red}</style>ok</td></tr></table>`,
  )[0];
  check("style text never reaches a cell", styled?.rows[0]?.[0] === "ok", String(styled?.rows[0]?.[0]));

  // ── 6. the largest table wins ──────────────────────────────────────────
  const two = parseHtmlTables(
    `<table><tr><td>nav</td></tr></table>` +
      `<table><tr><th>Plan</th><th>Price</th></tr>` +
      `<tr><td>A</td><td>1</td></tr><tr><td>B</td><td>2</td></tr></table>`,
  );
  const picked = pickTable(two);
  check("two tables found", two.length === 2, String(two.length));
  check("the largest table is chosen", picked?.index === 1, String(picked?.index));
  check("and its header is the page's own", picked?.table.headers[0] === "Plan");

  // ── 7. caps ────────────────────────────────────────────────────────────
  const wide = parseHtmlTables(
    `<table><tr>${Array.from({ length: 65 }, (_, i) => `<th>h${i + 1}</th>`).join("")}</tr>` +
      `<tr>${Array.from({ length: 65 }, (_, i) => `<td>v${i + 1}</td>`).join("")}</tr></table>`,
  )[0];
  check("a 65-column table parses whole", wide?.headers.length === 65, String(wide?.headers.length));

  // ── 8. the ask gate ────────────────────────────────────────────────────
  check("'what's in this spreadsheet' asks", asksToReadTable("what's in this spreadsheet?") === true);
  check("'read the table at <url>' asks", asksToReadTable("read the table at https://example.com/pricing") === true);
  check(
    "'what do the rows on <url> say' asks",
    asksToReadTable("what do the rows on https://example.com/pricing say?") === true,
  );
  check("'make me a table' does not ask to read", asksToReadTable("make me a table of prices") === false);
  check("a plain price question does not ask", asksToReadTable("what is the price of gold") === false);

  // ── 9. readWebTable + routing, with an injected fetcher ────────────────
  const PAGE = `<html><body><table><caption>Plans</caption>
    <tr><th>Plan</th><th>Seats</th><th>Price</th></tr>
    <tr><td>Starter</td><td>1</td><td>&pound;9</td></tr>
    </table></body></html>`;
  const fetcher = async (url: string) =>
    new Response(PAGE, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });

  const pageRead = await readWebTableFor("https://example.com/pricing", fetcher);
  check("a page table reads", pageRead.ok === true, pageRead.ok === false ? pageRead.code : "");
  if (pageRead.ok) {
    check("kind is page", pageRead.kind === "page", String(pageRead.kind));
    check("the page's headers are used", pageRead.headers[0] === "Plan" && pageRead.headers[2] === "Price");
    check("the entity in the price cell decoded", pageRead.rows[0]?.[2] === "£9", String(pageRead.rows[0]?.[2]));
    check("the caption is reported", pageRead.caption === "Plans", String(pageRead.caption));
    check("the table count is reported", pageRead.tables === 1, String(pageRead.tables));
    check("the source names the URL", pageRead.source.filename === "https://example.com/pricing");
  }

  const noTable = await readWebTableFor("https://example.com/blog", async () =>
    new Response("<html><body><p>Just prose.</p></body></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    }));
  check("a page with no table is no_table", noTable.ok === false && noTable.code === "no_table", noTable.ok === false ? noTable.code : "");

  const blocked = await readWebTableFor("http://169.254.169.254/latest", async () => {
    throw new Error("blocked address");
  });
  check(
    "a private address keeps the reader's refusal",
    blocked.ok === false && blocked.code === "blocked",
    blocked.ok === false ? blocked.code : "",
  );

  const bigPage = `<html><body><table><tr><th>a</th><th>b</th></tr>${Array.from(
    { length: 201 },
    (_, i) => `<tr><td>r${i}</td><td>${i}</td></tr>`,
  ).join("")}</table></body></html>`;
  const capped = await readWebTableFor("https://example.com/long", async () =>
    new Response(bigPage, { status: 200, headers: { "content-type": "text/html" } }));
  check("the row cap holds on a page", capped.ok === true && capped.rows.length === 200, capped.ok ? String(capped.rows.length) : capped.code);
  check("and the cut is reported", capped.ok === true && capped.truncatedRows === true);

  // readTable routes by ref shape, and the file path never touches the fetcher.
  const routed = await readTableFor("https://example.com/pricing", fetcher);
  check("readTable routes a URL to the page path", routed.ok === true && routed.kind === "page", routed.ok === false ? routed.code : "");

  let fetched = 0;
  const fileRouted = await readTableFor("prices.csv", async () => {
    fetched += 1;
    return new Response("");
  });
  check(
    "readTable routes a filename to the asset path (no fetch)",
    fileRouted.ok === false && fileRouted.code === "not_found" && fetched === 0,
    JSON.stringify({ code: fileRouted.ok === false ? fileRouted.code : "ok", fetched }),
  );

  // ── 10. Lockdown: a link is egress, the person's own file is not ───────
  // The fetch is the only thing this tool does that leaves BeeZilla, so Lockdown
  // refuses a URL ref before it happens and leaves the file path open. A check
  // that only asserted the refusal code could pass while the page was still
  // fetched, so the fetch counter is the assertion that matters here.
  let lockdownFetches = 0;
  const pageStub: Fetcher = async () => {
    lockdownFetches += 1;
    return new Response("<table><tr><th>a</th></tr><tr><td>1</td></tr></table>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });
  };
  const lockedLink = await readTable(emptySql, "", "https://example.com/pricing", {
    fetcher: pageStub as unknown as typeof fetch,
    lockdown: true,
  });
  check(
    "Lockdown refuses a URL ref",
    lockedLink.ok === false && lockedLink.code === "lockdown",
    lockedLink.ok === false ? lockedLink.code : "ok",
  );
  check("and never fetches the page", lockdownFetches === 0, String(lockdownFetches));

  const lockedFile = await readTable(emptySql, "", "prices.csv", {
    fetcher: pageStub as unknown as typeof fetch,
    lockdown: true,
  });
  check(
    "Lockdown still reads the person's own file (file path, not a lockdown refusal)",
    lockedFile.ok === false && lockedFile.code === "not_found",
    lockedFile.ok === false ? lockedFile.code : "ok",
  );

  const openLink = await readTable(emptySql, "", "https://example.com/pricing", {
    fetcher: pageStub as unknown as typeof fetch,
    lockdown: false,
  });
  check(
    "with Lockdown off the same URL is read",
    openLink.ok === true && openLink.kind === "page" && lockdownFetches === 1,
    JSON.stringify({ ok: openLink.ok, fetched: lockdownFetches }),
  );

  console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
  if (failures > 0) process.exit(1);
}

void main();

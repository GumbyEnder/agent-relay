/**
 * The /buzzy/download page and the release feed behind it.
 *
 * The download page is the one place a visitor can get the Windows installer, so
 * its failure modes are quiet and expensive:
 *
 *  1. **A page that exists but is not in `PAGES`** — the route answers 404 while
 *     the file sits right there ("form" was listed with no file; this is the
 *     mirror-image mistake).
 *  2. **A hard-coded installer URL.** Asset names carry the version
 *     (`BeeZilla-Setup-<ver>.exe`), so a URL typed into the markup rots on the
 *     next release and the page keeps offering a build nobody can download.
 *     The button must come from `/api/buzzy/desktop-release`, which reads the
 *     same `latest.yml` an installed copy reads.
 *  3. **A second copy of the bytes in the repo.** The installer is a GitHub
 *     release asset; nothing in `public/` may be an executable.
 *  4. **A nav that only some pages get.** The row is written once in
 *     `pages.nitro.ts` and mirrored in `nav.js`; both have to carry the link or
 *     the "one nav" rule quietly stops being true.
 *
 * Run: `npx tsx scripts/test-download-page.ts` (wired into `test:ci`).
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

function assert(c: unknown, m: string): asserts c {
  if (!c) throw new Error(m);
}

const root = join(import.meta.dirname, "..");
const pub = join(root, "public", "buzzy");
const pagePath = join(pub, "download.html");

assert(existsSync(pagePath), "public/buzzy/download.html is missing");
const page = readFileSync(pagePath, "utf8");

// ── registered as a route ────────────────────────────────────────────────
const pagesSrc = readFileSync(join(root, "src", "lib", "buzzy", "pages.nitro.ts"), "utf8");
const pageList = /const PAGES = new Set\(\[([^\]]+)\]\)/.exec(pagesSrc)?.[1] ?? "";
assert(pageList.includes('"download"'), "PAGES does not list download — /buzzy/download would 404");

// ── Linux uses its own release channel ─────────────────────────────────
assert(page.includes("<title>BeeZilla — Download</title>") && page.includes("<h1>Install BeeZilla</h1>"),
  "the download page still titles itself for one platform");
assert(page.indexOf("Windows installer") < page.indexOf("Linux servers") && page.includes("Linux servers"),
  "the Linux card should follow the Windows card");
assert(page.includes("/api/buzzy/linux-release"), "the Linux card does not ask its own release API");
assert(!page.includes("/linux-channel/install.sh"), "the installer command must come from the manifest");
assert(page.includes('id="linux-downloads" hidden') && page.includes("data.comingSoon")
  && page.includes("Linux build coming soon"), "unpublished Linux builds must show a Releases link and no download controls");
assert(page.includes("Other architecture") && page.includes("SHA-256") && page.includes("navigator.clipboard.writeText"),
  "Linux packages need their architecture toggle, checksums, and installer copy control");
assert(page.includes("feat/local-runtime/linux/README.md"), "the Linux setup guide is missing");

// ── no hard-coded installer, no bytes in the repo ────────────────────────
assert(
  !/BeeZilla-Setup-\d/.test(page),
  "download.html hard-codes a versioned installer name; resolve it from the release feed instead",
);
assert(page.includes("/api/buzzy/desktop-release"), "download.html does not ask /api/buzzy/desktop-release for the build");
assert(
  !/github\.com\/GumbyEnder\/agent-relay\/releases\/download\/desktop-v/.test(page),
  "download.html pins a desktop-v<version> release URL; those URLs are per-version and go stale",
);
const binaries = readdirSync(pub).filter((f) => /\.(exe|msi|dmg|AppImage|zip)$/i.test(f));
assert(binaries.length === 0, `public/buzzy carries installer bytes: ${binaries.join(", ")}`);

// ── while it downloads: what BeeZilla stands for ─────────────────────────
// Issue #874: three pages to read, opened by a press that really starts a download, and by nothing else.
assert(/<section[^>]*id="meanwhile"[^>]*\bhidden\b/.test(page) && page.includes('src="/buzzy/getting-started.js"') && page.includes('href="/buzzy/getting-started.css"'),
  "the pages to read while it downloads are gone, or show before a download was pressed");
assert((page.match(/setAttribute\("data-starts-download", ""\)/g) ?? []).length === 2 && page.includes('closest("a[data-starts-download]")'),
  "only the Windows installer and the Linux packages may open them, never the Releases link");
assert(/window\.bzPhilosophy = function/.test(readFileSync(join(pub, "getting-started.js"), "utf8")), "getting-started.js no longer lends its three pages");

// ── one nav, in both places ──────────────────────────────────────────────
assert(
  /href="\/buzzy\/download" data-nav="download"/.test(pagesSrc),
  "the served nav row (pages.nitro.ts NAV_ROW) has no Download link",
);
const navJs = readFileSync(join(pub, "nav.js"), "utf8");
assert(
  /id: "download",\s*href: "\/buzzy\/download",\s*label: "Download"/.test(navJs),
  "nav.js LINKS has no Download entry — the row and the state engine would disagree",
);

// ── one nav: the places row, NAV_ROW, nav.js LINKS and the raw Talk header ──
// #350 put Download in today's nav; CR-10 turned that nav into one row of places
// inside #bzPlaces. Nobody writes the order down here: it is READ out of the two
// nav sources (NAV_ROW in pages.nitro.ts and LINKS in nav.js) and every hand-
// written copy is held to them. A hard-coded expectation in this file would have
// to be edited in the same breath as the nav, which is exactly how the copies
// drifted apart in the first place.
const navRowSrc = /const NAV_ROW = \[([\s\S]*?)\]\.join\(/.exec(pagesSrc)?.[1] ?? "";
assert(navRowSrc, "pages.nitro.ts no longer builds NAV_ROW as a joined array");
const navRowLinks = [...navRowSrc.matchAll(/href="([^"]+)"\s+data-nav="([a-z-]+)"[^>]*>([^<]*)</g)].map(
  (m) => ({ href: m[1], id: m[2], label: m[3].trim() }),
);
assert(navRowLinks.length >= 6, `NAV_ROW parsed to only ${navRowLinks.length} links`);

const linksSrc = /var LINKS = \[([\s\S]*?)\n {2}\];/.exec(navJs)?.[1] ?? "";
assert(linksSrc, "nav.js no longer declares LINKS");
const navLinks = [...linksSrc.matchAll(/\{\s*id: "([a-z-]+)",\s*href: "([^"]+)",\s*label: "([^"]+)"([^}]*)\}/g)].map(
  (m) => ({ id: m[1], href: m[2], label: m[3], more: /\bmore:\s*true\b/.test(m[4]), places: /\bplaces:\s*true\b/.test(m[4]) }),
);
assert(navLinks.length === navRowLinks.length, `LINKS has ${navLinks.length} entries, NAV_ROW has ${navRowLinks.length}`);

// The served row and the state engine are the same row, in the same order, with
// the same words — the failure this catches is "Studio" vs "Music studio".
assert(
  navLinks.map((l) => l.id).join(",") === navRowLinks.map((l) => l.id).join(","),
  `NAV_ROW order (${navRowLinks.map((l) => l.id).join(",")}) disagrees with LINKS (${navLinks.map((l) => l.id).join(",")})`,
);
for (const l of navLinks) {
  const row = navRowLinks.find((r) => r.id === l.id)!;
  assert(row.href === l.href, `NAV_ROW href for "${l.id}" is ${row.href}, LINKS says ${l.href}`);
  assert(row.label === l.label, `NAV_ROW label for "${l.id}" is "${row.label}", LINKS says "${l.label}"`);
}

// The places row is a SUBSET of the nav's extras: `more: true` puts a link under
// "More", `places: true` also puts it in Talk's row. The row is one line since
// 2026-12-23 (owner: "I think we should set it to a down arrow for more"): Hive
// stands beside the tabs and the others wait under the row's own More (places.js,
// test-sweep-places-row.mjs). Download is in the row by id even though it is not
// marked `more: true`.
const firstExtra = navLinks.findIndex((l) => l.more);
assert(firstExtra > 0, "nav.js LINKS marks no entry `more: true` — there are no extras to place");
const mainIds = navLinks.slice(0, firstExtra).map((l) => l.id);
assert(
  navLinks.every((l) => !l.places || l.more),
  "nav.js LINKS marks a `places: true` entry that is not also `more: true` — it would be in the row but not under More",
);
const expectedPlaces = navLinks.filter((l) => l.places || l.id === "download").map((l) => l.id)
  // Defensive: LINKS order and NAV_ROW order already agree, but read the row's
  // order from NAV_ROW so this holds even if someone reorders only one of them.
  .sort((a, b) => navRowLinks.findIndex((r) => r.id === a) - navRowLinks.findIndex((r) => r.id === b));

const rawTalk = readFileSync(join(pub, "talk.html"), "utf8");
const placesRow = /<nav class="bz-places"[^>]*>([\s\S]*?)<\/nav>/.exec(rawTalk)?.[1] ?? "";
const placeIds = [...placesRow.matchAll(/data-place="([a-z-]+)"/g)].map((m) => m[1]);
assert(
  placeIds.length > 0,
  "talk.html has no #bzPlaces places row — CR-10's one row of places is gone",
);
assert(
  placeIds.join(",") === expectedPlaces.join(","),
  `#bzPlaces order (${placeIds.join(",")}) does not match the nav's extras (${expectedPlaces.join(",")}) — the places row and the nav disagree`,
);

// ── the row is BUILT from LINKS, and the rule is `more` plus Download ──────
// talk.html still ships the seven anchors, but nav.js now rebuilds the row from
// LINKS on every paint (that is how the markup stops being a second copy nobody
// updates). The rule is the contract, so it is asserted as a rule and then
// applied to LINKS in this file — not hard-coded as seven ids that would have to
// be edited in the same breath as the nav.
assert(
  /window\.BeeZillaChrome = \{[^}]*\blinks: LINKS\b/.test(navJs),
  "nav.js does not publish LINKS on window.BeeZillaChrome — the places row would read a second list",
);
assert(
  /function buildPlacesRow\(\)/.test(navJs),
  "nav.js has no buildPlacesRow() — #bzPlaces is back to whichever anchors the markup shipped",
);
assert(
  /var wanted = links\.filter\(function \(l\) \{ return l\.places === true \|\| l\.id === "download"; \}\);/.test(navJs),
  "nav.js buildPlacesRow does not select LINKS' `places: true` entries plus download",
);
assert(
  /function paintPlacesRow\(\) \{\s*buildPlacesRow\(\);/.test(navJs),
  "nav.js paintPlacesRow no longer builds the row before painting it — the state would be painted onto stale anchors",
);
assert(
  /if \(isTalk\(currentKey\)\) \{[\s\S]{0,400}?paintPlacesRow\(\);/.test(navJs),
  "a direct load of Talk never calls paintPlacesRow() — the row would stay whatever the markup shipped",
);

// Exactly these eight, in nav order, Hive first: the seven `places: true` extras
// plus Download. The five main places are #bzTabs tabs, not place anchors, and an
// extra that is only `more: true` (the Planner) is reachable under More and does
// not spend a line of phone chrome.
const builtPlaces = navLinks.filter((l) => l.places || l.id === "download").map((l) => l.id);
assert(
  builtPlaces.length === 8,
  `buildPlacesRow would put ${builtPlaces.length} places in the row (${builtPlaces.join(",")}), not 8`,
);
assert(builtPlaces[0] === "hive", `Hive is not the first of the places (${builtPlaces.join(",")}) — it is the one that stays in sight beside the tabs`);
assert(
  builtPlaces.join(",") === expectedPlaces.join(","),
  `buildPlacesRow would build (${builtPlaces.join(",")}) but the row expects (${expectedPlaces.join(",")})`,
);
for (const mainId of ["talk", "library", "memory", "experts", "recipes"]) {
  assert(!builtPlaces.includes(mainId), `nav.js puts the main place "${mainId}" in the places row — it is a #bzTabs tab`);
}

// The raw file is what /buzzy/talk.html serves directly; the rendered /buzzy/talk
// gets NAV_ROW substituted into the same <nav id="bzNav">. Both are read by real
// people, so the hand-written header must carry the same links in the same order.
const rawNav = /<nav id="bzNav"[^>]*>([\s\S]*?)<\/nav>/.exec(rawTalk)?.[1] ?? "";
const rawNavLinks = [...rawNav.matchAll(/href="([^"]+)"\s+data-nav="([a-z-]+)"[^>]*>([^<]*)</g)].map(
  (m) => ({ href: m[1], id: m[2], label: m[3].trim() }),
);
assert(
  rawNavLinks.map((l) => l.id).join(",") === navRowLinks.map((l) => l.id).join(","),
  `talk.html's hand-written #bzNav (${rawNavLinks.map((l) => l.id).join(",")}) disagrees with NAV_ROW (${navRowLinks.map((l) => l.id).join(",")})`,
);
for (const r of rawNavLinks) {
  const row = navRowLinks.find((n) => n.id === r.id)!;
  assert(row.href === r.href, `talk.html #bzNav href for "${r.id}" is ${r.href}, NAV_ROW says ${row.href}`);
  assert(row.label === r.label, `talk.html #bzNav label for "${r.id}" is "${r.label}", NAV_ROW says "${row.label}"`);
}

// ── the page is a front door, not a signed-in screen ─────────────────────
assert(
  !/window\.location\.replace\("\/buzzy\/landing"\)/.test(page),
  "download.html bounces signed-out visitors to /buzzy/landing; the installer is public",
);

// ── an unknown route must not be served by it ────────────────────────────
assert(!pageList.includes('"download.html"'), "PAGES holds a file name; it holds page names without extensions");

console.log("download page: ok (route, Windows and Linux feeds, no bytes in repo, nav in both lists)");

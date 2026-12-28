/**
 * Move the raw page templates out of the static-served dir — and de-register
 * them from Nitro's public-assets registry.
 *
 * Nitro's node server answers `/buzzy/<page>.html` from `.output/public/buzzy/`
 * BEFORE the seamed page route runs, so the alias served the bare template —
 * hand-written nav, a static "Sign in" account link that nothing repaints, no
 * nav.js / nav.css, and (on the device page) none of the clickjacking headers
 * the clean route sets. The serve-time seam in pages.nitro.ts only runs on the
 * clean route, so the `.html` alias was a page with no chrome and no guards.
 *
 * Moving the `.html` templates to `.output/server/pages/` takes them out of
 * static reach. pages.nitro.ts reads them from there (first candidate), and any
 * `.html` page request that slips past static is 301'd to the clean route by the
 * page handler. Assets (.js/.css/.png/…) stay in `.output/public/` untouched.
 *
 * Moving the files is NOT enough on its own. Nitro inlines a public-assets
 * registry into the server bundle at build time (`#nitro/virtual/public-assets-
 * data`, as `public_assets_data_default` in .output/server/index.mjs), keyed by
 * request URL. The static middleware is globalMiddleware[0] — it runs before
 * every handler — and its readAsset() has no try/catch: with the file moved
 * but the registry entry left behind, every `/buzzy/<page>.html` request
 * throws ENOENT and 500s before the page handler ever sees it. So we strip the
 * moved entries from the registry too. If a moved route is still registered
 * after the strip, the build fails loudly instead of shipping 500s.
 *
 * Idempotent and safe to re-run: `vite build` re-copies public/ each build, so
 * this simply moves whatever `.html` is present in the static dir and strips
 * whatever registry entries match. If the static dir is absent (nothing to
 * move) it exits 0 without error.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const src = join(".output", "public", "buzzy");
const dest = join(".output", "server", "pages");

if (!existsSync(src)) {
  console.log("[move-page-templates] .output/public/buzzy absent — nothing to move");
  process.exit(0);
}

mkdirSync(dest, { recursive: true });
const moved = [];
for (const f of readdirSync(src)) {
  if (f.endsWith(".html")) {
    renameSync(join(src, f), join(dest, f));
    moved.push(f);
  }
}
console.log(`[move-page-templates] moved ${moved.length} template(s) -> .output/server/pages`);

if (moved.length === 0) process.exit(0);

// --- strip the matching entries from the inlined asset registry -------------
// The registry is one flat object literal: "<route>": { "type": …, "etag": …,
// "mtime": …, "size": …, "path": … }. Values are scalars only — no nested
// objects and no braces inside any value string — so brace matching is safe.
function stripRegistryEntry(code, route) {
  const key = `"${route}": {`;
  let i = code.indexOf(key);
  if (i === -1) return { code, removed: false };
  let depth = 0;
  let j = i + key.length - 1; // on the opening {
  for (; j < code.length; j++) {
    if (code[j] === "{") depth++;
    else if (code[j] === "}" && --depth === 0) break;
  }
  let end = j + 1;
  if (code[end] === ",") {
    end++;
  } else {
    // last property in the object: eat the comma BEFORE the key instead
    let k = i - 1;
    while (k >= 0 && /\s/.test(code[k])) k--;
    if (code[k] === ",") i = k;
  }
  return { code: code.slice(0, i) + code.slice(end), removed: true };
}

const routes = moved.map((f) => `/buzzy/${f}`);
const bundle = join(".output", "server", "index.mjs");
if (!existsSync(bundle)) {
  console.error(`[move-page-templates] FAIL: ${bundle} absent — cannot de-register ${routes.join(", ")}`);
  process.exit(1);
}
let code = readFileSync(bundle, "utf8");
if (!code.includes("public_assets_data_default")) {
  console.error("[move-page-templates] FAIL: public_assets_data_default not found in the server bundle — nitro output shape changed; update this script before shipping");
  process.exit(1);
}
for (const route of routes) {
  const r = stripRegistryEntry(code, route);
  if (!r.removed) {
    console.error(`[move-page-templates] FAIL: ${route} was moved but is not in the asset registry — bundle shape changed; do not ship`);
    process.exit(1);
  }
  code = r.code;
}
// verify none survived before writing
for (const route of routes) {
  if (code.includes(`"${route}": {`)) {
    console.error(`[move-page-templates] FAIL: registry still lists ${route} after strip`);
    process.exit(1);
  }
}
writeFileSync(bundle, code);
console.log(`[move-page-templates] de-registered ${routes.length} route(s) from the asset registry`);
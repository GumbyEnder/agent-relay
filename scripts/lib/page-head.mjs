// The pages in public/buzzy the way the server sends them (src/lib/buzzy/pages.nitro.ts): with the look and the header
// every page shares. For checks that read the files straight from the folder, without a server of BeeZilla's.
export const SHEETS = ["shapes.css", "icons.css", "buttons.css"];
export const SCRIPTS = ["shapes.js", "buttons.js"];

export function asServed(page) {
  const put = (at, tag) => { if (at > 0) page = page.slice(0, at) + tag + page.slice(at); };
  const missing = (f) => !page.includes(`/buzzy/${f}`);
  if (missing("nav.js")) put(page.lastIndexOf("</body>"), '<script src="/buzzy/nav.js" defer></script>');
  if (missing("nav.css")) put(page.indexOf("</head>"), '<link rel="stylesheet" href="/buzzy/nav.css" />');
  put(page.indexOf("</head>"), SHEETS.filter(missing).map((f) => `<link rel="stylesheet" href="/buzzy/${f}" />`).join("") +
    SCRIPTS.filter(missing).map((f) => `<script src="/buzzy/${f}" defer></script>`).join(""));
  return page;
}

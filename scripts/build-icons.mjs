// Makes public/buzzy/icons.css from public/buzzy/icons/bz-icons.svg: one rule per icon, so a button (or a
// .bz-i mark) can show it with CSS alone, in the colour of its words. Run it after changing an icon;
// scripts/test-buttons.mjs fails when the two files disagree.
//   node scripts/build-icons.mjs          writes the file
//   node scripts/build-icons.mjs --check  says whether it is up to date
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (p) => new URL("../" + p, import.meta.url);

export function iconNames(sprite) {
  return [...sprite.matchAll(/<symbol id="([^"]+)"/g)].map((m) => m[1].replace(/^i-/, ""));
}

export function iconsCss(sprite) {
  const rules = [...sprite.matchAll(/<symbol id="([^"]+)" viewBox="([^"]+)"[^>]*>(.*?)<\/symbol>/g)].map(([, id, box, body]) => {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='${box}' fill='none' stroke='#000' stroke-width='2' stroke-linecap='square' stroke-miterlimit='8'>${body
      .replace(/currentColor/g, "#000").replace(/"/g, "'")}</svg>`;
    return `[data-bz-ico="${id.replace(/^i-/, "")}"]{--bz-ico:url("data:image/svg+xml,${svg.replace(/%/g, "%25").replace(/#/g, "%23").replace(/</g, "%3C").replace(/>/g, "%3E")}")}`;
  });
  return "/* Made by scripts/build-icons.mjs from icons/bz-icons.svg. Change the icon there, not here. */\n" + rules.join("\n") + "\n";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const css = iconsCss(readFileSync(at("public/buzzy/icons/bz-icons.svg"), "utf8"));
  let now = ""; try { now = readFileSync(at("public/buzzy/icons.css"), "utf8"); } catch { /* not made yet */ }
  if (process.argv.includes("--check")) {
    console.log(now === css ? "icons.css is up to date" : "icons.css is out of date: run node scripts/build-icons.mjs");
    process.exit(now === css ? 0 : 1);
  }
  writeFileSync(at("public/buzzy/icons.css"), css);
  console.log("icons.css:", css.split("\n").length - 2, "icons,", Math.round(css.length / 1024), "KB");
}

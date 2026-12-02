import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cache = join(root, '.vinext', 'fonts');
if (!existsSync(cache)) throw new Error('The bundled .vinext/fonts directory is missing. Extract hidden files from the website ZIP.');
let count = 0;
for (const entry of readdirSync(cache, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const directory = join(cache, entry.name), cssPath = join(directory, 'style.css');
  if (!existsSync(cssPath)) continue;
  const css = readFileSync(cssPath, 'utf8').replace(/url\(([^)]+)\)/g, (_match, raw) => {
    const name = basename(raw.trim().replace(/^['"]|['"]$/g, '').replace(/\\/g, '/'));
    if (!/^[a-z0-9-]+\.woff2$/.test(name)) throw new Error('Unexpected font path: ' + name);
    const file = join(directory, name);
    if (!existsSync(file)) throw new Error('Missing bundled font: ' + name);
    count++;
    return 'url(' + file.replace(/\\/g, '/') + ')';
  });
  writeFileSync(cssPath, css);
}
if (count !== 13) throw new Error('Expected thirteen bundled font references, found ' + count);
console.log('Prepared thirteen local font files.');

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// A strict source allowlist keeps working documents and host configuration out
// of the visitor download. Media is fetched from its existing public URL.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'public', 'downloads');
const sourceDirectories = ['app', 'components', 'lib'];
const sourceExtensions = new Set(['.ts', '.tsx', '.css', '.json', '.mjs']);
const sourceConfigurations = ['tsconfig.json', 'next.config.ts', '.oxlintrc.json', '.oxfmtrc.json'];
const pruneSource = readFileSync(join(root, 'scripts/prune-unused-release.mjs'), 'utf8');
const excludedMedia = new Set([...pruneSource.matchAll(/'((?:brand|audio)\/[^']+)'/g)].map(match => match[1]));
if (excludedMedia.size !== 7) throw new Error('Review the deployment-prune list before exporting.');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const slash = path => path.split(sep).join('/');

function filesIn(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error(`Symlinks are not allowed in exported source: ${entry.name}`);
    if (entry.name.startsWith('.')) return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesIn(path) : entry.isFile() ? [path] : [];
  });
}

const portableConfig = `import tailwindcss from '@tailwindcss/postcss';
import vinext from 'vinext';
import { defineConfig } from 'vite';

export default defineConfig(async () => {
  process.env.WRANGLER_WRITE_LOGS ??= 'false';
  process.env.WRANGLER_LOG_PATH ??= '.wrangler/logs';
  process.env.MINIFLARE_REGISTRY_PATH ??= '.wrangler/registry';
  const { cloudflare } = await import('@cloudflare/vite-plugin');
  return {
    css: { postcss: { plugins: [tailwindcss()] } },
    plugins: [vinext(), cloudflare({
      viteEnvironment: { name: 'rsc', childEnvironments: ['ssr'] },
      config: {
        name: 'beezilla-website',
        main: 'vinext/server/fetch-handler',
        compatibility_date: '2026-09-01',
        compatibility_flags: ['nodejs_compat'],
      },
    })],
  };
});
`;

const prepareFonts = `import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
  const css = readFileSync(cssPath, 'utf8').replace(/url\\(([^)]+)\\)/g, (_match, raw) => {
    const name = basename(raw.trim().replace(/^['"]|['"]$/g, '').replace(/\\\\/g, '/'));
    if (!/^[a-z0-9-]+\\.woff2$/.test(name)) throw new Error('Unexpected font path: ' + name);
    const file = join(directory, name);
    if (!existsSync(file)) throw new Error('Missing bundled font: ' + name);
    count++;
    return 'url(' + file.replace(/\\\\/g, '/') + ')';
  });
  writeFileSync(cssPath, css);
}
if (count !== 13) throw new Error('Expected thirteen bundled font references, found ' + count);
console.log('Prepared thirteen local font files.');
`;

const portableReadme = `# BeeZilla website export

This package contains the website's public source, served images/audio, retained visual alternatives, and local fonts. The default website chapter is Selected (0). The browser adds current-selection.json with the URL, sequence choices, and image choices active when the download began. The seven three-stage story options and both science-visualization examples are included. The default story is The Loaf That Would Not Fit; storyOption selects picnic, carrots, library, photo, welcome, pocket, or town.

## Run or rebuild

Requirements: Node.js 22.13.0 or newer and npm. Extract the complete BeeZilla-website folder, including .vinext/fonts and the other dotfiles. From that folder:

\
\`\`\`sh
npm ci
npm run dev
\`\`\`

For a production build and local Worker preview:

\
\`\`\`sh
npm run build
npm start
\`\`\`

Use the local URL printed by the server. The build uses Vinext and the Cloudflare Vite plugin; it does not need the original Sites project, Sites service, or any .openai directory. There is no app database, payment service, or agent backend to restore. npm ci downloads the dependencies locked in package-lock.json. Node modules are not included in this ZIP.

Before dev/build, prepare-fonts.mjs rebases the bundled font cache to this extracted folder. All thirteen WOFF2 files are supplied, so the existing font imports can build without downloading fonts. The build also regenerates the website-download manifest; it references the site's existing public media and does not duplicate a large ZIP on the server.

Routes include /, /presentation/2, /presentation/1, /beezilla, /reactions, and the retained review routes. Query parameters preserve the website treatment and artwork choices. This package retains all publicly selectable artwork, not only the selected images. The seven unused files that the original deployment pruned are intentionally absent.

## Host independently

Set SITE_URL to the new public origin before building if you want correct canonical and social metadata. For example, set it in the host's build environment. The default origin is http://localhost:3000.

The included configuration targets Cloudflare Workers. It names a new Worker beezilla-website and does not include an account ID or credentials. To publish under your own Cloudflare account, authenticate Wrangler, review the generated dist/server/wrangler.json and Worker name, then run:

\
\`\`\`sh
npx wrangler deploy --config dist/server/wrangler.json
\`\`\`

Publishing uses the account you authenticate. No deployment is performed by npm ci, npm run build, or npm start. The dist/client folder is the public-asset half of an application build, not a standalone static export of every route. Other hosts need an appropriate Vinext adapter such as Nitro and their own validation.

## Files and permissions

app/, components/, and lib/ contain the application. public/ contains the already-public media. .vinext/fonts contains the local font cache. scripts/ includes only the public export and build helpers. Private transcripts, design prompts, internal records, original archives, credentials, and hosting project IDs are not included.

Our Future by Utho Riley is the retained soundtrack. The official track/download page is https://uthoriley.com/?track=28 and artist terms are https://uthoriley.com/terms. The audio is a presentation playback copy, not an included WAV master. Font families are Geist, Geist Mono, and Oxanium. Their SIL Open Font License notices and source records are bundled in public/brand/font-licenses/ as Geist-OFL.txt, GeistMono-OFL.txt, Oxanium-OFL.txt, and sources.json. The GitHub icon notice remains in public/brand/github-mark.LICENSE.txt. This export does not grant new rights in third-party media or identity marks. Retain the applicable notices and check the relevant terms for your intended redistribution.
`;

const entries = new Map();
function safePath(path) {
  if (!path || path.startsWith('/') || path.split('/').some(part => !part || part === '..') || path.includes('\\')) throw new Error(`Unsafe export path: ${path}`);
}
function addText(path, text) {
  safePath(path);
  if (entries.has(path)) throw new Error(`Duplicate export path: ${path}`);
  // Reject actual home paths and credential-shaped values in allowlisted text.
  if (/\/(?:Users|home)\/[^\s/'"]+\//.test(text) || /[A-Z]:\\Users\\[^\\]+\\/.test(text)) throw new Error(`A machine home path must be removed from ${path}`);
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text) || /\b(?:ghp_|github_pat_|sk-proj-)[A-Za-z0-9_-]{20,}\b/.test(text)) throw new Error(`Credential-shaped content found in ${path}`);
  const bytes = Buffer.from(text);
  entries.set(path, { path, text, sha256: hash(bytes), bytes: bytes.length });
}
function addMedia(path, file, url) {
  safePath(path);
  if (entries.has(path)) throw new Error(`Duplicate export path: ${path}`);
  if (!url.startsWith('/') || url.startsWith('//')) throw new Error('Export media must use a same-origin path.');
  const bytes = readFileSync(file);
  entries.set(path, { path, url, sha256: hash(bytes), bytes: bytes.length });
}

for (const directory of sourceDirectories) {
  for (const file of filesIn(join(root, directory))) {
    if (!sourceExtensions.has(extname(file)) || /\.test\.[cm]?[jt]sx?$/.test(file)) continue;
    const path = slash(relative(root, file));
    let text = readFileSync(file, 'utf8');
    if (path === 'app/layout.tsx') text = text.replace(/metadataBase: new URL\('[^']+'\)/, "metadataBase: new URL(process.env.SITE_URL || 'http://localhost:3000')");
    addText(path, text);
  }
}
for (const path of sourceConfigurations) addText(path, readFileSync(join(root, path), 'utf8'));

const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
delete packageJson.devDependencies['@openai/sites-vite-plugin'];
packageJson.scripts = {
  predev: 'node scripts/prepare-fonts.mjs && node scripts/build-website-export.mjs',
  dev: 'vinext dev',
  prebuild: 'node scripts/prepare-fonts.mjs && node scripts/build-website-export.mjs',
  build: 'vinext build && node scripts/prune-unused-release.mjs',
  start: 'wrangler dev --config dist/server/wrangler.json',
  lint: 'oxlint',
  format: 'oxfmt',
};
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
delete lock.packages[''].devDependencies['@openai/sites-vite-plugin'];
delete lock.packages['node_modules/@openai/sites-vite-plugin'];
addText('package.json', JSON.stringify(packageJson, null, 2) + '\n');
addText('package-lock.json', JSON.stringify(lock, null, 2) + '\n');
addText('vite.config.ts', portableConfig);
addText('next-env.d.ts', "import 'vinext/types';\n");
addText('.gitignore', 'node_modules/\ndist/\n.wrangler/\n.next/\n.env*\n*.tsbuildinfo\npublic/downloads/\n');
addText('README.md', portableReadme);
addText('scripts/prepare-fonts.mjs', prepareFonts);
addText('scripts/prune-unused-release.mjs', pruneSource);
addText('scripts/build-website-export.mjs', readFileSync(fileURLToPath(import.meta.url), 'utf8'));

for (const file of filesIn(join(root, 'public'))) {
  const path = slash(relative(join(root, 'public'), file));
  if (path.startsWith('downloads/') || excludedMedia.has(path)) continue;
  addMedia('public/' + path, file, '/' + path.split('/').map(encodeURIComponent).join('/'));
}

const fontRoot = join(root, '.vinext', 'fonts');
let fontCount = 0;
for (const file of filesIn(fontRoot)) {
  const path = slash(relative(fontRoot, file));
  if (extname(file) === '.woff2') {
    const destination = join(output, 'fonts', path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, readFileSync(file));
    addMedia('.vinext/fonts/' + path, destination, '/downloads/fonts/' + path);
    fontCount++;
  } else if (basename(file) === 'style.css') {
    const css = readFileSync(file, 'utf8').replace(/url\(([^)]+)\)/g, (_match, raw) => {
      const name = basename(raw.trim().replace(/^['"]|['"]$/g, '').replace(/\\/g, '/'));
      if (!existsSync(join(dirname(file), name)) || !/^[a-z0-9-]+\.woff2$/.test(name)) throw new Error('Unexpected font-cache reference.');
      return 'url(./' + name + ')';
    });
    addText('.vinext/fonts/' + path, css);
  }
}
if (fontCount !== 13) throw new Error(`Expected thirteen bundled font files, found ${fontCount}.`);

const files = [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
const manifest = {
  schemaVersion: 1,
  files,
  bytes: files.reduce((total, file) => total + file.bytes, 0),
};
mkdirSync(output, { recursive: true });
const manifestPath = join(output, 'website-manifest.json');
writeFileSync(manifestPath, JSON.stringify(manifest));
const additionalHostingBytes = statSync(manifestPath).size + files.filter(file => file.url?.startsWith('/downloads/fonts/')).reduce((total, file) => total + file.bytes, 0);
console.log(JSON.stringify({ files: files.length, mediaFiles: files.filter(file => file.url).length, fontFiles: fontCount, extractedBytes: manifest.bytes, manifestBytes: statSync(manifestPath).size, additionalHostingBytes, excludedMedia: [...excludedMedia] }, null, 2));

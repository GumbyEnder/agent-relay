# BeeZilla website export

This package contains the website's public source, served images/audio, retained visual alternatives, and local fonts. The default website chapter is Selected (0). The browser adds current-selection.json with the URL, sequence choices, and image choices active when the download began. The seven three-stage story options and both science-visualization examples are included. The default story is The Loaf That Would Not Fit; storyOption selects picnic, carrots, library, photo, welcome, pocket, or town.

## Run or rebuild

Requirements: Node.js 22.13.0 or newer and npm. Extract the complete BeeZilla-website folder, including .vinext/fonts and the other dotfiles. From that folder:

```sh
npm ci
npm run dev
```

For a production build and local Worker preview:

```sh
npm run build
npm start
```

Use the local URL printed by the server. The build uses Vinext and the Cloudflare Vite plugin; it does not need the original Sites project, Sites service, or any .openai directory. There is no app database, payment service, or agent backend to restore. npm ci downloads the dependencies locked in package-lock.json. Node modules are not included in this ZIP.

Before dev/build, prepare-fonts.mjs rebases the bundled font cache to this extracted folder. All thirteen WOFF2 files are supplied, so the existing font imports can build without downloading fonts. The build also regenerates the website-download manifest; it references the site's existing public media and does not duplicate a large ZIP on the server.

Routes include /, /presentation/2, /presentation/1, /beezilla, /reactions, and the retained review routes. Query parameters preserve the website treatment and artwork choices. This package retains all publicly selectable artwork, not only the selected images. The seven unused files that the original deployment pruned are intentionally absent.

## Host independently

Set SITE_URL to the new public origin before building if you want correct canonical and social metadata. For example, set it in the host's build environment. The default origin is http://localhost:3000.

The included configuration targets Cloudflare Workers. It names a new Worker beezilla-website and does not include an account ID or credentials. To publish under your own Cloudflare account, authenticate Wrangler, review the generated dist/server/wrangler.json and Worker name, then run:

```sh
npx wrangler deploy --config dist/server/wrangler.json
```

Publishing uses the account you authenticate. No deployment is performed by npm ci, npm run build, or npm start. The dist/client folder is the public-asset half of an application build, not a standalone static export of every route. Other hosts need an appropriate Vinext adapter such as Nitro and their own validation.

## Files and permissions

app/, components/, and lib/ contain the application. public/ contains the already-public media. .vinext/fonts contains the local font cache. scripts/ includes only the public export and build helpers. Private transcripts, design prompts, internal records, original archives, credentials, and hosting project IDs are not included.

Our Future by Utho Riley is the retained soundtrack. The official track/download page is https://uthoriley.com/?track=28 and artist terms are https://uthoriley.com/terms. The audio is a presentation playback copy, not an included WAV master. Font families are Geist, Geist Mono, and Oxanium. Their SIL Open Font License notices and source records are bundled in public/brand/font-licenses/ as Geist-OFL.txt, GeistMono-OFL.txt, Oxanium-OFL.txt, and sources.json. The GitHub icon notice remains in public/brand/github-mark.LICENSE.txt. This export does not grant new rights in third-party media or identity marks. Retain the applicable notices and check the relevant terms for your intended redistribution.

---
name: beezilla-desktop-release
description: Desktop release gate — the offer observed, not just the upload.
version: 1.0.0
author: GumbyEnder
license: MIT
metadata:
  hermes:
    tags: [beezilla, desktop, release, updater, electron, gate]
    category: project-specific
---

# BeeZilla desktop release — the offer is the gate

**Trigger:** a desktop release, or the question "is 0.3.x shipped?". The publish log
cannot answer it. Two things can: smoke against the packaged tree, and an
already-installed copy seen accepting the offer.

## Where this runs

`~/agents/agent-relay-local` (branch `feat/local-runtime`) carries `desktop/` — the
Electron shell, `dist.mjs`, `release.mjs`, `smoke.mjs`. The hosted app in this repo has
no desktop code. This skill reads that fork; it never changes it.

## Hard limits — a reader, never a release

It never tags, never creates/uploads/deletes a release asset, never runs
`desktop/release.mjs` (one exception: `--dry-run`, which prints and exits before the
tag), never edits `desktop/package.json`, and runs nothing on GumbyEnder1 — that is
Shane's machine, and the Settings > Updates observation is his to make.

Commands are reads only: `git rev-parse` / `git tag --list`, `gh release view`, `curl`
GET/HEAD, a hash of an already-downloaded asset, and `node desktop/smoke.mjs` against a
local packaged tree.

## Step 1 — the version bump is the version and nothing else

0.3.5 -> 0.3.6 in one commit with nothing else in it, c29486d's pattern
(`chore(desktop): 0.3.5 — the version and nothing else, so the offer has a new number to
name`). The offer needs a version that did not exist before, and the exe bytes must
belong to one sha.

```bash
git -C ~/agents/agent-relay-local status --porcelain                                       # empty
node -p "require('/home/gumbyender/agents/agent-relay-local/package.json').version"         # 0.3.0 — web
node -p "require('/home/gumbyender/agents/agent-relay-local/desktop/package.json').version" # 0.3.x — desktop
```

The root check is not decoration: the 0.3.5 prep overwrote root `0.3.0` with the desktop
`package.json`, and `--dry-run` skips the dirty-tree guard.

## Step 2 — smoke, the gate before a sha is stamped

```bash
cd ~/agents/agent-relay-local && node desktop/smoke.mjs [appdir]
```

`appdir` search order: `dist-desktop/win-unpacked/resources/app`,
`…/linux-unpacked/resources/app`, `…/mac/BeeZilla.app/Contents/Resources/app`,
`stage/app`. Pass line, verbatim: `smoke: 4/4 checks passed against <app dir>`. Exit 0
pass · 1 a check failed, with its reason · 2 no packaged runtime found. The four checks:
`/api/agent/health` 200 · `/buzzy/talk` 200 containing `id="chatInput"` ·
`/api/buzzy/capabilities` 200 with a non-empty `tools[]` · `/buzzy/library` 200. 60 s
deadline because the first boot runs every migration; port 7599, token from
`SMOKE_TOKEN`.

On the same tree: typecheck clean, tree clean, `git rev-parse HEAD` equal to the commit
that was built. Smoke against a tree that is not the released tree proves nothing.

## Step 3 — the update-offer gate (hard rule)

**A desktop release is not called shipped until both halves of the update-offer gate
have been observed.**

**(a) mechanical** — electron-updater's `GenericProvider` driven against the packaged
`resources/app-update.yml` (provider `generic`, url
`https://github.com/GumbyEnder/agent-relay/releases/download/desktop-channel`, channel
`latest`, `allowPrerelease: false`): installed = the previous release -> `offered? true`,
no 404 on `latest.yml`; installed = the new release -> `up to date`.
**(b) human** — Shane's own Settings > Updates observation on GumbyEnder1: the previous
version installed, the new version offered, the install completes.

**Neither substitutes for the other. No probe replaces (b).** And (b) stays held while
Shane travels — the release then reads "published, offer unconfirmed", never "shipped".

Why it is a gate: 0.3.4 could never be offered to 0.3.4 (BZ-D1's GitHub provider resolved
`releases/latest` to web `v0.3.0`, and BZ-D1b meant no `latest.yml` was uploaded before
0.3.4), and a shipped build's provider URL is frozen, so 0.3.3 -> 0.3.4 needed one hand
install. 0.3.6 is therefore not shipped until 0.3.5 is seen accepting it.

### (a) the mechanical half — a read-only probe

Run from the fork root (it loads `electron-updater`, `builder-util-runtime` and `semver`
from there). Keep it as a scratch file; never commit it.

```js
// probe-update-offer.mjs <resources dir> <installed version>
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
const RES = resolve(process.argv[2] ?? "dist-desktop/win-unpacked/resources");
const INSTALLED = process.argv[3];
const yml = readFileSync(join(RES, "app-update.yml"), "utf8");
const field = (k) => (yml.match(new RegExp(`^${k}:\\s*(.+)$`, "m")) ?? [])[1]?.trim();
const url = field("url"), channel = field("channel") ?? "latest";
const req = createRequire(join(process.cwd(), "package.json"));
const { GenericProvider } = req("electron-updater/out/providers/GenericProvider");
const { HttpError } = req("builder-util-runtime");
const semver = req("semver");
// transport only — Electron's net session does not exist outside the app
const executor = {
  request: (o) =>
    fetch(`${o.protocol}//${o.hostname ?? o.host}${o.path ?? "/"}`, { headers: o.headers, redirect: "follow" })
      .then(async (r) => r.ok ? Buffer.from(await r.arrayBuffer()) : Promise.reject(new HttpError(r.status, `${r.status} ${r.statusText}`))),
};
const provider = new GenericProvider({ provider: "generic", url, channel },
  { channel, isAddNoCacheQuery: true }, { executor, isUseMultipleRangeRequest: false });
const info = await provider.getLatestVersion();          // 404 -> ERR_UPDATER_CHANNEL_FILE_NOT_FOUND
const [file] = await provider.resolveFiles(info);
const head = await fetch(file.url.href, { method: "HEAD", redirect: "follow" });
const offered = semver.prerelease(info.version) == null && semver.gt(info.version, INSTALLED);
console.log(`${info.version} ${file.url.href.split("/").pop()} ${head.status} ${head.headers.get("content-length")} b`);
console.log(offered
  ? `installed ${INSTALLED} -> offered? true (${info.version}), no 404 on latest.yml`
  : `installed ${INSTALLED} -> up to date (${info.version})`);
```

Two runs, same packaged `app-update.yml`, only the installed version changes:

```bash
node /tmp/probe-update-offer.mjs dist-desktop/win-unpacked/resources 0.3.4
# 0.3.5 BeeZilla-Setup-0.3.5.exe 200 179827814 b
# installed 0.3.4 -> offered? true (0.3.5), no 404 on latest.yml
node /tmp/probe-update-offer.mjs dist-desktop/win-unpacked/resources 0.3.5
# installed 0.3.5 -> up to date (0.3.5)
```

`offered? true` means the baked URL resolved `latest.yml` without a 404, and its version
is greater than the installed one with no prerelease tag. It does not mean a download
ran. If `build.publish` changed in this release, the probe says nothing about existing
installs — they carry the old URL in their own `app-update.yml`.

### (b) the human half — Settings > Updates on GumbyEnder1

Record four things or it is not shipped: previously installed version, version offered,
whether the install completed, the date. If Shane has not looked, write "offer
unconfirmed".

## Step 4 — checking a `desktop-v*` release

```bash
gh release view desktop-v0.3.5 -R GumbyEnder/agent-relay --json tagName,isPrerelease,isDraft,assets,url
cd ~/agents/agent-relay-local && git rev-parse --short 'desktop-v0.3.5^{commit}'
```

Expect `desktop-v0.3.5`, `isPrerelease true`, `isDraft false`, exactly the exe + blockmap
+ `latest.yml`, and a tag commit equal to the sha the artifact was built from —
`release.mjs` refuses a tag on another commit unless `--move-tag`, and a moved tag is
explained in the note, never accepted silently. Asset `.size` must equal the local
`dist-desktop/BeeZilla-Setup-<v>.exe`, checked after the fact from the release rather
than the publish log. GitHub turns spaces into dots, so `BeeZilla.Setup.<v>.exe` is
accepted as the legacy alias (`desktop/release.mjs:211`). Mirror:
`/mnt/nas/agents/Projects/Agent-Relay/releases/<version>/` — through 0.3.5 it holds the
exe and `latest.yml`; mirror the blockmap and `RELEASE-<version>.md` when `dist-desktop/`
has them (0.3.5's has neither).

## Step 5 — checking the `desktop-channel` feed, which is what an install reads

```bash
FEED=https://github.com/GumbyEnder/agent-relay/releases/download/desktop-channel
curl -sL "$FEED/latest.yml"                                    # version, path, size, sha512
curl -sIL "$FEED/BeeZilla-Setup-0.3.5.exe"                     # 302, then 200 with the size
openssl dgst -sha512 -binary /mnt/nas/.../BeeZilla-Setup-0.3.5.exe | openssl base64 -A
gh release view desktop-channel -R GumbyEnder/agent-relay --json isPrerelease,assets
```

Expect `isPrerelease true` and exactly three assets; an older exe still on the feed is a
failed prune, not a spare. Status codes are not the byte check — a 200 with the right
`content-length` can still be the wrong bytes, and `latest.yml` is what an install
compares, so compare its sha512 in base64 (`sha512sum` prints hex). The download URL is
a signed redirect, so a 302 without `-L` is normal.

## Traps, each of which cost a release

- **The manifest lands last.** A publish killed mid-upload (~180 MB on a slow link)
  otherwise leaves `latest.yml` announcing bytes that 404. Measured: 8 minutes of
  exactly that between manifest and exe on 0.3.4, 2026-11-12.
- **The CDN served the previous `latest.yml` for ~60 s after the 0.3.5 publish.**
  `release.mjs` printed `FAILED: ... does not announce 0.3.5` — right about what it read,
  wrong about the publish. Re-fetch cache-busted (`?noCache=<ts>`) after a minute before
  calling it a failure.
- **`gh release delete-asset` takes one name per call.** Extra names are silently read
  as flags, so a "pruned" feed can still hold the old exe.
- **A `release.mjs` refusal is the guard working, not a bug:** no `publishers.json` pins;
  a dev pin without `--allow-dev-pin` (which forces `--prerelease`); a dirty tree; a
  missing `dist-desktop/latest.yml`; a tag on a different commit.
- **`--dry-run` skips the dirty-tree guard** (`desktop/release.mjs:99`,
  `if (dirty && !DRY)`). It proves the version, the artifact and the pins; not a clean
  tree.
- **The baked feed URL is frozen.** Editing `build.publish` changes future installs only.

## The 0.3.5 baseline (checked 2026-11-28 — do not re-derive it)

- feed `latest.yml`: version `0.3.5`, path `BeeZilla-Setup-0.3.5.exe`, size `179827814`,
  sha512 `SnpDw2cgXQa7WmVA8xZ5y5VE2vU9j02LRxfG8KYDcMbZoyMZkY83XUM6HiEW45+XEcqW7F+USmfkzqRtTkzfdQ==`
- exe: 302 then 200, `content-length: 179827814`
- `desktop-channel` assets: exactly the exe (179827814), the blockmap (176347),
  `latest.yml` (345)
- `desktop-v0.3.5`: prerelease true, draft false, tag commit `c29486d`
- probe: `installed 0.3.4 -> offered? true (0.3.5)`, `installed 0.3.5 -> up to date (0.3.5)`

0.3.6 is the next number, and it is not shipped until 0.3.5 is observed taking the offer.

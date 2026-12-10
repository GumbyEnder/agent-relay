# BeeZilla runs on Linux servers, feature for feature with the Windows app

**Date:** 2026-12-10

## The owner's words

> "I need you to first check if we have a Linux version, and if so, add that to the download
> section of Bzilla. But if there's not, we need to make a feature for feature Linux version"

> "Keep in mind that this is for servers primarily. So I think it's Alma Linux that most of
> these run, if that makes any distinction at all. But you should look into servers
> generally, do your comprehensive research. Remember, this is going to be a massive
> project, so research is definitely worth it."

## What was true

Every desktop release (0.2.0 → 0.3.7) was Windows x64 only. There was no Linux build.

## The decision

1. **Same runtime, new shell.** The Linux version is the Windows app's local runtime
   (`scripts/beezilla-local.mjs`, PGlite on disk, one owner) with a headless shell — the
   *gateway* — instead of an Electron window. It is built on the same line the Windows app
   ships from (`feat/local-runtime`, release `0.3.7`), not from `main`, because `main` does
   not carry the local runtime (0.3.6 was built from `main` and lost everyone's local data).
   Design and done-checks: `linux/DESIGN.md` on that line.
2. **Servers first, reached from a browser.** The gateway does what the window did: the
   owner's sign-in (one-time setup code, then a password), the `window.beezilla` bridge
   (Settings, account, updates, logs) over HTTP, and HTTPS (its own certificate by default;
   Let's Encrypt for a domain or the bare public IP; or behind the server's existing web
   server).
3. **AlmaLinux first, every server second.** AlmaLinux 9 and 10 are the first test
   targets; the same packages cover Rocky/RHEL/Oracle 8–10, Fedora, Amazon Linux 2023,
   Ubuntu 22.04+ and Debian 12+ (`.rpm`, `.deb`, `.tar.gz`, one-line installer), x86_64 and
   aarch64. Research (570 searches) found Ubuntu/Debian far more common on web servers
   overall, so they get the same care.
4. **A server connects to a BeeZilla account with a device code** (RFC 8628): the server
   shows a code, the owner approves it on beezilla.net (`/buzzy/device`), and the server gets
   a revocable credential that can only mint the short-lived inference/search/music tokens —
   never act as the person on the website.
5. **The Download page offers Linux** next to Windows, read from the `linux-channel`
   release feed (`linux.json`), never from the Windows feed.

## What it means for the code

- `linux/` on the desktop line: gateway, packaging (nfpm), installer, CLI, tests.
- On `main`: `/api/device/*` + `public/buzzy/device.html` (device grants, migration 0092),
  `/api/buzzy/linux-release` + the Linux card on `/buzzy/download`.
- Guard tests: `scripts/test-device-grants.ts`, `scripts/test-linux-release.ts`,
  `scripts/test-download-page.ts` (main); `scripts/test-linux-*.mjs` (desktop line).

## Supersedes

Nothing.

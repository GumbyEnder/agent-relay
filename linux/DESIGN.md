# BeeZilla for Linux servers — design

Status: v1 design, 2026-12-10. Owner's words that set the goal:

> "check if we have a Linux version … if there's not, we need to make a feature for feature
> Linux version" · "this is for servers primarily. So I think it's Alma Linux that most of
> these run … look into servers generally" (2026-12-10)

There was no Linux build: every desktop release (0.2.0 → 0.3.7) is Windows x64 only.
This directory is the Linux build. It is to Linux servers what `desktop/` is to Windows:
a shell around the **same local runtime**, not a second product.

## What "done" means (checks anyone can observe)

1. On a fresh AlmaLinux 9 or 10 server, x86_64 or aarch64, **one command** installs BeeZilla
   as a system service that starts on boot:
   `curl -fsSL <install.sh> | sudo bash` — or `sudo dnf install ./beezilla-<v>-1.<arch>.rpm`.
2. The install prints a setup link. `sudo beezilla setup` shows the one-time code. Opening
   the setup link from another computer lets the owner choose a password, then lands on Talk.
3. Everything the Windows app 0.3.7 does works from that browser: chat (own key or a
   connected BeeZilla account), voice (over HTTPS), files and Library, Studio/music,
   Sketch/art, board, recipes, memory, experts, Settings (keys), update notice, logs.
4. Nothing is reachable without the owner's sign-in (only the sign-in page, the setup page
   and a bare health check). Wrong passwords are slowed down and logged. SELinux stays
   enforcing; the firewall is opened only for BeeZilla's port, only when asked.
5. Data survives restarts, reboots and upgrades; removing the package keeps the data;
   `beezilla backup` / `beezilla restore` round-trip it.
6. The same build installs on Rocky / RHEL / Oracle Linux 8–10, Fedora, Amazon Linux 2023,
   Ubuntu 22.04 / 24.04 / 26.04 and Debian 12 / 13, and the tarball runs on any
   x86_64/aarch64 Linux with glibc ≥ 2.28 and systemd.
7. beezilla.net's Download page offers the Linux files (per architecture and format) and
   the one-line installer, read from the release feed like the Windows button.

## Why the shape below

- **Feature for feature = same runtime.** The Windows app is built from
  `release/desktop-0.3.7` (the `feat/local-runtime` line), not from `main`: `main` does not
  carry the local runtime (`src/lib/runtime.ts`, `src/lib/local-owner.ts`, PGlite on disk).
  0.3.6 was built from `main` and shipped with no persisted database. So the Linux build is
  built from the same line, and moves to `main` together with the desktop when that line
  merges.
- **The runtime stays untouched.** `scripts/beezilla-local.mjs` already runs the server on
  `127.0.0.1` with PGlite on disk, a per-launch bearer token and a loopback-only `Host`
  check (verified on this line: no token → 401 on APIs; token + loopback host → the local
  owner; token + foreign host → no session). The Windows window adds the token to every
  request (`session.webRequest.onBeforeSendHeaders`). On a server the **gateway** does the
  same thing for requests that carry the owner's signed-in session cookie. No `src/` change
  is needed for the server to work, so the Windows and Linux runtimes cannot drift.
- **Servers are reached from browsers, over networks.** So the window's jobs move into the
  gateway: sign-in, the `window.beezilla` bridge (Settings, account, updates, logs), TLS.

## Process model

```
systemd ─ beezilla.service (User=beezilla)
   └─ node linux/gateway.mjs            public listener, owner sign-in, proxy, bridge, TLS
        └─ node scripts/beezilla-local.mjs   (RuntimeSupervisor from desktop/supervisor.mjs)
             └─ node .output/server/index.mjs   127.0.0.1:<runtime port>, BZ_RUNTIME=local
```

- The gateway reuses `desktop/supervisor.mjs` (Electron-free by design) to start, probe and
  stop the runtime, and `desktop/settings.mjs` (Electron-free, cipher injected) for keys.
- The runtime scans 25 loopback ports starting at `BZ_RUNTIME_PORT` (default 17331).
  Its search range avoids the gateway's public `BZ_LISTEN` port and the ACME port.
- If the runtime dies unexpectedly the gateway exits non-zero and systemd restarts the
  service (`Restart=on-failure`). A planned restart (after saving a key) is done in-process,
  as on Windows.
- Stop: systemd sends SIGTERM to the gateway, which stops the runtime gracefully (PGlite
  flushes), then exits. `KillMode=mixed`, `TimeoutStopSec=45`.
- The launcher already exits when its parent dies, so nothing is orphaned.

## The gateway (`linux/gateway.mjs` + modules)

Request handling, in order:

1. **Health** `GET /_bz/health` → `{ ok }` only (no versions, no paths). Public.
2. **ACME** `GET /.well-known/acme-challenge/*` when built-in certificates are on. Public.
3. **Setup** `/_bz/setup` while no owner exists: requires the one-time setup code. Public
   until the owner exists. After setup, visits redirect to sign-in or to Talk for a valid session.
4. **Sign-in** `/_bz/login`, `/_bz/logout`, `/_bz/static/*`. Public (login is rate-limited).
   A signed-in visitor to the sign-in page is redirected to their safe destination, with Talk as the default.
5. Everything else needs the owner's session. Without one: HTML → 302 to `/_bz/login`,
   anything else → `401 {"ok":false,"code":"signin_required"}`.
6. **Bridge** `POST /_bz/bridge/<area>/<action>` — the `window.beezilla` API of
   `desktop/preload.cjs`, over HTTP, same `{ ok, data } / { ok:false, error }` answers.
7. **Proxy** to the runtime: adds `Authorization: Bearer <launch token>`, sets
   `Host: 127.0.0.1:<port>`, sets `X-Forwarded-For/-Proto/-Host` (the agent API already
   builds public URLs from `X-Forwarded-Host`), drops the gateway cookie and any incoming
   `Authorization`, streams both ways (SSE and long uploads), and passes WebSocket upgrades.
   HTML responses get `<script src="/_bz/bridge.js"></script>` injected at the top of
   `<head>` (the runtime is asked for `identity` encoding so the HTML can be edited).

Cross-site protection: state-changing requests (POST/PUT/PATCH/DELETE and WebSocket
upgrades) must carry an `Origin` that matches the request's own origin
(or `Sec-Fetch-Site: same-origin`); the session cookie is `HttpOnly`, `SameSite=Lax`,
`Secure` + `__Host-` prefix whenever the page is served over HTTPS.

Response headers added: `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`,
`X-Frame-Options: SAMEORIGIN`, `Permissions-Policy: microphone=(self)`, and HSTS only when
serving a real (non-self-signed) certificate.

### The owner (single owner, like the desktop)

- **Setup code**: generated at first start when no owner exists, 10 characters from a
  31-symbol alphabet (≈49 bits), shown as `XXXXX-XXXXX`, valid 24 h, rate-limited, single
  use. Kept in `/var/lib/beezilla/gateway/` (0700), with the code file at 0600;
  `sudo beezilla setup` prints the link and code (and makes a new code if expired).
  The CLI can put the code in the link's URL fragment (`/_bz/setup#code=…`). The fragment
  fills in the code without reaching a request line, proxy log or Referer. The systemd
  journal contains setup links without the code. Containers (`BZ_CONTAINER=1`) display
  the complete link and code on their admin console.
  This closes the "first visitor takes over the server" hole — Portainer shipped exactly
  that fix (a setup token) in its 2026-07-02 advisory after unclaimed instances were taken
  over through their first-run page.
- **Password**: at least 15 characters (NIST SP 800-63B rev. 4 for password-only sign-in),
  no composition rules, checked against a short list of common passwords; hashed with
  Node's built-in scrypt (N=2^15, r=8, p=3 — OWASP's 32 MiB profile, so a 1 GB VPS cannot be
  starved by parallel attempts; at most 2 hashes at a time). No native modules.
- **Sessions**: 256-bit random ids, stored hashed; idle expiry 14 days, absolute 30 days;
  rotated at sign-in; all ended when the password changes. `sudo beezilla password` resets
  the password from the shell and ends every session.
- **Throttling**: per-IP exponential delay after failures (IPv6 grouped by /64), a global
  cap per minute for guests, and a fail2ban-compatible journal line
  (`beezilla-gateway: sign-in failed for <ip>`). Remembered devices have their own
  counters and a signed one-year cookie to retain access during a guest flood.
- **Audit log**: sign-ins, sign-outs, password changes, setup, key changes, account
  connect/disconnect → `/var/lib/beezilla/gateway/audit.log` (JSON lines) and the journal.

### Keys at rest

`desktop/settings.mjs` takes a `cipher`. On Linux it is AES-256-GCM with a 32-byte key in
`/etc/beezilla/secret.key` (root:beezilla 0640, made at install). The key lives outside the
data directory on system installs. In containers, BeeZilla creates a 0600 key under the
gateway state directory when the configured key file is absent. Settings reports an
unusable key and refuses new saves. An operator can explicitly allow 0600 plaintext
with `BZ_ALLOW_PLAINTEXT_KEYS=1`.

### Account connect (headless)

Windows signs in on the website inside a window and asks that page to mint a short-lived
token (≤ 1 h, no revocation list) with the site's cookie; it re-mints at launch. A server
has no window and must keep working unattended for months, so it uses the **OAuth 2.0
device authorization grant (RFC 8628)**:

1. The server requests a code from the cloud account service. The Linux default is
   `https://beezilla.net`, configurable with `BZ_CLOUD_URL`. Settings and `beezilla connect`
   both show the verification URL returned by the service and the code.
2. The owner signs in at that verification URL, checks the server's name and IP, and approves.
3. The server receives a long-lived, **revocable** device credential and exchanges it for
   the same short-lived inference/search tokens Windows uses, before they expire.
4. The runtime never restarts for a token refresh: it is pointed at a loopback endpoint
   on the gateway that forwards to the BeeZilla gateway with the current token.

Why a purpose-built grant instead of Better Auth's own device-authorization plugin (which
exists): the plugin hands the device a full website session, so a compromised server could
act as the person on beezilla.net. Our device credential can do exactly one thing — mint
the short-lived inference/search/music tokens — and is revocable on its own. Least
privilege for a machine that sits on the internet.

The hosted site serves the device endpoints, approval page and "your servers" list with
Revoke. Servers can also use the owner's provider key (Settings → "my own key").
Device-code phishing (seen at scale in 2025) is countered by: the approval page names the
requesting server and IP, codes expire in 10 minutes, are single use and rate-limited, and
the page says plainly to approve only a code you started yourself.

### TLS

Browsers only give a page the microphone (voice) in a secure context, so HTTPS is the
normal way in. Modes (`BZ_TLS`):

| Mode | When | What happens |
|---|---|---|
| `self-signed` (**default**) | fresh install, any network | HTTPS on `BZ_LISTEN` (default `:7331`) with a certificate the server makes for itself (ECDSA P-256, all host addresses as names). The browser warns once; the setup output prints the certificate's SHA-256 fingerprint so the owner can check it. |
| `letsencrypt` | the server has a public address and ports 80/443 are free | Built-in ACME client. For a domain (`BZ_PUBLIC_HOSTS`), or for the bare public IP: Let's Encrypt has issued publicly trusted IP-address certificates since 2026-01-15 through its 160-hour `shortlived` profile, so a VPS gets a padlock with no domain at all. Listens on :443, answers challenges and redirects on :80, renews unattended at a third of the remaining lifetime (Let's Encrypt shortens default lifetimes to 64 days on 2027-02-10 and 45 days on 2028-02-16, so renewal must never need a person). |
| `proxy` | the server already runs Apache/nginx/Caddy (cPanel, Plesk, CloudPanel…) | Plain HTTP on loopback. `beezilla tls proxy` generates a shared secret and prints Caddy, nginx and Apache snippets that set `X-BeeZilla-Proxy` for trusted forwarded headers and disable SSE buffering. It also prints the SELinux switch nginx and Apache need (`setsebool -P httpd_can_network_connect 1`). |
| `files` | certificates managed elsewhere (certbot, a company CA) | Reads `BZ_TLS_CERT` / `BZ_TLS_KEY`, reloads when they change. |
| `off` | testing | Plain HTTP; refused on non-loopback addresses unless `BZ_ALLOW_PLAIN_HTTP=1`, and the pages then say the microphone will not work. |

Private access needs no open port at all: `tailscale serve --bg 7331` gives a trusted
HTTPS name inside a tailnet, and `ssh -L 7331:127.0.0.1:7331 server` works anywhere.

## Files on a server

| Path | What | Owner / mode |
|---|---|---|
| `/opt/beezilla/node/` | bundled Node.js 24 LTS (same major as Electron 42 on Windows) | root 0755 |
| `/opt/beezilla/app/` | staged runtime tree (`.output`, `scripts`, `bin`, `migrations`, `public`, prod `node_modules`) | root 0755 |
| `/opt/beezilla/app/linux/` | gateway, bridge, CLI and bundled tarball installer | root 0755 for directories |
| `/usr/bin/beezilla` | CLI (symlink) | root |
| `/etc/beezilla/beezilla.conf` | settings (listen address, TLS mode, public URL) — kept on upgrade | root:beezilla 0640 |
| `/etc/beezilla/secret.key` | key for keys at rest | root:beezilla 0640 |
| `/var/lib/beezilla/data/` | runtime data (PGlite, stores) — `BZ_DATA_DIR` | beezilla 0700 |
| `/var/lib/beezilla/gateway/` | owner, sessions, logs, device grant and update cache | beezilla 0700 |
| `/var/lib/beezilla/tls/` | generated certificates, private keys and ACME state | beezilla 0700 |
| `/usr/lib/systemd/system/beezilla.service` | the service | root |
| `/usr/lib/firewalld/services/beezilla.xml` | firewalld service definition (not enabled by default) | root |

## Packaging

- One staged tree (reusing `desktop/dist.mjs`'s production-closure staging) + the official
  Node.js 24 binary for `linux-x64` / `linux-arm64`. The build verifies downloaded Node.js
  and nFPM archives against the SHA-256 values pinned in `linux/runtime-pins.json`.
- Formats, per architecture (x86_64 and aarch64): `.rpm`, `.deb`, `.tar.gz`; plus
  `install.sh`, `SHA256SUMS` and a `linux.json` manifest (version, files, sizes, sha256).
- Staging removes the build-only Lightning CSS and Tailwind Oxide platform packages and
  checks that no native addons remain. PGlite uses WebAssembly. One build machine can
  produce every architecture by bundling the corresponding Node binary.
- Packages are built with nfpm (pinned release, checksum-verified download).
- Users and groups are created in package scripts (RPM ≥ 4.19 sysusers integration is not
  available on EL8/EL9). Upgrades keep `/etc/beezilla/*` (`config|noreplace`), removal
  keeps `/var/lib/beezilla`.
- Signing: RSA-4096/SHA-256 OpenPGP signatures (RHEL 9 rejects SHA-1 package signatures),
  done in the release step with a key that is never in the repository.

## Releases and the Download page

- Run `sudo beezilla update --apply` to verify and install the newest stable release
  with the appropriate package manager or the tarball installer.

- Linux releases do not touch the Windows feed (`desktop-channel` must keep exactly the exe,
  blockmap and `latest.yml`). Linux uses tags `linux-v<version>` and a fixed feed release
  `linux-channel` that holds the newest files and `linux.json`, uploaded manifest-last.
- `main` gets: `/api/buzzy/desktop-release?platform=linux` reading `linux.json`, and a Linux
  section on `/buzzy/download` (architecture-aware buttons, the one-line installer, checksums).

## What the research changed (570 searches, 2026-12-10)

- **AlmaLinux first, but not alone.** Among websites, W3Techs counts Ubuntu at 15.3%,
  Debian 5.0%, CentOS 0.9%, AlmaLinux 0.3% and Rocky 0.2% (2026-12-10). AlmaLinux leads
  among RHEL rebuilds and on cPanel-style hosting, so it is the first test target — but
  `.deb` and Ubuntu/Debian get the same care.
- **Node.js 24, not 26.** Official Node 22/24 Linux binaries need glibc ≥ 2.28 (EL8 and
  later); Node 27 builds move to glibc 2.34, which would drop AlmaLinux 8 (security
  support to 2029-05-31). Node 24 is supported upstream until 2028-04-30 and is what
  Electron 42 runs on Windows.
- **x86-64-v2 matters.** RHEL 10 and Rocky 10 require x86-64-v3 CPUs; AlmaLinux 10 also
  ships v2 builds for older hardware. Node's official binaries run on both.
- **Self-hosters use containers.** The selfh.st 2025 survey (4,081 answers) and others
  show near-universal container use at home, so the container files ship with v1 and the
  published image follows.
- **Prior installer bugs to avoid.** A 2026 installer missed AlmaLinux because it matched
  `alma`, not the literal `ID=almalinux`; native modules failed on EL8's GCC 8.5. Our
  install has no compile step and matches IDs exactly with `ID_LIKE` as fallback.
- **PGlite is one process, one connection.** Fine for one owner; a known PGlite issue
  (#1065, closed 2026-11-04) let a `transaction()` resolve before syncing a custom
  filesystem — our durability test kills the service mid-write and checks every
  acknowledged change survived. Large or shared installs will want PostgreSQL
  (`DATABASE_URL`), which the local runtime currently ignores — a follow-up for the
  runtime, not this layer.
- **Never `MemoryDenyWriteExecute=yes`** for a Node service: it breaks V8's JIT and
  WebAssembly (others removed it in 2026 for exactly that).

## Out of scope for v1 (next)

dnf/apt repositories with signed metadata and unattended upgrades · published container
image (the Containerfile/compose/Quadlet are included) ·
passkeys and TOTP · one-click account linking in the browser (authorization code + PKCE,
redirecting back to the server) next to the device code · a sandbox boundary (Landlock /
bubblewrap) for coding and browser jobs, which Windows does not have either ·
PostgreSQL (`DATABASE_URL`) for the local runtime · more than one person per server ·
marketplace one-clicks (DigitalOcean,
Hetzner, Proxmox community scripts, Unraid, TrueNAS, Umbrel, CasaOS) · Cockpit plugin.

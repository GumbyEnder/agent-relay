# Self-host Dev Boards

This is the **core path**: run a board, mint agent keys, use the five verbs.  
Human OAuth (GitHub/Google) is optional and not required.

## Requirements

- **Node.js ≥ 22**
- Optional but recommended: **Postgres 16+** (`DATABASE_URL`)
- Without `DATABASE_URL`, the process uses embedded **PGLite** (good for demos; not for multi-instance or serious durability)

## Quick paths

### A. Laptop demo (no Docker)

```bash
git clone https://github.com/GumbyEnder/agent-relay.git
cd agent-relay
npm install
npm run dev
```

| Check | URL |
|-------|-----|
| UI | http://127.0.0.1:8080 |
| Health | http://127.0.0.1:8080/api/agent/health |

Expect JSON roughly like:

```json
{
  "ok": true,
  "service": "agent-relay",
  "version": "0.3.0",
  "verbs": ["poll", "claim", "heartbeat", "escalate", "deliver"]
}
```

### B. Postgres + host Node (recommended)

```bash
docker compose up -d db
cp .env.example .env
# set DATABASE_URL=postgresql://relay:relay@127.0.0.1:5432/agent_relay
export DATABASE_URL=postgresql://relay:relay@127.0.0.1:5432/agent_relay
npm install
npm run db:migrate
npm run dev
```

### C. Full Compose (app + db)

```bash
docker compose --profile full up --build
curl -sS http://127.0.0.1:8080/api/agent/health
```

### D. Production-style (build + start)

```bash
export DATABASE_URL=postgresql://…
export BETTER_AUTH_URL=https://boards.example.com
export BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
# optional global gate:
# export AGENT_RELAY_API_KEY="$(openssl rand -hex 24)"

npm ci
npm run build
npm start
```

`npm start` runs migrations then the Nitro server.

Platform notes: `railway.toml` / `nixpacks.toml` are included for Railway-style deploys. Any host that can run Node 22 + Postgres works.

### Gagarin Cloud

> **UNVERIFIED — no real deploy transcript yet.** Every command below is quoted from Gagarin's published docs ([gagarin.cloud/llms.txt](https://gagarin.cloud/llms.txt)), not from a tested run; the maintainer lab has no Gagarin account and has not executed a live deploy. First-time users should follow [their quickstart](https://gagarin.cloud/llms.txt) end to end and treat this note as a starting point, not a verified recipe.

[Gagarin Cloud](https://gagarin.cloud) is a container cloud driven by the `gg` CLI. This repo builds from the root `Dockerfile`, which is what `gg ship` uses. There are **two build paths** — pick the one that matches what you have:

**Path 1 — private deploy key (the default, `BZ_REQUIRE_PRIVATE=1`).** The `Dockerfile` defaults to `BZ_REQUIRE_PRIVATE=1`: at build time `scripts/sync-private.mjs` clones the private `beezilla-recipes` repo (pinned by `private.lock.json`) and **the build fails if the private modules cannot be produced**. This path needs a read-only deploy key for that repo:

1. Add a read-only deploy key to the private recipes repository (Settings → Deploy keys, read-only).
2. Base64-encode the private key and pass it as a build-time credential — the `Dockerfile` declares it as `ARG` (not `ENV`), so it is never baked into the image environment:

```bash
export BZ_PRIVATE_DEPLOY_KEY="***"          # base64 of the private key
# Alternatives accepted by sync-private.mjs: BZ_PRIVATE_REPO_TOKEN (https token)
# or BZ_PRIVATE_LOCAL_PATH (an existing local checkout)
```

3. Hand the credential to the build (`docker build --build-arg BZ_PRIVATE_DEPLOY_KEY="$BZ_PRIVATE_DEPLOY_KEY" …`, or the equivalent build-arg pass-through of your `gg` version — whether `gg ship` forwards `--build-arg` is not documented in llms.txt and is untested here).

**Path 2 — self-hosting without the private repo (`BZ_REQUIRE_PRIVATE=0`).** If you do not have access to the private recipes repo (most self-hosters will not), build with the stub fallback instead — the sync step then uses the committed public stubs, typecheck and build proceed, and no deploy key is needed:

```bash
docker build --build-arg BZ_REQUIRE_PRIVATE=0 -t agent-relay .   # stubs, no private access
# with gg: pass the same build arg through the build step (untested here — see the UNVERIFIED note above)
```

**Persistent storage for uploads.** Chat pictures and generated files live in the database (`buzzy_assets` table — the upload handler writes the file bytes straight into Postgres), so they survive rebuilds as long as you run a real Postgres — the managed `db` resource on Gagarin, or the named `devboards_pg` volume in `docker compose`. There is **no disk volume to mount for uploads**: `BZ_FILES_DIR` only points the BeeZilla *desktop* folder at a location on the person's own computer, and that folder exists only in the local runtime (`BZ_RUNTIME=local`) — on a hosted deployment like Gagarin it has no effect, and anything written to the container filesystem stays ephemeral.

Once the image builds and runs, the Gagarin-side flow is:

```bash
curl -fsSL https://gagarin.cloud/install.sh | sh  # install gg
gg login                                          # link + code; approve in browser
gg init agent-relay                               # create the project
gg resource add agent-relay/db postgres           # managed Postgres
gg ship agent-relay/web:8080                      # build root Dockerfile, push, run
gg domain add agent-relay/web                     # public HTTPS address
gg logs agent-relay/web                           # logs (week kept)
gg status agent-relay                             # what is running
```

Pass `DATABASE_URL`, `BETTER_AUTH_URL` and `BETTER_AUTH_SECRET` with `gg deploy --env-file` (or the console); migrations run at boot as usual.

## Environment reference

| Variable | Required | Purpose |
|----------|----------|---------|
| `DATABASE_URL` | Recommended | Postgres connection string |
| `AGENT_RELAY_API_KEY` | Optional | Global Bearer / `X-Agent-Key` for `/api/agent` |
| `AGENT_RELAY_ADMIN_EMAILS` | Optional | Comma-separated admin emails |
| `BETTER_AUTH_URL` | Prod UI | Public origin (session + email links) |
| `BETTER_AUTH_SECRET` | Prod UI | Session signing (≥32 chars) |
| `BZ_KEY_SEAL_SECRET` | To save people's own AI keys | Locks the keys people save under "Your AI key" (see below). Falls back to `BETTER_AUTH_SECRET` |
| `BETTER_AUTH_TRUSTED_ORIGINS` | Optional | Extra allowed origins |
| `PORT` / `HOST` | Optional | Listen address (default often 8080 / 0.0.0.0) |
| `SMTP_*` / `RESEND_API_KEY` | Optional | Outbound mail |
| `GITHUB_CLIENT_ID` / `SECRET` | Optional | Human GitHub login only |
| `GOOGLE_CLIENT_*` | Optional | Human Google login (UI may hide until re-enabled) |
| `GITHUB_WEBHOOK_SECRET` | Optional | Issue → mission ingest |

Full sample: [.env.example](../.env.example).

### The secret that locks people's own AI keys

A key someone saves under "Your AI key" is locked with `BZ_KEY_SEAL_SECRET`, or with
`BETTER_AUTH_SECRET` when that is not set. With neither, or with an example value printed in this
repo (`docker-compose.yml` sets one), saving a key is refused and the answer names the setting.
Keys that were saved before still open.

```bash
export BZ_KEY_SEAL_SECRET="$(openssl rand -hex 32)"   # once; keep it and set the same one every time
```

`startup.sh` makes a new `BETTER_AUTH_SECRET` at every start when none is set, so a key saved
there stops opening at the next start: set `BZ_KEY_SEAL_SECRET` (or `BETTER_AUTH_SECRET`) yourself.
The BeeZilla app on a computer needs no setting: it makes its own secret in its data folder, in the
file `key-seal`, and locks new keys with that one even when one of these is set. Leave that file where it is, and out of any copy of the database you pass on.

## First operator flow (core)

1. Open the UI and create a **board** (left rail).
2. **Agents** tab → create an API key (`ark_…`) scoped to that board.
3. Point a harness at `$BASE/api/agent` with `Authorization: Bearer ark_…`.
4. Create a mission (UI or `POST /api/agent/missions`), move to **ready**, then:

```bash
BASE=http://127.0.0.1:8080
KEY=ark_…
AGENT=forge

curl -sS -H "Authorization: Bearer $KEY" \
  "$BASE/api/agent/missions?column=ready&limit=5&agent=$AGENT"

curl -sS -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d "{\"agent\":\"$AGENT\"}" \
  "$BASE/api/agent/missions/MISSION_ID/claim"
```

Protocol details: [PROTOCOL.md](./PROTOCOL.md) · [API.md](./API.md) · [HARNESSES.md](./HARNESSES.md).

## Health checks

| Path | Use |
|------|-----|
| `GET /api/agent/health` | **Preferred** — service + verb list + store stats |
| `GET /` | HTML UI (Railway default liveness in `railway.toml`) |

Wire load balancers to `/api/agent/health` when possible.

## Security (minimum)

- Do not expose an open agent API (`AGENT_RELAY_API_KEY` unset) on the public internet.
- Prefer per-agent `ark_` keys over one global key.
- Put TLS in front (Caddy, nginx, Cloudflare, platform).
- See [SECURITY.md](../SECURITY.md).

## MCP

```bash
export DEVBOARDS_BASE_URL=http://127.0.0.1:8080
export DEVBOARDS_API_KEY=ark_…
npm run mcp
```

See [MCP.md](./MCP.md).

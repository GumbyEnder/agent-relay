# Platform Admin host (separate Railway service)

Operator board UI stays on **app.devboards.ai**.  
Platform Admin (users, usage, cross-tenant ops) runs on **admin.devboards.ai**.

## Why separate

- Admin is cross-tenant; keep it off the daily operator chrome.
- Independent deploy/scale and tighter cookie / CORS scope per host.
- Same codebase and Postgres — different `DEVBOARDS_SURFACE` + domain.

## Railway

1. Duplicate the `agent-relay` service (or create `agent-relay-admin` from the same GitHub repo + branch).
2. On the **admin** service set:
   - `DEVBOARDS_SURFACE=admin`
   - `BETTER_AUTH_URL=https://admin.devboards.ai`
   - `BETTER_AUTH_TRUSTED_ORIGINS` includes `https://admin.devboards.ai`
   - Same `DATABASE_URL`, `BETTER_AUTH_SECRET`, `AGENT_RELAY_ADMIN_EMAILS`
3. On the **app** service set:
   - `DEVBOARDS_SURFACE=app` (or omit — default is app)
   - `ADMIN_PUBLIC_URL=https://admin.devboards.ai`
   - `BETTER_AUTH_URL=https://app.devboards.ai`
4. Attach custom domain `admin.devboards.ai` → admin service.
5. DNS CNAME `admin` → Railway as instructed in the domain UI.

## Behavior

| Host | Surface | UI |
|------|---------|-----|
| app.* | `app` | Operator board / Live / Agents |
| admin.* | `admin` | Platform Admin shell only |

Hostname `admin.*` also forces admin surface if env is missing (dev convenience).

## Auth

Email/password (and future OAuth) use Better Auth on each host. Prefer signing in on the admin host for admin work. Seed admin: `devboards@devboards.ai` (role admin).

Sessions are **host-scoped** (the cookie carries no `Domain` attribute), so signing in on
`admin.devboards.ai` does not sign you in on `app.devboards.ai`, and vice versa. That is
intended; the admin header says "(separate sign-in)" so it does not read as a bug.

### `BETTER_AUTH_URL` must be a complete URL

Better Auth builds every magic-link/OAuth redirect from `BETTER_AUTH_URL`. If the variable is
empty, or is not a parseable URL, Better Auth falls back to the request host, and links sent by
email land on `<service>.up.railway.app` instead of the brand host — the operator clicks the
link, ends up signed in on the Railway domain, and the custom domain then looks "signed in but
empty". On 2026-11-30 both services carried the literal string `https:...s.ai` (a redacted
snippet pasted into the variable) and produced exactly that.

Check after any env change, on **both** services:

```bash
curl -sS -o /dev/null -w '%{redirect_url}\n' \
  "https://admin.devboards.ai/api/auth/magic-link/verify?token=bogus&callbackURL=%2F"
# want: https://admin.devboards.ai/?error=INVALID_TOKEN
# bad:  https://agent-relay-admin-production.up.railway.app/?error=INVALID_TOKEN
```

## Ship gate

`main` requires the `verify` check (typecheck + build + engine tests + UI probes) and resolved
conversations, with **0 required approvals** — the repo is worked by one owner, so an approval
rule only pushed merges through `--admin`, which bypasses CI entirely. CI green is the gate.


## APIs (admin role / `manage_roles`)

- `GET /api/agent/admin/users`
- `GET /api/agent/admin/usage?range=7d`
- `POST /api/agent/roles` `{ userId, role, email? }`

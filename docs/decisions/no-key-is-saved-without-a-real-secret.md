# No key is saved without a real secret

**Date:** 2026-12-24 · **Status:** implementation choice

**Why:** a person's own AI key, and the app's key to its cloud account, are sealed before they are
stored. Where no secret was set, they were sealed with a constant printed in this repository. The app
on a computer always did that, and `docker-compose.yml` sets a printed value too.

**Decision:**

1. **A printed value is not a secret.** New keys are sealed with `BZ_KEY_SEAL_SECRET`,
   `BETTER_AUTH_SECRET` or `AUTH_SECRET`, the first that is set and not printed in this repository.
2. **The app makes its own, and uses it first.** The app on a computer writes a random secret once, to
   `key-seal` in `BZ_DATA_DIR`, readable by its owner only, and never replaces it. It comes before the
   settings above, because the app is started with whatever the shell had set, and a key locked with a
   secret meant for something else would not open at the next start without it. The settings count
   there only when the file can't be made or read.
3. **With no secret, saving is refused.** Nothing is stored, and the answer names the setting to add (in
   the app, the file). Linking a computer is refused before the cloud is asked.
4. **Old keys still open.** Opening tries each secret that is set, the app's own, then the printed ones.
   Nothing already saved is rewritten, so an old key stays sealed the old way until it is entered again.

**Limits:** the app's secret protects a database that is copied without that file, not a copy of the whole
folder or a computer someone else controls. A key saved by the app from now on does not open in an older
version of it.

**In the code:** `src/lib/buzzy/userKeys.ts`; `docs/SELF_HOST.md` and `.env.example` for whoever runs it.
**Checks:** `scripts/test-sweep-key-seal.ts`.

**Supersedes:** nothing.

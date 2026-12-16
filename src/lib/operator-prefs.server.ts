/**
 * The one door into `ar_operator_prefs` — the console's per-account operator
 * preferences row (JSONB `prefs` column).
 *
 * Why this module exists: BeeZilla's model controls live in that same row
 * (`modelPreference`, `provider`, `localOnly`, `budgetCapCents`), and until this
 * file existed `src/lib/buzzy/modelPrefs.ts` issued the SQL itself. That made the
 * product boundary leak — a consumer-side file naming a console table — and it is
 * exactly the kind of coupling that quietly turns two products into one again.
 *
 * The rule now, enforced by `scripts/check-buzzy-boundary.mjs`:
 *   - nothing under `src/lib/buzzy/` names an `ar_*` table;
 *   - `src/lib/buzzy/` may import only the modules on that script's allowlist,
 *     and this module is one of them.
 *
 * So the table name lives here, in console code, behind a function whose contract
 * is "the account's prefs object, or {} when there is no row". Callers keep their
 * own validation; this only reads.
 */

import type { Sql } from "@/lib/db";

/** The raw `prefs` object for one account. Empty object when there is no row. */
export async function readOperatorPrefsRow(
  sql: Sql,
  userId: string,
): Promise<Record<string, unknown>> {
  const rows = (await sql`
    select prefs from ar_operator_prefs where user_id = ${userId} limit 1
  `) as Array<{ prefs: unknown }>;

  const raw = rows[0]?.prefs;
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/**
 * Merge a validated patch into the account's prefs object.
 *
 * Merge, not replace: the same row carries console settings this product does
 * not own, so a blind write would delete an operator's other preferences. A
 * value of `null` deletes that key rather than storing null, so "cleared" and
 * "set to the string null" cannot be confused later.
 *
 * Callers validate first (`validateModelPrefsPatch`); this only persists.
 */
export async function writeOperatorPrefsPatch(
  sql: Sql,
  userId: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const current = await readOperatorPrefsRow(sql, userId);
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }

  // One statement, so a reader never sees a half-written object. `prefs` is the
  // only column this product may touch; the row's other columns belong to the
  // console.
  await sql`
    insert into ar_operator_prefs (user_id, prefs)
    values (${userId}, ${JSON.stringify(next)}::jsonb)
    on conflict (user_id) do update set prefs = ${JSON.stringify(next)}::jsonb
  `;

  return next;
}

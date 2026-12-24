/**
 * BZ-F043 — read the operator's saved model controls for one turn.
 *
 * The controls live in the console's per-account preferences row. This module
 * never names that table: it asks `@/lib/operator-prefs.server` for the object,
 * so the consumer side stays free of `ar_*` schema knowledge (see the boundary
 * check in scripts/check-buzzy-boundary.mjs). Everything read here is
 * ownership-scoped to the `userId` the turn already resolved — a turn for one
 * account cannot read another's.
 *
 * Validation is deliberate: a stored value that the running policy does not
 * recognise is NOT passed through. It degrades to `value` and reports why, so a
 * stale pref or a hand-edited row leaves a trace instead of quietly changing
 * which model answers.
 */

import type { Sql } from "@/lib/db";
import { readOperatorPrefsRow, writeOperatorPrefsPatch } from "@/lib/operator-prefs.server";
import type { ModelPreference } from "./modelPolicy";


/** The preferences the running policy understands. Keep in step with modelPolicy. */
export const KNOWN_PREFERENCES: readonly ModelPreference[] = [
  "value",
  "faster",
  "thorough",
  "cheapest",
] as const;

export interface ModelPrefs {
  preference: ModelPreference;
  /** "stored" when the saved value was used; "default" when it was absent or rejected. */
  preferenceSource: "stored" | "default";
  /** Set only when a stored value was rejected. Human-readable, for the audit record. */
  degradation?: string;
  provider?: string;
  localOnly: boolean;
  budgetCapCents?: number;
  /** Spend already recorded this calendar month, in cents. */
  spentCents: number;
  /**
   * Assistant turns and nested completions this month that carry no price (the
   * gateway published none for that model). They are NOT free — `spentCents` simply cannot count them,
   * and a screen that shows £0.00 without this number is making a false claim.
   */
  unpricedTurns: number;
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function asNumber(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

export async function readModelPrefs(sql: Sql, userId: string): Promise<ModelPrefs> {
  const prefs = await readOperatorPrefsRow(sql, userId);

  const stored = asString(prefs.modelPreference);
  let preference: ModelPreference = "value";
  let preferenceSource: ModelPrefs["preferenceSource"] = "default";
  let degradation: string | undefined;

  if (stored) {
    const hit = KNOWN_PREFERENCES.find((p) => p === stored);
    if (hit) {
      preference = hit;
      preferenceSource = "stored";
    } else {
      degradation = `stored modelPreference "${stored}" is not recognised by policy mp-1.1.0 — used the default (value)`;
    }
  }

  // Final replies are priced in the transcript; bot-to-bot calls have their own
  // capability-ledger rows, including when the parent turn never saved a reply.
  // Only those nested rows belong here: other inference rows already represent
  // the outer turn and counting them again would double charge it.
  const spendRows = (await sql`
    select coalesce(sum(cost_usd), 0) as usd,
           count(*) filter (where cost_usd is null and is_completion) as unpriced
    from (
      select cost_usd, role = 'assistant' as is_completion
      from buzzy_chat_messages
      where user_id = ${userId}
        and created_at >= date_trunc('month', now())
      union all
      select cost_usd, true as is_completion
      from bz_usage
      where user_id = ${userId}
        and scope = 'inference' and status = 'ok'
        and code in ('ask_bzilla', 'ask_agent', 'advocate')
        and created_at >= date_trunc('month', now())
    ) completions
  `) as Array<{ usd: unknown; unpriced: unknown }>;
  const usd = asNumber(spendRows[0]?.usd) ?? 0;
  const unpricedTurns = Math.max(0, Math.trunc(asNumber(spendRows[0]?.unpriced) ?? 0));

  const cap = asNumber(prefs.budgetCapCents);

  return {
    preference,
    preferenceSource,
    ...(degradation ? { degradation } : {}),
    provider: asString(prefs.provider),
    localOnly: prefs.localOnly === true,
    ...(cap !== undefined && cap > 0 ? { budgetCapCents: cap } : {}),
    spentCents: Math.max(0, Math.round(usd * 100)),
    unpricedTurns,
  };
}

/** Validate a client-supplied patch before it is written to the prefs row. */
export function validateModelPrefsPatch(
  patch: Record<string, unknown>,
): { ok: true; clean: Record<string, unknown> } | { ok: false; error: string } {
  const clean: Record<string, unknown> = {};

  if ("modelPreference" in patch) {
    const v = patch.modelPreference;
    if (v === null || v === "") {
      clean.modelPreference = null;
    } else {
      const s = asString(v);
      if (!s || !KNOWN_PREFERENCES.some((p) => p === s)) {
        return {
          ok: false,
          error: `modelPreference must be one of ${KNOWN_PREFERENCES.join(", ")}`,
        };
      }
      clean.modelPreference = s;
    }
  }

  if ("provider" in patch) {
    const s = asString(patch.provider);
    clean.provider = s ?? null;
  }

  if ("localOnly" in patch) {
    if (typeof patch.localOnly !== "boolean") {
      return { ok: false, error: "localOnly must be a boolean" };
    }
    clean.localOnly = patch.localOnly;
  }

  if ("budgetCapCents" in patch) {
    const v = patch.budgetCapCents;
    if (v === null) {
      clean.budgetCapCents = null;
    } else {
      const n = asNumber(v);
      if (n === undefined || n < 0 || !Number.isInteger(n)) {
        return { ok: false, error: "budgetCapCents must be a non-negative integer number of cents" };
      }
      clean.budgetCapCents = n;
    }
  }

  return { ok: true, clean };
}

/**
 * Validate and persist a patch, then return what the account now reads back.
 *
 * The read-back is the answer, not the patch: the same function that decides a
 * turn's model (`readModelPrefs`) is what the caller is handed, so the panel
 * cannot show a preference the chat loop would ignore. Clearing a control writes
 * `null`, which the prefs writer treats as "delete the key" — the control then
 * reports itself as a default, which is what it actually is.
 */
export async function writeModelPrefs(
  sql: Sql,
  userId: string,
  patch: Record<string, unknown>,
): Promise<{ ok: true; prefs: ModelPrefs } | { ok: false; error: string }> {
  const checked = validateModelPrefsPatch(patch);
  if (!checked.ok) return checked;
  if (Object.keys(checked.clean).length === 0) {
    return { ok: false, error: "No known setting in the request" };
  }

  await writeOperatorPrefsPatch(sql, userId, checked.clean);
  return { ok: true, prefs: await readModelPrefs(sql, userId) };
}

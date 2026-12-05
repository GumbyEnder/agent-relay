/**
 * Buzzy — account-scoped business profile (BZ-F001).
 *
 * Decision (recorded): REUSE `buzzy_user_memory` — no new table. The topology
 * map (§1i, §2) defaults to reuse; the profile is a set of confirmed
 * preferences keyed to the verified user id, exactly what the slot store is
 * for. Profile rows are stored with `job_id = NULL` (account-scoped, not
 * job-scoped) and a `profile_` key prefix so they never collide with the
 * question/statement slots (which are job-scoped).
 *
 * Ownership: every read/write is scoped to the server-resolved `userId`
 * (Better Auth `"user"."id"`). A different account can never see or mutate
 * another business's profile/defaults.
 *
 * Deliberately NOT inferred: tax jurisdiction, licenses, or customer consent.
 * The field set is fixed and closed; the save path rejects any key outside it,
 * so nothing auto-populates those from an address or a chat hint.
 *
 * Reuse semantics: "defaults" ARE the profile. When starting a project the
 * owner picks which saved defaults to copy into that job; the copy is a
 * snapshot written to the job's memory rows. Editing the profile later does
 * NOT rewrite values already copied into a job (and never touches approved
 * documents).
 */

import type { Sql } from "@/lib/db";

/** A single editable profile field, in plain business language (no jargon). */
export interface ProfileField {
  id: string;
  label: string;
  hint: string;
}

/** The closed set of profile fields. No tax/license/consent fields exist. */
export const PROFILE_FIELDS: ProfileField[] = [
  {
    id: "business_name",
    label: "Business name",
    hint: "What your business is called.",
  },
  {
    id: "primary_activity",
    label: "What your business does",
    hint: "One or two lines on the main work you take on.",
  },
  {
    id: "audience",
    label: "Who you serve",
    hint: "The customers or clients you work with.",
  },
  {
    id: "tone",
    label: "How you like to sound",
    hint: "Friendly, formal, direct — however you want BeeZilla to write.",
  },
  {
    id: "brand_notes",
    label: "Brand notes",
    hint: "Anything that should always be true about how your business is presented.",
  },
  {
    id: "constraints",
    label: "Recurring constraints",
    hint: "Rules that come up again and again — things you always want included or avoided.",
  },
];

/** Storage key prefix for account-scoped profile rows (job_id = NULL). */
export const PROFILE_PREFIX = "profile_";

/** Human-friendly aliases → canonical field ids (dogfood B12). */
const PROFILE_ALIASES: Record<string, string> = {
  activity: "primary_activity",
};

export const PROFILE_KEYS: ReadonlySet<string> = new Set(
  PROFILE_FIELDS.map((f) => f.id),
);

/** A profile value plus its origin (who/when it was set). */
export interface ProfileValue {
  value: string;
  /** Always "you set this" — only the account owner can set their profile. */
  origin: string;
  updatedAt: string | null;
}

export interface Profile {
  /** field id -> value + origin. Only fields the owner has set are present. */
  fields: Record<string, ProfileValue>;
  hasProfile: boolean;
}

function profileKey(id: string): string {
  return `${PROFILE_PREFIX}${id}`;
}

/**
 * Read the account-scoped profile for `userId`. Rows are stored with
 * `job_id = NULL`; the NULL-safe match keeps them distinct from job slots.
 */
export async function getProfile(sql: Sql, userId: string): Promise<Profile> {
  const rows = await sql.query<{ key: string; value: string; updated_at: string | null }>(
    `SELECT key, value, updated_at FROM buzzy_user_memory
     WHERE user_id = $1 AND job_id IS NULL AND key LIKE $2
     ORDER BY key`,
    [userId, `${PROFILE_PREFIX}%`],
  );
  const fields: Record<string, ProfileValue> = {};
  for (const r of rows) {
    const id = r.key.slice(PROFILE_PREFIX.length);
    if (!PROFILE_KEYS.has(id)) continue; // never surface unknown/foreign keys
    fields[id] = { value: r.value, origin: "you set this", updatedAt: r.updated_at };
  }
  return { fields, hasProfile: Object.keys(fields).length > 0 };
}

/**
 * Save profile fields for `userId`. Only keys in the closed PROFILE_KEYS set
 * are persisted; anything else (e.g. tax/license/consent) is rejected and
 * returned in `rejected` — never stored, never inferred.
 */
export async function saveProfile(
  sql: Sql,
  userId: string,
  values: Record<string, unknown>,
): Promise<{ saved: string[]; rejected: string[] }> {
  const saved: string[] = [];
  const rejected: string[] = [];
  for (const [rawId, raw] of Object.entries(values)) {
    const id = PROFILE_ALIASES[rawId] ?? rawId;
    if (!PROFILE_KEYS.has(id)) {
      rejected.push(rawId); // report the id the caller used, not the canonical one
      continue;
    }
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    // NOTE: profile rows store job_id = NULL. Postgres treats NULLs as distinct
    // under a plain UNIQUE constraint, so ON CONFLICT (user_id, job_id, key)
    // never matches for a NULL job_id. Delete-then-insert guarantees one row
    // per profile key (account-scoped) instead of accumulating duplicates.
    await sql.query(
      `DELETE FROM buzzy_user_memory WHERE user_id = $1 AND job_id IS NULL AND key = $2`,
      [userId, profileKey(id)],
    );
    if (!value) { saved.push(id); continue; }
    await sql.query(
      `INSERT INTO buzzy_user_memory (user_id, job_id, key, value)
       VALUES ($1, NULL, $2, $3)`,
      [userId, profileKey(id), value],
    );
    saved.push(id);
  }
  return { saved, rejected };
}

// ── Brand kit (CR-45) ────────────────────────────────────────────────────
//
// The brand kit is the same store as the profile: account-scoped rows in
// `buzzy_user_memory` (job_id = NULL), under `profile_brand_*` keys. It is NOT
// a second table and NOT a memory fact — it is a closed, validated shape that
// the renderer can apply to a document and the profile UI can edit.
//
// One kit per account is the unit today ("one brand kit per company, per
// account when there is no company" — the company tab is a later consumer; the
// keys carry no company id yet, so a company kit lands as a follow-up rather
// than a second store).
//
// Deliberately NOT stored: generated logos, gradients, palettes derived from an
// image. The logo is a reference to a file the person already uploaded to their
// Library — the kit never invents one.

/** The closed shape of a brand kit. Empty strings never enter it. */
export interface BrandKit {
  /** `buzzy_assets.id` of an image already on this account, or null. */
  logoAssetId: string | null;
  /** 1–4 `#rrggbb` colours, in the order the person set them. */
  colors: string[];
  headingFont: string | null;
  bodyFont: string | null;
  /** One short note on voice, e.g. "warm, plain, no exclamation marks". */
  voice: string | null;
}

/** The logo as the profile UI needs it back (a name and a served address). */
export interface BrandKitLogo {
  id: string;
  url: string;
  name: string;
}

/** What a renderer is allowed to apply. Structural twin of artifact's DocumentBrand. */
export interface RenderBrand {
  colors: string[];
  headingFont: string | null;
  bodyFont: string | null;
}

export const BRAND_PREFIX = `${PROFILE_PREFIX}brand_`;
export const MAX_BRAND_COLORS = 4;
export const MAX_BRAND_FONT = 80;
export const MAX_BRAND_VOICE = 280;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export const EMPTY_BRAND_KIT: BrandKit = {
  logoAssetId: null,
  colors: [],
  headingFont: null,
  bodyFont: null,
  voice: null,
};

export function isBrandKitEmpty(kit: BrandKit): boolean {
  return (
    !kit.logoAssetId &&
    kit.colors.length === 0 &&
    !kit.headingFont &&
    !kit.bodyFont &&
    !kit.voice
  );
}

const BRAND_KEY = {
  logo: `${BRAND_PREFIX}logo`,
  color: (i: number) => `${BRAND_PREFIX}color_${i + 1}`,
  headingFont: `${BRAND_PREFIX}font_heading`,
  bodyFont: `${BRAND_PREFIX}font_body`,
  voice: `${BRAND_PREFIX}voice`,
};

/**
 * Read the account's brand kit. A missing kit is an empty kit — never an error,
 * because "no brand" is the normal state and the renderer must fall back.
 */
export async function getBrandKit(sql: Sql, userId: string): Promise<BrandKit> {
  const rows = await sql.query<{ key: string; value: string }>(
    `SELECT key, value FROM buzzy_user_memory
     WHERE user_id = $1 AND job_id IS NULL AND key LIKE $2
     ORDER BY key`,
    [userId, `${BRAND_PREFIX.replace(/_/g, "\\_")}%`],
  );
  const kit: BrandKit = { ...EMPTY_BRAND_KIT, colors: [] };
  const colors: string[] = [];
  for (const r of rows) {
    const id = r.key.slice(BRAND_PREFIX.length);
    if (id === "logo") kit.logoAssetId = /^\d+$/.test(r.value) ? r.value : null;
    else if (id === "font_heading") kit.headingFont = r.value || null;
    else if (id === "font_body") kit.bodyFont = r.value || null;
    else if (id === "voice") kit.voice = r.value || null;
    else if (/^color_[1-4]$/.test(id) && HEX_COLOR.test(r.value)) colors.push(r.value);
  }
  kit.colors = colors.slice(0, MAX_BRAND_COLORS);
  return kit;
}

/** The logo row, only when it is still this account's image. Else null. */
export async function getBrandKitLogo(
  sql: Sql,
  userId: string,
  kit: BrandKit,
): Promise<BrandKitLogo | null> {
  if (!kit.logoAssetId) return null;
  const rows = await sql.query<{ id: number | string; filename: string; content_type: string | null }>(
    `SELECT id, filename, content_type FROM buzzy_assets
     WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [Number(kit.logoAssetId), userId],
  );
  const row = rows[0];
  if (!row || !/^image\//.test(row.content_type ?? "")) return null;
  return { id: String(row.id), url: `/api/buzzy/assets/${row.id}`, name: row.filename };
}

function cleanFont(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // A font name ends up inside a style attribute and a docx run: drop control
  // characters and the punctuation that could break either, rather than
  // stripping it later in two different places.
  // eslint-disable-next-line no-control-regex
  const withoutControl = raw.replace(/[\u0000-\u001f\u007f]/g, " ");
  const v = withoutControl
    .replace(/[<>"'`&;{}\\]/g, "")
    .trim()
    .slice(0, MAX_BRAND_FONT)
    .trim();
  return v || null;
}

/**
 * Save the account's brand kit. Validates before writing anything: an unknown
 * colour, a fifth colour, a logo that is not this account's image, or a voice
 * note over the limit is refused as a whole (`ok:false`) — a half-saved kit
 * would quietly render the wrong brand.
 *
 * Sending an empty kit removes every brand row (the person cleared it), which
 * is how the renderer goes back to today's defaults.
 */
export async function saveBrandKit(
  sql: Sql,
  userId: string,
  raw: unknown,
): Promise<{ ok: true; kit: BrandKit; removed: boolean } | { ok: false; error: string }> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "The brand kit must be an object." };
  }
  const input = raw as Record<string, unknown>;

  // Colours: 1–4 hex values, in order, deduped, lowercased.
  const rawColors = input.colors === undefined || input.colors === null ? [] : input.colors;
  if (!Array.isArray(rawColors)) {
    return { ok: false, error: "Colours must be a list." };
  }
  const colors: string[] = [];
  for (const c of rawColors) {
    if (c === null || c === undefined || c === "") continue;
    if (typeof c !== "string" || !HEX_COLOR.test(c.trim())) {
      return { ok: false, error: `“${String(c)}” is not a colour like #1F6FEB.` };
    }
    const v = c.trim().toLowerCase();
    if (!colors.includes(v)) colors.push(v);
  }
  if (colors.length > MAX_BRAND_COLORS) {
    return { ok: false, error: `Use at most ${MAX_BRAND_COLORS} colours.` };
  }

  // Logo: a file already in this account's Library, and an image.
  let logoAssetId: string | null = null;
  const rawLogo = input.logoAssetId;
  if (rawLogo !== undefined && rawLogo !== null && rawLogo !== "") {
    const id = String(rawLogo).trim();
    if (!/^\d+$/.test(id)) return { ok: false, error: "That logo is not a Library picture." };
    const rows = await sql.query<{ content_type: string | null }>(
      `SELECT content_type FROM buzzy_assets WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [Number(id), userId],
    );
    if (!rows.length || !/^image\//.test(rows[0].content_type ?? "")) {
      return { ok: false, error: "That logo is not a picture in your Library." };
    }
    logoAssetId = id;
  }

  const voiceRaw = typeof input.voice === "string" ? input.voice.trim() : "";
  if (voiceRaw.length > MAX_BRAND_VOICE) {
    return { ok: false, error: `Keep the voice note under ${MAX_BRAND_VOICE} characters.` };
  }

  const kit: BrandKit = {
    logoAssetId,
    colors,
    headingFont: cleanFont(input.headingFont),
    bodyFont: cleanFont(input.bodyFont),
    voice: voiceRaw || null,
  };

  // Same NULL-safe delete-then-insert as saveProfile: a NULL job_id never
  // matches ON CONFLICT, so replacing means clearing every brand key and then
  // inserting whatever the kit now holds. The pattern escapes `_` so only the
  // brand keys are touched (LIKE would otherwise treat it as a wildcard).
  await sql.query(
    `DELETE FROM buzzy_user_memory WHERE user_id = $1 AND job_id IS NULL AND key LIKE $2`,
    [userId, `${BRAND_PREFIX.replace(/_/g, "\\_")}%`],
  );

  if (isBrandKitEmpty(kit)) {
    return { ok: true, kit, removed: true };
  }

  const writes: Array<[string, string]> = [];
  if (kit.logoAssetId) writes.push([BRAND_KEY.logo, kit.logoAssetId]);
  kit.colors.forEach((c, i) => writes.push([BRAND_KEY.color(i), c]));
  if (kit.headingFont) writes.push([BRAND_KEY.headingFont, kit.headingFont]);
  if (kit.bodyFont) writes.push([BRAND_KEY.bodyFont, kit.bodyFont]);
  if (kit.voice) writes.push([BRAND_KEY.voice, kit.voice]);
  for (const [key, value] of writes) {
    await sql.query(
      `INSERT INTO buzzy_user_memory (user_id, job_id, key, value) VALUES ($1, NULL, $2, $3)`,
      [userId, key, value],
    );
  }
  return { ok: true, kit, removed: false };
}

/**
 * What a renderer may apply, or `undefined` when there is nothing to apply.
 * `undefined` is the contract that keeps an un-branded document byte-identical
 * to the pre-CR-45 output: the renderer adds no style block at all.
 */
export function brandForRender(kit: BrandKit): RenderBrand | undefined {
  if (!kit.colors.length && !kit.headingFont && !kit.bodyFont) return undefined;
  return { colors: kit.colors, headingFont: kit.headingFont, bodyFont: kit.bodyFont };
}

/**
 * Copy selected saved defaults (profile fields) into a job's memory rows so
 * they become part of that job's context. This is a snapshot: the job's copy
 * is independent of later profile edits.
 */
export async function reuseDefaults(
  sql: Sql,
  userId: string,
  jobId: string,
  keys: string[],
): Promise<{ reused: string[]; skipped: string[] }> {
  const profile = await getProfile(sql, userId);
  const reused: string[] = [];
  const skipped: string[] = [];
  for (const id of keys) {
    if (!PROFILE_KEYS.has(id)) {
      skipped.push(id);
      continue;
    }
    const pv = profile.fields[id];
    if (!pv) {
      skipped.push(id); // no saved default to reuse
      continue;
    }
    await sql.query(
      `INSERT INTO buzzy_user_memory (user_id, job_id, key, value)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, job_id, key)
       DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [userId, jobId, profileKey(id), pv.value],
    );
    reused.push(id);
  }
  return { reused, skipped };
}

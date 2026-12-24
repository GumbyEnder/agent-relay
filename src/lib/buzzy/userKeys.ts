/**
 * The person's own AI key, in the cloud version too.
 *
 * Owner, 2026-11-18: "Even on the cloud mode, I need to be able to put in my own API
 * key." A key is saved per account, sealed with AES-256-GCM, and used for that
 * account's chat turns through withLlmOverride() (llm.ts). The page never gets the
 * key back: it sees only the provider address, the model and the last four
 * characters, so a stolen page or log line cannot leak it.
 *
 * Any OpenAI-compatible endpoint works (OpenRouter, OpenAI, Together, Groq, a
 * self-hosted server…). Only https addresses are accepted, plus localhost for a
 * desktop runtime — a key must never travel in clear text.
 *
 * What a key is sealed with: the install's own secret (sealSource below). Without one, or with
 * one that is printed in this repo, no key is saved.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { constants, copyFileSync, linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import type { Sql } from "@/lib/db";
import { isLocalRuntime } from "./cloudSync";
import type { LlmOverride } from "./llm";

/** Ready-made addresses for the common providers; "custom" takes any https URL. */
export const KEY_PROVIDERS: Record<string, { label: string; baseUrl: string }> = {
  openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  groq: { label: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  together: { label: "Together", baseUrl: "https://api.together.xyz/v1" },
};

/**
 * Secrets anyone can read in this repo: the constant keys were sealed with where none was set,
 * and the example values of docker-compose.yml, .env.example and startup.sh. No key is sealed
 * with one of these any more; what was sealed with one before still opens.
 */
const PRINTED_SECRETS: readonly string[] = [
  "beezilla-dev-key-seal-not-for-prod",
  "local-compose-only-change-me-in-prod-32b",
  "generate-a-long-random-string-at-least-32-chars",
  "change-me-to-a-long-random-string",
  "local-dev-only-change-me-in-prod-fixeddevsecret0123456789abcdef",
];

/** The secrets set for this install, the one that counts first. */
function setSecrets(): string[] {
  return [process.env.BZ_KEY_SEAL_SECRET, process.env.BETTER_AUTH_SECRET, process.env.AUTH_SECRET]
    .map((s) => s?.trim() ?? "").filter(Boolean);
}

/**
 * The Linux server hands the runtime a secret made from its own key (linux/gateway.mjs). That key is not in the
 * data folder, so a backup without the secrets opens nothing. It is there at every start, so it counts first.
 */
const fromTheGateway = (): string | null => (isLocalRuntime() && process.env.BZ_SEAL_KEY?.trim()) || null;

/** Where the app on a computer keeps the secret it made for itself (null on the website). */
function installSecretFile(): string | null {
  const dir = isLocalRuntime() ? process.env.BZ_DATA_DIR?.trim() : "";
  return dir ? join(dir, "key-seal") : null;
}

/**
 * The app's own secret: random, one per install, in a file only its owner may read. `make`
 * creates it when there is none; two processes at once keep the first one's. A file that can't
 * be read, or doesn't hold a whole secret, gives null and is never replaced. This protects a
 * database that is copied or exported without the file, not a computer someone else controls.
 */
function installSecret(make: boolean): string | null {
  const file = installSecretFile();
  if (!file) return null;
  const read = () => /^[\w-]{43}$/.exec(readFileSync(file, "utf8").trim())?.[0] ?? null;
  try {
    return read();
  } catch (e) {
    if (!make || (e as NodeJS.ErrnoException).code !== "ENOENT") return null;
  }
  // Written whole under another name first, so nobody ever reads half a secret. Taking its own
  // name fails when one is there already; a disk without links gets a copy, on the same terms.
  const draft = `${file}.${randomBytes(6).toString("hex")}`;
  try {
    writeFileSync(draft, randomBytes(32).toString("base64url") + "\n", { mode: 0o600, flag: "wx", flush: true });
    try { linkSync(draft, file); } catch { copyFileSync(draft, file, constants.COPYFILE_EXCL); }
  } catch { /* another process made it first, or nothing can be written: the file says which */ }
  try { rmSync(draft, { force: true }); } catch { /* a leftover draft locks nothing */ }
  try { return read(); } catch { return null; }
}

/**
 * What new keys are sealed with, or null when this install has no secret of its own. The app on a
 * computer uses its own file first: what starts it passes the shell's settings on, and a secret
 * that happened to be set there may be gone at the next start. The website has only its settings.
 */
function sealSource(): string | null {
  return fromTheGateway() ?? installSecret(true) ?? setSecrets().find((s) => !PRINTED_SECRETS.includes(s)) ?? null;
}

/** Can a key be kept here at all? Asked before one is taken in or asked for. */
export function canSeal(): boolean {
  return sealSource() !== null;
}

/** Why a key can't be kept here, and what to do about it. */
export function noSealWords(): string {
  if (!isLocalRuntime()) {
    return "Keys can't be saved here yet: this BeeZilla has no secret of its own to lock them with. Whoever runs it can set BZ_KEY_SEAL_SECRET to a long random value and start it again.";
  }
  const file = installSecretFile();
  return "Keys can't be saved on this computer yet: BeeZilla couldn't make or read the file it locks them with" +
    (file ? ` (${file}). Check that BeeZilla may write there, then try again.` : ", because it wasn't told its folder (BZ_DATA_DIR).");
}

export class NoSealSecret extends Error {
  code = "no_seal_secret";
  constructor() { super(noSealWords()); }
}

const sealKey = (raw: string) => createHash("sha256").update("bz-user-ai-key:" + raw, "utf8").digest();

/** Seal a secret. Format: v1.<iv>.<tag>.<ciphertext>, base64url. Throws NoSealSecret (see canSeal). */
export function sealSecret(secret: string): string {
  const raw = sealSource();
  if (!raw) throw new NoSealSecret();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(raw), iv);
  const ct = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

/** Opens a sealed secret and says what it was sealed with: this install's own secret, or one that is printed in this repo. */
function unseal(sealed: string | null | undefined): { secret: string; how: "own" | "printed" } | null {
  if (!sealed || !sealed.startsWith("v1.")) return null;
  const parts = sealed.split(".");
  if (parts.length !== 4) return null;
  for (const raw of [fromTheGateway(), ...setSecrets(), installSecret(false), ...PRINTED_SECRETS]) {
    if (!raw) continue;
    try {
      const decipher = createDecipheriv("aes-256-gcm", sealKey(raw), Buffer.from(parts[1]!, "base64url"));
      decipher.setAuthTag(Buffer.from(parts[2]!, "base64url"));
      const secret = Buffer.concat([decipher.update(Buffer.from(parts[3]!, "base64url")), decipher.final()]).toString("utf8");
      return { secret, how: PRINTED_SECRETS.includes(raw) ? "printed" : "own" };
    } catch { /* not sealed with this one */ }
  }
  return null;
}

/**
 * Open a sealed secret, or null when it is missing, tampered with or sealed elsewhere. Tries
 * every secret this install has or had by default, so setting a new one locks nobody out.
 */
export function openSecret(sealed: string | null | undefined): string | null {
  return unseal(sealed)?.secret ?? null;
}

/** How well a saved secret is locked, without handing it out: "shut" when it doesn't open here (safetyCheck.ts). */
export function sealState(sealed: string | null | undefined): "own" | "printed" | "shut" {
  return unseal(sealed)?.how ?? "shut";
}

/**
 * Whether an address on this machine or its private network may be used. Only a
 * local runtime (the desktop app, or a deployment whose own model is local) may: on
 * the cloud, a "provider address" of http://127.0.0.1:… or 10.x.x.x would make the
 * server call its own private services with whatever the person typed (SSRF).
 */
function allowPrivate(): boolean {
  if (isLocalRuntime()) return true;
  if ((process.env.BZ_ALLOW_LOCAL_AI_KEY_URL ?? "").trim() === "1") return true;
  return /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])\b/i.test((process.env.BZ_CHAT_BASE_URL ?? "").trim());
}

/** Loopback, private, link-local, carrier-grade NAT and "internal" names. */
export function isPrivateHost(host: string): boolean {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")) return true;
  const v = isIP(h);
  if (v === 4) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (v === 6) {
    if (h === "::1" || h === "::") return true;
    if (/^f[cd]/.test(h) || /^fe[89ab]/.test(h)) return true;
    const mapped = /::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    return mapped ? isPrivateHost(mapped[1]!) : false;
  }
  return false;
}

/** An address a key may be sent to: https to a public host; http or private only for a local runtime. */
export function cleanBaseUrl(raw: unknown): string | null {
  const s = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!s || s.length > 300) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  const priv = isPrivateHost(u.hostname);
  if (priv && !allowPrivate()) return null;
  if (u.protocol === "https:") return u.toString().replace(/\/+$/, "");
  if (u.protocol === "http:" && priv && allowPrivate()) return u.toString().replace(/\/+$/, "");
  return null;
}

// A public name can still resolve to a private address. Checked before a key is
// saved and before each turn uses it; answers are kept for ten minutes.
const dnsSeen = new Map<string, { ok: boolean; at: number }>();
export async function resolvesPublic(baseUrl: string): Promise<boolean> {
  if (allowPrivate()) return true;
  let host = "";
  try { host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, ""); } catch { return false; }
  if (isIP(host)) return !isPrivateHost(host);
  const hit = dnsSeen.get(host);
  if (hit && Date.now() - hit.at < 600_000) return hit.ok;
  let ok = false;
  try {
    const all = await lookup(host, { all: true });
    ok = all.length > 0 && all.every((a) => !isPrivateHost(a.address));
  } catch { ok = false; }
  dnsSeen.set(host, { ok, at: Date.now() });
  return ok;
}

/** What the page may see about a saved key. Never the key itself. */
export interface KeySummary {
  saved: boolean;
  provider?: string;
  baseUrl?: string;
  model?: string | null;
  hint?: string;
  updatedAt?: string;
}

function providerOf(baseUrl: string): string {
  for (const [id, p] of Object.entries(KEY_PROVIDERS)) if (p.baseUrl === baseUrl) return id;
  return "custom";
}

export async function keySummary(sql: Sql, userId: string): Promise<KeySummary> {
  const rows = await sql`
    SELECT base_url, model, key_hint, updated_at FROM buzzy_user_ai_keys WHERE user_id = ${userId}`;
  const r = rows[0];
  if (!r) return { saved: false };
  const baseUrl = String(r.base_url);
  return {
    saved: true,
    provider: providerOf(baseUrl),
    baseUrl,
    model: r.model ? String(r.model) : null,
    hint: String(r.key_hint),
    updatedAt: r.updated_at ? new Date(String(r.updated_at)).toISOString() : undefined,
  };
}

export type SaveKeyResult = { ok: true; summary: KeySummary } | { ok: false; error: string; code: string };

/** Save (or replace) the person's key. `provider` picks a ready address; "custom" needs baseUrl. */
export async function saveKey(
  sql: Sql,
  userId: string,
  input: { provider?: unknown; baseUrl?: unknown; apiKey?: unknown; model?: unknown },
): Promise<SaveKeyResult> {
  if (!canSeal()) return { ok: false, code: "no_seal_secret", error: noSealWords() };
  const provider = String(input.provider ?? "openrouter");
  const chosen = KEY_PROVIDERS[provider];
  const baseUrl = chosen ? chosen.baseUrl : cleanBaseUrl(input.baseUrl);
  if (!baseUrl) return { ok: false, code: "bad_url", error: "That address can't be used. It has to start with https:// and be a public address." };
  if (!(await resolvesPublic(baseUrl))) {
    return { ok: false, code: "bad_url", error: "That address can't be reached from BeeZilla, or it points inside a private network." };
  }
  const apiKey = String(input.apiKey ?? "").trim();
  if (apiKey.length < 8 || apiKey.length > 400 || /\s/.test(apiKey)) {
    return { ok: false, code: "bad_key", error: "That doesn't look like an API key. Paste the whole key." };
  }
  const modelRaw = String(input.model ?? "").trim();
  if (modelRaw.length > 120 || /[\s<>"']/.test(modelRaw)) {
    return { ok: false, code: "bad_model", error: "That model name can't be used." };
  }
  const model = modelRaw || null;
  const hint = apiKey.slice(-4);
  await sql`
    INSERT INTO buzzy_user_ai_keys (user_id, base_url, model, key_sealed, key_hint, updated_at)
    VALUES (${userId}, ${baseUrl}, ${model}, ${sealSecret(apiKey)}, ${hint}, now())
    ON CONFLICT (user_id) DO UPDATE SET
      base_url = EXCLUDED.base_url, model = EXCLUDED.model,
      key_sealed = EXCLUDED.key_sealed, key_hint = EXCLUDED.key_hint, updated_at = now()`;
  return { ok: true, summary: await keySummary(sql, userId) };
}

export async function deleteKey(sql: Sql, userId: string): Promise<void> {
  await sql`DELETE FROM buzzy_user_ai_keys WHERE user_id = ${userId}`;
}

/** What a person's saved key is worth right now. */
export type OwnKey =
  | { kind: "none" }
  | { kind: "ready"; override: LlmOverride }
  /** A key is saved, but it does not open here, or its address is refused or does not resolve. */
  | { kind: "unusable" };

/**
 * The person's own key, telling "they never saved one" apart from "theirs can't be used now".
 * The second must never turn into "use BeeZilla's account" in Lockdown (theirAi.ts), so a row
 * that cannot be read counts as unusable. A database without the table has nobody's key.
 */
export async function ownKeyFor(sql: Sql, userId: string): Promise<OwnKey> {
  try {
    const rows = await sql`
      SELECT base_url, model, key_sealed FROM buzzy_user_ai_keys WHERE user_id = ${userId}`;
    const r = rows[0];
    if (!r) return { kind: "none" };
    const apiKey = openSecret(String(r.key_sealed));
    const baseUrl = cleanBaseUrl(r.base_url);
    if (!apiKey || !baseUrl || !(await resolvesPublic(baseUrl))) return { kind: "unusable" };
    return { kind: "ready", override: { baseUrl, apiKey, model: r.model ? String(r.model) : null } };
  } catch (err) {
    return (err as { code?: unknown } | null)?.code === "42P01" ? { kind: "none" } : { kind: "unusable" };
  }
}

/** The override for this person's turns, or null when they have no (usable) key. */
export async function overrideFor(sql: Sql, userId: string): Promise<LlmOverride | null> {
  const own = await ownKeyFor(sql, userId);
  return own.kind === "ready" ? own.override : null;
}

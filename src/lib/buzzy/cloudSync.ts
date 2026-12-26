/**
 * The cloud comes down; this computer stays here.
 *
 * Owner, 2026-11-30: "if you create a session, a box, anything in the cloud version, that it
 * pushes that down to your local version. But the stuff on your local version does not go to
 * the cloud version by default. And that it should know that, like the agents should know
 * that and make that clear to the user. That they have to deliberately want that change to be
 * pushed to the cloud for that to be done for them."
 *
 * Two sides, one codebase (docs/parity/PARITY.md): the website (the cloud, app.beezilla.net) and
 * the BeeZilla app on a person's computer (BZ_RUNTIME=local, PGlite). This file is what both
 * sides share: which side a process is, the words that say the rule (the page, the agents and
 * the answers about BeeZilla all say these same sentences), and the list of what comes down
 * (SYNC_KINDS). The cloud's half is cloudSyncCloud.ts, the computer's half cloudSyncLocal.ts,
 * the routes cloudSync.nitro.ts. The manual: docs/beezilla/CLOUD-SYNC.md.
 *
 * The rule, enforced in code rather than described to a model:
 *   - DOWN BY ITSELF. A linked computer brings down everything in the account about once a
 *     minute: conversations and their messages, the Idea Board with its boxes and lines, files,
 *     documents, agents, orchestrations, what BeeZilla remembers. Nothing on the computer is
 *     ever deleted or written over by that: a thing changed here AND in the cloud keeps this
 *     computer's version, and the cloud's waits beside it until the person picks one.
 *   - UP ONLY WHEN CHOSEN. Nothing made on the computer leaves it unless the person pushes it.
 *     The only code that sends anything up is pushUnits() in cloudSyncLocal.ts, and it refuses
 *     without `confirm: true`; its only callers are the Push button's route (after the page's
 *     "Push to the cloud?" question) and the person's own press of "Yes, push it" under
 *     BeeZilla's offer in a conversation. scripts/test-cloud-sync-guard.mjs fails the build if
 *     anything else calls it.
 *   - NOTHING UP IN LOCKDOWN. pushUnits refuses, a push already running stops before its next
 *     request, BeeZilla says so instead of asking, and the website takes nothing for an account
 *     that is in Lockdown there. What comes down is not touched.
 */
import { createHash } from "node:crypto";
import { CONSUMER_ORIGIN } from "@/lib/product-hosts";
import { LOCKDOWN_WHERE } from "./lockdown";

// ── Which side this process is ─────────────────────────────────────────────

/** The BeeZilla app on a computer (the desktop runtime), not the website. */
export function isLocalRuntime(env: Record<string, string | undefined> = process.env): boolean {
  return (env.BZ_RUNTIME ?? "").trim().toLowerCase() === "local";
}

/**
 * The product's address since the host split (docs/BUZZY-SERVICE-SPLIT.md).
 *
 * It follows `CONSUMER_ORIGIN` rather than repeating the string: the desktop
 * ships this default inside the app, so a second copy here is the kind of thing
 * that keeps pointing at the old host for months after a move. `beezilla.net`
 * is a marketing page now; the app is `app.beezilla.net`.
 */
export const DEFAULT_CLOUD_URL = CONSUMER_ORIGIN;

/**
 * Where this computer's cloud is. BZ_SYNC_CLOUD_URL wins, then the desktop's own BZ_CLOUD_URL
 * (desktop/connect.mjs), then beezilla.net. Only https, or plain http to this computer itself
 * (tests and a second local server): an account key never travels in clear text over a network.
 */
export function cloudUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = (env.BZ_SYNC_CLOUD_URL || env.BZ_CLOUD_URL || DEFAULT_CLOUD_URL).trim().replace(/\/+$/, "");
  return cleanCloudUrl(raw);
}

export function cleanCloudUrl(raw: unknown): string | null {
  let u: URL;
  try { u = new URL(String(raw ?? "").trim()); } catch { return null; }
  if (u.username || u.password) return null;
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
  return u.origin;
}

// ── The words ──────────────────────────────────────────────────────────────
// One copy of each sentence. The Cloud page, the settings gear, BeeZilla's prompt, the offer
// in a conversation and the verified answers about BeeZilla all use these, and
// scripts/test-cloud-sync.ts checks that they do, so the rule is said the same way everywhere.

/** On a computer: the default, in the owner's sense ("does not go to the cloud by default"). */
export const STAYS_HERE =
  "What you make on this computer stays on this computer. It goes to your BeeZilla account in the cloud only when you choose Push to the cloud.";
/** On a computer: the other direction. */
export const COMES_DOWN =
  "What you make on the website comes down to this computer by itself, about once a minute while BeeZilla is open.";
/** On the website. */
export const CLOUD_COMES_DOWN =
  "Everything in your BeeZilla account comes down by itself to the computers you link to it. What you make in the BeeZilla app on a computer stays on that computer until you push it to the cloud.";
/** What is never done to the computer. */
export const NEVER_OVERWRITTEN =
  "Nothing on this computer is deleted or written over by what comes down: if you changed something here and it changed in the cloud too, you keep this computer's version and pick which one you want.";

/** On the website, when someone asks to push something to the cloud. */
export const ALREADY_THE_CLOUD =
  "This is already the cloud: what you make on the website is in your BeeZilla account, and it comes down by itself to every computer you linked to it. To put something from the BeeZilla app on your computer here, ask BeeZilla in the app to push it, or use Push to the cloud on the app's Cloud page.";

/** On a computer in Lockdown: why nothing goes up, and where to change that. */
export const PUSH_OFF =
  `Lockdown is on, so nothing goes to the cloud: what you make here stays on this computer. What you make on the website still comes down. ${LOCKDOWN_WHERE}`;
/** Lockdown came on while a push was running. */
export const PUSH_CUT_SHORT = "Lockdown came on before everything went, so the rest stays on this computer";
/** The website's answer to a push when the account is in Lockdown there (the app keeps its own mode). */
export const PUSH_OFF_THERE =
  "Your BeeZilla account on the website is in Lockdown, so it takes nothing from a computer. Everything stays here. The privacy button on the website's Talk bar switches it back.";

/** The question before anything goes up (the page and the offer in a conversation). */
export const PUSH_QUESTION = "Push this to the cloud?";
export const PUSH_YES = "Yes, push it to the cloud";
export const PUSH_NO = "Not now";

/**
 * What BeeZilla (and every Zilla agent, which speaks with BeeZilla's persona) is told on every
 * turn, so it knows where things live and says so plainly. The owner: "the agents should know
 * that and make that clear to the user".
 *
 * The website branch has a case the app never does: the file they ask about was never brought
 * here at all. Then the answer must offer the website's own intake (paper clip, drop on the
 * chat, paste) instead of sending them to the app's Push to the cloud — that button only moves
 * things FROM the app (daily E2E H-05, Dec 25).
 */
export function whereThingsLiveNote(local: boolean): string {
  if (local) {
    return (
      "\n\nWHERE THINGS LIVE: you are running in the BeeZilla app on the person's own computer. Everything made here " +
      "(conversations, Idea Board boxes, files, documents, agents) stays on this computer only. It does NOT go to their " +
      "BeeZilla account in the cloud unless they deliberately push it: they can ask you to push something, and it goes " +
      "only after they press Yes, or they can use Push to the cloud on the Cloud page. What they make on the website " +
      "comes down here by itself. When you make or save something, or they ask whether it is backed up, online, or on " +
      "their other devices, tell them plainly that it is on this computer only until they push it. Never say something " +
      "is in the cloud, online or on the website unless it was pushed, and never push anything without their yes."
    );
  }
  return (
    "\n\nWHERE THINGS LIVE: this is the BeeZilla website (the cloud). What they make here is kept in their account and " +
    "also comes down by itself to any computer they linked to it (the BeeZilla app). What they make in the app on a " +
    "computer stays on that computer until they push it to the cloud from there, so if they ask about something they " +
    "made in the app that you cannot see here, tell them it may still be only on that computer and that they can push " +
    "it from the app (ask BeeZilla there, or use Push to the cloud on the Cloud page). " +
    "But when the file or document they ask about is not here because they never brought it, do NOT send them to the " +
    "app: this website takes files directly. Offer the ways to bring it in here — the paper clip on Talk, dropping the " +
    "file on the chat, or pasting its text into the message box — and say you will read it right here. Push to the " +
    "cloud only moves things FROM the app to the website; it is not how a new file arrives."
  );
}

// ── What comes down ────────────────────────────────────────────────────────

/**
 * One kind of thing that comes down (and, for some, can be pushed up). The SQL in the other two
 * files is built from these constants and nothing else: no name here ever comes from a request.
 */
export interface SyncKind {
  kind: string;
  /** What the person calls one, for lists and replies. */
  noun: string;
  table: string;
  /** The table's primary key (an ON CONFLICT target). */
  pk: string[];
  /** The row's identity, without the person's id. */
  key: string[];
  /**
   * The key is a number each side gives out itself (a file's or a message's id): the cloud's
   * number and this computer's differ, and buzzy_sync_map pairs them.
   */
  serial?: boolean;
  /** Key columns that hold a file's number: translated between the two sides' numbers. */
  fileKey?: string[];
  /** Change stamp over alias t. */
  stamp: string;
  /** The copied columns (not the person's id, not the key). */
  columns: string[];
  /** jsonb columns among the columns. */
  json?: string[];
  /** timestamptz columns among the columns. */
  times?: string[];
  /** Has a user_id column. Without one, `owner` finds the person's rows through a parent. */
  owned: boolean;
  /** The person's rows, over alias t, for owned=false kinds (one parameter: the person's id). */
  owner?: string;
  /** Rows that never come down, over alias t. */
  where?: string;
  /** The columns whose change here means the person changed it here (default: all). */
  edits?: string[];
  /**
   * More of the person's own changes, added after computers had already brought rows down: in a
   * row's hash only while they hold something (not null, not false), so a hash taken before they
   * existed still matches a row that has none (pins did not turn every conversation that came
   * down before them into "changed here").
   */
  laterEdits?: string[];
  /** Columns that become the later of the two values rather than the cloud's. */
  latest?: string[];
  /** Columns this computer keeps as its own once the row is here (where an agent sits in the list). */
  keepHere?: string[];
  /**
   * A time column moved by changes that are not activity (a pin, the summariser). A push that
   * brings no activity keeps the cloud's activity time and moves this instead, so a conversation
   * only pinned or summarised does not jump to the top of the list on other computers.
   */
  quietAt?: string;
  /**
   * Columns only BeeZilla itself writes (the summariser's), never the person: not in the row's
   * hash, so a change to them here is found by its time instead (autoAt), and a change to them in
   * the cloud is taken without asking even when the person changed something else here.
   */
  auto?: string[];
  /** When the auto columns were last written. */
  autoAt?: string;
  /** Never changed once made: a row in the map is done. */
  appendOnly?: boolean;
  /** The key the cloud and this computer share by meaning rather than number (memory's key). */
  natural?: string[];
  /** Applied by its own code in cloudSyncLocal.ts (boards, files, orchestrations). */
  custom?: true;
  /** More to read with each row coming down (a SELECT expression over alias t, named _…). */
  extra?: string;
  /**
   * Columns that name another kind's row by its key. Almost always the same key on both sides;
   * a starter agent is the exception (each side made its own Code Monkey, with its own id, and
   * the two are paired), so these are translated through buzzy_sync_map both ways.
   */
  refs?: Record<string, string>;
}

/**
 * Which starter agent a row is: every account is given Code Monkey and a grey bunny (agents.ts
 * ensureSeeded), and each marker names the agent it gave (agent_id, migration 0085). The
 * cloud's starters and this computer's are the same helpers: they are paired, never doubled.
 */
export const STARTER_SQL =
  "CASE WHEN EXISTS (SELECT 1 FROM buzzy_agent_starters s WHERE s.user_id = t.user_id AND s.starter = 'code-monkey' AND s.agent_id = t.id) THEN 'code-monkey' " +
  "WHEN EXISTS (SELECT 1 FROM buzzy_agent_seed b WHERE b.user_id = t.user_id AND b.agent_id = t.id) THEN 'bunny' END";

const TS = ["created_at", "updated_at"];

/** In the order they are applied: what a row points at comes down before the row. */
export const SYNC_KINDS: readonly SyncKind[] = [
  {
    kind: "file", noun: "file", table: "buzzy_assets", pk: ["id"], key: ["id"], serial: true, owned: true,
    stamp: "t.sync_at", columns: ["sha256", "filename", "rel_path", "content_type", "bytes", "job_id", "session_id", "created_at"],
    times: ["created_at"], appendOnly: true, custom: true,
  },
  {
    kind: "file_words", noun: "file's search words", table: "buzzy_asset_tags", pk: ["asset_id"], key: ["asset_id"], fileKey: ["asset_id"],
    owned: true, stamp: "t.sync_at", columns: ["description", "tags", "tag_count", "source", "created_at"], times: ["created_at"],
  },
  {
    kind: "picture_look", noun: "what BeeZilla saw in a picture", table: "buzzy_picture_looks", pk: ["asset_id"], key: ["asset_id"],
    fileKey: ["asset_id"], owned: true, stamp: "t.sync_at", columns: ["note", "model", "created_at"], times: ["created_at"],
  },
  {
    kind: "company", noun: "business", table: "buzzy_companies", pk: ["id"], key: ["id"], owned: true, stamp: "t.updated_at",
    columns: ["name", "one_liner", "website", "customer_memory", "memory_updated_at", ...TS], json: ["customer_memory"],
    times: ["memory_updated_at", ...TS], edits: ["name", "one_liner", "website", "customer_memory"], latest: ["updated_at"],
  },
  {
    kind: "company_fact", noun: "business fact", table: "buzzy_company_facts", pk: ["id"], key: ["id"], owned: true,
    stamp: "t.updated_at",
    columns: ["company_id", "fact_key", "label", "value", "status", "source_label", "source_page", "original_value", ...TS],
    times: TS, edits: ["fact_key", "label", "value", "status"], latest: ["updated_at"],
  },
  {
    kind: "template", noun: "template", table: "buzzy_templates", pk: ["id"], key: ["id"], owned: true, stamp: "t.updated_at",
    columns: ["company_id", "name", "kind", "structure", ...TS], json: ["structure"], times: TS,
    edits: ["name", "kind", "structure"], latest: ["updated_at"],
  },
  {
    kind: "contact", noun: "contact", table: "buzzy_contacts", pk: ["id"], key: ["id"], owned: true, stamp: "t.updated_at",
    columns: ["company_id", "kind", "name", "role", "contact", "status", "source_label", ...TS], json: ["contact"], times: TS,
    edits: ["kind", "name", "role", "contact", "status"], latest: ["updated_at"],
  },
  {
    kind: "job", noun: "piece of work", table: "buzzy_jobs", pk: ["id"], key: ["id"], owned: true, stamp: "t.updated_at",
    columns: ["template", "title", "status", "data", "company_id", ...TS], json: ["data"], times: TS,
    edits: ["template", "title", "status", "data"], latest: ["updated_at"],
  },
  {
    kind: "colony", noun: "colony", table: "buzzy_agent_colonies", pk: ["id"], key: ["id"], owned: true, stamp: "t.updated_at",
    columns: ["name", "purpose", "open", "pos", ...TS], times: TS, edits: ["name", "purpose", "open"], latest: ["updated_at"],
    keepHere: ["pos"],
  },
  {
    kind: "agent", noun: "agent", table: "buzzy_agents", pk: ["id"], key: ["id"], owned: true, stamp: "t.updated_at",
    columns: ["creature", "look", "name", "color", "size", "role", "instructions", "face", "pos", "colony_id", "domains", ...TS],
    json: ["domains"], times: TS,
    edits: ["creature", "look", "name", "color", "size", "role", "instructions", "face", "colony_id", "domains"],
    latest: ["updated_at"], keepHere: ["pos"], extra: `${STARTER_SQL} AS _starter`,
  },
  {
    kind: "conversation", noun: "conversation", table: "buzzy_sessions", pk: ["id"], key: ["id"], owned: true,
    // A pin, and the summariser's title, summary and category, are not activity (they leave
    // updated_at alone) but are changes the other side must see, so meta_changed_at counts too.
    // GREATEST skips its NULL, so a conversation that never had one keeps exactly the stamp it
    // had before migration 0093.
    stamp: "GREATEST(t.updated_at, t.meta_changed_at)",
    // A typed title stays typed wherever it goes (title_custom travels with its title, so the
    // summariser on the other side leaves it alone); the category is the summariser's, like the
    // summary; a pin is the person's own (migration 0093).
    columns: ["job_id", "title", "summary", "company_id", "summary_at", "summary_messages", "agent_id", "title_custom", "pinned_at", "category", ...TS],
    times: ["summary_at", "pinned_at", ...TS], edits: ["title", "job_id", "company_id", "agent_id"], laterEdits: ["pinned_at"],
    latest: ["updated_at"], refs: { agent_id: "agent" },
    quietAt: "meta_changed_at", auto: ["summary", "summary_at", "summary_messages", "category"], autoAt: "summary_at",
  },
  {
    kind: "message", noun: "message", table: "buzzy_chat_messages", pk: ["id"], key: ["id"], serial: true, owned: true,
    stamp: "t.sync_at", columns: ["job_id", "session_id", "role", "content", "model", "created_at"], times: ["created_at"],
    appendOnly: true,
  },
  {
    kind: "chat_picture", noun: "picture in a conversation", table: "buzzy_chat_pictures", pk: ["user_id", "session_id", "asset_id"],
    key: ["session_id", "asset_id"], fileKey: ["asset_id"], owned: true, stamp: "t.sync_at", columns: ["added_at"],
    times: ["added_at"], appendOnly: true,
  },
  {
    // The Idea Board: its boxes (cards) and lines. "talk" is the board in front of a
    // conversation that has no id yet, a scratch pad of one browser: it stays where it is.
    kind: "board", noun: "Idea Board", table: "buzzy_whiteboards", pk: ["user_id", "session_id"], key: ["session_id"],
    owned: true, stamp: "t.updated_at", columns: ["state", "created_at"], json: ["state"], times: ["created_at"],
    where: "t.session_id <> 'talk'", custom: true,
  },
  {
    kind: "document", noun: "document", table: "buzzy_documents", pk: ["id"], key: ["id"], owned: true, stamp: "t.updated_at",
    columns: ["job_id", "title", "type", "status", "current_version", "expert", "source_refs", "accepted_version", ...TS],
    json: ["source_refs"], times: TS,
    edits: ["title", "type", "status", "current_version", "expert", "source_refs", "accepted_version"], latest: ["updated_at"],
  },
  {
    kind: "document_version", noun: "document version", table: "buzzy_document_versions", pk: ["doc_id", "version"],
    key: ["doc_id", "version"], owned: false, owner: "t.doc_id IN (SELECT d.id FROM buzzy_documents d WHERE d.user_id = $1)",
    stamp: "GREATEST(t.sync_at, COALESCE(t.accepted_at, t.sync_at))",
    columns: ["content", "created_at", "parent_version", "creator", "brief_revision", "expert", "policy_version", "review", "accepted_at", "accepted_by", "artifact"],
    // The kept Office file (migration 0103) is counted only while there is one, so a version that
    // came down before files were kept is not taken as changed here.
    edits: ["content", "created_at", "parent_version", "creator", "brief_revision", "expert", "policy_version", "review", "accepted_at", "accepted_by"],
    laterEdits: ["artifact"],
    json: ["brief_revision", "review", "artifact"], times: ["created_at", "accepted_at"],
  },
  {
    // Orchestrations: the spec is the record (orchestration.ts); it is saved through
    // saveOrchestrationGraph, which checks it and lays out its nodes and lines again.
    kind: "orchestration", noun: "orchestration", table: "buzzy_graphs", pk: ["id"], key: ["id"], owned: true,
    stamp: "t.updated_at", columns: ["title", "description", "spec", ...TS], json: ["spec"], times: TS, custom: true,
  },
  {
    // What BeeZilla remembers about the person (remembered facts, their business profile, how
    // they like to be asked): the account-wide rows only. Each side numbers its own rows; the
    // key is the same on both.
    kind: "memory", noun: "thing BeeZilla remembers", table: "buzzy_user_memory", pk: ["id"], key: ["id"], serial: true,
    natural: ["key"], owned: true, stamp: "t.updated_at", columns: ["key", "value", ...TS], times: TS, where: "t.job_id IS NULL",
    edits: ["value"], latest: ["updated_at"],
  },
  {
    kind: "brain_folder", noun: "folder in the brain", table: "buzzy_brain_folders", pk: ["user_id", "path"], key: ["path"],
    owned: true, stamp: "t.created_at", columns: ["created_at"], times: ["created_at"], appendOnly: true,
  },
  {
    // Only what the person filed themselves: the tidy works its own places out again.
    kind: "brain_place", noun: "place in the brain", table: "buzzy_brain_places", pk: ["user_id", "item"], key: ["item"],
    owned: true, stamp: "t.placed_at", columns: ["path", "placed_by", "placed_at"], times: ["placed_at"],
    where: "t.placed_by = 'person'",
  },
];

export const KIND: Readonly<Record<string, SyncKind>> = Object.fromEntries(SYNC_KINDS.map((k) => [k.kind, k]));

/**
 * What the person can push, and what goes with each. A conversation takes its messages, its
 * Idea Board, its pictures and the files on them; a file its search words and what BeeZilla
 * saw in it; a document its versions; an agent its colony.
 */
export const PUSH_UNITS = ["conversation", "file", "document", "agent", "orchestration"] as const;
export type PushUnitKind = (typeof PUSH_UNITS)[number];
export const PUSHABLE_KINDS: readonly string[] = [
  "file", "file_words", "picture_look", "colony", "agent", "conversation", "message", "chat_picture", "board",
  "document", "document_version", "orchestration",
];

// ── Rows ───────────────────────────────────────────────────────────────────

export type Row = Record<string, unknown>;

/** The SQL for a change stamp, as text with every microsecond (the cursor must be exact). */
export function stampSql(k: SyncKind): string {
  return `to_char((${k.stamp}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

/** The SQL for the key as one text, for ordering a page (\u001f between the parts). */
export function keyTextSql(k: SyncKind): string {
  return k.key.length === 1 ? `t.${k.key[0]}::text` : `concat_ws(chr(31), ${k.key.map((c) => `t.${c}::text`).join(", ")})`;
}

/** A key as it is kept in buzzy_sync_map: a JSON list of its values, as text. */
export function keyOf(values: unknown[]): string {
  return JSON.stringify(values.map((v) => (v === null || v === undefined ? null : String(v))));
}
export function keyValues(key: string): (string | null)[] {
  try {
    const v = JSON.parse(key);
    return Array.isArray(v) ? v.map((x) => (x === null ? null : String(x))) : [];
  } catch {
    return [];
  }
}

/** A value as it compares on both sides: times as ISO text, everything else as JSON keeps it. */
function normal(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === "bigint") return Number(v);
  if (Array.isArray(v)) return v.map(normal);
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(v as object).sort()) out[key] = normal((v as Record<string, unknown>)[key]);
    return out;
  }
  return v;
}

/** The same JSON for the same content, whatever order the keys came in. */
export function stableJson(v: unknown): string {
  return JSON.stringify(normal(v));
}

/** A time column's value as ISO text (what both sides compare). */
export function isoOf(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** A JSON column's value as an object, whether the driver handed back text or a value. */
export function jsonOf(v: unknown): unknown {
  if (typeof v !== "string") return v ?? null;
  try { return JSON.parse(v); } catch { return v; }
}

/** What a row looks like where it matters: the columns whose change is a change by the person. */
export function rowHash(k: SyncKind, row: Row): string {
  const cols = k.edits ?? k.columns;
  const picked: Record<string, unknown> = {};
  for (const c of cols) {
    let v = row[c];
    if (k.json?.includes(c)) v = jsonOf(v);
    if (k.times?.includes(c)) v = isoOf(v);
    picked[c] = v;
  }
  // Only while they hold something: a hash taken before these columns existed stays the same.
  for (const c of k.laterEdits ?? []) {
    let v = row[c];
    if (v === undefined || v === null || v === false) continue;
    if (k.json?.includes(c)) v = jsonOf(v);
    if (k.times?.includes(c)) v = isoOf(v);
    picked[c] = v;
  }
  return createHash("sha256").update(stableJson(picked)).digest("hex").slice(0, 32);
}

/** A board's content: its boxes and lines (where the person was looking is not a change). */
export function boardHash(state: unknown): string {
  const s = (jsonOf(state) ?? {}) as { cards?: unknown; links?: unknown };
  return createHash("sha256").update(stableJson({ cards: s.cards ?? [], links: s.links ?? [] })).digest("hex").slice(0, 32);
}

// ── Files named inside things ──────────────────────────────────────────────
// A board's box, a message or a document shows a file by its address, /api/buzzy/assets/<n>,
// and n is the number the file has on THAT side. Coming down, each cloud number becomes this
// computer's number for the same file; a file that has not come down yet is shown through
// /api/buzzy/sync/cloud-file/<cloud n>, which fetches it on first sight, so an address never
// opens a different file that happens to have the same number here. Going up, the reverse.

const FILE_ADDRESS = /\/api\/buzzy\/assets\/(\d{1,15})(?=$|[^\d])/g;
const CLOUD_FILE_ADDRESS = /\/api\/buzzy\/sync\/cloud-file\/(\d{1,15})(?=$|[^\d])/g;

/** Rewrite every file address in a value (text, or JSON at any depth). */
export function rewriteFiles(value: unknown, swap: (text: string) => string): unknown {
  if (typeof value === "string") return swap(value);
  if (Array.isArray(value)) return value.map((v) => rewriteFiles(v, swap));
  if (value && typeof value === "object" && !(value instanceof Date) && !(value instanceof Uint8Array)) {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) out[key] = rewriteFiles(v, swap);
    return out;
  }
  return value;
}

/** Coming down: the cloud's file numbers → this computer's (or the fetch-on-sight address). */
export function filesComingDown(text: string, localIdOf: (cloudId: number) => number | null): string {
  if (!text.includes("/api/buzzy/assets/")) return text;
  return text.replace(FILE_ADDRESS, (_m, n: string) => {
    const local = localIdOf(Number(n));
    return local ? `/api/buzzy/assets/${local}` : `/api/buzzy/sync/cloud-file/${n}`;
  });
}

/**
 * Going up: this computer's file numbers → the cloud's (every one was pushed first). A file that
 * could not go up becomes `missing` (default: unchanged), so a box in the cloud never shows a
 * different file that happens to have this computer's number there.
 */
export function filesGoingUp(text: string, cloudIdOf: (localId: number) => number | null, missing?: string): string {
  let out = text;
  if (out.includes("/api/buzzy/assets/")) {
    out = out.replace(FILE_ADDRESS, (m, n: string) => {
      const cloud = cloudIdOf(Number(n));
      return cloud ? `/api/buzzy/assets/${cloud}` : missing ?? m;
    });
  }
  if (out.includes("/api/buzzy/sync/cloud-file/")) out = out.replace(CLOUD_FILE_ADDRESS, (_m, n: string) => `/api/buzzy/assets/${n}`);
  return out;
}

/** Every file number a value names (this computer's numbers). */
export function filesNamed(value: unknown, into: Set<number> = new Set()): Set<number> {
  rewriteFiles(value, (text) => {
    if (text.includes("/api/buzzy/assets/")) for (const m of text.matchAll(FILE_ADDRESS)) into.add(Number(m[1]));
    return text;
  });
  return into;
}

// ── Talking about it in a conversation ─────────────────────────────────────

/**
 * The person asking to push something to the cloud ("push this to the cloud", "upload this
 * conversation to my account", "back this up online"). Only ever leads to BeeZilla's question
 * with a Yes button; the words alone push nothing.
 */
// A request that starts with the verb (after "please", "can you"…), then, in the same sentence,
// where to: the cloud, the website, their BeeZilla account. Starting with the verb keeps work
// ABOUT the cloud ("write a post on how to push your app to the cloud") from becoming a push,
// and a bare "online" is not a destination ("put the recipe I found online on the board").
const PUSH_TO_CLOUD = new RegExp(
  "^(?:(?:please|pls|kindly|now|ok|okay|so|and|hey|hi|yes|yeah|yep|sure|beezilla|bee zilla)[,!.]?\\s+)*" +
    "(?:(?:can|could|would|will) you (?:please )?|go ahead and |i (?:want|would like|'d like) (?:you )?to |let'?s )?" +
    "(push|send|upload|put|move|copy|sync|save|back(?:\\s|-)?up|back (?:\\w+ ){1,3}up)\\b[^.?!]{0,60}?" +
    "\\b(?:to|into|in|on|onto|up to)\\s+(?:the\\s+|my\\s+|our\\s+)?" +
    "(cloud|website|web site|beezilla account|online account|account online|beezilla\\.net)\\b",
);
export function asksToPush(message: string): boolean {
  const m = String(message || "").toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ").trim();
  if (!m || m.length > 300) return false;
  // A question about it ("does this go to the cloud?") is answered, not acted on; a polite
  // request ("can you push this to the cloud?") is a request.
  if (/\?\s*$/.test(m) && /^(is|are|does|do|did|has|have|why|how|where|what|when|which|should|was|were)\b/.test(m)) return false;
  if (/\b(don'?t|do not|never|stop|without|no need to)\b[^.]{0,30}\b(push|send|upload|sync|put|save|copy|move)/.test(m)) return false;
  return PUSH_TO_CLOUD.test(m);
}

/**
 * Asked in a conversation to push one particular thing that is not the conversation ("push my
 * document to the cloud"): BeeZilla says where that is done instead of offering the conversation.
 */
export function asksToPushSomethingElse(message: string): boolean {
  const m = String(message || "").toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ").trim();
  if (!asksToPush(m)) return false;
  // What is to be pushed: the words between the verb and where to ("push THE DOCUMENT FROM THIS
  // CONVERSATION to the cloud"). The conversation only when it is the thing itself.
  const what = PUSH_OBJECT.exec(m)?.[1]?.trim() ?? "";
  if (/^(?:(?:this|that|the|my|our|whole|entire)\s+)*(?:conversation|chat|board|idea board|session)\b/.test(what)) return false;
  if (/^(?:(?:it|this|that|everything|all)\b|all of (?:it|them|my)\b|all my\b)/.test(what) && !OTHER_THING.test(what)) return false;
  return OTHER_THING.test(what);
}
const OTHER_THING = /\b(documents?|docs?|files?|pictures?|photos?|images?|songs?|tracks?|videos?|3d models?|agents?|zillas?|colon(y|ies)|orchestrations?|recipes?)\b/;
const PUSH_OBJECT = new RegExp(
  "\\b(?:push|send|upload|put|move|copy|sync|save|back(?:\\s|-)?up|back (?:\\w+ ){1,3}up)\\b\\s*([^.?!]{0,60}?)\\s*" +
    "\\b(?:to|into|in|on|onto|up to)\\s+(?:the\\s+|my\\s+|our\\s+)?(?:cloud|website|web site|beezilla account|online account|account online|beezilla\\.net)\\b",
);
export const PUSH_ONE_THING =
  "From a conversation I can push this conversation (with its Idea Board and the files in it), or everything that is only on this computer. To push one file, document, agent or orchestration on its own, open the settings gear, choose Cloud, and press Push to the cloud next to it. Nothing goes until you do.";

/** "Push everything" rather than this conversation. */
export function asksToPushEverything(message: string): boolean {
  return /\b(everything|all of (it|them|my)|all my|all the things|all my work|whole (computer|app))\b/i.test(String(message || ""));
}

/** The choice value a Yes press carries (under BeeZilla's offer). */
export const PUSH_CHOICE_PREFIX = "cloud-push:";
export const PUSH_DECLINE = "cloud-push-no";
export function offerIdOfChoice(choice: unknown): string | null {
  const v = typeof choice === "string" ? choice : "";
  if (!v.startsWith(PUSH_CHOICE_PREFIX)) return null;
  const id = v.slice(PUSH_CHOICE_PREFIX.length);
  return /^off_[a-f0-9]{24}$/.test(id) ? id : null;
}

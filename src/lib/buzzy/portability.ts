/**
 * Account portability: ordinary CSV, Markdown, JSON Lines and original files in a
 * streaming ZIP64 archive. Never collect account rows, file bodies or ZIP bytes
 * in memory. Only a page, a file chunk and the ZIP directory are retained.
 */
import archiver from "archiver";
import { once } from "node:events";
import { PassThrough, Readable } from "node:stream";
import type { Sql } from "@/lib/db";

const PAGE_ROWS = 100;
const FILE_CHUNK_BYTES = 256 * 1024;
const STREAM_BYTES = 64 * 1024;
type Row = Record<string, any>;
type Entry = { name: string; data: string | AsyncIterable<string | Uint8Array> };

function csvEscape(v: unknown): string {
  const s = String(v ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// IDs keep filenames unique; untrusted titles and paths cannot escape the ZIP.
function safeName(value: unknown): string {
  return String(value ?? "").normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^\.+/, "").slice(0, 120) || "file";
}
function safeId(value: unknown): string {
  return encodeURIComponent(String(value)).replace(/\./g, "%2E");
}
function assetPath(row: Row): string {
  const basename = String(row.filename).split(/[\\/]/).pop();
  return `files/${row.id}/${safeName(basename)}`;
}

export interface ExportBundle {
  filename: string;
  stream: ReadableStream<Uint8Array>;
}

/** Build lazily. Cancelling the HTTP body stops the current source and DB paging. */
export async function buildExportBundle(sql: Sql, userId: string): Promise<ExportBundle> {
  const counts: Record<string, number> = {};
  let docCount = 0;
  let confirmedFacts = 0;
  // Keyset pagination has no total-row cutoff and never retains earlier pages.
  // Large JSON/text rows use one row per page; assets are read in byte chunks.
  async function* rows(statement: string, cursor: unknown[] = [""], keys = ["id"], size = PAGE_ROWS, optional = false, fallback?: string): AsyncGenerator<Row> {
    let first = true;
    for (;;) {
      let page: Row[];
      try {
        page = await sql.query<Row>(statement, [userId, ...cursor, size]);
      } catch (error) {
        // Preserve support for older desktop schemas, but never disguise a DB
        // outage or a failed later page as an empty/complete account export.
        const code = (error as { code?: string }).code;
        if (optional && first && (code === "42P01" || code === "42703")) {
          if (fallback) { statement = fallback; fallback = undefined; continue; }
          return;
        }
        throw error;
      }
      first = false;
      if (!page.length) return;
      for (const row of page) yield row;
      cursor = keys.map((key) => page[page.length - 1][key]);
      if (page.length < size) return;
    }
  }
  async function* csv(name: string, source: AsyncGenerator<Row>, project: (r: Row) => Row, optional = false): AsyncGenerator<Entry> {
    const first = await source.next();
    if (first.done && optional) return;
    yield { name, data: (async function* () {
      counts[name] = 0;
      if (first.done) return;
      const row = project(first.value);
      const headers = Object.keys(row);
      yield headers.join(",");
      const line = (r: Row) => "\n" + headers.map((h) => csvEscape(r[h])).join(",");
      yield line(row);
      counts[name]++;
      for await (const r of source) { yield line(project(r)); counts[name]++; }
    })() };
  }
  async function* jsonLines(name: string, source: AsyncGenerator<Row>): AsyncGenerator<Entry> {
    yield { name, data: (async function* () {
      counts[name] = 0;
      for await (const row of source) { yield JSON.stringify(row) + "\n"; counts[name]++; }
    })() };
  }
  async function* fileBytes(row: Row): AsyncGenerator<Uint8Array> {
    for (let offset = 0; offset < row.body_bytes; offset += FILE_CHUNK_BYTES) {
      const chunks = await sql.query<{ body: Uint8Array }>(
        "SELECT substring(body FROM $3::integer FOR $4::integer) AS body FROM buzzy_assets WHERE user_id = $1 AND id = $2::bigint",
        [userId, row.id, offset + 1, FILE_CHUNK_BYTES]);
      const body = chunks[0]?.body;
      if (!body || body.byteLength !== Math.min(FILE_CHUNK_BYTES, row.body_bytes - offset)) {
        throw new Error("A file changed during export. Please retry the export.");
      }
      yield body;
    }
  }
  const assets = () => rows(`SELECT id::text AS id, filename, rel_path, content_type, bytes,
    octet_length(body) AS body_bytes, job_id, session_id, created_at FROM buzzy_assets
    WHERE user_id = $1 AND id > $2::bigint ORDER BY id::bigint LIMIT $3`, ["0"]);

  async function* entries(): AsyncGenerator<Entry> {
    yield* csv("companies.csv", rows(`SELECT id, name, one_liner, website FROM buzzy_companies
      WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`, [""], ["id"], 1),
    (c) => ({ id: c.id, name: c.name, one_liner: c.one_liner, website: c.website }));
    yield* csv("company_facts.csv", rows(`SELECT id, company_id, fact_key, label, value, status, source_label FROM buzzy_company_facts
      WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`),
    (f) => {
      if (f.status === "confirmed") confirmedFacts++;
      return { company_id: f.company_id, key: f.fact_key, label: f.label, value: f.value, status: f.status, source: f.source_label };
    });
    yield* csv("remembered_decisions.csv", rows(`SELECT id::text AS id, key, value, updated_at FROM buzzy_user_memory
      WHERE user_id = $1 AND id > $2::bigint ORDER BY id::bigint LIMIT $3`, ["0"], ["id"], 1),
    (m) => ({ key: m.key, value: m.value, updated_at: m.updated_at }));
    yield* csv("templates.csv", rows(`SELECT id, name, kind, structure FROM buzzy_templates
      WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`, [""], ["id"], 1),
    (t) => ({ id: t.id, name: t.name, kind: t.kind, headings: (t.structure?.headings ?? []).join(" | ") }));
    yield* csv("zilla_agents.csv", rows(`SELECT a.id, a.name, a.creature, a.look, a.role, a.instructions, a.face, c.name AS colony
      FROM buzzy_agents a LEFT JOIN buzzy_agent_colonies c ON c.id = a.colony_id AND c.user_id = a.user_id
      WHERE a.user_id = $1 AND a.id > $2 ORDER BY a.id LIMIT $3`, [""], ["id"], PAGE_ROWS, true,
      `SELECT id, name, creature, look, role, instructions, face FROM buzzy_agents
       WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`),
    (a) => ({ name: a.name, zilla: a.look ? `${a.look} ${a.creature}` : a.creature, helps_with: a.role, in_your_words: a.instructions, face: a.face, colony: a.colony ?? "" }), true);
    yield* csv("zilla_colonies.csv", rows(`SELECT c.id, c.name, c.purpose,
      (SELECT string_agg(a.name, ' | ' ORDER BY a.pos, a.created_at, a.id) FROM buzzy_agents a WHERE a.colony_id = c.id AND a.user_id = c.user_id) AS agents
      FROM buzzy_agent_colonies c WHERE c.user_id = $1 AND c.id > $2 ORDER BY c.id LIMIT $3`, [""], ["id"], PAGE_ROWS, true),
    (c) => ({ name: c.name, purpose: c.purpose, agents: c.agents ?? "" }), true);
    yield* csv("3d_models.csv", rows(`SELECT m.meshy_id, m.kind, m.parent_id, p.kind AS parent_kind, m.picture_id, m.purpose, m.prompt, m.texture_prompt, m.created_at
      FROM buzzy_model3d_jobs m LEFT JOIN buzzy_model3d_jobs p ON p.meshy_id = m.parent_id AND p.user_id = m.user_id
      WHERE m.user_id = $1 AND m.meshy_id > $2 ORDER BY m.meshy_id LIMIT $3`, [""], ["meshy_id"], PAGE_ROWS, true),
    (m) => ({ job: `${m.kind}.${m.meshy_id}`, step_of: m.parent_id ? (m.parent_kind ? `${m.parent_kind}.${m.parent_id}` : m.parent_id) : "",
      made_from: m.picture_id ? `picture ${m.picture_id}` : "words", purpose: m.purpose, prompt: m.prompt, look_asked_for: m.texture_prompt ?? "", created_at: m.created_at }));
    // Their video books (0098): the idea in their own words, the plan BeeZilla made from it, where each
    // stands and what it cost. The pictures, voices and music are Library files, exported with those.
    yield* csv("video_books.csv", rows(`SELECT id, title, status, budget_cents, data, created_at, created_at::text AS at_key
      FROM buzzy_video_books WHERE user_id = $1 AND (created_at, id) > ($2::timestamptz, $3) ORDER BY created_at, id LIMIT $4`,
      ["-infinity", ""], ["at_key", "id"], 1, true),
    (b) => {
      const d = (typeof b.data === "string" ? JSON.parse(b.data) : b.data) ?? {};
      return { id: b.id, title: b.title, status: b.status, idea: d.brief?.idea ?? "", format: d.brief?.format ?? "",
        minutes: d.brief?.minutes ?? "", scenes: (d.scenes ?? []).map((scene: any) => scene.title).join(" | "),
        budget_dollars: b.budget_cents == null ? "" : Number(b.budget_cents) / 100, created_at: b.created_at };
    }, true);
    async function* brain(): AsyncGenerator<Row> {
      for await (const f of rows(`SELECT path FROM buzzy_brain_folders WHERE user_id = $1 AND path > $2 ORDER BY path LIMIT $3`, [""], ["path"], PAGE_ROWS, true))
        yield { kind: "folder you made", path: "brain/" + f.path, thing: "" };
      for await (const p of rows(`SELECT item, path FROM buzzy_brain_places WHERE user_id = $1 AND placed_by = 'person' AND item > $2 ORDER BY item LIMIT $3`, [""], ["item"], PAGE_ROWS, true))
        yield { kind: "thing you moved", path: "brain/" + p.path, thing: p.item };
    }
    yield* csv("brain_your_folders.csv", brain(), (r) => r, true);
    yield* csv("zilla_talk.csv", rows(`SELECT id::text AS id, created_at, session_id, from_name, to_name, kind, body FROM buzzy_hive_messages
      WHERE user_id = $1 AND id > $2::bigint ORDER BY id::bigint LIMIT $3`, ["0"], ["id"], 1, true),
    (m) => ({ time: m.created_at instanceof Date ? m.created_at.toISOString() : m.created_at, conversation: m.session_id ?? "", from: m.from_name, to: m.to_name, kind: m.kind, text: m.body }), true);
    // BeeZilla working for them (0111): their skills whole, what they were asked and answered, and
    // what it did, in the sentences they saw.
    yield* csv("skills.csv", rows(`SELECT id, title, about, topic, kind, source, active, used, paid, earned, body, created_at FROM buzzy_skills
      WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`, [""], ["id"], 1, true),
    (s) => ({ title: s.title, about: s.about, topic: s.topic, kind: s.kind, from: s.source === "hive" ? "the Hive" : s.source === "web" ? "the web" : "you", on: s.active ? "yes" : "no", used: s.used, honey_paid: s.paid, honey_earned: s.earned, text: s.body, created_at: s.created_at }), true);
    yield* csv("approvals.csv", rows(`SELECT id, category, risk, title, why, leaves, honey, status, decided_by, outcome, created_at, decided_at FROM buzzy_approvals
      WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`, [""], ["id"], PAGE_ROWS, true),
    (a) => ({ asked: a.created_at, kind: a.category, risk: a.risk, question: a.title, why: a.why, what_would_leave: typeof a.leaves === "string" ? a.leaves : JSON.stringify(a.leaves ?? []), honey: a.honey, answer: a.status, by: a.decided_by ?? "", answered: a.decided_at ?? "", outcome: a.outcome }), true);
    yield* csv("what_beezilla_did.csv", rows(`SELECT id::text AS id, at, what, says FROM buzzy_advocate_log
      WHERE user_id = $1 AND id > $2::bigint ORDER BY id::bigint LIMIT $3`, ["0"], ["id"], PAGE_ROWS, true),
    (l) => ({ time: l.at instanceof Date ? l.at.toISOString() : l.at, what: l.what, text: l.says }), true);
    // What they chose about BeeZilla's work in the background (0111).
    yield* csv("beezilla_settings.csv", rows(`SELECT user_id AS id, share, chosen_at, paused, renews_on, plan_size, cares, limited_at FROM buzzy_advocate
      WHERE user_id = $1 AND user_id > $2 ORDER BY user_id LIMIT $3`, [""], ["id"], 1, true),
    (s) => ({ percent: s.share, chosen: s.chosen_at ?? "", paused: s.paused ? "yes" : "no", ai_plan_starts_over_on_day: s.renews_on ?? "", ai_plan_size: s.plan_size ?? "", cares_more_about: s.cares ?? "", ai_provider_said_limit_reached: s.limited_at ?? "" }), true);
    // What the last safety check found (0112), a line for each thing.
    yield* csv("safety_check.csv", rows(`SELECT f.n AS id, a.safety->>'at' AS at, f.v->>'level' AS level, f.v->>'title' AS title, f.v->>'says' AS says
      FROM buzzy_advocate a CROSS JOIN LATERAL jsonb_array_elements(a.safety->'findings') WITH ORDINALITY AS f(v, n)
      WHERE a.user_id = $1 AND jsonb_typeof(a.safety->'findings') = 'array' AND f.n > $2::bigint ORDER BY f.n LIMIT $3`, ["0"], ["id"], PAGE_ROWS, true),
    (f) => ({ checked: f.at, level: f.level, what: f.title, text: f.says }), true);
    // The Hive check-up (0113): its switch, what the last one found, and the answers that left last.
    yield* csv("hive_checkup.csv", rows(`SELECT user_id AS id, checkup->>'on' AS shares, checkup->'last'->>'at' AS at, (checkup->'last'->'parts')::text AS found, checkup->'sent'->>'day' AS day, (checkup->'sent'->'answers')::text AS answers
      FROM buzzy_advocate WHERE user_id = $1 AND user_id > $2 AND checkup IS NOT NULL ORDER BY user_id LIMIT $3`, [""], ["id"], 1, true),
    (c) => ({ shares_scores: c.shares === "true" ? "yes" : "no", checked: c.at ?? "", found: c.found ?? "", shared_on: c.day ?? "", shared_answers: c.answers ?? "" }), true);

    // CR-67 (#745): what their turns spent, newest first — numbers only: this table has no column
    // that could hold a message. An older database without the table exports no file at all,
    // rather than an empty one that would read as "you spent nothing".
    yield* csv("usage.csv", rows(`SELECT id::text AS id, occurred_at, occurred_at::text AS at_key, kind, model, scope, status, attempt,
      prompt_tokens, completion_tokens, cost_usd, turn_id, session_id, job_id FROM bz_usage_ledger
      WHERE user_id = $1 AND (occurred_at, id) < ($2::timestamptz, $3::bigint) ORDER BY occurred_at DESC, id::bigint DESC LIMIT $4`,
      ["infinity", "9223372036854775807"], ["at_key", "id"], PAGE_ROWS, true),
    (u) => ({
      time: u.occurred_at instanceof Date ? u.occurred_at.toISOString() : u.occurred_at,
      kind: u.kind, model: u.model ?? "", scope: u.scope ?? "", status: u.status, attempt: u.attempt,
      prompt_tokens: u.prompt_tokens ?? "", completion_tokens: u.completion_tokens ?? "",
      cost_usd: u.cost_usd ?? "", turn: u.turn_id ?? "", conversation: u.session_id ?? "", job: u.job_id ?? "",
    }), true);

    yield* csv("conversations.csv", rows(`SELECT id, job_id, company_id, agent_id, title, summary, created_at, updated_at FROM buzzy_sessions
      WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`), (r) => r);
    yield* csv("chat_messages.csv", rows(`SELECT id::text AS id, session_id, job_id, role, content, created_at FROM buzzy_chat_messages
      WHERE user_id = $1 AND id > $2::bigint ORDER BY id::bigint LIMIT $3`, ["0"], ["id"], 1), (r) => r);
    yield* jsonLines("idea_boards.jsonl", rows(`SELECT session_id, state, rev, created_at, updated_at FROM buzzy_whiteboards
      WHERE user_id = $1 AND session_id > $2 ORDER BY session_id LIMIT $3`, [""], ["session_id"], 1));
    yield* jsonLines("idea_board_versions.jsonl", rows(`SELECT id::text AS id, session_id, rev, state, titles, reason, started_at, saved_at FROM buzzy_whiteboard_versions
      WHERE user_id = $1 AND id > $2::bigint ORDER BY id::bigint LIMIT $3`, ["0"], ["id"], 1));
    // What they listed in the Orchestration Store (0104), as others see it. One that is off holds no copy any more.
    yield* jsonLines("store_listings.jsonl", rows(`SELECT id, board_id, area_id, terms, examples, snapshot, created_at, updated_at, revoked_at FROM buzzy_store_listings
      WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`, [""], ["id"], 1, true));
    yield* jsonLines("jobs.jsonl", rows(`SELECT id, company_id, title, status, data, created_at, updated_at FROM buzzy_jobs
      WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`, [""], ["id"], 1));
    for await (const j of rows(`SELECT id, title, data FROM buzzy_jobs
      WHERE user_id = $1 AND id > $2 AND data->>'draft' IS NOT NULL ORDER BY id LIMIT $3`, [""], ["id"], 1)) {
      const data = typeof j.data === "string" ? JSON.parse(j.data) : j.data;
      if (data?.approved !== "true" && data?.approved !== true) continue;
      yield { name: `approved-documents/${safeId(j.id)}-${safeName(j.title)}.md`, data: `# ${j.title}\n\n${data.draft ?? ""}\n` };
      docCount++;
    }
    yield* jsonLines("documents.jsonl", rows(`SELECT id, job_id, title, type, status, current_version, accepted_version, expert, source_refs, created_at, updated_at
      FROM buzzy_documents WHERE user_id = $1 AND id > $2 ORDER BY id LIMIT $3`, [""], ["id"], 1));
    yield* jsonLines("document_versions.jsonl", rows(`SELECT v.* FROM buzzy_document_versions v JOIN buzzy_documents d ON d.id = v.doc_id
      WHERE d.user_id = $1 AND (v.doc_id, v.version) > ($2, $3::integer) ORDER BY v.doc_id, v.version LIMIT $4`, ["", 0], ["doc_id", "version"], 1));
    for await (const v of rows(`SELECT v.doc_id, v.version, v.content FROM buzzy_document_versions v JOIN buzzy_documents d ON d.id = v.doc_id
      WHERE d.user_id = $1 AND (v.doc_id, v.version) > ($2, $3::integer) ORDER BY v.doc_id, v.version LIMIT $4`, ["", 0], ["doc_id", "version"], 1)) {
      yield { name: `documents/${safeId(v.doc_id)}/v${v.version}.md`, data: v.content };
    }
    yield* csv("files.csv", assets(), (a) => ({ id: a.id, filename: a.filename, original_path: a.rel_path, archive_path: assetPath(a),
      content_type: a.content_type, bytes: a.body_bytes, job_id: a.job_id, session_id: a.session_id, created_at: a.created_at }));
    for await (const asset of assets()) yield { name: assetPath(asset), data: fileBytes(asset) };
    yield { name: "README.txt", data: [
      "Your BeeZilla export — your account's work, in ordinary files.",
      `Exported: ${new Date().toISOString()}`,
      `Companies: ${counts["companies.csv"] ?? 0}`,
      `Confirmed facts: ${confirmedFacts}`,
      `Approved documents: ${docCount}`,
      `Templates: ${counts["templates.csv"] ?? 0}`,
      `3D model steps: ${counts["3d_models.csv"] ?? 0}`,
      `Model calls (usage.csv): ${counts["usage.csv"] ?? 0}`,
      `Conversations: ${counts["conversations.csv"] ?? 0}`,
      `Chat messages: ${counts["chat_messages.csv"] ?? 0}`,
      `Idea Boards: ${counts["idea_boards.jsonl"] ?? 0}`,
      `Store listings: ${counts["store_listings.jsonl"] ?? 0}`,
      `Documents: ${counts["documents.jsonl"] ?? 0}`,
      `Document versions: ${counts["document_versions.jsonl"] ?? 0}`,
      `Files: ${counts["files.csv"] ?? 0}`,
      "",
      "CSV opens in a spreadsheet. Markdown (.md) opens in a text editor.",
      "JSON Lines (.jsonl) keeps one complete record on each line, including boards and job data.",
      "documents/ keeps every saved document version as Markdown. approved-documents/ keeps older job approvals.",
      "files/ contains original file bytes. files.csv maps their original paths to the archive paths.",
      "IDs preserve links between conversations, jobs, boards, documents and files.",
      "This ZIP64 archive supports large accounts. Team accounts and other people's work are not included.",
      "Changes made while this download runs may require another export to capture.",
    ].join("\n") };
  }

  // Archiver (MIT, already used by ExcelJS) supports ZIP64 and backpressure.
  // Append one entry at a time so it cannot queue all account data behind a slow download.
  const archive = archiver("zip", { highWaterMark: STREAM_BYTES, forceZip64: true, zlib: { level: 6 } });
  const output = new PassThrough({ highWaterMark: STREAM_BYTES });
  const cancelled = new AbortController();
  let source: Readable | undefined;
  archive.on("error", (error) => output.destroy(error));
  archive.on("warning", (error) => output.destroy(error));
  output.on("close", () => {
    cancelled.abort();
    source?.destroy();
    archive.abort();
  });
  archive.pipe(output);
  void (async () => {
    try {
      for await (const entry of entries()) {
        if (cancelled.signal.aborted) break;
        source = Readable.from(typeof entry.data === "string" ? [entry.data] : entry.data, { objectMode: false, highWaterMark: STREAM_BYTES });
        source.on("error", (error) => archive.emit("error", error));
        const written = once(archive, "entry", { signal: cancelled.signal });
        archive.append(source, { name: entry.name });
        await written;
        source = undefined;
      }
      if (!cancelled.signal.aborted) await archive.finalize();
    } catch (error) {
      output.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  })();
  return {
    filename: `beezilla-export-${new Date().toISOString().slice(0, 10)}.zip`,
    stream: Readable.toWeb(output, { strategy: { highWaterMark: STREAM_BYTES, size: (chunk) => chunk.byteLength } }) as ReadableStream<Uint8Array>,
  };
}

/** Tables holding owner data, in deletion order, with FK children before parents.
 *  Statements are
 *  explicit (no dynamic identifiers) so they run identically on prod Postgres
 *  and the embedded PGLite dialect, where sql(table) parametrizes instead of
 *  quoting an identifier. buzzy_action_authority is a global constant table
 *  with no user data and is intentionally absent. */
export const DELETION_STATEMENTS: Record<string, string> = {
  buzzy_chat_messages: "DELETE FROM buzzy_chat_messages WHERE user_id = $1 RETURNING 1",
  buzzy_assets: "DELETE FROM buzzy_assets WHERE user_id = $1 RETURNING 1",
  buzzy_turn_log: "DELETE FROM buzzy_turn_log WHERE user_id = $1 RETURNING 1",
  buzzy_voice_metrics: "DELETE FROM buzzy_voice_metrics WHERE user_id = $1 RETURNING 1",
  buzzy_tool_calls: "DELETE FROM buzzy_tool_calls WHERE user_id = $1 RETURNING 1",
  // CR-63: the turn trace. After its tool calls, which point at it (FK, ON DELETE SET NULL).
  buzzy_turns: "DELETE FROM buzzy_turns WHERE user_id = $1 RETURNING 1",
  buzzy_music_edits: "DELETE FROM buzzy_music_edits WHERE user_id = $1 RETURNING 1",
  buzzy_video_jobs: "DELETE FROM buzzy_video_jobs WHERE user_id = $1 RETURNING 1",
  // A person's video books (videoBookJob.ts): the whole record, budget and plan included. The shared
  // technique notes (buzzy_video_book_notes) hold nothing of anyone's and stay.
  buzzy_video_books: "DELETE FROM buzzy_video_books WHERE user_id = $1 RETURNING 1",
  buzzy_graph_revisions: "DELETE FROM buzzy_graph_revisions WHERE user_id = $1 RETURNING 1",
  buzzy_graph_runs: "DELETE FROM buzzy_graph_runs WHERE user_id = $1 RETURNING 1",
  buzzy_graphs: "DELETE FROM buzzy_graphs WHERE user_id = $1 RETURNING 1",
  // Membership in another person's space must end too; invites and delegations
  // cascade with the membership. Other people's remaining account data is theirs.
  buzzy_delegations: "DELETE FROM buzzy_delegations WHERE owner_user_id = $1 RETURNING 1",
  buzzy_team_members: "DELETE FROM buzzy_team_members WHERE owner_user_id = $1 OR member_user_id = $1 RETURNING 1",
  bz_usage: "DELETE FROM bz_usage WHERE user_id = $1 RETURNING 1",
  // CR-67 (#745): the usage ledger — every model call this account made, numbers only.
  // It goes with the account, on the same path as bz_usage, because "the owner owns the
  // data" includes the record of what their own turns spent. Nothing here is an
  // accounting record for anyone else: no balance, no purchase, no other person's row.
  bz_usage_ledger: "DELETE FROM bz_usage_ledger WHERE user_id = $1 RETURNING 1",
  bz_entitlements: "DELETE FROM bz_entitlements WHERE user_id = $1 RETURNING 1",
  // Keep the shared Honey Drops money ledger and purchases: they are the
  // accounting record for transactions and refunds involving other people.
  // Recipe entitlements belong to the console's purchase system, not BeeZilla;
  // the boundary prohibits touching them from this module.
  buzzy_user_memory: "DELETE FROM buzzy_user_memory WHERE user_id = $1 RETURNING 1",
  buzzy_jobs: "DELETE FROM buzzy_jobs WHERE user_id = $1 RETURNING 1",
  // BZ-F015: versions go first (FK child of documents; cascade also covers it,
  // but the explicit pass keeps the receipt truthful).
  buzzy_document_versions:
    "DELETE FROM buzzy_document_versions WHERE doc_id IN (SELECT id FROM buzzy_documents WHERE user_id = $1) RETURNING 1",
  buzzy_share_links: "DELETE FROM buzzy_share_links WHERE user_id = $1 RETURNING 1",
  // Pages the person shared by link (0064): the copies go with the account.
  buzzy_page_shares: "DELETE FROM buzzy_page_shares WHERE user_id = $1 RETURNING 1",
  // Open-source orchestrations the person listed in the Orchestration Store (0104,
  // #604): the copies go with the account, like the page shares above.
  buzzy_store_listings: "DELETE FROM buzzy_store_listings WHERE user_id = $1 RETURNING 1",
  // Open boards (0065): the boards this person built on (their copies are their own
  // conversations, deleted with buzzy_sessions/buzzy_whiteboards below) and every change
  // they sent or were sent.
  buzzy_board_builds: "DELETE FROM buzzy_board_builds WHERE user_id = $1 RETURNING 1",
  buzzy_board_changes: "DELETE FROM buzzy_board_changes WHERE from_user_id = $1 OR to_user_id = $1 RETURNING 1",
  // Other people's copies of this person's boards are theirs to keep, but the record of
  // what this person's board said when it was copied is emptied with the account.
  buzzy_board_builds_sources: "UPDATE buzzy_board_builds SET source_state = '{\"cards\":[],\"lines\":[]}'::jsonb, source_title = '' WHERE source_user_id = $1 RETURNING 1",
  // The privacy mode (0057) and, since 0065, the public handle for shared boards.
  buzzy_privacy_mode: "DELETE FROM buzzy_privacy_mode WHERE user_id = $1 RETURNING 1",
  buzzy_outbound_actions: "DELETE FROM buzzy_outbound_actions WHERE user_id = $1 RETURNING 1",
  buzzy_telemetry: "DELETE FROM buzzy_telemetry WHERE user_id = $1 RETURNING 1",
  buzzy_documents: "DELETE FROM buzzy_documents WHERE user_id = $1 RETURNING 1",
  buzzy_document_decisions: "DELETE FROM buzzy_document_decisions WHERE user_id = $1 RETURNING 1",
  buzzy_templates: "DELETE FROM buzzy_templates WHERE user_id = $1 RETURNING 1",
  buzzy_paper_facts: "DELETE FROM buzzy_paper_facts WHERE user_id = $1 RETURNING 1",
  buzzy_papers: "DELETE FROM buzzy_papers WHERE user_id = $1 RETURNING 1",
  buzzy_company_facts: "DELETE FROM buzzy_company_facts WHERE user_id = $1 RETURNING 1",
  buzzy_companies: "DELETE FROM buzzy_companies WHERE user_id = $1 RETURNING 1",
  buzzy_contacts: "DELETE FROM buzzy_contacts WHERE user_id = $1 RETURNING 1",
  buzzy_sessions: "DELETE FROM buzzy_sessions WHERE user_id = $1 RETURNING 1",
  buzzy_job_events: "DELETE FROM buzzy_job_events WHERE user_id = $1 RETURNING 1",
  buzzy_scheduled_jobs: "DELETE FROM buzzy_scheduled_jobs WHERE user_id = $1 RETURNING 1",
  buzzy_connections: "DELETE FROM buzzy_connections WHERE user_id = $1 RETURNING 1",
  // CR-6: a feedback row belongs to the account that wrote it. No second nulling
  // pass, and no "snapshot" that outlives the user — closing an account is not
  // consent to a 24-month archive. The receipt counts the rows it removed.
  buzzy_feedback: "DELETE FROM buzzy_feedback WHERE user_id = $1 RETURNING 1",
  // The one board (0060_buzzy_one_board): the person's own AI key (sealed), the
  // recipes they made from the Idea Board and the search words on their files.
  buzzy_user_ai_keys: "DELETE FROM buzzy_user_ai_keys WHERE user_id = $1 RETURNING 1",
  buzzy_board_recipes: "DELETE FROM buzzy_board_recipes WHERE user_id = $1 RETURNING 1",
  buzzy_asset_tags: "DELETE FROM buzzy_asset_tags WHERE user_id = $1 RETURNING 1",
  // What BeeZilla saw in each picture (0071): it goes with the account, not only the picture.
  buzzy_picture_looks: "DELETE FROM buzzy_picture_looks WHERE user_id = $1 RETURNING 1",
  // The animations made from their pictures (0086): which picture, which GIF, how it moved.
  buzzy_animations: "DELETE FROM buzzy_animations WHERE user_id = $1 RETURNING 1",
  // 3D model jobs (0072): who started each and which step continues it.
  buzzy_model3d_jobs: "DELETE FROM buzzy_model3d_jobs WHERE user_id = $1 RETURNING 1",
  // The pictures added to each conversation (0073): ids only, gone with the account.
  buzzy_chat_pictures: "DELETE FROM buzzy_chat_pictures WHERE user_id = $1 RETURNING 1",
  // The Talk whiteboards (0060): the history first (FK child; cascade covers it too,
  // but the explicit pass keeps the receipt truthful), then the boards.
  buzzy_whiteboard_versions: "DELETE FROM buzzy_whiteboard_versions WHERE user_id = $1 RETURNING 1",
  buzzy_whiteboards: "DELETE FROM buzzy_whiteboards WHERE user_id = $1 RETURNING 1",
  // The Zilla agents (0065): the person's helpers, with the words they used to give each
  // one its job, and the marker that they were handed their starter agent.
  buzzy_agents: "DELETE FROM buzzy_agents WHERE user_id = $1 RETURNING 1",
  buzzy_agent_seed: "DELETE FROM buzzy_agent_seed WHERE user_id = $1 RETURNING 1",
  // The colonies those agents are grouped into (0066), with the purpose the person wrote for each.
  buzzy_agent_colonies: "DELETE FROM buzzy_agent_colonies WHERE user_id = $1 RETURNING 1",
  // What the agents asked each other and what came back (0083), in every conversation.
  buzzy_hive_messages: "DELETE FROM buzzy_hive_messages WHERE user_id = $1 RETURNING 1",
  // BeeZilla working for the person (0111): what it was after, the talks it had on the Hive and the
  // one-time keys it had them with, its passes and notes, what it asked and was told, the skills
  // they have, and the keys they gave other agents. The Hive's own tables (0110) hold nothing that
  // says whose anything is, so there is nothing of theirs there to find; their cards are taken down
  // before this runs (hiveSide.ts leaveTheHive). The counter's list of what they took out and put back
  // does name them. (How many passes they got is a number for a day, and gone by itself after two, or
  // after eight for the few that reports cost: with that deleted, deleting would be a way to get more.)
  hive_honey_moves: "DELETE FROM hive_honey_moves WHERE account = $1 RETURNING 1",
  buzzy_advocate: "DELETE FROM buzzy_advocate WHERE user_id = $1 RETURNING 1",
  buzzy_advocate_use: "DELETE FROM buzzy_advocate_use WHERE user_id = $1 RETURNING 1",
  buzzy_advocate_log: "DELETE FROM buzzy_advocate_log WHERE user_id = $1 RETURNING 1",
  buzzy_advocate_talks: "DELETE FROM buzzy_advocate_talks WHERE user_id = $1 RETURNING 1",
  buzzy_advocate_goals: "DELETE FROM buzzy_advocate_goals WHERE user_id = $1 RETURNING 1",
  buzzy_advocate_purse: "DELETE FROM buzzy_advocate_purse WHERE user_id = $1 RETURNING 1",
  buzzy_skills: "DELETE FROM buzzy_skills WHERE user_id = $1 RETURNING 1",
  buzzy_approvals: "DELETE FROM buzzy_approvals WHERE user_id = $1 RETURNING 1",
  buzzy_approval_rules: "DELETE FROM buzzy_approval_rules WHERE user_id = $1 RETURNING 1",
  buzzy_hive_agent_keys: "DELETE FROM buzzy_hive_agent_keys WHERE user_id = $1 RETURNING 1",
  buzzy_getting_started: "DELETE FROM buzzy_getting_started WHERE user_id = $1 RETURNING 1",
  buzzy_privacy_notes: "DELETE FROM buzzy_privacy_notes WHERE user_id = $1 RETURNING 1",
  buzzy_board_sharing: "DELETE FROM buzzy_board_sharing WHERE user_id = $1 RETURNING 1",
  // The brain (0084): where the person and the tidy filed things, the folders they made, which
  // folders their turns were about, when it was last tidied, and the marker for Code Monkey.
  buzzy_brain_places: "DELETE FROM buzzy_brain_places WHERE user_id = $1 RETURNING 1",
  buzzy_brain_folders: "DELETE FROM buzzy_brain_folders WHERE user_id = $1 RETURNING 1",
  buzzy_brain_touches: "DELETE FROM buzzy_brain_touches WHERE user_id = $1 RETURNING 1",
  buzzy_brain_tidy: "DELETE FROM buzzy_brain_tidy WHERE user_id = $1 RETURNING 1",
  buzzy_agent_starters: "DELETE FROM buzzy_agent_starters WHERE user_id = $1 RETURNING 1",
  // This computer and the cloud (0085): on the website, the computers linked to the account
  // (their keys stop working) and any link code it said yes to; in the app on a computer, its
  // link to a cloud account, what it knew was in both places, and questions waiting for a yes.
  buzzy_sync_devices: "DELETE FROM buzzy_sync_devices WHERE user_id = $1 RETURNING 1",
  buzzy_sync_link_codes: "DELETE FROM buzzy_sync_link_codes WHERE user_id = $1 RETURNING 1",
  buzzy_sync_link: "DELETE FROM buzzy_sync_link WHERE user_id = $1 RETURNING 1",
  buzzy_sync_map: "DELETE FROM buzzy_sync_map WHERE user_id = $1 RETURNING 1",
  buzzy_sync_offers: "DELETE FROM buzzy_sync_offers WHERE user_id = $1 RETURNING 1",
};

/** How long an account's deletion waits for the Hive, at most. */
const LEAVE_MS = 5_000;
/**
 * What the person has up on the Hive comes down before their rows go: the keys to take it down are in
 * those rows, and afterwards nobody could. Deleting is their right and never depends on this: it gets a few
 * seconds, and whatever goes wrong or takes longer is let go (a card runs out by itself in two weeks).
 * Should it still be at it after that, it only updates rows, and those are gone: nothing comes back.
 */
async function leaveFirst(sql: any, userId: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((done) => { timer = setTimeout(() => done("it took too long"), LEAVE_MS); });
  // Only loaded here: the Hive has nothing to do with the rest of this file.
  const leave = import("./hiveSide").then((h) => h.leaveTheHive(sql, userId)).then(() => "", (e) => (e instanceof Error ? e.message : String(e)));
  const wrong = await Promise.race([leave, late]);
  clearTimeout(timer);
  if (wrong) console.warn("[account] leaving the Hive before the deletion:", wrong.slice(0, 200));
}

/** One-action account deletion. Returns per-table row counts for the receipt. */
export async function deleteAccountData(sql: any, userId: string): Promise<Record<string, number>> {
  await leaveFirst(sql, userId);
  const receipt: Record<string, number> = {};
  for (const [table, statement] of Object.entries(DELETION_STATEMENTS)) {
    const rows = await sql.query(statement, [userId]);
    receipt[table] = rows.length;
  }
  return receipt;
}

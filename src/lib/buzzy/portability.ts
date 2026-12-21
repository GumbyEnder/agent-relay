/**
 * Buzzy data export + account deletion (plan doc 23, "the owner owns the data").
 *
 * - Export: everything out, one click — profile(s), confirmed facts, customer
 *   memory, templates, approved documents. Ordinary file formats: documents
 *   as .md, data as .csv, all inside one .zip (jszip, already a dependency).
 * - Deletion: one action, plain confirmation flag, no support ticket. Removes
 *   every buzzy_* row for the user.
 */

import JSZip from "jszip";

function csvEscape(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows: Array<Record<string, unknown>>): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  return [headers.join(","), ...rows.map((r) => headers.map((h) => csvEscape(r[h])).join(","))].join("\n");
}

export interface ExportBundle {
  filename: string;
  bytes: Uint8Array;
}

/** Build the one-click export bundle. Everything the owner put in, as files. */
export async function buildExportBundle(sql: any, userId: string): Promise<ExportBundle> {
  const companies = await sql`
    SELECT id, name, one_liner, website, customer_memory, created_at
    FROM buzzy_companies WHERE user_id = ${userId} ORDER BY created_at ASC`;
  const facts = await sql`
    SELECT company_id, fact_key, label, value, status, source_label, updated_at
    FROM buzzy_company_facts WHERE user_id = ${userId} ORDER BY updated_at ASC`;
  const templates = await sql`
    SELECT id, name, kind, structure, created_at
    FROM buzzy_templates WHERE user_id = ${userId} ORDER BY created_at ASC`;
  const jobs = await sql`
    SELECT id, company_id, title, status, data, updated_at
    FROM buzzy_jobs WHERE user_id = ${userId} AND data->>'draft' IS NOT NULL
    ORDER BY updated_at DESC LIMIT 200`;
  const memory = await sql`
    SELECT key, value, updated_at FROM buzzy_user_memory
    WHERE user_id = ${userId} ORDER BY updated_at DESC`;
  // The Zilla agents the person made and the job they gave each one (0065). Their own
  // words, so they leave with them. An older database without the table exports none.
  let agents: any[] = [];
  try {
    agents = await sql`
      SELECT id, name, creature, look, role, instructions, face, created_at
      FROM buzzy_agents WHERE user_id = ${userId} ORDER BY pos ASC, created_at ASC`;
  } catch { agents = []; }
  // The 3D models they asked for (0072): the words or picture each was made from — a
  // prompt sent straight to the 3D maker has no conversation of its own to export.
  let models3d: any[] = [];
  try {
    models3d = await sql`
      SELECT meshy_id, kind, purpose, prompt, texture_prompt, picture_id, parent_id, created_at
      FROM buzzy_model3d_jobs WHERE user_id = ${userId} ORDER BY created_at ASC`;
  } catch { /* an older schema: nothing to export */ }
  // Their video books (0098): the idea in their own words, the plan BeeZilla made from it, where each
  // stands and what it cost. The pictures, voices and music are Library files, exported with those.
  let videoBooks: any[] = [];
  try {
    videoBooks = await sql`
      SELECT id, title, status, budget_cents, data, created_at FROM buzzy_video_books WHERE user_id = ${userId} ORDER BY created_at ASC`;
  } catch { /* an older schema: nothing to export */ }
  // The colonies those agents are grouped into (0066), each with the person's own words for
  // its purpose. Read apart from the agents so a database that has not had 0066 yet still
  // exports every agent, just with no colony named.
  let seats: any[] = [];
  try {
    seats = await sql`
      SELECT a.id AS agent_id, c.id AS colony_id, c.name, c.purpose
      FROM buzzy_agents a
      JOIN buzzy_agent_colonies c ON c.id = a.colony_id AND c.user_id = a.user_id
      WHERE a.user_id = ${userId}
      ORDER BY c.pos ASC, c.created_at ASC, a.pos ASC, a.created_at ASC`;
  } catch { seats = []; }
  // What their agents said to each other (one asking another, and the answer: agentTalk.ts), kept
  // in the conversation it was said in (0083, read per conversation since 0087): their own agents'
  // words, so they leave with them, each with its conversation. Oldest first; an older database
  // without the table exports none.
  let talk: any[] = [];
  try {
    talk = await sql`
      SELECT created_at, session_id, from_name, to_name, kind, body
      FROM buzzy_hive_messages WHERE user_id = ${userId} ORDER BY id ASC LIMIT 20000`;
  } catch { talk = []; }
  // The brain (0084): the folders the person made and where they moved things themselves. What the
  // tidy decided is not theirs to keep (it is worked out again from what they have).
  let brainPlaces: any[] = [];
  let brainFolders: any[] = [];
  try {
    brainPlaces = await sql`SELECT item, path, placed_at FROM buzzy_brain_places WHERE user_id = ${userId} AND placed_by = 'person' ORDER BY path ASC`;
    brainFolders = await sql`SELECT path, created_at FROM buzzy_brain_folders WHERE user_id = ${userId} ORDER BY path ASC`;
  } catch { brainPlaces = []; brainFolders = []; }
  const colonyOf = new Map<string, string>(seats.map((s: any) => [s.agent_id, s.name]));
  const colonies = new Map<string, { name: string; purpose: string; agents: string[] }>();
  for (const s of seats) {
    const c: { name: string; purpose: string; agents: string[] } = colonies.get(s.colony_id) ?? { name: s.name, purpose: s.purpose, agents: [] };
    c.agents.push(agents.find((a: any) => a.id === s.agent_id)?.name ?? "");
    colonies.set(s.colony_id, c);
  }

  // CR-67 (#745): what their turns spent — the same numbers the Usage screen and its CSV
  // export show, and numbers only: this table has no column that could hold a message.
  // An older database without the table exports no file at all, rather than an empty one
  // that would read as "you spent nothing".
  let usage: any[] = [];
  try {
    usage = await sql`
      SELECT occurred_at, kind, model, scope, status, attempt,
             prompt_tokens, completion_tokens, cost_usd, turn_id, session_id, job_id
      FROM bz_usage_ledger WHERE user_id = ${userId} ORDER BY occurred_at DESC LIMIT 50000`;
  } catch { usage = []; }

  const zip = new JSZip();
  const stamp = new Date().toISOString().slice(0, 10);

  // Data as CSV
  zip.file("companies.csv", toCsv(companies.map((c: any) => ({ id: c.id, name: c.name, one_liner: c.one_liner, website: c.website }))));
  zip.file("company_facts.csv", toCsv(facts.map((f: any) => ({ company_id: f.company_id, key: f.fact_key, label: f.label, value: f.value, status: f.status, source: f.source_label }))));
  zip.file("remembered_decisions.csv", toCsv(memory.map((m: any) => ({ key: m.key, value: m.value, updated_at: m.updated_at }))));
  zip.file("templates.csv", toCsv(templates.map((t: any) => ({ id: t.id, name: t.name, kind: t.kind, headings: (t.structure?.headings ?? []).join(" | ") }))));
  if (agents.length) {
    zip.file("zilla_agents.csv", toCsv(agents.map((a: any) => ({
      name: a.name, zilla: a.look ? `${a.look} ${a.creature}` : a.creature, helps_with: a.role, in_your_words: a.instructions, face: a.face,
      colony: colonyOf.get(a.id) ?? "",
    }))));
  }
  // A step names its parent the way the parent's own row is named ("txt.…", "ref.…").
  const jobName = new Map<string, string>(models3d.map((m: any) => [String(m.meshy_id), `${m.kind}.${m.meshy_id}`]));
  if (videoBooks.length) {
    zip.file("video_books.csv", toCsv(videoBooks.map((b: any) => {
      const d = (typeof b.data === "string" ? JSON.parse(b.data) : b.data) ?? {};
      return {
        id: b.id, title: b.title, status: b.status, idea: d.brief?.idea ?? "", format: d.brief?.format ?? "",
        minutes: d.brief?.minutes ?? "", scenes: (d.scenes ?? []).map((s: any) => s.title).join(" | "),
        budget_dollars: b.budget_cents == null ? "" : Number(b.budget_cents) / 100, created_at: b.created_at,
      };
    })));
  }
  zip.file("3d_models.csv", toCsv(models3d.map((m: any) => ({
    job: `${m.kind}.${m.meshy_id}`,
    step_of: m.parent_id ? (jobName.get(String(m.parent_id)) ?? String(m.parent_id)) : "",
    made_from: m.picture_id ? `picture ${m.picture_id}` : "words",
    purpose: m.purpose, prompt: m.prompt, look_asked_for: m.texture_prompt ?? "", created_at: m.created_at,
  }))));
  if (colonies.size) {
    zip.file("zilla_colonies.csv", toCsv([...colonies.values()].map((c) => ({ name: c.name, purpose: c.purpose, agents: c.agents.join(" | ") }))));
  }
  if (brainPlaces.length || brainFolders.length) {
    zip.file("brain_your_folders.csv", toCsv([
      ...brainFolders.map((f: any) => ({ kind: "folder you made", path: "brain/" + f.path, thing: "" })),
      ...brainPlaces.map((p: any) => ({ kind: "thing you moved", path: "brain/" + p.path, thing: p.item })),
    ]));
  }
  if (talk.length) {
    zip.file("zilla_talk.csv", toCsv(talk.map((m: any) => ({
      time: m.created_at instanceof Date ? m.created_at.toISOString() : m.created_at,
      conversation: m.session_id ?? "",
      from: m.from_name, to: m.to_name, kind: m.kind, text: m.body,
    }))));
  }
  if (usage.length) {
    zip.file("usage.csv", toCsv(usage.map((u: any) => ({
      time: u.occurred_at instanceof Date ? u.occurred_at.toISOString() : u.occurred_at,
      kind: u.kind, model: u.model ?? "", scope: u.scope ?? "", status: u.status,
      attempt: u.attempt,
      prompt_tokens: u.prompt_tokens ?? "", completion_tokens: u.completion_tokens ?? "",
      cost_usd: u.cost_usd ?? "",
      turn: u.turn_id ?? "", conversation: u.session_id ?? "", job: u.job_id ?? "",
    }))));
  }

  // Approved documents as markdown files
  const docs = zip.folder("approved-documents");
  let docCount = 0;
  for (const j of jobs) {
    const data = typeof j.data === "string" ? JSON.parse(j.data) : j.data;
    if (data?.approved !== "true" && data?.approved !== true) continue;
    const safe = String(j.title || j.id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "document";
    docs?.file(`${j.id.slice(-6)}-${safe}.md`, `# ${j.title}\n\n${data.draft ?? ""}\n`);
    docCount++;
  }

  // Human-readable index
  zip.file("README.txt", [
    "Your BeeZilla export — everything you gave us, in ordinary files.",
    `Exported: ${new Date().toISOString()}`,
    `Companies: ${companies.length}`,
    `Confirmed facts: ${facts.filter((f: any) => f.status === "confirmed").length}`,
    `Approved documents: ${docCount}`,
    `Templates: ${templates.length}`,
    `3D model steps: ${models3d.length}`,
    `Model calls (usage.csv): ${usage.length}`,
    "",
    "Data files are CSV (opens in any spreadsheet). Documents are Markdown",
    "(opens in any text editor or Word). Nothing here is a special format.",
  ].join("\n"));

  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  return { filename: `beezilla-export-${stamp}.zip`, bytes };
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
  // CR-9: a deal memo run is the owner's financial work product, same as a video.
  // Stages and files cascade on the job delete; their bytes live in buzzy_assets.
  buzzy_deal_memo_jobs: "DELETE FROM buzzy_deal_memo_jobs WHERE user_id = $1 RETURNING 1",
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

/** One-action account deletion. Returns per-table row counts for the receipt. */
export async function deleteAccountData(sql: any, userId: string): Promise<Record<string, number>> {
  const receipt: Record<string, number> = {};
  for (const [table, statement] of Object.entries(DELETION_STATEMENTS)) {
    const rows = await sql.query(statement, [userId]);
    receipt[table] = rows.length;
  }
  return receipt;
}

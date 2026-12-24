/**
 * #224 — operator digest (weekly email) + escalation push (immediate email).
 *
 * The product was pull-only: an operator who pays for delegation had to open the
 * board to find out that an agent had stopped, escalated, or gone silent. This
 * module puts two facts in their inbox:
 *
 *   · **Escalation push** — an agent escalates a call on a board you own, you get
 *     one email naming the mission and the question. Sent from the escalate
 *     handler, after the write has committed, never inside the board lock.
 *   · **Weekly digest** — per board: delivered, escalated, stale, and agent
 *     health, rendered from the same tables the board view reads.
 *
 * Three rules this file exists to keep:
 *
 *   1. **Nothing outbound without an explicit live flag.** `sendMail` happily
 *      falls back to SMTP or the dev inbox, and in production that means real
 *      mail to real operators. So a send only happens when
 *      `OPERATOR_MAIL_LIVE=1`; otherwise the run returns (and logs) exactly what
 *      it *would* have sent. A dry run is the default, including on a live host.
 *   2. **Opt-out is per operator, and it covers both mails.** The flag lives in
 *      the same `ar_operator_prefs.prefs` row as the console's other settings
 *      (`operatorDigest: false`). A missing row means opted in; a board with no
 *      owner (the shared demo board) is never mailed.
 *   3. **A retry is not a second email.** Every send records a row in
 *      `ar_operator_mail` under a dedupe key before it returns, and the unique
 *      index makes a duplicate insert the no-op that skips the send. The weekly
 *      key is `digest:<user>:<iso-week>`; the escalation key is `call:<id>`.
 *
 * No Drops, no plans, no billing, no new secret: the mailer is the Resend/SMTP
 * one auth already uses (`src/lib/mailer.ts`).
 */
import type { Sql } from "@/lib/db";
import { brandLabel, mailFromAddress, sendMail } from "@/lib/mailer";
import { readOperatorPrefsRow } from "@/lib/operator-prefs.server";

/** Working definition of "stale": no update and no heartbeat for this long. */
export const STALE_AFTER_HOURS = 72;
/** Weekly window. Long enough that a Sunday run sees the whole prior week. */
export const DIGEST_WINDOW_DAYS = 7;
/** At most one escalation mail per board in this window, however many calls. */
const ESCALATION_QUIET_MINUTES = 10;

export type DigestMission = {
  id: string;
  title: string;
  columnId: string;
  /** Hours since the mission last moved or its agent last checked in. */
  ageHours: number;
};

export type DigestCall = {
  id: string;
  missionTitle: string;
  question: string;
  urgency: string;
  ageHours: number;
};

export type DigestAgent = {
  id: string;
  name: string;
  status: string;
  /** Hours since last heartbeat, or null when it has never checked in. */
  heartbeatAgeHours: number | null;
};

export type BoardDigest = {
  projectId: string;
  name: string;
  slug: string;
  ownerUserId: string;
  ownerEmail: string;
  ownerName: string;
  delivered: number;
  escalatedThisWeek: number;
  openEscalations: number;
  stale: number;
  inbox: number;
  ready: number;
  running: number;
  needsHuman: number;
  staleMissions: DigestMission[];
  openCalls: DigestCall[];
  agents: DigestAgent[];
  agentsSilent: number;
  agentsOffline: number;
};

export type DigestResult = {
  /** ISO week key, e.g. `2026-W49`. */
  week: string;
  generatedAt: string;
  live: boolean;
  boards: BoardDigest[];
  /** Boards whose owner opted out (counted, never mailed). */
  optedOut: number;
  sent: Array<{ projectId: string; to: string; dedupeKey: string; transport: string }>;
  skipped: Array<{ projectId: string; reason: string }>;
};

function env(key: string): string | undefined {
  const v = process.env[key]?.trim();
  return v || undefined;
}

/** The single live switch. Absent/anything-but-1 means dry run. */
export function operatorMailIsLive(): boolean {
  return env("OPERATOR_MAIL_LIVE") === "1";
}

/**
 * ISO-8601 week key (Monday-based), computed in UTC so two hosts agree.
 * `2026-12-01` → `2026-W49`.
 */
export function isoWeekKey(when: Date): string {
  const d = new Date(Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), when.getUTCDate()));
  const day = d.getUTCDay() || 7; // Sunday → 7
  d.setUTCDate(d.getUTCDate() + 4 - day); // Thursday of this week decides the year
  const year = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/**
 * Read every owned board and summarise it. One query per fact family, grouped in
 * JS: the boards an operator owns are few, and five small queries beat five
 * correlated subqueries that are hard to read and easy to get wrong.
 */
export async function collectDigest(
  sqlIn: Sql,
  opts: { now?: Date } = {},
): Promise<BoardDigest[]> {
  const sql = sqlIn;
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - DIGEST_WINDOW_DAYS * 86_400_000);
  const staleBefore = new Date(now.getTime() - STALE_AFTER_HOURS * 3_600_000);
  const silentBefore = new Date(now.getTime() - 24 * 3_600_000);

  const boards = (await sql`
    select p.id, p.name, p.slug, p.owner_user_id, u.email, u.name as owner_name
    from ar_projects p
    join "user" u on u.id = p.owner_user_id
    where p.owner_user_id is not null
      and p.archived_at is null
    order by p.name asc
  `) as Array<{
    id: string;
    name: string;
    slug: string;
    owner_user_id: string;
    email: string;
    owner_name: string | null;
  }>;

  const byProject = new Map<string, BoardDigest>();
  for (const b of boards) {
    byProject.set(String(b.id), {
      projectId: String(b.id),
      name: String(b.name),
      slug: String(b.slug),
      ownerUserId: String(b.owner_user_id),
      ownerEmail: String(b.email ?? ""),
      ownerName: String(b.owner_name ?? ""),
      delivered: 0,
      escalatedThisWeek: 0,
      openEscalations: 0,
      stale: 0,
      inbox: 0,
      ready: 0,
      running: 0,
      needsHuman: 0,
      staleMissions: [],
      openCalls: [],
      agents: [],
      agentsSilent: 0,
      agentsOffline: 0,
    });
  }
  if (byProject.size === 0) return [];

  const counts = (await sql`
    select project_id,
      count(*) filter (where column_id = 'done' and updated_at >= ${since.toISOString()})::int as delivered,
      count(*) filter (where column_id = 'inbox')::int as inbox,
      count(*) filter (where column_id = 'ready')::int as ready,
      count(*) filter (where column_id = 'running')::int as running,
      count(*) filter (where column_id = 'needs_human')::int as needs_human,
      count(*) filter (
        where column_id <> 'done'
          and coalesce(last_heartbeat, updated_at) < ${staleBefore.toISOString()}
      )::int as stale
    from ar_missions
    group by project_id
  `) as Array<Record<string, unknown>>;
  for (const r of counts) {
    const b = byProject.get(String(r.project_id));
    if (!b) continue;
    b.delivered = Number(r.delivered ?? 0);
    b.inbox = Number(r.inbox ?? 0);
    b.ready = Number(r.ready ?? 0);
    b.running = Number(r.running ?? 0);
    b.needsHuman = Number(r.needs_human ?? 0);
    b.stale = Number(r.stale ?? 0);
  }

  const staleRows = (await sql`
    select project_id, id, title, column_id,
      floor(extract(epoch from (now() - coalesce(last_heartbeat, updated_at))) / 3600)::int as age_hours
    from ar_missions
    where column_id <> 'done'
      and coalesce(last_heartbeat, updated_at) < ${staleBefore.toISOString()}
    order by coalesce(last_heartbeat, updated_at) asc
  `) as Array<Record<string, unknown>>;
  for (const r of staleRows) {
    const b = byProject.get(String(r.project_id));
    if (!b) continue;
    b.staleMissions.push({
      id: String(r.id),
      title: String(r.title),
      columnId: String(r.column_id),
      ageHours: Number(r.age_hours ?? 0),
    });
  }

  const calls = (await sql`
    select project_id, id, mission_id, question, urgency, resolved_at, created_at,
      floor(extract(epoch from (now() - created_at)) / 3600)::int as age_hours
    from ar_calls
    where created_at >= ${since.toISOString()} or resolved_at is null
    order by created_at desc
  `) as Array<Record<string, unknown>>;
  const missionTitles = new Map<string, string>(
    (
      (await sql`
        select id, title from ar_missions
        where id in (select mission_id from ar_calls where resolved_at is null)
      `) as Array<{ id: string; title: string }>
    ).map((m) => [String(m.id), String(m.title)]),
  );
  for (const r of calls) {
    const b = byProject.get(String(r.project_id));
    if (!b) continue;
    const open = r.resolved_at == null;
    if (r.created_at != null && new Date(String(r.created_at)).getTime() >= since.getTime()) {
      b.escalatedThisWeek += 1;
    }
    if (!open) continue;
    b.openEscalations += 1;
    b.openCalls.push({
      id: String(r.id),
      missionTitle: missionTitles.get(String(r.mission_id)) ?? String(r.mission_id),
      question: String(r.question),
      urgency: String(r.urgency ?? "p2"),
      ageHours: Number(r.age_hours ?? 0),
    });
  }

  const agents = (await sql`
    select ba.project_id, a.id, a.name, a.status, a.last_heartbeat,
      case when a.last_heartbeat is null then null
        else floor(extract(epoch from (now() - a.last_heartbeat)) / 3600)::int end as age_hours
    from ar_board_agents ba
    join ar_agents a on a.id = ba.agent_id
    order by a.name asc
  `) as Array<Record<string, unknown>>;
  for (const r of agents) {
    const b = byProject.get(String(r.project_id));
    if (!b) continue;
    const age = r.age_hours == null ? null : Number(r.age_hours);
    const status = String(r.status ?? "online");
    // Never checked in, or last seen more than 24h ago.
    const silent = age == null ? true : new Date(String(r.last_heartbeat)) < silentBefore;
    b.agents.push({ id: String(r.id), name: String(r.name), status, heartbeatAgeHours: age });
    if (silent) b.agentsSilent += 1;
    if (status !== "online") b.agentsOffline += 1;
  }

  return [...byProject.values()];
}

function hoursLabel(h: number): string {
  if (h < 48) return `${h}h`;
  const days = Math.floor(h / 24);
  return `${days}d`;
}

const escHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** One board's numbers as text lines. Pure, so a dry run shows exactly what sends. */
function digestBoardText(b: BoardDigest): string[] {
  const lines: string[] = [];
  lines.push(b.name);
  lines.push(`  Delivered: ${b.delivered}`);
  lines.push(`  Escalated: ${b.escalatedThisWeek} (${b.openEscalations} still open)`);
  lines.push(`  Stale:     ${b.stale} (no movement in ${STALE_AFTER_HOURS}h)`);
  lines.push(
    `  Agents:    ${b.agents.length} on this board, ${b.agentsSilent} silent (>24h), ` +
      `${b.agentsOffline} not online`,
  );
  for (const a of b.agents) {
    const hb =
      a.heartbeatAgeHours == null
        ? "never checked in"
        : `last seen ${hoursLabel(a.heartbeatAgeHours)} ago`;
    lines.push(`    · ${a.name} — ${a.status}, ${hb}`);
  }
  if (b.openCalls.length) {
    lines.push(`  Open escalations (${b.openCalls.length}):`);
    for (const c of b.openCalls.slice(0, 10)) {
      lines.push(`    · [${c.urgency}] ${c.missionTitle} (${hoursLabel(c.ageHours)}): ${c.question}`);
    }
    if (b.openCalls.length > 10) lines.push(`    …and ${b.openCalls.length - 10} more`);
  }
  if (b.staleMissions.length) {
    lines.push(`  Stale work (${Math.min(b.staleMissions.length, 10)} shown):`);
    for (const m of b.staleMissions.slice(0, 10)) {
      lines.push(`    · ${m.title} — ${m.columnId}, ${hoursLabel(m.ageHours)}`);
    }
    if (b.staleMissions.length > 10) lines.push(`    …and ${b.staleMissions.length - 10} more`);
  }
  return lines;
}

function digestBoardHtml(b: BoardDigest): string {
  const stat = (label: string, value: string) =>
    `<tr><td style="padding:3px 16px 3px 0;color:#666">${escHtml(label)}</td><td style="padding:3px 0"><strong>${escHtml(value)}</strong></td></tr>`;
  return `
      <h3 style="margin:22px 0 6px;font-size:15px">${escHtml(b.name)}</h3>
      <table style="border-collapse:collapse;font-size:14px">
        ${stat("Delivered", String(b.delivered))}
        ${stat("Escalated", `${b.escalatedThisWeek} (${b.openEscalations} still open)`)}
        ${stat("Stale", `${b.stale} (no movement in ${STALE_AFTER_HOURS}h)`)}
        ${stat("Agents", `${b.agents.length} on board · ${b.agentsSilent} silent · ${b.agentsOffline} not online`)}
      </table>
      ${
        b.openCalls.length
          ? `<ul style="margin:8px 0 0;padding-left:18px;font-size:14px">${b.openCalls
              .slice(0, 10)
              .map(
                (c) =>
                  `<li>[${escHtml(c.urgency)}] <strong>${escHtml(c.missionTitle)}</strong> — ${escHtml(c.question)} <span style="color:#666">(${hoursLabel(c.ageHours)})</span></li>`,
              )
              .join("")}</ul>`
          : ""
      }
      ${
        b.staleMissions.length
          ? `<p style="margin:10px 0 4px;font-size:13px;color:#666">Stale work</p><ul style="margin:0;padding-left:18px;font-size:14px">${b.staleMissions
              .slice(0, 10)
              .map((m) => `<li>${escHtml(m.title)} — ${escHtml(m.columnId)}, ${hoursLabel(m.ageHours)}</li>`)
              .join("")}</ul>`
          : ""
      }`;
}

export type RenderedDigest = {
  subject: string;
  text: string;
  html: string;
  totals: { delivered: number; escalated: number; stale: number; boards: number };
};

/**
 * One email per operator covering every board they own. Three boards must not
 * mean three Tuesday emails — the point of the digest is one thing to read.
 */
export function renderOwnerDigest(boards: BoardDigest[], ownerName?: string): RenderedDigest {
  const brand = brandLabel();
  const totals = {
    delivered: boards.reduce((n, b) => n + b.delivered, 0),
    escalated: boards.reduce((n, b) => n + b.escalatedThisWeek, 0),
    stale: boards.reduce((n, b) => n + b.stale, 0),
    boards: boards.length,
  };
  const who = ownerName?.trim() || "there";
  const subject =
    `Your boards this week — ${totals.delivered} delivered, ` +
    `${totals.escalated} escalated, ${totals.stale} stale`;
  const text = [
    `Hi ${who},`,
    "",
    `Across ${totals.boards} board${totals.boards === 1 ? "" : "s"}, past ${DIGEST_WINDOW_DAYS} days:`,
    `delivered ${totals.delivered}, escalated ${totals.escalated}, stale ${totals.stale}.`,
    "",
    ...boards.flatMap((b) => [...digestBoardText(b), ""]),
    `Open your boards: ${env("BETTER_AUTH_URL") ?? "https://app.devboards.ai"}/`,
    "",
    `Turn this off: POST /api/agent/ops/digest/prefs {"enabled": false}`,
    "",
    `— ${brand}`,
  ].join("\n");
  const html = `
    <div style="font-family:system-ui,sans-serif;line-height:1.5;max-width:34rem">
      <p>Hi ${escHtml(who)},</p>
      <p>Across <strong>${totals.boards}</strong> board${totals.boards === 1 ? "" : "s"}, past ${DIGEST_WINDOW_DAYS} days:
      <strong>${totals.delivered}</strong> delivered, <strong>${totals.escalated}</strong> escalated,
      <strong>${totals.stale}</strong> stale.</p>
      ${boards.map(digestBoardHtml).join("")}
      <p style="margin:22px 0 4px"><a href="${escHtml(env("BETTER_AUTH_URL") ?? "https://app.devboards.ai")}/">Open your boards</a></p>
      <p style="color:#666;font-size:12px;margin:12px 0 0">— ${escHtml(brand)} ·
      turn this off: POST /api/agent/ops/digest/prefs with {"enabled": false}</p>
    </div>
  `.trim();
  return { subject, text, html, totals };
}

/** Answer "is this operator opted out?" for a user id. Missing row = opted in. */
export async function operatorDigestEnabled(sqlIn: Sql, userId: string): Promise<boolean> {
  const prefs = await readOperatorPrefsRow(sqlIn, userId);
  return prefs.operatorDigest !== false;
}

/**
 * Claim a send slot. Returns false when the key was already used (or a race won
 * the insert), so the caller sends nothing. Recorded before delivery so a crash
 * mid-send cannot produce a second mail on the retry.
 */
async function claimMailSlot(
  sqlIn: Sql,
  row: {
    id: string;
    kind: "digest" | "escalation";
    projectId: string;
    ownerUserId: string;
    dedupeKey: string;
    toEmail: string;
  },
): Promise<boolean> {
  const sql = sqlIn;
  const rows = (await sql`
    insert into ar_operator_mail (id, kind, project_id, owner_user_id, dedupe_key, to_email)
    values (${row.id}, ${row.kind}, ${row.projectId}, ${row.ownerUserId}, ${row.dedupeKey}, ${row.toEmail})
    on conflict (kind, dedupe_key) do nothing
    returning id
  `) as Array<{ id: string }>;
  return rows.length > 0;
}

async function markTransport(sqlIn: Sql, id: string, transport: string): Promise<void> {
  const sql = sqlIn;
  await sql`update ar_operator_mail set transport = ${transport} where id = ${id}`;
}

/**
 * The weekly run. Defaults to a dry run; pass `{ live: true }` only from a path
 * that has already decided (the ops endpoint requires OPERATOR_MAIL_LIVE too).
 */
export async function runWeeklyDigest(
  sqlIn: Sql,
  opts: { now?: Date; live?: boolean } = {},
): Promise<DigestResult> {
  const sql = sqlIn;
  const now = opts.now ?? new Date();
  const week = isoWeekKey(now);
  const live = (opts.live ?? true) && operatorMailIsLive();

  const boards = await collectDigest(sql, { now });
  const result: DigestResult = {
    week,
    generatedAt: now.toISOString(),
    live,
    boards,
    optedOut: 0,
    sent: [],
    skipped: [],
  };

  // One email per operator, not per board.
  const byOwner = new Map<string, BoardDigest[]>();
  for (const b of boards) {
    const list = byOwner.get(b.ownerUserId) ?? [];
    list.push(b);
    byOwner.set(b.ownerUserId, list);
  }

  for (const [ownerUserId, owned] of byOwner) {
    const withEmail = owned.filter((b) => b.ownerEmail);
    const noEmail = owned.filter((b) => !b.ownerEmail);
    for (const b of noEmail) {
      result.skipped.push({ projectId: b.projectId, reason: "owner has no email" });
    }
    if (withEmail.length === 0) continue;
    if (!(await operatorDigestEnabled(sql, ownerUserId))) {
      result.optedOut += withEmail.length;
      for (const b of withEmail) {
        result.skipped.push({ projectId: b.projectId, reason: "owner opted out" });
      }
      continue;
    }

    const to = withEmail[0]!.ownerEmail;
    const dedupeKey = `digest:${ownerUserId}:${week}`;
    const mail = renderOwnerDigest(withEmail, withEmail[0]!.ownerName);
    const id = `omail_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const claimed = await claimMailSlot(sql, {
      id,
      kind: "digest",
      // The ledger row points at the first board; the key is the owner's week.
      projectId: withEmail[0]!.projectId,
      ownerUserId,
      dedupeKey,
      toEmail: to,
    });
    if (!claimed) {
      for (const b of withEmail) {
        result.skipped.push({ projectId: b.projectId, reason: `already sent for ${week}` });
      }
      continue;
    }

    if (!live) {
      await markTransport(sql, id, "dry");
      result.sent.push({ projectId: withEmail[0]!.projectId, to, dedupeKey, transport: "dry" });
      continue;
    }

    const delivered = await sendMail({
      to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
    await markTransport(sql, id, delivered.transport);
    result.sent.push({
      projectId: withEmail[0]!.projectId,
      to,
      dedupeKey,
      transport: delivered.transport,
    });
    console.info(`[digest] ${week} → ${to} (${delivered.transport}) ${mail.subject}`);
  }

  return result;
}

/**
 * Escalation push. Called after the escalate write has committed.
 *
 * `dry` is honoured for tests; production goes live only with OPERATOR_MAIL_LIVE.
 * Returns a small record so the caller (and the test) can assert what happened
 * without reading the mailer's inbox.
 */
export async function escalationPush(
  sqlIn: Sql,
  input: {
    projectId: string;
    missionId: string;
    missionTitle: string;
    callId: string;
    question: string;
    agentName: string;
    urgency?: string;
    now?: Date;
    dry?: boolean;
  },
): Promise<{ sent: boolean; reason?: string; transport?: string }> {
  const sql = sqlIn;
  const now = input.now ?? new Date();
  const live = !input.dry && operatorMailIsLive();

  const owners = (await sql`
    select p.id, p.name, p.owner_user_id, u.email, u.name as owner_name
    from ar_projects p
    join "user" u on u.id = p.owner_user_id
    where p.id = ${input.projectId} and p.owner_user_id is not null
    limit 1
  `) as Array<{
    id: string;
    name: string;
    owner_user_id: string;
    email: string;
    owner_name: string | null;
  }>;
  const board = owners[0];
  if (!board) return { sent: false, reason: "board has no owner" };
  if (!(await operatorDigestEnabled(sql, String(board.owner_user_id)))) {
    return { sent: false, reason: "owner opted out" };
  }

  // One mail per board per quiet window; the agent may escalate three things in
  // one minute and the owner should read one message, not three.
  const recent = (await sql`
    select id from ar_operator_mail
    where kind = 'escalation' and project_id = ${input.projectId}
      and at > ${new Date(now.getTime() - ESCALATION_QUIET_MINUTES * 60_000).toISOString()}
    limit 1
  `) as Array<{ id: string }>;
  if (recent.length) return { sent: false, reason: "quiet window" };

  const dedupeKey = `call:${input.callId}`;
  const id = `omail_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const claimed = await claimMailSlot(sql, {
    id,
    kind: "escalation",
    projectId: input.projectId,
    ownerUserId: String(board.owner_user_id),
    dedupeKey,
    toEmail: String(board.email ?? ""),
  });
  if (!claimed) return { sent: false, reason: "already sent" };

  const urgency = input.urgency ?? "p2";
  const subject = `${input.agentName} needs a decision on ${board.name}: ${input.missionTitle}`;
  const text = [
    `${input.agentName} escalated a mission on ${board.name}.`,
    "",
    `Mission:  ${input.missionTitle}`,
    `Priority: ${urgency}`,
    "",
    input.question,
    "",
    `Reply on the board: ${env("BETTER_AUTH_URL") ?? "https://app.devboards.ai"}/`,
    "",
    `— ${brandLabel()} · turn escalation mail off: POST /api/agent/ops/digest/prefs {"enabled": false}`,
  ].join("\n");
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const html = `
    <div style="font-family:system-ui,sans-serif;line-height:1.5;max-width:34rem">
      <p><strong>${esc(input.agentName)}</strong> escalated a mission on <strong>${esc(board.name)}</strong>.</p>
      <p style="margin:0"><span style="color:#666">Mission:</span> ${esc(input.missionTitle)}<br/>
      <span style="color:#666">Priority:</span> ${esc(urgency)}</p>
      <blockquote style="margin:14px 0;padding:10px 14px;background:#f5f5f5;border-left:3px solid #999">${esc(input.question)}</blockquote>
      <p><a href="${esc(env("BETTER_AUTH_URL") ?? "https://app.devboards.ai")}/">Reply on the board</a></p>
      <p style="color:#666;font-size:12px;margin:12px 0 0">— ${esc(brandLabel())} · turn escalation mail off: POST /api/agent/ops/digest/prefs with {"enabled": false}</p>
    </div>
  `.trim();

  if (!live) {
    await markTransport(sql, id, "dry");
    return { sent: false, reason: "dry run", transport: "dry" };
  }

  const mail = await sendMail({
    to: String(board.email),
    subject,
    text,
    html,
    brand: brandLabel(),
  });
  await markTransport(sql, id, mail.transport);
  console.info(`[escalation] ${board.name} → ${board.email} (${mail.transport}) ${subject}`);
  return { sent: true, transport: mail.transport };
}

/** From address, exported so a test can prove which identity would send. */
export function operatorMailFrom(): string {
  return mailFromAddress(brandLabel());
}

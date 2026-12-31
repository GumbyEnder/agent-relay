/**
 * The BeeZilla folder on this computer, and Show in folder.
 *
 * Owner, 2026-12-08 (docs/decisions/see-how-it-works.md): "Whenever it creates something locally on
 * the local version of this, you should be able to right click it and show in a folder. So like if
 * it's created an image, it should be able to show you that in a folder. Regardless, everything in
 * memory as well is going to be on a folder in your computer. So you should be able to click
 * anything, including chat history, and see the actual thing in your folder in your computer."
 *
 * So in the BeeZilla app on a computer (BZ_RUNTIME=local) everything the Memory tree holds is also
 * a real file, in one folder laid out like that tree (brain.ts): Documents/BeeZilla/Knowledge/…,
 * Systems/…, Assets/…. Memories, agents' agent.md, skills and recipes are short text files; a chat
 * is its whole conversation as readable text; a picture or any other file is the file itself.
 * The files are written from what BeeZilla keeps (its database stays the source): when something is
 * shown, and quietly after each turn, only what is missing or changed is written. Nothing in the
 * folder is ever deleted by BeeZilla, and nothing the person puts there is read back.
 *
 * Show in folder opens the computer's own file window with the thing picked (Finder `open -R`,
 * Explorer `/select,`, or the folder itself on Linux). The website has no folder on anyone's
 * computer, so there it answers "not here" and the page never offers it.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Sql } from "@/lib/db";
import { buildBrain, type Brain, type BrainItem } from "./brain";
import { isLocalRuntime } from "./cloudSync";

type Env = Record<string, string | undefined>;

/** Where the folder is: BZ_FILES_DIR, else Documents/BeeZilla (or ~/BeeZilla where there is no Documents). */
export function folderRoot(env: Env = process.env, home = homedir()): string {
  const own = (env.BZ_FILES_DIR ?? "").trim();
  if (own) return resolve(own);
  const docs = join(home, "Documents");
  return existsSync(docs) ? join(docs, "BeeZilla") : join(home, "BeeZilla");
}

/** Is there a folder on this computer to show? Only in the BeeZilla app (BZ_RUNTIME=local). */
export function hasLocalFolder(env: Env = process.env): boolean {
  return isLocalRuntime(env);
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * A name every computer accepts: no slashes, colons or other characters Windows or macOS refuse,
 * no control characters, no trailing dot or space, not a reserved Windows name, at most 80 long.
 */
export function safeName(raw: unknown, fallback = "Untitled"): string {
  let s = Array.from(String(raw ?? ""), (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch)).join("")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/g, "");
  if (/^\.+$/.test(s)) s = "";
  if (!s) s = fallback;
  if (WINDOWS_RESERVED.test(s.replace(/\..*$/, ""))) s = s + "_";
  return s;
}

/** A file's ending from its kind or its own name: ".png", ".md". */
export function extensionFor(contentType: string | undefined, name: string | undefined): string {
  const own = /\.([A-Za-z0-9]{1,8})$/.exec(String(name ?? ""));
  if (own) return "." + own[1]!.toLowerCase();
  const t = String(contentType ?? "").toLowerCase();
  const map: Record<string, string> = {
    "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/svg+xml": ".svg",
    "audio/mpeg": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mp4": ".m4a", "audio/ogg": ".ogg",
    "video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov",
    "model/gltf-binary": ".glb", "model/gltf+json": ".gltf", "application/pdf": ".pdf",
    "text/plain": ".txt", "text/markdown": ".md", "text/csv": ".csv", "application/json": ".json",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  };
  return map[t] ?? "";
}

/** Is `child` inside `root`? (Every path written or shown is checked: nothing leaves the folder.) */
export function inside(root: string, child: string): boolean {
  const rel = relative(resolve(root), resolve(child));
  return !!rel && !isAbsolute(rel) && rel.split(sep)[0] !== "..";
}

/** The folders of one Memory path in words: "knowledge/programming" → ["Knowledge", "Programming"]. */
function folderNames(path: string, labels: Map<string, string>): string[] {
  const parts = String(path || "").split("/").filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const key = parts.slice(0, i + 1).join("/");
    const label = labels.get(key) || parts[i]!.replace(/[-_]+/g, " ");
    out.push(safeName(label.charAt(0).toUpperCase() + label.slice(1), "Folder"));
  }
  return out;
}

/** Where each Memory item lives in the folder (relative path, with its ending), by item id. */
export function planFiles(brain: Pick<Brain, "items" | "folders">): Map<string, string> {
  const labels = new Map<string, string>();
  for (const f of brain.folders) labels.set(f.path, f.label);
  const out = new Map<string, string>();
  const taken = new Set<string>();
  const items = [...brain.items].filter((i) => i.kind !== "avatar").sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const it of items) {
    const dirs = folderNames(it.path, labels);
    const ext = it.kind === "file" ? extensionFor(it.contentType, it.title) : ".md";
    // A name's own ending goes (a file's is added back from its kind; "agent.md" is not "agent.md.md").
    const base = safeName(it.kind === "file" ? String(it.title).replace(/\.[A-Za-z0-9]{1,8}$/, "") : String(it.title).replace(/\.md$/i, ""), it.kind === "conversation" ? "Chat" : "Untitled");
    let name = base + ext;
    let rel = [...dirs, name].join("/");
    if (taken.has(rel.toLowerCase())) {
      const tag = createHash("sha1").update(it.id).digest("hex").slice(0, 6);
      name = `${base} (${tag})${ext}`;
      rel = [...dirs, name].join("/");
    }
    taken.add(rel.toLowerCase());
    out.set(it.id, rel);
  }
  return out;
}

/** A chat as people read it: who said what, when. */
export function chatText(title: string, rows: Array<{ role: string; content: string; created_at?: unknown }>): string {
  const lines = [`# ${title || "Chat"}`, ""];
  for (const r of rows) {
    if (r.role !== "user" && r.role !== "assistant") continue;
    const when = r.created_at instanceof Date ? r.created_at.toISOString().slice(0, 16).replace("T", " ") : String(r.created_at ?? "").slice(0, 16).replace("T", " ");
    lines.push(`**${r.role === "user" ? "You" : "BeeZilla"}**${when ? ` · ${when}` : ""}`);
    lines.push("");
    lines.push(String(r.content ?? "").trim());
    lines.push("");
  }
  return lines.join("\n");
}

/** What one Memory item's file holds. Null: nothing to write (a file BeeZilla no longer has). */
async function contentOf(sql: Sql, userId: string, it: BrainItem): Promise<Buffer | string | null> {
  if (it.kind === "file") {
    const m = /^file:(\d{1,12})$/.exec(it.id);
    if (!m) return null;
    const rows = await sql`SELECT body FROM buzzy_assets WHERE id = ${Number(m[1])} AND user_id = ${userId} LIMIT 1`;
    const body = (rows[0] as { body?: Uint8Array | Buffer } | undefined)?.body;
    return body ? Buffer.from(body) : null;
  }
  if (it.kind === "conversation") {
    const sid = it.sessionId || it.id.replace(/^chat:/, "");
    const rows = await sql`
      SELECT role, content, created_at FROM buzzy_chat_messages
      WHERE user_id = ${userId} AND session_id = ${sid}
      ORDER BY created_at ASC, id ASC LIMIT 2000`;
    return chatText(it.title, rows as Array<{ role: string; content: string; created_at?: unknown }>);
  }
  if (it.kind === "recipe") {
    const id = it.id.replace(/^recipe:/, "");
    const rows = await sql`SELECT name, graph FROM buzzy_board_recipes WHERE id = ${id} AND user_id = ${userId} LIMIT 1`;
    const r = rows[0] as { name?: string; graph?: unknown } | undefined;
    const lines = [`# ${it.title}`, "", it.sub, ""];
    try {
      const g = (typeof r?.graph === "string" ? JSON.parse(r.graph) : r?.graph) as { nodes?: Array<{ kind?: string; title?: string; body?: string }> } | undefined;
      (g?.nodes ?? []).forEach((n, i) => {
        if (!n || !n.title) return;
        lines.push(`${i + 1}. **${String(n.title).trim()}**${n.body ? ` — ${String(n.body).trim()}` : ""}`);
      });
    } catch { /* the name and summary are still worth having */ }
    return lines.join("\n") + "\n";
  }
  // A memory, an agent's agent.md, a skill: its words.
  const head = it.kind === "agent-md" ? "" : `# ${it.title}\n\n`;
  const body = [it.body, it.kind === "agent-md" ? "" : it.sub].filter((x) => x && String(x).trim()).join("\n\n");
  return head + body + "\n";
}

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/**
 * What BeeZilla last wrote at each place in the folder (`.beezilla-folder.json` in it): a file there
 * that is neither that nor the new version was changed or put there by the person, and is left alone.
 */
type Manifest = Record<string, string>;
const MANIFEST = ".beezilla-folder.json";
async function readManifest(root: string): Promise<Manifest> {
  try {
    const j = JSON.parse(await readFile(join(root, MANIFEST), "utf8")) as unknown;
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Manifest) : {};
  } catch {
    return {};
  }
}
async function saveManifest(root: string, m: Manifest): Promise<void> {
  const tmp = join(root, MANIFEST + ".tmp");
  await writeFile(tmp, JSON.stringify(m));
  await rename(tmp, join(root, MANIFEST));
}

/**
 * Write one file of the folder, or leave it: "same" when it already holds this, "kept" when the person
 * changed it (or put their own file there), "wrote" otherwise. The file's real folder must be inside the
 * folder's real place (a link inside it pointing elsewhere is not followed), and it is written whole or
 * not at all (a temporary file, then renamed).
 */
export async function writeOne(root: string, realRoot: string, rel: string, content: Buffer | string, manifest: Manifest): Promise<"same" | "kept" | "wrote" | "outside"> {
  const full = join(root, ...rel.split("/"));
  if (!inside(root, full)) return "outside";
  const want = sha(content);
  let st: Awaited<ReturnType<typeof stat>> | null = null;
  try { st = await stat(full); } catch { st = null; }
  if (st) {
    const size = typeof content === "string" ? Buffer.byteLength(content) : content.byteLength;
    // A Library file never changes under its number: the same size there is the same file.
    if (st.size === size && (size > 8 * 1024 * 1024 || manifest[rel] === want)) return "same";
    const have = sha(await readFile(full));
    if (have === want) { manifest[rel] = want; return "same"; }
    if (manifest[rel] !== have) return "kept";
  }
  // The nearest folder that already exists must really be inside (before any folder is made, so not
  // even an empty folder is made through a link), and so must the file's own folder once it is made.
  let have = dirname(full);
  while (!existsSync(have) && have !== dirname(have)) have = dirname(have);
  const realHave = await realpath(have);
  if (realHave !== realRoot && !inside(realRoot, realHave)) return "outside";
  await mkdir(dirname(full), { recursive: true });
  const realParent = await realpath(dirname(full));
  if (!inside(realRoot, join(realParent, basename(full)))) return "outside";
  const tmp = full + ".beezilla-tmp";
  await writeFile(tmp, content);
  await rename(tmp, full);
  manifest[rel] = want;
  return "wrote";
}

/** One folder write at a time per person (Show in folder and the background pass share it). */
const locks = new Map<string, Promise<unknown>>();
function oneAtATime<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const before = locks.get(userId) ?? Promise.resolve();
  const run = before.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  locks.set(userId, tail);
  void tail.then(() => { if (locks.get(userId) === tail) locks.delete(userId); });
  return run;
}

export interface MirrorResult {
  root: string;
  /** Item id → full path of its file. */
  paths: Map<string, string>;
  written: number;
  /** Files the person changed in the folder, left as they are. */
  kept: number;
  failed: number;
}

/**
 * Write the Memory tree into the folder: every memory, chat, file, agent.md, skill and recipe that is
 * missing or changed. `only` limits it to one item (Show in folder writes that one first, at once).
 */
export function mirror(sql: Sql, userId: string, opts: { env?: Env; only?: string; brain?: Brain } = {}): Promise<MirrorResult> {
  return oneAtATime(userId, () => mirrorNow(sql, userId, opts));
}

async function mirrorNow(sql: Sql, userId: string, opts: { env?: Env; only?: string; brain?: Brain }): Promise<MirrorResult> {
  const root = folderRoot(opts.env ?? process.env);
  const brain = opts.brain ?? (await buildBrain(sql, userId));
  const plan = planFiles(brain);
  const paths = new Map<string, string>();
  let written = 0, kept = 0, failed = 0;
  await mkdir(root, { recursive: true });
  const realRoot = await realpath(root);
  const manifest = await readManifest(root);
  for (const it of brain.items) {
    const rel = plan.get(it.id);
    if (!rel) continue;
    const full = join(root, ...rel.split("/"));
    if (!inside(root, full)) continue;
    paths.set(it.id, full);
    if (opts.only && it.id !== opts.only) continue;
    try {
      const content = await contentOf(sql, userId, it);
      if (content == null) continue;
      const r = await writeOne(root, realRoot, rel, content, manifest);
      if (r === "wrote") written++;
      else if (r === "kept") kept++;
      else if (r === "outside") paths.delete(it.id);
    } catch (err) {
      failed++;
      console.warn("[buzzy/folder] could not write", rel, err instanceof Error ? err.message : err);
    }
  }
  if (written) await saveManifest(root, manifest).catch(() => {});
  return { root, paths, written, kept, failed };
}

/** What the page names: a Memory item id, or a board card's file or chat. */
export function thingId(raw: unknown): string | null {
  const s = String(raw ?? "").trim().slice(0, 300);
  if (!s) return null;
  if (s === "root") return "root";
  // A card may hold the file's full address; the lookup below still checks whose file it is.
  const asset = /^(?:https?:\/\/[^/?#]+)?\/api\/buzzy\/assets\/(\d{1,12})(?:[/?#]|$)/.exec(s);
  if (asset) return `file:${asset[1]}`;
  if (/^sess_[A-Za-z0-9]{6,40}$/.test(s)) return `chat:${s}`;
  if (/^(file:\d{1,12}|chat:sess_[A-Za-z0-9]{6,40}|recipe:[A-Za-z0-9_-]{1,80}|fact:[^\n]{1,200}|bot:[A-Za-z0-9_-]{1,80}:agent\.md|skill:[^\n]{1,160})$/.test(s)) return s;
  return null;
}

/** The command that opens the computer's file window with `path` picked. */
export function revealCommand(path: string, plat: string = platform(), isFolder = false): { cmd: string; args: string[]; verbatim?: boolean } {
  // The folder itself is opened; a file is shown picked in its folder.
  if (plat === "darwin") return { cmd: "open", args: isFolder ? [path] : ["-R", path] };
  // Explorer reads its own command line: the path goes inside quotes, right after the comma.
  if (plat === "win32") return { cmd: "explorer.exe", args: [isFolder ? `"${path}"` : `/select,"${path}"`], verbatim: true };
  return { cmd: "xdg-open", args: [isFolder ? path : dirname(path)] };
}

/**
 * Open the file window at `path`. BZ_REVEAL_LOG makes it write the request to that file instead
 * (tests: nothing ever opens on anyone's screen).
 */
export async function reveal(path: string, env: Env = process.env, isFolder = false): Promise<void> {
  const log = (env.BZ_REVEAL_LOG ?? "").trim();
  if (log) {
    await appendFile(log, JSON.stringify({ at: new Date().toISOString(), path, folder: isFolder }) + "\n");
    return;
  }
  const c = revealCommand(path, platform(), isFolder);
  await new Promise<void>((done) => {
    execFile(c.cmd, c.args, { windowsVerbatimArguments: !!c.verbatim, timeout: 10_000 }, () => done());
  });
}

/** Show one thing (or the folder itself) in the computer's file window. */
export async function showInFolder(
  sql: Sql,
  userId: string,
  raw: unknown,
  env: Env = process.env,
): Promise<{ ok: true; path: string } | { ok: false; status: number; code: string; error: string }> {
  if (!hasLocalFolder(env)) {
    return { ok: false, status: 404, code: "not_local", error: "Show in folder works in the BeeZilla app on your computer, where your things are files in a folder." };
  }
  const id = thingId(raw);
  if (!id) return { ok: false, status: 400, code: "bad_thing", error: "Say which thing to show." };
  const root = folderRoot(env);
  if (id === "root") {
    // The folder up to date first, so it is never shown empty while Memory has things in it.
    await mirror(sql, userId, { env }).catch((err) => console.warn("[buzzy/folder] mirror failed:", err instanceof Error ? err.message : err));
    await mkdir(root, { recursive: true });
    await reveal(root, env, true);
    return { ok: true, path: root };
  }
  const done = await mirror(sql, userId, { env, only: id });
  let path = done.paths.get(id);
  // Something older than what the Memory tree reads (it reads the newest few hundred of each kind):
  // written where the tree would put it by kind, so Show in folder works for anything kept.
  if (!path && (id.startsWith("file:") || id.startsWith("chat:"))) path = (await writeLoose(sql, userId, id, root)) ?? undefined;
  if (!path) return { ok: false, status: 404, code: "not_found", error: "That isn't in your Memory yet, so it has no file to show." };
  if (!existsSync(path)) return { ok: false, status: 404, code: "no_file", error: "BeeZilla couldn't write that file to your folder." };
  await reveal(path, env);
  // Everything else follows in the background, so the folder holds the whole tree.
  mirrorSoon(sql, userId, env, 0);
  return { ok: true, path };
}

/** One file or chat on its own, outside the Memory tree's reading window: Assets/Files or Knowledge/Chats. */
function writeLoose(sql: Sql, userId: string, id: string, root: string): Promise<string | null> {
  return oneAtATime(userId, async () => {
    let rel = "", content: Buffer | string | null = null;
    if (id.startsWith("file:")) {
      const rows = await sql`SELECT filename, content_type, body FROM buzzy_assets WHERE id = ${Number(id.slice(5))} AND user_id = ${userId} LIMIT 1`;
      const a = rows[0] as { filename?: string; content_type?: string; body?: Uint8Array | Buffer } | undefined;
      if (!a?.body) return null;
      const ext = extensionFor(a.content_type, a.filename);
      const kind = /^image\//.test(String(a.content_type)) ? "Pictures" : "Files";
      rel = `Assets/${kind}/${safeName(String(a.filename ?? "").replace(/\.[A-Za-z0-9]{1,8}$/, ""), "File")}${ext}`;
      content = Buffer.from(a.body);
    } else {
      const sid = id.slice(5);
      const s = await sql`SELECT title FROM buzzy_sessions WHERE id = ${sid} AND user_id = ${userId} LIMIT 1`;
      if (!s.length) return null;
      const title = String((s[0] as { title?: string }).title ?? "Chat");
      const rows = await sql`
        SELECT role, content, created_at FROM buzzy_chat_messages
        WHERE user_id = ${userId} AND session_id = ${sid}
        ORDER BY created_at ASC, id ASC LIMIT 2000`;
      rel = `Knowledge/Chats/${safeName(title, "Chat")}.md`;
      content = chatText(title, rows as Array<{ role: string; content: string; created_at?: unknown }>);
    }
    await mkdir(root, { recursive: true });
    // These sit outside the planned tree: where the name already holds something else (two chats
    // both called "New chat"), this one takes its own mark instead of the other's place.
    const there = await readFile(join(root, ...rel.split("/"))).catch(() => null);
    if (there && sha(there) !== sha(content)) rel = rel.replace(/(\.[A-Za-z0-9]{1,8})?$/, ` (${createHash("sha1").update(id).digest("hex").slice(0, 6)})$1`);
    const manifest = await readManifest(root);
    const r = await writeOne(root, await realpath(root), rel, content, manifest);
    if (r === "outside") return null;
    if (r === "wrote") await saveManifest(root, manifest).catch(() => {});
    return join(root, ...rel.split("/"));
  });
}

const pending = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Set<string>();
const again = new Set<string>();

/**
 * Bring the whole folder up to date a little later (after a turn, after a Show in folder). A pass
 * already waiting keeps its time (a busy chat does not push it back for ever); asked while a pass
 * runs, exactly one more runs after it.
 */
export function mirrorSoon(sql: Sql, userId: string, env: Env = process.env, waitMs = 20_000): void {
  if (!hasLocalFolder(env)) return;
  if (running.has(userId)) { again.add(userId); return; }
  if (pending.has(userId)) return;
  const timer = setTimeout(() => {
    pending.delete(userId);
    running.add(userId);
    mirror(sql, userId, { env })
      .catch((err) => console.warn("[buzzy/folder] mirror failed:", err instanceof Error ? err.message : err))
      .finally(() => {
        running.delete(userId);
        if (again.delete(userId)) mirrorSoon(sql, userId, env, 5_000);
      });
  }, Math.max(0, waitMs));
  // A waiting write never keeps the app (or a test) running on its own.
  if (typeof timer === "object" && timer && "unref" in timer) timer.unref();
  pending.set(userId, timer);
}

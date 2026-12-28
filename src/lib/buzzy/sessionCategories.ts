/**
 * Conversation categories for the History tab: a key, an emoji and a label each, plus the
 * keyword fallback that picks one when the model did not, and the reader of the model's
 * one-object reply (title, summary, category). Pure: no database, no environment.
 */

export interface SessionCategory {
  key: string;
  emoji: string;
  label: string;
  /** Words (or phrases) that vote for this category. Matched on word boundaries. */
  words: readonly string[];
  /** Given to no conversation any more. One that already has it keeps it, and its name. */
  retired?: true;
}

export const SESSION_CATEGORIES: readonly SessionCategory[] = [
  { key: "chat", emoji: "💬", label: "Chat", words: [] },
  { key: "plans", emoji: "📅", label: "Plans and calendar", words: [
    "calendar", "calendars", "schedule", "scheduled", "meeting", "meetings", "appointment", "agenda",
    "plan", "plans", "planning", "deadline", "remind", "reminder", "week", "weekly", "tomorrow",
    "event", "events", "monday", "tuesday", "wednesday", "thursday", "friday", "booking" ] },
  { key: "email", emoji: "✉️", label: "Email and messages", words: [
    "email", "emails", "e-mail", "inbox", "reply", "message", "messages", "letter", "newsletter",
    "newsletters", "subject line", "outreach", "dm", "text message" ] },
  { key: "writing", emoji: "📰", label: "Articles and writing", words: [
    "article", "articles", "blog", "post", "posts", "essay", "story", "stories", "write", "writing",
    "draft", "edit", "headline", "headlines", "paragraph", "caption", "rewrite", "proofread" ] },
  { key: "research", emoji: "🔎", label: "Research", words: [
    "research", "compare", "comparison", "look up", "sources", "source", "study", "studies", "review",
    "analysis", "analyse", "analyze", "investigate", "find out", "statistics", "report" ] },
  { key: "code", emoji: "💻", label: "Code and websites", words: [
    "code", "coding", "bug", "bugs", "function", "website", "websites", "app", "api", "script",
    "deploy", "html", "css", "javascript", "typescript", "python", "react", "server", "database",
    "sql", "github", "repo", "program", "debug", "frontend", "backend", "webpage" ] },
  { key: "pictures", emoji: "🎨", label: "Pictures and design", words: [
    "picture", "pictures", "image", "images", "photo", "photos", "logo", "design", "designs", "draw",
    "drawing", "illustration", "poster", "colour", "color", "colours", "colors", "layout", "banner",
    "icon", "sketch", "painting", "clip art" ] },
  // Owner, 26 December 2026: "why 0 videos in my beezilla history then?": there was no such kind, and every
  // conversation that made an audiobook with pictures stood under Music and sound.
  { key: "video", emoji: "🎬", label: "Videos and audiobooks", words: [
    "video", "videos", "film", "films", "movie", "movies", "clip", "clips", "animation", "documentary",
    "audiobook", "audiobooks", "audio book", "audio books", "video book", "video books", "footage" ] },
  { key: "music", emoji: "🎵", label: "Music and sound", words: [
    "music", "song", "songs", "lyrics", "melody", "beat", "audio", "sound", "podcast", "guitar",
    "piano", "album", "playlist", "singing", "chord", "chords" ] },
  { key: "money", emoji: "💰", label: "Money", retired: true, words: [
    "budget", "invoice", "invoices", "price", "prices", "pricing", "cost", "costs", "pay", "payment",
    "tax", "taxes", "sales", "revenue", "money", "bank", "profit", "expenses", "salary", "loan",
    "invest", "investing", "savings", "accounting" ] },
  { key: "learning", emoji: "📚", label: "Learning", words: [
    "learn", "learning", "explain", "teach", "lesson", "lessons", "course", "courses", "homework",
    "understand", "quiz", "tutorial", "exam", "student", "school", "university" ] },
  { key: "shopping", emoji: "🛒", label: "Shopping", words: [
    "buy", "buying", "shop", "shopping", "order", "product", "products", "gift", "gifts", "store",
    "deal", "deals", "purchase", "cart", "discount" ] },
  { key: "travel", emoji: "✈️", label: "Travel", words: [
    "trip", "travel", "flight", "flights", "hotel", "holiday", "vacation", "visit", "itinerary",
    "airport", "passport", "tour", "cruise", "destination" ] },
  { key: "health", emoji: "❤️", label: "Health", retired: true, words: [
    "health", "doctor", "exercise", "workout", "diet", "sleep", "medicine", "symptom", "symptoms",
    "fitness", "nutrition", "therapy", "pain", "gym", "vitamin", "vitamins", "wellness" ] },
  { key: "home", emoji: "🏠", label: "Home", words: [
    "home", "house", "garden", "kitchen", "recipe", "recipes", "cleaning", "repair", "furniture",
    "cooking", "dinner", "laundry", "renovation", "garage", "yard" ] },
];

/** The categories a conversation can be given now. */
export const CATEGORIES_IN_USE: readonly SessionCategory[] = SESSION_CATEGORIES.filter((c) => !c.retired);

const BY_KEY = new Map(SESSION_CATEGORIES.map((c) => [c.key, c]));
const DEFAULT_CATEGORY = SESSION_CATEGORIES[0]!;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One case-insensitive matcher per category: whole words only, so "plan" never matches "planet". */
const MATCHERS: Array<{ key: string; re: RegExp }> = CATEGORIES_IN_USE
  .filter((c) => c.words.length > 0)
  .map((c) => ({
    key: c.key,
    re: new RegExp(
      `(?<![\\p{L}\\p{N}])(?:${c.words.map((w) => escapeRe(w).replace(/ /g, "\\s+")).join("|")})(?![\\p{L}\\p{N}])`,
      "giu",
    ),
  }));

/** The category key a text most looks like. Most hits wins; a tie goes to the earlier category; no hits is "chat". */
export function categorize(text: string): string {
  const t = String(text ?? "");
  if (!t.trim()) return DEFAULT_CATEGORY.key;
  let best = DEFAULT_CATEGORY.key;
  let bestScore = 0;
  for (const { key, re } of MATCHERS) {
    re.lastIndex = 0;
    const score = (t.match(re) ?? []).length;
    if (score > bestScore) { best = key; bestScore = score; }
  }
  return best;
}

/** The category for a stored key; anything unknown is Chat. */
export function categoryOf(key: string | null | undefined): SessionCategory {
  return (typeof key === "string" && BY_KEY.get(key.trim().toLowerCase())) || DEFAULT_CATEGORY;
}

/** What the API returns for the category list, the retired ones too: a saved label still needs its name. */
export function publicCategories(): Array<{ key: string; emoji: string; label: string }> {
  return SESSION_CATEGORIES.map(({ key, emoji, label }) => ({ key, emoji, label }));
}

const clipWords = (text: string, n: number): string =>
  String(text ?? "").replace(/\s+/g, " ").trim().split(" ").slice(0, n).join(" ").trim();

function cleanTitle(v: unknown): string | null {
  if (typeof v !== "string") return null;
  let t = v.replace(/\s+/g, " ").trim();
  t = t.replace(/^["'“”‘’`]+/, "").replace(/["'“”‘’`]+$/, "").trim();
  t = t.replace(/[.,;:!?…]+$/, "").trim();
  t = t.replace(/["'“”‘’`]+$/, "").trim();
  if (t.length < 2 || t.length > 60) return null;
  if (t.split(" ").length > 8) return null;
  return t;
}

function cleanSummary(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = clipWords(v.replace(/^["'“”`]+|["'“”`]+$/g, ""), 30);
  return s || null;
}

function cleanCategory(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const k = v.trim().toLowerCase();
  return CATEGORIES_IN_USE.some((c) => c.key === k) ? k : null;
}

/** Read the model's reply: {"title","summary","category"}, fenced or with text around it, or an old one-line summary. */
export function parseSummaryReply(raw: string): { title: string | null; summary: string | null; category: string | null } {
  const none = { title: null, summary: null, category: null };
  const text = String(raw ?? "").trim();
  if (!text) return none;
  const open = text.indexOf("{");
  if (open >= 0) {
    // First balanced {...} block, string-aware.
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = open; i < text.length; i++) {
      const c = text[i]!;
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) { end = i; break; }
    }
    if (end > open) {
      try {
        const obj = JSON.parse(text.slice(open, end + 1)) as Record<string, unknown>;
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          return { title: cleanTitle(obj.title), summary: cleanSummary(obj.summary), category: cleanCategory(obj.category) };
        }
      } catch { /* not JSON: nothing to read */ }
    }
    return none;
  }
  // Plain text: an old-style one-line reply is the summary.
  const line = text.replace(/```[a-z]*/gi, "").split(/\n/).map((l) => l.trim()).find(Boolean) ?? "";
  return { title: null, summary: cleanSummary(line), category: null };
}

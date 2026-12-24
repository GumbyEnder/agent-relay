/**
 * What a song is called: genre / primary instrument / vocals or instrumental.
 *
 * Owner, 23 December 2026: "All of these have like music, 2026, 12, 22, blah, blah, blah. Instead, they should
 * have actual names. Whenever you generate music, you should generate a name that is genre / primary instrument /
 * vocals or instrumental. That way it has something to hook onto."
 *
 * The name is settled before the song is made, from what was asked, and the music maker is told the same three
 * things (songBrief): a song called "Lo-fi / piano / instrumental" was composed to be that. A file's name can't
 * hold a slash, so the file is "Lo-fi - piano - instrumental.mp3" and every screen shows songTitleOf(). Its place in
 * the Library (rel_path) keeps the time it was made, so two songs with one name stay two files.
 */

export interface SongParts { genre: string; instrument: string; vocals: boolean }
export interface SongWords { genre: string; instrument: string; vocals: boolean | null }

// A word that also means something else ("my house", "in March", "my country") counts only beside a music word.
const OF = String.raw`(?= (?:music|songs?|tracks?|tunes?|beats?|grooves?|ballads?|anthems?|bands?|style|jam|loops?|instrumentals?|pop|rock)\b)`;
const GENRES: Array<[string, string]> = [
  ["Lo-fi", String.raw`lo-?\s?fi`], ["Hip-hop", "hip[- ]?hop|boom bap|rap"], ["Trap", `trap${OF}`], ["Drill", `drill${OF}`],
  ["Jazz", "jazz(?:y)?|be-?bop"], ["Swing", `swing${OF}|big band`], ["Bossa nova", "bossa(?: nova)?"], ["Blues", "blues(?:y)?"],
  ["Soul", `soul${OF}|neo[- ]soul`], ["Funk", "funk(?:y)?"], ["Disco", "disco"], ["R&B", String.raw`r\s?(?:&|and|n)\s?b`], ["Gospel", "gospel"],
  ["Worship", "worship|praise and worship"], ["Hymn", "hymns?|psalms?"], ["Rock", String.raw`(?:hard |soft |indie |punk |classic )?rock(?! (?:climb|garden|wall))(?:\s?(?:&|and|n)\s?roll)?`],
  ["Metal", `(?:heavy|death|black|thrash|power) metal|metal${OF}`], ["Punk", "punk"], ["Grunge", "grunge"], ["Indie", "indie"], ["Folk", "folk(?:sy)?"],
  ["Country", `country${OF}|country and western`], ["Bluegrass", "bluegrass"], ["Celtic", "celtic"], ["Baroque", "baroque"], ["Classical", "classical"],
  ["Orchestral", "orchestral|symphonic|symphony"], ["Cinematic", "cinematic|epic|film score|movie trailer|trailer music"], ["Choral", "choral"], ["Opera", "opera(?:tic)?"],
  ["Ambient", "ambient|meditation|meditative|drone music"], ["New age", "new age"], ["Synthwave", "synth-?wave|retro-?wave|vapor-?wave"], ["Chiptune", "chip-?tune|8-?bit"],
  ["Techno", "techno"], ["House", `(?:deep|tech|progressive|acid) house|house${OF}`], ["Trance", `trance${OF}`], ["Drum and bass", String.raw`drum\s?(?:&|and|n)\s?bass|dnb|jungle${OF}`],
  ["Dubstep", "dubstep"], ["EDM", "edm"], ["Electronic", "electronica?|electro"], ["Reggaeton", "reggaeton"], ["Reggae", "reggae"], ["Ska", "ska"],
  ["Latin", `latin${OF}|latin`], ["Salsa", `salsa${OF}`], ["Samba", "samba"], ["Tango", "tango"], ["Flamenco", "flamenco"], ["Afrobeat", "afro-?beats?"], ["K-pop", "k-?pop"],
  ["Pop", "pop(?!-up| up)"], ["Ballad", "ballads?"], ["Waltz", "waltz(?:es)?"], ["March", `march${OF}|marching band|military march`],
  ["Lullaby", "lullab(?:y|ies)"], ["Children's", "children'?s|kids'?|nursery rhymes?|toddlers?"], ["Christmas", "christmas|carols|(?:an?|the|new) carol"], ["World", `world${OF}`],
  ["Jingle", "jingles?(?! bells)"], ["Game music", `(?:video )?game${OF}|boss fight`], ["Soundtrack", "soundtrack|film music"], ["Acoustic", "acoustic"],
];
const INSTRUMENTS: Array<[string, string]> = [
  ["electric piano", "electric pianos?|rhodes|wurlitzer"], ["piano", "pianos?|grand piano"], ["acoustic guitar", "acoustic guitars?|fingerpicked guitars?|nylon guitars?"],
  ["electric guitar", "electric guitars?|distorted guitars?"], ["bass", String.raw`bass guitars?|double bass|upright bass|bass ?lines?|synth bass|808s?|bass(?! drum)`], ["guitar", "guitars?"],
  ["fiddle", "fiddles?"], ["violin", "violins?"], ["viola", "violas?"], ["cello", "cellos?|celli"], ["strings", "strings?(?: section| quartet)?"], ["harp", "harps?"],
  ["harpsichord", "harpsichords?"], ["flute", "flutes?|pan pipes?|whistle"], ["clarinet", "clarinets?"], ["oboe", "oboes?"], ["bassoon", "bassoons?"],
  ["saxophone", "saxophones?|sax(?:es)?"], ["trumpet", "trumpets?"], ["trombone", "trombones?"], ["French horn", "french horns?"], ["horns", "horns?|horn section"], ["tuba", "tubas?"], ["brass", "brass"],
  ["organ", "organs?|hammond"], ["accordion", "accordions?"], ["harmonica", "harmonicas?"], ["banjo", "banjos?"], ["mandolin", "mandolins?"], ["ukulele", "ukuleles?|ukes?"],
  ["sitar", "sitars?"], ["lute", "lutes?"], ["lyre", "lyres?"], ["bagpipes", "bagpipes?"], ["music box", "music box"], ["kalimba", "kalimbas?"], ["handpan", "handpans?"], ["steel drums", "steel drums?|steel ?pans?"],
  ["marimba", "marimbas?"], ["xylophone", "xylophones?"], ["vibraphone", "vibraphones?|vibes(?= (?:solo|lead))"], ["bells", "bells?|glockenspiels?|chimes"],
  ["synth", "synths?|synthesi[sz]ers?|synth pads?|pads"], ["keys", "keys|keyboards?"], ["drums", "drums?|drum machine|percussion|hand ?claps?"], ["orchestra", "orchestra"],
];

/** Nobody sings: "instrumental" (but not "an instrumental break"), "no vocals", "without any singing", "no drums or vocals". */
const NOT_SUNG = new RegExp(String.raw`\b(?:instrumentals?(?! (?:breaks?|breakdowns?|bridges?|sections?|parts?|passages?|interludes?|intros?|outros?|solos?|hooks?|fills?)\b)|` +
  String.raw`(?:(?:no|without|zero|minus|leave out|don'?t (?:want|need|add|use|include))(?: (?:the|any|real|human|lead|sung|spoken))*|(?:no|without)\b[^.,;]{1,24}\b(?:or|nor)(?: any)?) (?:vocals?|voices?|singing|singers?)|(?:vocal|voice)[- ]free)\b`, "i");
/** Nor is anything said, unless someone sings without words: a choir, a hum. */
const WORDLESS = /\b(?:(?:no|without)(?: any)? (?:words|lyrics)|lyric[- ]free)\b/i;
const SUNG = /\b(?:vocals?|vocalists?|sung|sings?|singing(?! bowls?)|singers?|lyrics?|choirs?|choral|voices?|duets?|rap(?:s|ped|ping|pers?)?|a ?cappella|croon\w*|hummed|humming)\b/i;
/** Asked for as a song: it has words, unless they said otherwise. "Music", "a beat", "a score" has none. */
const A_SONG = /\b(?:songs?|anthems?|ballads?|lullab(?:y|ies)|carols|(?:an?|the|new) carol|hymns?|psalms?)\b/i;

/** The one named first. "solo X", "X solo", "lead X", "led by X" says it is the main one, wherever it stands. */
function first(text: string, list: Array<[string, string]>, lead: boolean): string {
  let best = "", at = Infinity, long = 0;
  for (const [name, words] of list) {
    for (const m of text.matchAll(new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${words})(?![\p{L}\p{N}])`, "giu"))) {
      const before = text.slice(Math.max(0, m.index - 12), m.index), after = text.slice(m.index + m[0].length, m.index + m[0].length + 6);
      const main = lead && (/(?:solo|lead|main|led by an?|led by)\s$/i.test(before) || /^\s(?:solo|lead)/i.test(after));
      const place = main ? m.index - 1e6 : m.index;
      if (place < at || (place === at && m[0].length > long)) { best = name; at = place; long = m[0].length; }
    }
  }
  return best;
}

/** What a request (or a description) says itself. "" and null: it doesn't say. */
export function songWords(said: string): SongWords {
  const text = String(said || "").slice(0, 4000);
  return {
    genre: first(text, GENRES, false),
    instrument: first(text, INSTRUMENTS, true),
    vocals: NOT_SUNG.test(text) ? false : SUNG.test(text.replace(WORDLESS, " ")) ? true : WORDLESS.test(text) ? false : null,
  };
}

/** One or two plain words from a model: nothing that would break a file's name, nothing long. */
function tidy(v: unknown): string {
  const s = String(v ?? "").replace(/[^\p{L}\p{N}&' -]+/gu, " ").replace(/\s+/g, " ").replace(/ - /g, " ").trim();
  return /\p{L}/u.test(s) && s.length <= 28 && s.split(" ").length <= 3 && !/^(?:none|unknown|n a|various|mixed)$/i.test(s) ? s : "";
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Acoustic / acoustic guitar" says it twice. */
const once = (genre: string, instrument: string) => (instrument.toLowerCase().startsWith(genre.toLowerCase() + " ") ? instrument.slice(genre.length + 1) : instrument);
const NO_GENRE = "Music", NO_INSTRUMENT = "mixed";

/**
 * Settle the three before the song is made. Their own words win, then what the caller knows (the model's tool call,
 * the studio's plan); what is still open is asked of `ask`, and an answer that doesn't come leaves a plain word.
 * `sung`: the words it sings are written already (the studio), whatever those words happen to say.
 */
export async function planSong(
  brief: string,
  known: { genre?: unknown; instrument?: unknown; vocals?: unknown; sung?: boolean } = {},
  ask?: (brief: string, vocals: boolean) => Promise<{ genre?: unknown; instrument?: unknown } | null>,
): Promise<SongParts> {
  const said = songWords(brief);
  const vocals = known.sung || (said.vocals ?? (typeof known.vocals === "boolean" ? known.vocals : A_SONG.test(brief)));
  let genre = said.genre || tidy(known.genre), instrument = said.instrument || tidy(known.instrument);
  if ((!genre || !instrument) && ask) {
    const answer = await ask(brief, vocals).catch(() => null);
    genre ||= tidy(answer?.genre);
    instrument ||= tidy(answer?.instrument);
  }
  // "vocals" is the third part already.
  if (/^(?:vocals?|voices?|singer|choir)$/i.test(instrument)) instrument = "";
  genre = capital(genre) || NO_GENRE;
  return { genre, instrument: once(genre, instrument) || NO_INSTRUMENT, vocals };
}

/** The request, with what its name will say added where the request didn't say it. */
export function songBrief(brief: string, parts: SongParts, max = 2000): string {
  const said = songWords(brief);
  const more = [
    !said.genre && parts.genre !== NO_GENRE ? `Genre: ${parts.genre}.` : "",
    !said.instrument && parts.instrument !== NO_INSTRUMENT ? `Lead instrument: ${parts.instrument}.` : "",
    said.vocals === null ? (parts.vocals ? "With sung vocals." : "Instrumental, no vocals.") : "",
  ].filter(Boolean).join(" ");
  const own = brief.trim().slice(0, more ? max - more.length - 1 : max);
  return more ? `${own} ${more}` : own;
}

const LAST = (vocals: boolean) => (vocals ? "vocals" : "instrumental");
export const songTitle = (p: SongParts): string => `${p.genre} / ${p.instrument} / ${LAST(p.vocals)}`;
export const songFile = (p: SongParts, ext = "mp3"): string => `${p.genre} - ${p.instrument} - ${LAST(p.vocals)}.${ext}`;

const SOUND = String.raw`\.(?:mp3|wav|m4a|aac|ogg|opus|flac|webm)$`;
const NAMED = new RegExp(String.raw`^(.{1,40}?) - (.{1,40}?) - (vocals|instrumental)` + SOUND, "i");
/** A song BeeZilla made, by its file's name: one of today's, or an older one named after the minute it was made. */
const STAMPED = new RegExp(String.raw`^(?:music|track)-\d{4}-\d\d-\d\d(?:-\d\d){0,3}` + SOUND, "i");
export const isSongFile = (filename: string): boolean => NAMED.test(filename) || STAMPED.test(filename);

/**
 * The name to show for a stored song, or "" when it isn't one BeeZilla made (then its own file name stands). One from
 * before 23 December 2026 is named from its search words (tags.ts: a sentence on what it is, and words to find it
 * by): only what they really say, so its third part is left out when nobody said.
 */
export function songTitleOf(filename: string, about: { description?: string | null; tags?: string | null } = {}): string {
  const named = NAMED.exec(filename);
  if (named) return `${named[1]} / ${named[2]} / ${named[3]!.toLowerCase()}`;
  if (!STAMPED.test(filename)) return "";
  const said = songWords(String(about.description || ""));
  // Every song has "instrumental", "beat" and the like among its search words (tags.ts KIND_WORDS): they say nothing.
  const tags = songWords(String(about.tags || "").split("\n").filter((t) => !/^(?:instrumental|song|music|track|soundtrack|jingle|theme|background music)$/i.test(t.trim())).join(", "));
  const vocals = said.vocals ?? (tags.vocals === true ? true : null);
  const subject = /^A (?:music|song) of (.{3,60}?)\.?$/i.exec(String(about.description || "").trim())?.[1] ?? "";
  const genre = said.genre || tags.genre, instrument = said.instrument || tags.instrument;
  const parts = [genre, genre ? once(genre, instrument) : instrument || subject, vocals === null ? "" : LAST(vocals)].filter(Boolean);
  return parts.length ? [capital(parts[0]!), ...parts.slice(1)].join(" / ") : "Song";
}

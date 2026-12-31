/**
 * Buzzy artifact renderer — Phase 1 proving slice (plan doc 23).
 *
 * ARTIFACT RULE (non-negotiable): the model NEVER writes file bytes. It emits
 * a typed content object; this module validates it against a schema and
 * renders it deterministically with the docx library. The render output is
 * byte-identical for identical input.
 *
 * Phase 1 scope: render_document ({ title, sections }) -> real .docx.
 */

import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
  type IStylesOptions,
} from "docx";
import { withoutPlaceholderExamples } from "./placeholderText";
import { MONO_FONT, inlineRuns, stripInlineMarkup } from "./inlineMarkup";

/** A section of the document: heading + paragraph list. */
export interface DocSection {
  heading: string;
  paragraphs: string[];
}

/** Typed content the model must emit for render_document. */
export interface DocumentContent {
  title: string;
  sections: DocSection[];
}

export interface RenderResult {
  ok: boolean;
  /** Human-readable reason when ok=false (feeds the loop's failure behavior). */
  error?: string;
  /** The rendered file, when ok=true. */
  bytes?: Uint8Array;
  filename?: string;
  contentType?: string;
  /**
   * #908 (CR-60 live-datasheet-clean-sheet): the grand total renderSheet
   * computed renderer-side. The sheet's arithmetic belongs in the reply too,
   * and the model cannot restate a figure it never saw — the tool result
   * carries this so the reply can name it.
   */
  total?: number;
}

/** The original rendered file belongs to the immutable document version. */
export interface DocumentArtifact {
  filename: string;
  bytesB64: string;
  contentType: string;
}

/**
 * The format of a file a version must keep its own bytes for — a spreadsheet or a slide
 * deck, which no text conversion can rebuild — or null. Exact subtypes, as
 * artifactExportFormat() reads them (#783).
 */
export function documentArtifactFormat(contentType: string): "xlsx" | "pptx" | null {
  const format = artifactExportFormat(contentType);
  return format === "xlsx" || format === "pptx" ? format : null;
}

/**
 * Which export a rendered artifact must be served as, decided from its OWN MIME
 * type — the same type the chat card shows.
 *
 * #783: the shape of this mapping is the whole bug. Every Office subtype is
 * `application/vnd.openxmlformats-officedocument.*`, so a family test like
 * `/word|officedocument/` matches the SPREADSHEET type as well. The card took its
 * name from the sheet render (`quibbleflux-orders.xlsx`) while the link's format
 * was decided by that family test, which answered "docx" — so the link served the
 * turn's Word document. Match the exact subtype, never the family: a sheet is an
 * .xlsx, slides are a .pptx, and only wordprocessingml is a .docx.
 *
 * Returns "md" for anything with no binary export of its own — the document
 * route's Markdown export of the version's text.
 */
export type ArtifactExportFormat = "ics" | "xlsx" | "pptx" | "docx" | "pdf" | "md";

export function artifactExportFormat(contentType: string | null | undefined): ArtifactExportFormat {
  const ct = String(contentType ?? "").toLowerCase();
  if (/text\/calendar/.test(ct)) return "ics";
  if (/spreadsheetml\.sheet/.test(ct)) return "xlsx";
  if (/presentationml\.presentation/.test(ct)) return "pptx";
  if (/wordprocessingml\.document|application\/msword/.test(ct)) return "docx";
  if (/application\/pdf/.test(ct)) return "pdf";
  return "md";
}

/**
 * #908: the usd figure format the CR-60 eval judges (eval-live.mjs
 * formatFigure): "$2,500.49", whole dollars as "$2,500". The sheet's
 * renderer-computed total rides into the tool result in this exact shape so
 * the model can restate it verbatim and the judge's string match holds.
 */
export function formatUsdFigure(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const body = Number.isInteger(rounded)
    ? rounded.toLocaleString("en-US", { maximumFractionDigits: 0 })
    : rounded.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `$${body}`;
}

/**
 * The person's saved brand (CR-45), already validated by `saveBrandKit`.
 *
 * This is the one place a document learns what the business looks like. The
 * renderer applies colours and font names only — a logo in the file is a later
 * consumer — and it applies NOTHING when this is absent, so an un-branded
 * document stays byte-identical to the pre-CR-45 output.
 */
export interface DocumentBrand {
  /** 1–4 `#rrggbb`; the first is the title colour, the second headings. */
  colors: string[];
  headingFont: string | null;
  bodyFont: string | null;
}

/** Deterministic validation — not an LLM judgment call. */
function validateDocumentContent(raw: unknown, whole = false): { ok: true; content: DocumentContent } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "content is not an object" };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.title !== "string" || !obj.title.trim()) {
    return { ok: false, error: "title must be a non-empty string" };
  }
  if (!Array.isArray(obj.sections) || obj.sections.length === 0) {
    return { ok: false, error: "sections must be a non-empty array" };
  }
  if (!whole && obj.sections.length > 25) return { ok: false, error: "sections must contain at most 25 entries" };
  const sections: DocSection[] = [];
  for (const s of obj.sections) {
    if (!s || typeof s !== "object") return { ok: false, error: "section is not an object" };
    const so = s as Record<string, unknown>;
    // An empty heading is the untitled intro: renderVersionDocx puts text that
    // sits above the first real heading (and after the title H1, which is
    // dropped) into such a section. The renderer prints no heading for it —
    // the TITLE paragraph already carries the words (room 13815). Rejecting ""
    // here turned every plain-text Word export into a 422.
    if (typeof so.heading !== "string") {
      return { ok: false, error: "section.heading must be a string" };
    }
    const paras = so.paragraphs;
    if (!Array.isArray(paras) ||
        !paras.every((p) => typeof p === "string" && p.trim())) {
      return { ok: false, error: "section.paragraphs must be a non-empty array of strings" };
    }
    // A heading with nothing directly under it is a real shape in minutes:
    // "## Action items" followed straight by "### Priya"/"### Tomas", or a
    // trailing heading. The export (whole) renders the heading on its own — no
    // [heading] filler paragraph. The typed tool path still demands body text,
    // so a malformed render_document call stays a useful error.
    if (paras.length === 0 && (!whole || !so.heading.trim())) {
      return { ok: false, error: "section.paragraphs must be a non-empty array of strings" };
    }
    sections.push({
      heading: whole ? so.heading.trim() : so.heading.trim().slice(0, 200),
      // A placeholder names the missing fact; an example inside the brackets
      // reads as a term (#199 QA of #566: the payment schedule came back as a
      // bracket plus an "e.g." percentage split). Both the .docx and its text
      // form pass through here, so the strip lands in one deterministic place.
      paragraphs: (whole ? (paras as string[]).map((p) => p.trim()) : (paras as string[]).slice(0, 40).map((p) => p.trim().slice(0, 4000)))
        .map((p) => withoutPlaceholderExamples(p)),
    });
  }
  return { ok: true, content: { title: obj.title.trim().slice(0, 200), sections } };
}

/**
 * The docx style block a saved kit turns into.
 *
 * docx wants hex without the `#`, so `#1F6FEB` becomes `1F6FEB` here and only
 * here. The first colour is the title, the second the section headings; a kit
 * with one colour uses it for both. A font name with no colour still styles
 * the headings, so a font-only kit is not thrown away.
 */
function documentBrandStyles(brand: DocumentBrand): NonNullable<IStylesOptions["default"]> {
  const hex = (c: string | undefined) => (c ? c.replace(/^#/, "") : undefined);
  const primary = hex(brand.colors[0]);
  const accent = hex(brand.colors[1]) ?? primary;
  const headingFont = brand.headingFont ?? undefined;
  const bodyFont = brand.bodyFont ?? undefined;
  const styles: {
    document?: { run: { font: string } };
    title?: { run: { font?: string; color?: string } };
    heading1?: { run: { font?: string; color?: string } };
  } = {};
  if (bodyFont) styles.document = { run: { font: bodyFont } };
  if (primary || headingFont) {
    styles.title = { run: { ...(headingFont ? { font: headingFont } : {}), ...(primary ? { color: primary } : {}) } };
  }
  if (accent || headingFont) {
    styles.heading1 = { run: { ...(headingFont ? { font: headingFont } : {}), ...(accent ? { color: accent } : {}) } };
  }
  return styles;
}

/** Sanitize a title into a safe download filename. */
function safeFilename(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "document"}.docx`;
}

/**
 * Render a typed document content object into a real .docx file.
 * Deterministic: same input, same bytes. Throws nothing — returns ok:false
 * with a reason the loop can surface in plain language.
 */
/**
 * The plain-text form of a document tool call.
 *
 * The renderer turns `render_document` arguments into a .docx, but the Library,
 * export and share surfaces need the same words as text. Persisting the chat
 * reply instead (the old behaviour) meant a user downloaded a one-sentence PDF
 * about an unrelated job while the real scope of work sat unread in
 * `data.artifact` — a gate failure, not a cosmetic bug.
 *
 * Returns the title as well, because the renderer's title is derived from the
 * conversation and is a better job title than a slot that may have been
 * contaminated by another job.
 */
export function documentToMarkdown(
  raw: unknown,
): { ok: true; title: string; markdown: string } | { ok: false; error: string } {
  const v = validateDocumentContent(raw);
  if (!v.ok) return { ok: false, error: v.error };
  const { title, sections } = v.content;
  const parts: string[] = [`# ${title}`];
  for (const s of sections) {
    // The untitled intro has no heading to print; emitting "## " would put an
    // empty markdown heading in the persisted text.
    if (s.heading.trim()) parts.push("", `## ${s.heading}`, "");
    else parts.push("");
    for (const p of s.paragraphs) parts.push(p, "");
  }
  return { ok: true, title, markdown: parts.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n" };
}

/**
 * A separator is not a difference. Live QA (room 13859 B1b) downloaded minutes
 * whose TITLE read "Meeting Minutes - QA ops sync" and whose own first heading
 * read "Meeting Minutes: QA ops sync" — the same title, and the file printed it
 * twice. Comparing with separators and punctuation dropped catches it.
 */
function comparableTitle(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[-–—:|·]/g, " ")
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when a line is the document's own title: the same words, or (for a
 * heading, which is a label) the title shortened — "Meeting Minutes" under
 * "Meeting Minutes - QA ops sync". A short label is never a title, and a plain
 * first line must match exactly: "Invoice INV-1042 for £940" opens a letter
 * whose title is "Invoice INV-1042", and that line is the letter's own words.
 */
export function isDocumentTitleLine(line: string, title: string, exactOnly = false): boolean {
  const n = comparableTitle(line);
  const t = comparableTitle(title);
  if (!n || !t) return false;
  if (n === t) return true;
  if (exactOnly) return false;
  const [short, long] = n.length <= t.length ? [n, t] : [t, n];
  return short.length >= 12 && long.startsWith(`${short} `);
}

/**
 * A printed line as Word runs (#658).
 *
 * The PDF has one face and keeps the backticks as the only signal that a span is
 * code. Word has a second face, so it gets the real signal: the span is its own
 * `Consolas` run and no marker prints. Before this, the same minutes line read
 * "`npm run build`" in the PDF and "npm run build" in the Word file.
 */
function printedRuns(line: string): TextRun[] {
  return inlineRuns(line).map((run) =>
    new TextRun(run.code ? { text: run.text, font: MONO_FONT } : { text: run.text }),
  );
}

export async function renderDocument(
  raw: unknown,
  options?: { whole?: boolean; brand?: DocumentBrand },
): Promise<RenderResult> {
  const v = validateDocumentContent(raw, options?.whole === true);
  if (!v.ok) return { ok: false, error: v.error };

  const { title, sections } = v.content;
  const children: Paragraph[] = [
    new Paragraph({ text: title, heading: HeadingLevel.TITLE }),
  ];
  for (const s of sections) {
    // An untitled intro section (the export's title block) prints no heading:
    // the TITLE paragraph above already says it. Printing it again is how the
    // minutes opened with their own title three times (room 13815). A heading
    // that is the title with a different separator is the same mistake (room
    // 13859 B1b).
    if (s.heading.trim() && !isDocumentTitleLine(s.heading, title)) {
      children.push(new Paragraph({ children: printedRuns(s.heading), heading: HeadingLevel.HEADING_1 }));
    }
    for (const p of s.paragraphs) {
      // Inline markdown is not Word: `**x**` printed its asterisks into the
      // exported minutes (room 13888 b).
      children.push(new Paragraph({ children: printedRuns(p) }));
    }
  }

  const brand = options?.brand;
  const hasBrand = !!brand && (brand.colors.length > 0 || !!brand.headingFont || !!brand.bodyFont);
  const brandStyles = hasBrand ? documentBrandStyles(brand!) : undefined;

  const doc = new Document({
    creator: "BeeZilla",
    title,
    // A style block exists ONLY when there is a kit: adding an empty one would
    // change styles.xml and break the byte-for-byte fallback.
    ...(brandStyles ? { styles: { default: brandStyles } } : {}),
    sections: [{ children }],
  });

  try {
    const bytes = await Packer.toBuffer(doc);
    return {
      ok: true,
      bytes: new Uint8Array(bytes),
      filename: safeFilename(title),
      contentType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
  } catch (err) {
    return {
      ok: false,
      error: `renderer failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * A stored version's text as a Word file — the `/api/buzzy/documents/:id?format=docx`
 * export the person downloads from Talk (BZ-F020).
 *
 * This lives beside `renderDocument` rather than inline in the route so the exact
 * shape the export produces is the shape a test can call: `#`/`##`/`###` lines
 * become section headings, every other non-empty line is a paragraph.
 *
 * The saved brand kit is applied here too (CR-45). The job artifact was the only
 * branded file, and it is approval-gated; the export is the file people actually
 * download, so a kit that stopped at the artifact is a kit they never see.
 */
export async function renderVersionDocx(
  title: string,
  text: string,
  brand?: DocumentBrand,
): Promise<RenderResult> {
  // Map canonical text to the typed renderer: markdown-ish headings are
  // sections, everything else is paragraphs. Unsupported shapes are a useful
  // error, never a silent empty file (QA-11).
  //
  // The document's own H1 IS the title: the renderer prints the title once, as
  // the TITLE paragraph. A "# Meeting Minutes" line is therefore dropped, and
  // text before the first real heading becomes an untitled intro section (which
  // renders no heading). Live QA (room 13815) read the minutes as the title
  // three times: once as TITLE, once as the first section heading, once as that
  // section's only paragraph.
  //
  // Room 13859 B1b: the model's title line said "Meeting Minutes: QA ops sync"
  // while the title said "Meeting Minutes - QA ops sync". A separator is not a
  // difference — isDocumentTitleLine ignores ":" "-" "–" "—" "|" "·" and
  // spacing, so the minutes do not print their own title twice.
  const titleLine = (line: string) => isDocumentTitleLine(line, title);
  const sections: Array<{ heading: string; paragraphs: string[] }> = [];
  let current: { heading: string; paragraphs: string[] } = { heading: "", paragraphs: [] };
  let introduced = false;
  for (const raw of text.split("\n")) {
    const h = raw.match(/^#{1,3}\s+(.*)$/);
    if (h && h[1].trim()) {
      // `code: "keep"` here is deliberate: the backticks must survive shaping so
      // the Word renderer can turn the span into a mono run (#658). Stripping them
      // at this step is what made the export print plain text for a command.
      const heading = stripInlineMarkup(h[1], { code: "keep" }).trim();
      if (!heading) continue;
      if (titleLine(heading)) {
        // The title line: keep any words written above it, then start afresh.
        if (current.paragraphs.length) sections.push(current);
        current = { heading: "", paragraphs: [] };
        continue;
      }
      if (current.paragraphs.length || current.heading) sections.push(current);
      current = { heading, paragraphs: [] };
    } else if (raw.trim()) {
      // Inline markdown is not Word: a paragraph that is only markers is not a
      // paragraph, and `**x**` must not print its asterisks (room 13888 b).
      const paragraph = stripInlineMarkup(raw, { code: "keep" }).trim();
      if (!paragraph) continue;
      // A plain first line that is exactly the title is the title printed as
      // text — one title, not two (room 13859 B1b). Exact only: a letter's
      // opening line often begins with its title's words.
      if (!introduced && !current.heading && !current.paragraphs.length && isDocumentTitleLine(paragraph, title, true)) {
        introduced = true;
        continue;
      }
      introduced = true;
      current.paragraphs.push(paragraph);
    }
  }
  if (current.paragraphs.length || current.heading) sections.push(current);
  const shaped = sections.filter((s) => s.heading || s.paragraphs.length);
  if (!shaped.length) return { ok: false, error: "empty_document" };
  return renderDocument({ title, sections: shaped }, { whole: true, brand });
}

/** JSON schema for the render_document tool (passed to chatCompletionFull). */
export const RENDER_DOCUMENT_TOOL = {
  type: "function",
  function: {
    name: "render_document",
    description:
      "Render the finished document the owner asked for as a real Word file. " +
      "Call this ONLY when the full deliverable is ready and the owner has asked for it. " +
      "Provide the complete document content — never placeholders or summaries. " +
      "Content must be an object: { title: string, sections: [{ heading: string, paragraphs: string[] }] } " +
      "with 1-25 sections, each with 1-40 non-empty paragraphs.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The document's title, shown as the main heading and the filename." },
        sections: {
          type: "array",
          description: "The document body, in order.",
          items: {
            type: "object",
            properties: {
              heading: { type: "string", description: "Section heading." },
              paragraphs: { type: "array", items: { type: "string" }, description: "Full paragraphs of body text." },
            },
            required: ["heading", "paragraphs"],
          },
        },
      },
      required: ["title", "sections"],
    },
  },
};

/**
 * What one arguments string yielded: the value, and whether it needed repairing
 * before it would parse (CR-66, #744).
 *
 * A model that emits `{query: "x",}` or wraps its JSON in a sentence is not
 * attacking anything — it is being sloppy, and the old reader threw the whole
 * call away for it. `repaired` is reported so the turn can say so in its trace,
 * never so a broken call can be run as if it were clean.
 */
export interface ParsedArguments {
  value: unknown;
  repaired: boolean;
}

/** The usual sloppiness, in the order a model produces it. Each step is a pure string fix. */
function repairJsonText(input: string): string | null {
  let s = input;
  const before = s;
  // A sentence before or after the object ("Here are the arguments: {…}").
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first > 0 || (last >= 0 && last < s.length - 1)) {
    if (first >= 0 && last > first) s = s.slice(first, last + 1);
  }
  // A trailing comma before a closing brace or bracket — the most common one.
  s = s.replace(/,\s*([}\]])/g, "$1");
  // "Smart" quotes a model copied out of prose, and non-breaking spaces.
  s = s.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/\u00a0/g, " ");
  // A bare `undefined`/`NaN` is not JSON; an empty value is best read as null.
  s = s.replace(/:\s*(?:undefined|NaN)\b/g, ": null");
  return s === before ? null : s;
}

/**
 * Extract the typed content object from a tool call's arguments string, saying
 * whether it had to be repaired to parse at all.
 */
export function parseToolArgumentsDetailed(argumentsJson: string): ParsedArguments {
  let s = String(argumentsJson ?? "").trim();
  // Strip code fences if the model wrapped the JSON despite instructions.
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  const fenced = Boolean(fence);
  if (fence) s = fence[1].trim();
  try {
    return { value: JSON.parse(s), repaired: fenced };
  } catch (first) {
    const fixed = repairJsonText(s);
    if (fixed !== null) {
      try {
        return { value: JSON.parse(fixed), repaired: true };
      } catch { /* fall through to the original error */ }
    }
    throw first;
  }
}

/** Extract the typed content object from a tool call's arguments string. */
export function parseToolArguments(argumentsJson: string): unknown {
  return parseToolArgumentsDetailed(argumentsJson).value;
}

// ── Phase 2: presentation + spreadsheet renderers (plan doc 23) ─────────
// Same rule as render_document: model emits typed content, this module
// renders deterministically. Slide-count budget and sheet arithmetic are
// enforced HERE, not by the model.

import PptxGenJS from "pptxgenjs";
import ExcelJS from "exceljs";

export interface SlideContent {
  title: string;
  bullets: string[];
  notes?: string;
}

export interface PresentationContent {
  slides: SlideContent[];
}

export interface SheetRow {
  label: string;
  amount: number;
  /** Optional quantity — amount becomes unit price when quantity is present. */
  quantity?: number;
}

export interface SheetContent {
  title: string;
  rows: SheetRow[];
  /** Tax rate as a decimal fraction (e.g. 0.07). Applied by the renderer. */
  taxRate?: number;
}

/**
 * Render typed slides into a real .pptx. Deterministic.
 * Slide budget: 1–30 (the tool description tells the model the owner's stated
 * length; the renderer hard-caps regardless).
 */
export async function renderPresentation(raw: unknown): Promise<RenderResult> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "content is not an object" };
  }
  const obj = raw as Record<string, unknown>;
  const slidesRaw = obj.slides;
  if (!Array.isArray(slidesRaw) || slidesRaw.length === 0) {
    return { ok: false, error: "slides must be a non-empty array" };
  }
  if (slidesRaw.length > 30) {
    return { ok: false, error: `slide-count budget exceeded (${slidesRaw.length} > 30)` };
  }
  const slides: SlideContent[] = [];
  for (const s of slidesRaw) {
    if (!s || typeof s !== "object") return { ok: false, error: "slide is not an object" };
    const so = s as Record<string, unknown>;
    if (typeof so.title !== "string" || !so.title.trim()) {
      return { ok: false, error: "slide.title must be a non-empty string" };
    }
    if (!Array.isArray(so.bullets) || !so.bullets.every((b) => typeof b === "string" && b.trim())) {
      return { ok: false, error: "slide.bullets must be an array of non-empty strings" };
    }
    slides.push({
      title: so.title.trim().slice(0, 150),
      bullets: (so.bullets as string[]).slice(0, 10).map((b) => b.trim().slice(0, 300)),
      notes: typeof so.notes === "string" ? so.notes.slice(0, 1000) : undefined,
    });
  }
  try {
    const pptx = new PptxGenJS();
    pptx.title = (typeof obj.title === "string" ? obj.title : slides[0].title).slice(0, 150);
    for (const s of slides) {
      const slide = pptx.addSlide();
      slide.addText(s.title, { x: 0.5, y: 0.4, w: 9, h: 0.9, fontSize: 28, bold: true });
      slide.addText(s.bullets.map((b) => ({ text: b, options: { bullet: true } })), {
        x: 0.8, y: 1.5, w: 8.4, h: 4.5, fontSize: 18,
      });
      if (s.notes) slide.addNotes(s.notes);
    }
    const bytes = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
    const title = (typeof obj.title === "string" && obj.title.trim()) || slides[0].title;
    return {
      ok: true,
      bytes: new Uint8Array(bytes),
      filename: safeFilename(title).replace(/\.docx$/, ".pptx"),
      contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    };
  } catch (err) {
    return { ok: false, error: `renderer failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Render typed rows into a real .xlsx invoice/sheet. Deterministic.
 * ARITHMETIC IS RENDERER-SIDE: subtotals, tax, and the grand total are
 * computed here from the validated rows — the model never does the math.
 */
export async function renderSheet(raw: unknown): Promise<RenderResult> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "content is not an object" };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.title !== "string" || !obj.title.trim()) {
    return { ok: false, error: "title must be a non-empty string" };
  }
  if (!Array.isArray(obj.rows) || obj.rows.length === 0) {
    return { ok: false, error: "rows must be a non-empty array" };
  }
  const rows: SheetRow[] = [];
  for (const r of obj.rows.slice(0, 60)) {
    if (!r || typeof r !== "object") return { ok: false, error: "row is not an object" };
    const ro = r as Record<string, unknown>;
    if (typeof ro.label !== "string" || !ro.label.trim()) {
      return { ok: false, error: "row.label must be a non-empty string" };
    }
    if (typeof ro.amount !== "number" || !Number.isFinite(ro.amount) || ro.amount < 0) {
      return { ok: false, error: "row.amount must be a non-negative number" };
    }
    rows.push({
      label: ro.label.trim().slice(0, 150),
      amount: Math.round(ro.amount * 100) / 100,
      quantity: typeof ro.quantity === "number" && ro.quantity > 0 ? ro.quantity : undefined,
    });
  }
  let taxRate = 0;
  if (obj.taxRate !== undefined) {
    if (typeof obj.taxRate !== "number" || obj.taxRate < 0 || obj.taxRate > 0.3) {
      return { ok: false, error: "taxRate must be a number between 0 and 0.3" };
    }
    taxRate = obj.taxRate;
  }

  try {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(obj.title.trim().slice(0, 30));
    ws.columns = [
      { header: "Item", key: "label", width: 42 },
      { header: "Qty", key: "quantity", width: 8 },
      { header: "Amount", key: "amount", width: 14 },
    ];
    let subtotal = 0;
    for (const r of rows) {
      const line = r.quantity ? Math.round(r.amount * r.quantity * 100) / 100 : r.amount;
      subtotal += line;
      ws.addRow({ label: r.label, quantity: r.quantity ?? "", amount: line });
    }
    subtotal = Math.round(subtotal * 100) / 100;
    const tax = Math.round(subtotal * taxRate * 100) / 100;
    const total = Math.round((subtotal + tax) * 100) / 100;
    ws.addRow({});
    ws.addRow({ label: "Subtotal", amount: subtotal });
    if (taxRate > 0) {
      ws.addRow({ label: `Tax (${(taxRate * 100).toFixed(1)}%)`, amount: tax });
    }
    const totalRow = ws.addRow({ label: "Total", amount: total });
    totalRow.font = { bold: true };
    const bytes = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    return {
      ok: true,
      bytes: new Uint8Array(bytes),
      filename: safeFilename(obj.title).replace(/\.docx$/, ".xlsx"),
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      // #908: the renderer computed this total; hand it back so the tool
      // result can quote it and the reply can state it.
      total,
    };
  } catch (err) {
    return { ok: false, error: `renderer failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** JSON schema for the render_presentation tool. */
export const RENDER_PRESENTATION_TOOL = {
  type: "function",
  function: {
    name: "render_presentation",
    description:
      "Render a slide presentation as a real PowerPoint file. Provide the COMPLETE " +
      "content — never placeholders. Content: { title: string, slides: [{ title: string, " +
      "bullets: string[], notes?: string }] }. Hard cap: 30 slides; respect any slide count " +
      "the owner stated.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Presentation title (also the filename)." },
        slides: {
          type: "array",
          description: "Slides in order.",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              bullets: { type: "array", items: { type: "string" } },
              notes: { type: "string", description: "Speaker notes (optional)." },
            },
            required: ["title", "bullets"],
          },
        },
      },
      required: ["title", "slides"],
    },
  },
};

/** JSON schema for the render_sheet tool (invoices, budgets, quotes). */
export const RENDER_SHEET_TOOL = {
  type: "function",
  function: {
    name: "render_sheet",
    description:
      "Render a spreadsheet (invoice, quote, budget) as a real Excel file. You provide " +
      "line items ONLY — the renderer computes subtotals, tax, and the grand total. Never " +
      "add a row for the total. Content: { title: string, rows: [{ label: string, " +
      "amount: number, quantity?: number }], taxRate?: number (decimal fraction, only if " +
      "the owner stated a tax rate). Every amount must come from the owner or confirmed " +
      "company facts — never invented.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Sheet title (also the filename)." },
        rows: {
          type: "array",
          description: "Line items.",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              amount: { type: "number", description: "Unit price, or the line amount when no quantity." },
              quantity: { type: "number", description: "Optional quantity." },
            },
            required: ["label", "amount"],
          },
        },
        taxRate: { type: "number", description: "Optional decimal tax rate (0.07 = 7%)." },
      },
      required: ["title", "rows"],
    },
  },
};

/** ── Money safety layer + multi-step review (approval-time checks) ────── */

export interface ReviewCheck {
  label: string;
  verdict: "verified" | "stated" | "warning";
  detail?: string;
}

/**
 * The "I checked" verdict computed at approval time — deterministic checks,
 * never model self-report. Rendered as civilian lines on the approval card.
 */
export function reviewDraft(draftText: string, ownerText: string): ReviewCheck[] {
  const checks: ReviewCheck[] = [];
  const moneyPattern = /\$\s?[0-9][0-9,]*(?:\.[0-9]{2})?|[0-9][0-9,]*(?:\.[0-9]{2})?\s?(?:dollars|usd)/gi;
  const draftAmounts = draftText.match(moneyPattern) ?? [];
  const ownerAmounts = new Set((ownerText.match(moneyPattern) ?? []).map(normMoney));
  const invented = draftAmounts.filter((a) => !ownerAmounts.has(normMoney(a)));
  checks.push({
    label: "Money",
    verdict: draftAmounts.length === 0 ? "stated" : invented.length === 0 ? "verified" : "warning",
    detail:
      draftAmounts.length === 0
        ? "No amounts in this draft."
        : invented.length === 0
          ? "All amounts came from you."
          : `These amounts did not come from you: ${[...new Set(invented)].slice(0, 3).join(", ")}. Check them.`,
  });
  const promises = /\b(guarantee|guaranteed|promise|24\/7|lifetime|always|never fail)\b/i.test(draftText);
  checks.push({
    label: "Promises",
    verdict: promises ? "warning" : "verified",
    detail: promises
      ? "Contains strong commitment words (guarantee/promise/always). Make sure you meant them."
      : "No strong commitments added.",
  });
  const incomplete = /\[[^\]]{1,60}\]|\bTBD\b|\bXXX\b/i.test(draftText);
  checks.push({
    label: "Completeness",
    verdict: incomplete ? "warning" : "verified",
    detail: incomplete
      ? "Still has [placeholders] — fill them before sending."
      : "No unfilled placeholders found.",
  });
  return checks;
}

function normMoney(s: string): string {
  // Compare amounts as NUMBERS, not as strings: the owner writes "$400" and a
  // document writes "$400.00" for the same quote, and string equality flagged
  // the owner's own figure back at them ("These amounts did not come from you:
  // $400.00" on the #202 comparison walk). A non-numeric token keeps the old
  // shape so nothing silently matches on an empty string.
  const n = Number(s.replace(/[,\s]/g, "").replace(/^[^0-9.-]+/, ""));
  return Number.isFinite(n) ? String(n) : s.replace(/[$,\s]/g, "").toLowerCase();
}

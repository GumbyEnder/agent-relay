/**
 * CR-52 — infographic artifacts.
 *
 * Same rule as `artifact.ts`: the model NEVER writes pixels, HTML or SVG. It
 * emits a typed spec, this module validates it, chooses a fixed frame layout,
 * and renders deterministic SVG from it. Identical spec in, identical bytes out
 * — no clock, no randomness, no network, no I/O.
 *
 * Geometry is in PDF/PostScript points for every layout, so the screen, the PDF
 * emitter and a canvas raster at 2x all agree on proportions.
 *
 * The number rule is CR-41's, enforced here rather than asked for in the prompt:
 * a figure must appear in something the turn actually read — a fetched page
 * body, the owner's own words, a file they handed over, or a tool result.
 * A figure nobody vouches for is rendered with an "example" chip and gets NO
 * Source line. That applies to a chart row every bit as much as to a stat: one
 * unread bar makes the chart's Source line a lie, so the source goes and the
 * unvouched row carries the chip. `figureKey` from replyGuards.ts is reused, not
 * re-implemented, so "$48,544.53" and "48544.53" remain one figure here too.
 */

import { figureKey } from "./replyGuards";

export type InfographicLayout = "poster" | "slide" | "square";

export interface InfographicStat {
  label: string;
  value: string;
  unit?: string;
  /** A host or URL the stat came from. Dropped unless the turn read that page. */
  source?: string;
  /** True when the figure could not be grounded. Set by checkInfographicNumbers. */
  example?: boolean;
}

export interface InfographicChartRow {
  label: string;
  value: number;
  /** True when the row's figure could not be grounded. Set by checkInfographicNumbers. */
  example?: boolean;
}

export interface InfographicChart {
  kind: "bar" | "column" | "line" | "pie";
  title: string;
  rows: InfographicChartRow[];
  source?: string;
}

export interface InfographicSection {
  heading: string;
  body: string;
}

export interface InfographicSpec {
  title: string;
  subtitle?: string;
  layout: InfographicLayout;
  stats: InfographicStat[];
  charts?: InfographicChart[];
  sections: InfographicSection[];
}

/** Used by the tool result, so the reply can say which numbers were demoted. */
export interface GroundingReport {
  spec: InfographicSpec;
  demoted: string[];
  sources: string[];
}

export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface InfographicFrames {
  width: number;
  height: number;
  margin: number;
  title: FrameRect & { titleSize: number; subtitleSize: number };
  stats: FrameRect[];
  charts: FrameRect[];
  sections: FrameRect & { columns: 1 | 2 };
  source: FrameRect;
}

export const LAYOUTS: Record<InfographicLayout, { width: number; height: number }> = {
  // A4 portrait in points: the print layout and the poster.
  poster: { width: 595, height: 842 },
  // 16:9 slide; 960x540 is exactly half of 1920x1080.
  slide: { width: 960, height: 540 },
  // 540x540; rendered at 2x from the page this is exactly the 1080 social square.
  square: { width: 540, height: 540 },
};

const LIMITS = {
  title: 120,
  subtitle: 160,
  statLabels: [3, 5] as const,
  statLabel: 40,
  statValue: 24,
  statUnit: 12,
  charts: [0, 2] as const,
  chartTitle: 60,
  chartRows: [1, 8] as const,
  chartRowLabel: 32,
  sections: [3, 6] as const,
  sectionHeading: 60,
  sectionBody: 400,
  source: 120,
};

// eslint-disable-next-line no-control-regex -- deliberate: a spec that carries a control byte is refused
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed || CONTROL.test(trimmed)) return null;
  return trimmed;
}

function tooLong(value: string, max: number): boolean {
  return value.length > max;
}

/**
 * Deterministic validation. Rejects, never guesses: a spec that is short a stat
 * is a different picture, so quietly padding it (or dropping the odd section)
 * would ship a layout the model did not ask for.
 */
export function validateInfographicSpec(
  raw: unknown,
): { ok: true; spec: InfographicSpec } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "spec is not an object" };
  }
  const obj = raw as Record<string, unknown>;

  const title = clean(obj.title);
  if (!title) return { ok: false, error: "title must be a non-empty string" };
  if (tooLong(title, LIMITS.title)) return { ok: false, error: `title must be at most ${LIMITS.title} characters` };

  let subtitle: string | undefined;
  if (obj.subtitle !== undefined && obj.subtitle !== null && obj.subtitle !== "") {
    const s = clean(obj.subtitle);
    if (!s) return { ok: false, error: "subtitle must be text" };
    if (tooLong(s, LIMITS.subtitle)) return { ok: false, error: `subtitle must be at most ${LIMITS.subtitle} characters` };
    subtitle = s;
  }

  const layout = obj.layout;
  if (layout !== "poster" && layout !== "slide" && layout !== "square") {
    return { ok: false, error: "layout must be one of poster, slide, square" };
  }

  const rawStats = obj.stats;
  if (!Array.isArray(rawStats)) return { ok: false, error: "stats must be an array" };
  const [minStats, maxStats] = LIMITS.statLabels;
  if (rawStats.length < minStats || rawStats.length > maxStats) {
    return { ok: false, error: `stats must contain ${minStats} to ${maxStats} entries` };
  }
  const stats: InfographicStat[] = [];
  for (const item of rawStats) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "stat is not an object" };
    const s = item as Record<string, unknown>;
    const label = clean(s.label);
    const value = clean(s.value);
    if (!label) return { ok: false, error: "stat.label must be a non-empty string" };
    if (!value) return { ok: false, error: "stat.value must be a non-empty string" };
    if (tooLong(label, LIMITS.statLabel)) return { ok: false, error: `stat.label must be at most ${LIMITS.statLabel} characters` };
    if (tooLong(value, LIMITS.statValue)) return { ok: false, error: `stat.value must be at most ${LIMITS.statValue} characters` };
    const stat: InfographicStat = { label, value };
    if (s.unit !== undefined && s.unit !== null && s.unit !== "") {
      const unit = clean(s.unit);
      if (!unit) return { ok: false, error: "stat.unit must be text" };
      if (tooLong(unit, LIMITS.statUnit)) return { ok: false, error: `stat.unit must be at most ${LIMITS.statUnit} characters` };
      stat.unit = unit;
    }
    if (s.source !== undefined && s.source !== null && s.source !== "") {
      const source = clean(s.source);
      if (!source) return { ok: false, error: "stat.source must be text" };
      if (tooLong(source, LIMITS.source)) return { ok: false, error: `stat.source must be at most ${LIMITS.source} characters` };
      stat.source = source;
    }
    if (s.example === true) stat.example = true;
    stats.push(stat);
  }

  let charts: InfographicChart[] | undefined;
  if (obj.charts !== undefined && obj.charts !== null) {
    if (!Array.isArray(obj.charts)) return { ok: false, error: "charts must be an array" };
    const [minCharts, maxCharts] = LIMITS.charts;
    if (obj.charts.length < minCharts || obj.charts.length > maxCharts) {
      return { ok: false, error: `charts must contain at most ${maxCharts} entries` };
    }
    charts = [];
    for (const item of obj.charts) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "chart is not an object" };
      const c = item as Record<string, unknown>;
      if (c.kind !== "bar" && c.kind !== "column" && c.kind !== "line" && c.kind !== "pie") return { ok: false, error: "chart.kind must be bar, column, line, or pie" };
      const chartTitle = clean(c.title);
      if (!chartTitle) return { ok: false, error: "chart.title must be a non-empty string" };
      if (tooLong(chartTitle, LIMITS.chartTitle)) return { ok: false, error: `chart.title must be at most ${LIMITS.chartTitle} characters` };
      if (!Array.isArray(c.rows)) return { ok: false, error: "chart.rows must be an array" };
      const [minRows, maxRows] = LIMITS.chartRows;
      if (c.rows.length < minRows || c.rows.length > maxRows) {
        return { ok: false, error: `chart.rows must contain ${minRows} to ${maxRows} entries` };
      }
      const rows: InfographicChartRow[] = [];
      for (const r of c.rows) {
        if (!r || typeof r !== "object" || Array.isArray(r)) return { ok: false, error: "chart row is not an object" };
        const ro = r as Record<string, unknown>;
        const rowLabel = clean(ro.label);
        if (!rowLabel) return { ok: false, error: "chart row label must be a non-empty string" };
        if (tooLong(rowLabel, LIMITS.chartRowLabel)) return { ok: false, error: `chart row label must be at most ${LIMITS.chartRowLabel} characters` };
        const numeric = typeof ro.value === "number" ? ro.value : typeof ro.value === "string" ? Number(ro.value.trim()) : NaN;
        if (!Number.isFinite(numeric)) return { ok: false, error: "chart row value must be a finite number" };
        if (numeric < 0) return { ok: false, error: "chart row value must not be negative" };
        const row: InfographicChartRow = { label: rowLabel, value: numeric };
        if (ro.example === true) row.example = true;
        rows.push(row);
      }
      // A chart whose bars are all zero has no shape to draw, and drawing it
      // anyway reads as "we measured nothing and said nothing about it".
      if (rows.every((r) => r.value === 0)) return { ok: false, error: "chart must have at least one non-zero row" };
      const chart: InfographicChart = { kind: c.kind, title: chartTitle, rows };
      if (c.source !== undefined && c.source !== null && c.source !== "") {
        const source = clean(c.source);
        if (!source) return { ok: false, error: "chart.source must be text" };
        if (tooLong(source, LIMITS.source)) return { ok: false, error: `chart.source must be at most ${LIMITS.source} characters` };
        chart.source = source;
      }
      charts.push(chart);
    }
  }

  const rawSections = obj.sections;
  if (!Array.isArray(rawSections)) return { ok: false, error: "sections must be an array" };
  const [minSections, maxSections] = LIMITS.sections;
  if (rawSections.length < minSections || rawSections.length > maxSections) {
    return { ok: false, error: `sections must contain ${minSections} to ${maxSections} entries` };
  }
  const sections: InfographicSection[] = [];
  for (const item of rawSections) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "section is not an object" };
    const s = item as Record<string, unknown>;
    const heading = clean(s.heading);
    const body = clean(s.body);
    if (!heading) return { ok: false, error: "section.heading must be a non-empty string" };
    if (!body) return { ok: false, error: "section.body must be a non-empty string" };
    if (tooLong(heading, LIMITS.sectionHeading)) return { ok: false, error: `section.heading must be at most ${LIMITS.sectionHeading} characters` };
    if (tooLong(body, LIMITS.sectionBody)) return { ok: false, error: `section.body must be at most ${LIMITS.sectionBody} characters` };
    sections.push({ heading, body });
  }

  const spec: InfographicSpec = { title, layout, stats, sections };
  if (subtitle) spec.subtitle = subtitle;
  if (charts && charts.length) spec.charts = charts;
  return { ok: true, spec };
}

// ── Number grounding (CR-41 rule) ──────────────────────────────────────

export interface GroundingSources {
  /** Bodies the turn actually opened — the only pages that may be named. */
  readPages?: Array<{ url?: string | null; text?: string | null }>;
  /** The owner's own words in this turn. */
  ownerText?: string | null;
  /** Text of files the owner handed over. */
  fileTexts?: string[];
  /** Text a tool returned (search results are NOT a tool result by default). */
  toolOutput?: string | null;
}

const FIGURE = /\d[\d,]*(?:\.\d+)?/g;

function keysIn(text: string | null | undefined, into: Set<string>): void {
  const value = String(text ?? "");
  if (!value) return;
  for (const m of value.matchAll(FIGURE)) {
    const key = figureKey(m[0]);
    if (key) into.add(key);
  }
}

function pageKey(url: string): string {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/^https?:\/\/(www\.)?/i, "")
    .toLowerCase();
}

/**
 * Demote every figure the turn cannot vouch for, and drop every source it did
 * not open. Returns a NEW spec; the input is not mutated.
 *
 * Three independent questions, because they fail differently:
 *  - is a stat's figure in something the turn read?  → otherwise: example chip, no source
 *  - is a chart row's figure in something the turn read? → otherwise: row chip, and
 *    the chart loses its Source line (one unread bar makes the attribution false)
 *  - is the named page one of the pages it opened? → otherwise: source dropped
 */
export function checkInfographicNumbers(spec: InfographicSpec, sources: GroundingSources = {}): GroundingReport {
  const keys = new Set<string>();
  for (const page of sources.readPages ?? []) keysIn(page?.text, keys);
  keysIn(sources.ownerText, keys);
  for (const text of sources.fileTexts ?? []) keysIn(text, keys);
  keysIn(sources.toolOutput, keys);

  const opened = (sources.readPages ?? []).map((p) => pageKey(String(p?.url ?? ""))).filter(Boolean);
  const sourceOpened = (source: string | undefined): boolean => {
    if (!source) return false;
    const wanted = pageKey(source);
    if (!wanted) return false;
    return opened.some((key) => key === wanted || key.startsWith(wanted) || wanted.startsWith(key));
  };

  const demoted: string[] = [];
  const keptSources: string[] = [];

  const stats = spec.stats.map((stat) => {
    const key = figureKey(stat.value);
    const grounded = key !== null && keys.has(key);
    const sourceKept = grounded && sourceOpened(stat.source);
    if (!grounded) demoted.push(stat.label);
    if (sourceKept && stat.source) keptSources.push(stat.source);
    const next: InfographicStat = { label: stat.label, value: stat.value };
    if (stat.unit) next.unit = stat.unit;
    if (sourceKept && stat.source) next.source = stat.source;
    if (!grounded || stat.example === true) next.example = true;
    return next;
  });

  const charts = spec.charts?.map((chart) => {
    // A bar is a drawn figure, so it is grounded on exactly the stat rule. Its
    // label is prose and stays untouched.
    const rows: InfographicChartRow[] = chart.rows.map((row) => {
      const key = figureKey(String(row.value));
      const grounded = key !== null && keys.has(key);
      if (!grounded) demoted.push(`${chart.title}: ${row.label}`);
      const next: InfographicChartRow = { label: row.label, value: row.value };
      if (!grounded || row.example === true) next.example = true;
      return next;
    });
    // The chart names a source only when the page was opened AND every bar is
    // vouched for. Partial grounding is not one chart half-sourced; it is a
    // picture whose Source line would vouch for rows the turn never read.
    const everyRowVouched = rows.every((row) => row.example !== true);
    const next: InfographicChart = { kind: chart.kind, title: chart.title, rows };
    if (everyRowVouched && sourceOpened(chart.source) && chart.source) {
      next.source = chart.source;
      keptSources.push(chart.source);
    }
    return next;
  });

  const out: InfographicSpec = {
    title: spec.title,
    layout: spec.layout,
    stats,
    sections: spec.sections.map((s) => ({ ...s })),
  };
  if (spec.subtitle) out.subtitle = spec.subtitle;
  if (charts && charts.length) out.charts = charts;

  return { spec: out, demoted, sources: [...new Set(keptSources)] };
}

// ── Fixed frame layouts ────────────────────────────────────────────────

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * The height of the headline block, measured from the band's top to the bottom
 * of the deck's descenders.
 *
 * This is measured, not assumed. Reserving a flat 118pt drew a two-line poster
 * headline's deck straight through the accent rule (the fit check counted the
 * subtitle as a block of `lines * size` and forgot the leading between the last
 * headline baseline and the first deck baseline, so it passed while the pixels
 * were wrong). Every caller that needs the band height uses this one function,
 * so the reserved space and the drawn text cannot disagree again.
 */
function headerHeight(spec: InfographicSpec, innerW: number, titleSize: number, subSize: number): number {
  const titleLines = wrapFits(spec.title, innerW, titleSize, 2) ?? wrapText(spec.title, innerW, titleSize, 2);
  const subLines = spec.subtitle ? wrapText(spec.subtitle, innerW, subSize, 2) : [];
  let h = titleSize + Math.max(0, titleLines.length - 1) * titleSize * 1.15;
  if (subLines.length) {
    h += titleSize * 1.15 + 1 + Math.max(0, subLines.length - 1) * subSize * 1.25 + subSize * 0.25;
  }
  return round2(h);
}

/**
 * Place content into fixed frames. The renderer never free-flows text: every
 * string lands in a frame that was sized before the text existed, so a long
 * section shortens instead of pushing the source strip off the page.
 */
export function layoutInfographic(spec: InfographicSpec): InfographicFrames {
  const { width, height } = LAYOUTS[spec.layout];
  const margin = spec.layout === "poster" ? 40 : spec.layout === "slide" ? 36 : 28;
  const innerW = width - margin * 2;
  const titleSize = spec.layout === "poster" ? 34 : spec.layout === "slide" ? 30 : 26;
  const subtitleSize = spec.layout === "poster" ? 15 : 13;
  // 8pt of rule below the text, 8pt of air between the rule and the stat row.
  const floorTitleH = spec.layout === "poster" ? 118 : spec.layout === "slide" ? 88 : 84;
  const titleH = round2(Math.max(floorTitleH, headerHeight(spec, innerW, titleSize, subtitleSize) + 16));


  const statCount = spec.stats.length;
  const statRowH = spec.layout === "poster" ? 96 : spec.layout === "slide" ? 78 : 74;
  const statGap = 10;
  const statW = round2((innerW - statGap * (statCount - 1)) / statCount);
  const stats: FrameRect[] = [];
  for (let i = 0; i < statCount; i++) {
    stats.push({
      x: round2(margin + i * (statW + statGap)),
      y: round2(margin + titleH + 8),
      w: statW,
      h: statRowH,
    });
  }

  const chartCount = spec.charts?.length ?? 0;
  const afterStats = margin + titleH + 8 + statRowH + 16;
  const sourceH = 30;
  let charts: FrameRect[] = [];
  let sections: FrameRect & { columns: 1 | 2 };

  if (chartCount > 0) {
    const gap = 14;
    const chartW = round2((innerW - gap * (chartCount - 1)) / chartCount);
    const chartH = spec.layout === "poster" ? 210 : spec.layout === "slide" ? 190 : 150;
    charts = Array.from({ length: chartCount }, (_, i) => ({
      x: round2(margin + i * (chartW + gap)),
      y: round2(afterStats),
      w: chartW,
      h: chartH,
    }));
    const sectionsY = round2(afterStats + chartH + 16);
    sections = {
      x: margin,
      y: sectionsY,
      w: innerW,
      h: round2(height - margin - sourceH - 8 - sectionsY),
      columns: spec.layout === "poster" ? 1 : 2,
    };
  } else {
    const sectionsY = round2(afterStats);
    sections = {
      x: margin,
      y: sectionsY,
      w: innerW,
      h: round2(height - margin - sourceH - 8 - sectionsY),
      columns: spec.layout === "poster" ? 2 : 2,
    };
  }

  return {
    width,
    height,
    margin,
    title: {
      x: margin,
      y: margin,
      w: innerW,
      h: titleH,
      titleSize: spec.layout === "poster" ? 34 : spec.layout === "slide" ? 30 : 26,
      subtitleSize: spec.layout === "poster" ? 15 : 13,
    },
    stats,
    charts,
    sections,
    source: { x: margin, y: round2(height - margin - sourceH), w: innerW, h: sourceH },
  };
}

// ── SVG rendering ──────────────────────────────────────────────────────

const INK = "#0f172a";
const MUTED = "#64748b";
const LINE = "#e2e8f0";
const ACCENT = "#2563eb";
const WARN = "#b45309";
const CARD = "#f8fafc";
/** Part-to-whole slice colors, ordered so adjacent slices contrast. A pie has
 *  at most 8 rows (LIMITS.chartRows), so the palette never wraps; the eighth
 *  is the muted ink a legend needs, not another hue the numbers do not earn. */
const PIE_COLORS = ["#2563eb", "#0ea5e9", "#10b981", "#f59e0b", "#8b5cf6", "#ef4444", "#14b8a6", "#64748b"];

/** XML-escape, and refuse control characters that would break the document. */
function esc(value: string): string {
  return String(value)
    .replace(CONTROL, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Approximate Helvetica advance width: good enough to stop overruns. */
function perChar(size: number): number {
  return size * 0.53;
}

function wrapText(text: string, width: number, size: number, maxLines: number): string[] {
  const maxChars = Math.max(8, Math.floor(width / perChar(size)));
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= maxChars) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = word.length > maxChars ? word.slice(0, maxChars - 1) + "…" : word;
    if (lines.length === maxLines - 1) break;
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines.slice(0, maxLines);
}

/**
 * Like `wrapText`, but returns null instead of silently dropping words.
 *
 * The poster title rendered as "Gold held above $4,200 / through" — the tail of
 * the title was dropped because the wrapper stopped at its line cap. A headline
 * may be shortened by a smaller size, never by losing its last words.
 */
function wrapFits(text: string, width: number, size: number, maxLines: number): string[] | null {
  const maxChars = Math.max(8, Math.floor(width / perChar(size)));
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= maxChars) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    if (word.length > maxChars) return null;
    line = word;
    if (lines.length > maxLines) return null;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) return null;
  return lines;
}

function formatValue(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return String(round2(value));
}

function statBlock(stat: InfographicStat, frame: FrameRect, size: number): string {
  const parts: string[] = [];
  parts.push(`<rect x="${frame.x}" y="${frame.y}" width="${frame.w}" height="${frame.h}" rx="10" fill="${CARD}" stroke="${LINE}" />`);
  const pad = 12;
  const valueText = stat.unit ? `${stat.value} ${stat.unit}` : stat.value;
  const labelLines = wrapText(stat.label, frame.w - pad * 2, 10, 2);
  // The value, the label and the source line share one card, and the first
  // render proved a 26pt value wrapping over its own label ("$4,200 / USD/oz"
  // landed on top of "Spot close, 31 Oct"). So the value size is CHOSEN to fit
  // the space the label and source leave behind, rather than assumed to fit.
  const below = labelLines.length * 12 + (stat.source || stat.example ? 14 : 0);
  const room = frame.h - pad * 2 - below;
  let valueSize = size;
  let valueLines: string[] = [];
  for (const candidate of [size, Math.round(size * 0.8), Math.round(size * 0.66), Math.round(size * 0.55)]) {
    const lines = wrapText(valueText, frame.w - pad * 2, candidate, 2);
    if (lines.length * candidate * 1.12 <= room) {
      valueSize = candidate;
      valueLines = lines;
      break;
    }
    valueSize = candidate;
    valueLines = lines;
  }
  let y = frame.y + pad + valueSize;
  for (const line of valueLines) {
    parts.push(
      `<text x="${frame.x + pad}" y="${round2(y)}" font-family="Helvetica,Arial,sans-serif" font-size="${valueSize}" font-weight="700" fill="${stat.example ? WARN : INK}">${esc(line)}</text>`,
    );
    y += valueSize * 1.12;
  }
  let ly = frame.y + frame.h - pad - (labelLines.length - 1) * 12 - (stat.source || stat.example ? 12 : 0);
  for (const line of labelLines) {
    parts.push(
      `<text x="${frame.x + pad}" y="${round2(ly)}" font-family="Helvetica,Arial,sans-serif" font-size="10" fill="${MUTED}">${esc(line)}</text>`,
    );
    ly += 12;
  }
  if (stat.source) {
    parts.push(
      `<text x="${frame.x + pad}" y="${round2(frame.y + frame.h - pad)}" font-family="Helvetica,Arial,sans-serif" font-size="9" fill="${MUTED}">${esc(stat.source)}</text>`,
    );
  } else if (stat.example) {
    parts.push(
      `<text x="${frame.x + pad}" y="${round2(frame.y + frame.h - pad)}" font-family="Helvetica,Arial,sans-serif" font-size="9" fill="${WARN}">example — not sourced</text>`,
    );
  }
  return parts.join("");
}

function chartBlock(chart: InfographicChart, frame: FrameRect): string {
  const parts: string[] = [];
  parts.push(`<rect x="${frame.x}" y="${frame.y}" width="${frame.w}" height="${frame.h}" rx="10" fill="#ffffff" stroke="${LINE}" />`);
  const pad = 12;
  parts.push(
    `<text x="${frame.x + pad}" y="${round2(frame.y + pad + 11)}" font-family="Helvetica,Arial,sans-serif" font-size="11" font-weight="700" fill="${INK}">${esc(chart.title)}</text>`,
  );
  const max = Math.max(...chart.rows.map((r) => r.value));
  // Any unvouched row claims the footer space, because that is where its chip
  // goes in place of a Source line.
  const hasExample = chart.rows.some((r) => r.example === true);
  const bodyY = frame.y + pad + 20;
  const bodyH = frame.h - pad * 2 - 20 - (chart.source || hasExample ? 12 : 0);
  const n = chart.rows.length;

  if (chart.kind === "bar") {
    const rowH = bodyH / n;
    const labelW = Math.min(frame.w * 0.38, 130);
    const trackX = frame.x + pad + labelW;
    const trackW = frame.w - pad * 2 - labelW - 34;
    chart.rows.forEach((row, i) => {
      const y = bodyY + i * rowH;
      const centerY = y + rowH / 2;
      parts.push(
        `<text x="${frame.x + pad}" y="${round2(centerY + 4)}" font-family="Helvetica,Arial,sans-serif" font-size="10" fill="${MUTED}">${esc(row.label.slice(0, 24))}</text>`,
      );
      parts.push(`<rect x="${round2(trackX)}" y="${round2(centerY - 6)}" width="${round2(trackW)}" height="12" rx="3" fill="${CARD}" />`);
      const w = max > 0 ? Math.max(2, (row.value / max) * trackW) : 0;
      parts.push(`<rect x="${round2(trackX)}" y="${round2(centerY - 6)}" width="${round2(w)}" height="12" rx="3" fill="${ACCENT}" />`);
      parts.push(
        `<text x="${round2(trackX + trackW + 4)}" y="${round2(centerY + 4)}" font-family="Helvetica,Arial,sans-serif" font-size="10" font-weight="700" fill="${row.example ? WARN : INK}">${esc(formatValue(row.value))}</text>`,
      );
    });
  } else if (chart.kind === "line") {
    // A line draws a trend, so its categories must be ordered — the machine
    // path only picks line for time series, but a hand-authored spec gets the
    // same deterministic drawing: one point per row, evenly spaced, never
    // smoothed (a curve would claim values between rows that no row holds).
    const plotL = frame.x + pad + 6;
    const plotR = frame.x + frame.w - pad - 26;
    const plotW = plotR - plotL;
    const colW = plotW / n;
    const baselineY = bodyY + bodyH - 10;
    const yOf = (v: number) => bodyY + 8 + (1 - v / max) * (bodyH - 22);
    const pts = chart.rows.map((row, i) => ({ x: round2(plotL + colW * (i + 0.5)), y: round2(yOf(row.value)), row, i }));

    // Quarter-height gridlines with the scale marked, so the trend has a ruler.
    for (const p of [0.25, 0.5, 0.75, 1]) {
      const gy = round2(bodyY + 8 + (1 - p) * (bodyH - 22));
      parts.push(`<line x1="${plotL}" y1="${gy}" x2="${plotR}" y2="${gy}" stroke="${LINE}" stroke-width="1" stroke-dasharray="3 3" />`);
      parts.push(
        `<text x="${plotR}" y="${round2(gy - 3)}" text-anchor="end" font-family="Helvetica,Arial,sans-serif" font-size="8" fill="${MUTED}">${esc(formatValue(round2(max * p)))}</text>`,
      );
    }
    parts.push(`<line x1="${plotL}" y1="${baselineY}" x2="${plotR}" y2="${baselineY}" stroke="${LINE}" stroke-width="1" />`);
    if (pts.length > 1) {
      parts.push(`<polyline points="${pts.map((p) => `${p.x},${p.y}`).join(" ")}" fill="none" stroke="${ACCENT}" stroke-width="2" />`);
    }
    for (const p of pts) {
      parts.push(`<circle cx="${p.x}" cy="${p.y}" r="3" fill="${p.row.example ? WARN : ACCENT}" />`);
      // Value above the dot, except near the top of the plot where it would
      // ride off the frame — the same end-cases rule the bar path uses.
      const above = p.y - bodyY > 16;
      parts.push(
        `<text x="${p.x}" y="${round2(above ? p.y - 8 : p.y + 14)}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="9" font-weight="700" fill="${p.row.example ? WARN : INK}">${esc(formatValue(p.row.value))}${p.row.example ? "*" : ""}</text>`,
      );
      parts.push(
        `<text x="${p.x}" y="${round2(baselineY + 11)}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="9" fill="${MUTED}">${esc(p.row.label.slice(0, 12))}</text>`,
      );
    }
  } else if (chart.kind === "pie") {
    // Part-to-whole: slices are the rows' shares of their sum, drawn largest
    // first from 12 o'clock so the picture is deterministic and the eye lands
    // on the biggest part. The legend names every slice with its share — a pie
    // without the whole named is a guess with colors.
    const total = chart.rows.reduce((a, r) => a + r.value, 0);
    const d = Math.min(bodyH, frame.w * 0.45) - 8;
    const rad = d / 2;
    const cx = round2(frame.x + pad + rad);
    const cy = round2(bodyY + bodyH / 2);
    const ordered = chart.rows
      .map((row, i) => ({ row, i }))
      .sort((a, b) => b.row.value - a.row.value || a.i - b.i);

    let angle = -Math.PI / 2; // 12 o'clock, every time
    for (const { row, i } of ordered) {
      const share = total > 0 ? row.value / total : 0;
      const next = angle + share * Math.PI * 2;
      const color = PIE_COLORS[i % PIE_COLORS.length];
      if (share >= 0.999) {
        parts.push(`<circle cx="${cx}" cy="${cy}" r="${round2(rad)}" fill="${color}" />`);
      } else if (share > 0) {
        const x1 = round2(cx + rad * Math.cos(angle));
        const y1 = round2(cy + rad * Math.sin(angle));
        const x2 = round2(cx + rad * Math.cos(next));
        const y2 = round2(cy + rad * Math.sin(next));
        const large = share > 0.5 ? 1 : 0;
        parts.push(
          `<path d="M ${cx} ${cy} L ${x1} ${y1} A ${round2(rad)} ${round2(rad)} 0 ${large} 1 ${x2} ${y2} Z" fill="${color}" />`,
        );
      }
      angle = next;
    }

    // Legend: swatch, label, value, share — the numbers a bar chart would have
    // shown as track labels, kept beside the picture.
    const legendX = frame.x + pad + d + 20;
    const legendW = frame.w - (legendX - frame.x) - pad;
    const legendSize = frame.w >= 300 ? 9 : 8;
    const labelCap = Math.min(18, Math.max(6, Math.floor((legendW - 4) / (legendSize * 0.52)) - 14));
    const rowH = Math.min(13, bodyH / Math.max(1, ordered.length));
    const startY = cy - (ordered.length * rowH) / 2 + 8;
    ordered.forEach(({ row, i }, slot) => {
      const ly = round2(startY + slot * rowH);
      const pct = total > 0 ? Math.round((row.value / total) * 100) : 0;
      parts.push(`<rect x="${legendX}" y="${round2(ly - 6)}" width="7" height="7" fill="${PIE_COLORS[i % PIE_COLORS.length]}" />`);
      parts.push(
        `<text x="${legendX + 12}" y="${ly}" font-family="Helvetica,Arial,sans-serif" font-size="${legendSize}" fill="${INK}">${esc(row.label.slice(0, labelCap))} — ${esc(formatValue(row.value))} (${pct}%)</text>`,
      );
    });
  } else {
    const colW = (frame.w - pad * 2) / n;
    const baseY = bodyY + bodyH - 14;
    chart.rows.forEach((row, i) => {
      const h = max > 0 ? Math.max(2, (row.value / max) * (bodyH - 26)) : 0;
      const x = frame.x + pad + i * colW + colW * 0.15;
      const w = colW * 0.7;
      parts.push(`<rect x="${round2(x)}" y="${round2(baseY - h)}" width="${round2(w)}" height="${round2(h)}" rx="3" fill="${ACCENT}" />`);
      parts.push(
        `<text x="${round2(x + w / 2)}" y="${round2(baseY - h - 4)}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="9" font-weight="700" fill="${row.example ? WARN : INK}">${esc(formatValue(row.value))}</text>`,
      );
      parts.push(
        `<text x="${round2(x + w / 2)}" y="${round2(baseY + 11)}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="9" fill="${MUTED}">${esc(row.label.slice(0, 12))}</text>`,
      );
    });
  }
  if (chart.source) {
    parts.push(
      `<text x="${frame.x + pad}" y="${round2(frame.y + frame.h - pad)}" font-family="Helvetica,Arial,sans-serif" font-size="9" fill="${MUTED}">${esc(chart.source)}</text>`,
    );
  } else if (hasExample) {
    // The same words an unsourced stat gets, in the same place a Source line
    // would sit: the chart does not get to imply attribution it cannot support.
    parts.push(
      `<text x="${frame.x + pad}" y="${round2(frame.y + frame.h - pad)}" font-family="Helvetica,Arial,sans-serif" font-size="9" fill="${WARN}">example — not sourced</text>`,
    );
  }
  return parts.join("");
}

/**
 * Render the spec to SVG. Deterministic: same spec, same string. No scripts, no
 * event handlers, no external references — the page can render it with innerHTML
 * or ship it to a file without further sanitising.
 */
export function renderInfographicSvg(spec: InfographicSpec): string {
  const frames = layoutInfographic(spec);
  const out: string[] = [];
  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${frames.width}" height="${frames.height}" viewBox="0 0 ${frames.width} ${frames.height}" role="img" aria-label="${esc(spec.title)}">`,
  );
  out.push(`<title>${esc(spec.title)}</title>`);
  out.push(`<rect x="0" y="0" width="${frames.width}" height="${frames.height}" fill="#ffffff" />`);

  // Title band: a rule under the title, not a filled block, so the ink stays readable
  // at 2x and in print. The title size is chosen so the WHOLE headline and its
  // subtitle sit above that rule — the first render dropped "October" from the
  // title and drew the subtitle across the accent line.
  const ruleY = round2(frames.title.y + frames.title.h - 8);
  const subSize = frames.title.subtitleSize;
  const subLines = spec.subtitle ? wrapText(spec.subtitle, frames.title.w, subSize, 2) : [];
  // Bottom of the drawn block at a candidate headline size — the same arithmetic
  // headerHeight() uses to reserve the band, so "it fits" and "it was drawn" cannot
  // drift apart. The old check counted only `lines * size` and let the deck land on
  // the accent rule.
  const blockBottom = (size: number, lines: string[]): number => {
    let b = frames.title.y + size + Math.max(0, lines.length - 1) * size * 1.15;
    if (subLines.length) {
      b += size * 1.15 + 1 + Math.max(0, subLines.length - 1) * subSize * 1.25 + subSize * 0.25;
    }
    return b;
  };
  let titleSize = frames.title.titleSize;
  let titleLines: string[] = [];
  const sizes = [frames.title.titleSize, 30, 26, 22, 19, 16].filter((s, i, all) => all.indexOf(s) === i);
  for (const size of sizes) {
    const lines = wrapFits(spec.title, frames.title.w, size, 2);
    if (lines && blockBottom(size, lines) + 8 <= ruleY) {
      titleSize = size;
      titleLines = lines;
      break;
    }
  }
  if (!titleLines.length) {
    // Last resort for a headline too long even at 16pt: two lines, ellipsised,
    // so the page still shows the page's own subject rather than a fragment.
    titleSize = 16;
    titleLines = wrapText(spec.title, frames.title.w, titleSize, 2);
    titleLines[titleLines.length - 1] = titleLines[titleLines.length - 1].replace(/…$/, "") + "…";
  }
  let ty = frames.title.y + titleSize;
  for (const line of titleLines) {
    out.push(
      `<text x="${frames.title.x}" y="${round2(ty)}" font-family="Helvetica,Arial,sans-serif" font-size="${titleSize}" font-weight="700" fill="${INK}">${esc(line)}</text>`,
    );
    ty += titleSize * 1.15;
  }
  if (subLines.length) {
    let sy = ty + 1;
    for (const line of subLines) {
      out.push(
        `<text x="${frames.title.x}" y="${round2(sy)}" font-family="Helvetica,Arial,sans-serif" font-size="${subSize}" fill="${MUTED}">${esc(line)}</text>`,
      );
      sy += subSize * 1.25;
    }
  }
  out.push(`<rect x="${frames.title.x}" y="${ruleY}" width="${frames.title.w}" height="2" fill="${ACCENT}" />`);

  spec.stats.forEach((stat, i) => {
    const frame = frames.stats[i];
    if (!frame) return;
    const valueSize = spec.layout === "poster" ? 26 : spec.layout === "slide" ? 22 : 20;
    out.push(statBlock(stat, frame, valueSize));
  });

  (spec.charts ?? []).forEach((chart, i) => {
    const frame = frames.charts[i];
    if (!frame) return;
    out.push(chartBlock(chart, frame));
  });

  // Sections: two columns on the wide and square layouts, one on the poster.
  // Every block is clipped to the space that is actually left in its column. The
  // first render pushed the third section past the frame and printed its heading
  // on top of the source strip; shortening a section is the honest failure, an
  // overlapping footer is not.
  const columns = frames.sections.columns;
  const gap = 18;
  const colW = columns === 2 ? round2((frames.sections.w - gap) / 2) : frames.sections.w;
  const bottom = frames.sections.y + frames.sections.h;
  const maxBodyLines = spec.layout === "poster" ? 4 : 5;
  let col = 0;
  let y = frames.sections.y;
  for (const section of spec.sections) {
    let available = bottom - y;
    if (available < 34 && col + 1 < columns) {
      col += 1;
      y = frames.sections.y;
      available = bottom - y;
    }
    if (available < 34) continue;
    const fitLines = Math.max(1, Math.min(maxBodyLines, Math.floor((available - 26) / 12)));
    const full = wrapText(section.body, colW, 10, 99).length;
    const bodyLines = wrapText(section.body, colW, 10, fitLines);
    if (bodyLines.length < full) bodyLines[bodyLines.length - 1] = bodyLines[bodyLines.length - 1].replace(/…$/, "") + "…";
    const heading = wrapText(section.heading, colW, 12, 1)[0] ?? section.heading;
    const x = round2(frames.sections.x + col * (colW + gap));
    out.push(
      `<text x="${x}" y="${round2(y + 11)}" font-family="Helvetica,Arial,sans-serif" font-size="12" font-weight="700" fill="${INK}">${esc(heading)}</text>`,
    );
    let by = y + 16 + 10;
    for (const line of bodyLines) {
      out.push(
        `<text x="${x}" y="${round2(by)}" font-family="Helvetica,Arial,sans-serif" font-size="10" fill="${MUTED}">${esc(line)}</text>`,
      );
      by += 12;
    }
    y += 16 + bodyLines.length * 12 + 10;
  }

  // The source strip is computed from what survived grounding, never written by
  // the model: a picture cannot claim a source its numbers do not have.
  const hosts = [
    ...new Set(
      [...spec.stats.map((s) => s.source), ...(spec.charts ?? []).map((c) => c.source)]
        .filter((s): s is string => Boolean(s))
        .map((s) => pageKey(s).split("/")[0]),
    ),
  ];
  const strip = hosts.length ? `Sources: ${hosts.join(" · ")}` : "No sourced figures on this page";
  out.push(`<rect x="${frames.source.x}" y="${frames.source.y}" width="${frames.source.w}" height="1" fill="${LINE}" />`);
  out.push(
    `<text x="${frames.source.x}" y="${round2(frames.source.y + 18)}" font-family="Helvetica,Arial,sans-serif" font-size="9" fill="${MUTED}">${esc(strip)}</text>`,
  );

  out.push("</svg>");
  return out.join("\n");
}

/** Canonical text for the md/docx/csv exports and for the chat card teaser. */
export function infographicToText(spec: InfographicSpec): string {
  const lines: string[] = [];
  lines.push(`# ${spec.title}`);
  if (spec.subtitle) lines.push(spec.subtitle, "");
  for (const stat of spec.stats) {
    const value = stat.unit ? `${stat.value} ${stat.unit}` : stat.value;
    const suffix = stat.source ? ` (source: ${stat.source})` : stat.example ? " (example, not sourced)" : "";
    lines.push(`- ${stat.label}: ${value}${suffix}`);
  }
  if (spec.charts?.length) {
    lines.push("");
    for (const chart of spec.charts) {
      lines.push(`## ${chart.title}${chart.source ? ` (source: ${chart.source})` : ""}`);
      for (const row of chart.rows) {
        const suffix = row.example ? " (example, not sourced)" : "";
        lines.push(`- ${row.label}: ${formatValue(row.value)}${suffix}`);
      }
    }
  }
  lines.push("");
  for (const section of spec.sections) {
    lines.push(`## ${section.heading}`, section.body, "");
  }
  return lines.join("\n").trimEnd() + "\n";
}

/** The download name for a stored infographic, extension included. */
export function infographicFilename(spec: InfographicSpec, ext: "svg" | "pdf" | "png"): string {
  const base = spec.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "infographic"}.${ext}`;
}

/**
 * JSON schema for the render_infographic tool.
 *
 * The model writes a spec, never SVG: the same contract as render_document.
 * The server validates it deterministically, grounds each figure, draws it and
 * stores the spec as the version's content.
 */
export const RENDER_INFOGRAPHIC_TOOL = {
  type: "function",
  function: {
    name: "render_infographic",
    description:
      "Render the finished infographic the owner asked for as a real one-page artifact. " +
      "Call this ONLY when the deliverable is ready and the owner has asked for it. You provide " +
      "the typed spec, never SVG or pixels. Every number must come from something this turn " +
      "read: a page you opened, the owner's own words, a file they handed over, or a tool " +
      "result. A figure that is not there is drawn with an example chip and gets no source " +
      "line, so do not invent one. Content: { title: string, subtitle?: string, " +
      "layout: \"poster\"|\"slide\"|\"square\", stats: [{ label, value, unit?, source? }] (3-5), " +
      "charts?: [{ kind: \"bar\"|\"column\"|\"line\"|\"pie\", title, rows: [{ label, value }], source? }] (0-2, " +
      "1-8 rows each). Kind: bar is the default; column for one ordered/time series; line only " +
      "when the rows are ordered over time (3+ time labels); pie only when the rows are parts " +
      "of one whole (2+ rows, every value positive). sections: [{ heading, body }] (3-6).",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "The headline, at most 120 characters." },
        subtitle: { type: "string", description: "Optional deck, at most 160 characters." },
        layout: {
          type: "string",
          enum: ["poster", "slide", "square"],
          description: "poster = A4 portrait, slide = 16:9, square = social 1:1.",
        },
        stats: {
          type: "array",
          description: "3 to 5 headline figures.",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              value: { type: "string", description: "The figure as it should be drawn, e.g. \"$95,000\"." },
              unit: { type: "string" },
              source: { type: "string", description: "Host or URL the figure came from; dropped unless this turn opened it." },
            },
            required: ["label", "value"],
          },
        },
        charts: {
          type: "array",
          description: "0 to 2 charts, drawn from the numbers in rows.",
          items: {
            type: "object",
            properties: {
              kind: {
                type: "string",
                enum: ["bar", "column", "line", "pie"],
                description:
                  "bar = default comparison; column = one ordered/time series; line = trend over ordered time labels (3+); pie = part-to-whole (2+ rows, all positive).",
              },
              title: { type: "string" },
              rows: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string" },
                    value: { type: "number" },
                  },
                  required: ["label", "value"],
                },
              },
              source: { type: "string" },
            },
            required: ["kind", "title", "rows"],
          },
        },
        sections: {
          type: "array",
          description: "3 to 6 short sections: what the page says under the numbers.",
          items: {
            type: "object",
            properties: {
              heading: { type: "string" },
              body: { type: "string" },
            },
            required: ["heading", "body"],
          },
        },
      },
      required: ["title", "layout", "stats", "sections"],
    },
  },
} as const;

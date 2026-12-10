/**
 * CR-44 (#598) — the research brief journey.
 *
 * The tools already existed and did the work: `web_search` (leads only, framed as
 * DATA), `read_web_page` (HTTP first, managed render second) and `render_document`.
 * What did not exist was a journey that forces the order — search, then READ what
 * you cite, then write — and a deterministic check that a brief is not a
 * footnote-free essay.
 *
 * The read-set enforcement is not here: `stripUnreadCitations` in replyGuards.ts
 * already removes a trailing source line naming a page the turn never read, and it
 * is the one implementation of that rule. This module adds the two things that are
 * about the *brief* rather than about citations in general:
 *
 *   1. the discovery that changes the work (topic, audience, length, form), and
 *   2. a shape check: a brief with no link at all is an essay, and a brief citing
 *      a placeholder domain is inventing a source.
 */

export interface ResearchQuestion {
  id: string;
  prompt: string;
}

/** Asked after the four universal statements. Ids persist the answers. */
export const RESEARCH_DISCOVERY: ResearchQuestion[] = [
  { id: "topic", prompt: "What should the brief be about, in one sentence?" },
  { id: "audience", prompt: "Who is reading it, and what will they do with it?" },
  { id: "depth", prompt: "One screen, or a proper read — and anything that must be in it?" },
  { id: "form", prompt: "Do you want a document to keep, or a handful of board cards?" },
];

/**
 * Domains that appear in a draft when a model invents a source to look complete.
 * A real page is never at these hosts.
 */
const PLACEHOLDER_HOSTS = [
  "example.com",
  "example.org",
  "example.net",
  "your-source.com",
  "source.com",
  "url.com",
  "website.com",
  "link.com",
];

const URL_RE = /\bhttps?:\/\/[^\s)\]"'<>]+/gi;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

export interface ResearchShape {
  verdict: "verified" | "stated" | "warning";
  detail: string;
}

/**
 * Is this draft shaped like a brief someone can check?
 *
 * `stated` (not `warning`) when there is no link at all AND the draft is short:
 * a two-line answer that says it could not search is honest, and the reply-level
 * guard already refuses invented sources. The warning is for the shape that
 * actually misleads — a long piece of prose presented as research with nothing to
 * click, or a link to a host no page exists at.
 */
export function researchShapeCheck(draft: string): ResearchShape {
  const body = String(draft || "");
  const urls = body.match(URL_RE) ?? [];
  const placeholders = urls.filter((u) => PLACEHOLDER_HOSTS.includes(hostOf(u)));
  if (placeholders.length) {
    return {
      verdict: "warning",
      detail: `This cites ${placeholders.length} placeholder address${placeholders.length === 1 ? "" : "es"} (${placeholders
        .map(hostOf)
        .join(", ")}) — that is an invented source. Replace it with a page you actually read, or say the source is missing.`,
    };
  }
  const words = body.split(/\s+/).filter(Boolean).length;
  if (!urls.length) {
    return words > 120
      ? {
          verdict: "warning",
          detail: `${words} words and not one source to check. If a search was available, read and cite it; if not, say the brief has no sources rather than presenting it as research.`,
        }
      : { verdict: "stated", detail: "No sources cited — fine for a short answer, not for a brief." };
  }
  return {
    verdict: "verified",
    detail: `${urls.length} source${urls.length === 1 ? "" : "s"} cited.`,
  };
}

/** The rule, in the owner's words, for the artifact hint and the recipe contract. */
export const RESEARCH_RULE =
  "Every link in the brief is a page this turn actually read. A source list is earned by reading, never by guessing a URL. If search is unavailable, say so in the first line and cite nothing.";

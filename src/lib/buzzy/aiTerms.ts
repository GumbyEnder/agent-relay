/**
 * What we believe an AI company does with what is sent to it, from its own published terms.
 *
 * Owner, 2026-12-23 (issue #874): "They're going to plug in an API key from Google, which trains on
 * your data… we should put that allegedly, we believe that way. The warnings are not getting us in
 * legal trouble. But we're giving clarity to the user."
 *
 * So this table is short on purpose:
 *   - a company is in it only when somebody read its terms, and the row says which ones and when;
 *   - every sentence that says what a company does carries "as we read"
 *     (scripts/test-sweep-privacy-notes.ts fails on one that doesn't);
 *   - a company that is not in it gets the plain note (plainNote), which only says where the words go
 *     and that its own terms apply, never a guess at what they say.
 * Terms change. Read them again before changing a date or a word here.
 */

export interface AiTerms {
  /** The hosts it answers on. Only the host of an address is ever looked at, never the key. */
  host: RegExp;
  name: string;
  /** What we believe it does with what is sent. */
  believe: string;
  /** What makes it private, one line for each thing to know. */
  makePrivate: string;
  source: {
    name: string;
    /** The date the terms carry, "" when the page carries none. */
    dated: string;
    url: string;
    /** The link under the note, so anyone can read it for themselves. */
    link: string;
    /** When and how somebody here read it. For us, never shown. */
    read: string;
  };
}

export const AI_TERMS: readonly AiTerms[] = [
  {
    // The Gemini API's own address, and no other of Google's: its paid cloud has terms of its own, which nobody here read.
    host: /^generativelanguage\.googleapis\.com$/i,
    name: "Google",
    believe:
      "If you're expecting privacy, this may not be private. As we read its terms, Google uses what you write to improve " +
      "its products, unless billing is turned on for this key's project. (Gemini API terms, effective March 23, 2026.) " +
      "As we read them, there are stricter rules in most of Europe.",
    makePrivate: [
      "Turn on billing for the Google project this key belongs to. As we read its terms, Google then doesn't use what you write to improve its products.",
      "As we read them, a Google AI subscription alone doesn't seem to count, and the terms describe no way to opt out.",
      "In Europe's economic area, the UK and Switzerland, as we read them, the stricter paid rules cover free use too.",
    ].join("\n"),
    source: {
      name: "Gemini API Additional Terms of Service",
      dated: "March 23, 2026",
      url: "https://ai.google.dev/gemini-api/terms",
      link: "Read Google's terms",
      read: "2026-12-23, for issue #874; 2026-12-24 again, the page itself",
    },
  },
  {
    // OpenRouter answers with many companies' models, so there is no one answer: a general note.
    host: /(^|\.)openrouter\.ai$/i,
    name: "OpenRouter",
    believe:
      "As we read its guide, OpenRouter passes what you write on to other AI companies. Some of them, as we read it, may " +
      "use it to train their AI, if the training setting in your OpenRouter account allows that.",
    makePrivate: [
      "In your OpenRouter account, open the privacy settings and turn training off. As we read its guide, it then leaves out the companies that train on what you write.",
      "As we read it, paid models and free models each have their own setting. Turn off both.",
    ].join("\n"),
    source: {
      name: "OpenRouter's guide to provider logging",
      dated: "",
      url: "https://openrouter.ai/docs/guides/privacy/provider-logging",
      link: "Read OpenRouter's guide",
      read: "2026-12-24, the page itself, in a copy of 2026-11-04",
    },
  },
];

/** What we believe about whoever answers on this host, or null: nobody here read its terms. */
export function termsFor(host: string): AiTerms | null {
  const h = String(host ?? "").trim().toLowerCase();
  return AI_TERMS.find((t) => t.host.test(h)) ?? null;
}

/** The same for a company whose terms nobody here read: where the words go, and where to look. */
export const plainNote = (name: string): Pick<AiTerms, "believe" | "makePrivate"> => ({
  believe: `What you write goes to ${name} to be answered. What happens with it there is under ${name}'s own terms.`,
  makePrivate: `We haven't read those terms, so we can't tell you what they say. Look in them for what is done with what you send, and for how long.`,
});

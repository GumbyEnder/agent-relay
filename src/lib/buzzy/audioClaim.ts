export function claimsAudio(text: string): boolean {
  const AUDIO_NOUN = /\b(track|song|audio|mp3|music|beat|instrumental|pad|loop|melody|score|jingle|soundscape|soundtrack|composition|remix|stem)\b/i;
  // Progress is a delivery claim too. "I'm generating the music now. Once it's
  // done, I'll share the file." was said three times in a row while nothing was
  // generating, and the owner sat waiting — the same lie in a friendlier tense.
  const AUDIO_DELIVERY =
    /\b(library|saved|ready|done|generated|created|made|rendered|attached|downloading|player|generating|composing|rendering|producing|working on|in progress|almost|shortly|on its way|coming up)\b/i;
  const AUDIO_DENIAL = /\b(can'?t|cannot|unable|not configured|no music tool|did not|didn'?t|won'?t|no audio)\b/i;
  const HISTORICAL_DATE = /\b(?:in|during|back in)\s+(?:1[0-9]{3}|20[0-9]{2})\b/i;
  return text
      .split(/(?<=[.!?])\s+/)
      .some((sentence) => (AUDIO_NOUN.test(sentence) && AUDIO_DELIVERY.test(sentence) || /\bit(?:'s| is) in your library\b/i.test(sentence)) && !AUDIO_DENIAL.test(sentence) && !HISTORICAL_DATE.test(sentence));
}

/** Only work confirmed by the book job can survive the standalone-media guards. */
export type BookMediaProgress = {
  pictures: boolean;
  pendingScenes: number[];
};

export function separateBookProgress(reply: string, progress?: BookMediaProgress): {
  check: string; restore: (checked: string) => string;
} {
  if (!progress?.pendingScenes.length) return { check: reply, restore: (checked) => checked };
  const allowed = new Set(progress.pendingScenes);
  const parts: Array<[string, string]> = [];
  const check = reply.replace(/(^|(?<=[.!?])\s+|\n+)((?:the )?(pictures?|images?|audio|narration|voice recordings?) for scenes? (\d+)(?: (?:to|through) (\d+))? (?:is|are) (?:being made|being generated|queued) now(?:[.!?](?=\s|$)|(?=$|\n)))/gi,
    (sentence, space: string, body: string, medium: string, first: string, last: string | undefined) => {
      if (/^(pictures?|images?)$/i.test(medium) && !progress.pictures) return sentence;
      const start = Number(first), end = Number(last ?? first);
      if (end < start || end - start >= allowed.size) return sentence;
      for (let n = start; n <= end; n++) if (!allowed.has(n)) return sentence;
      let token = `\uE000bookprogress${parts.length}\uE001`;
      while (reply.includes(token)) token += "\uE001";
      const endMark = /[.!?]$/.exec(body)?.[0] ?? "";
      token += endMark;
      parts.push([token, body]);
      return space + token;
    });
  return { check, restore: (checked) => {
    const lost: string[] = [];
    for (const [token, body] of parts) {
      if (checked.includes(token)) checked = checked.replace(token, () => body);
      else lost.push(body);
    }
    return [...lost, checked].filter(Boolean).join(" ");
  } };
}

/** Only work confirmed by the book job can survive the standalone-media guards. */
export type BookMediaProgress = {
  pictures: boolean;
  pendingScenes: number[];
};

export function separateBookProgress(reply: string, progress?: BookMediaProgress): {
  check: string; restore: (checked: string) => string;
} {
  if (!progress || (!progress.pictures && !progress.pendingScenes.length)) return { check: reply, restore: (checked) => checked };
  const allowed = new Set(progress.pendingScenes);
  const parts: Array<[string, string]> = [];
  const protect = (body: string) => {
    let token = `\uE000bookprogress${parts.length}\uE001`;
    while (reply.includes(token)) token += "\uE001";
    token += /[.!?]$/.exec(body)?.[0] ?? "";
    parts.push([token, body]);
    return token;
  };
  let check = reply.replace(/(^|(?<=[.!?])\s+|\n+)((?:the )?(pictures?|images?|audio|narration|voice recordings?) for scenes? (\d+)(?: (?:to|through) (\d+))? (?:is|are) (?:being made|being generated|queued) now(?:[.!?](?=\s|$)|(?=$|\n)))/gi,
    (sentence, space: string, body: string, medium: string, first: string, last: string | undefined) => {
      if (/^(pictures?|images?)$/i.test(medium) && !progress.pictures) return sentence;
      const start = Number(first), end = Number(last ?? first);
      if (end < start || end - start >= allowed.size) return sentence;
      for (let n = start; n <= end; n++) if (!allowed.has(n)) return sentence;
      return space + protect(body);
    });
  // In a verified visual book, avoid sending a sentence about a book's art
  // through the standalone audio/Library guards, too ("scene is made —
  // voice, picture and music"). Claims about other deliverables still go there.
  if (progress.pictures) check = check.replace(/[^.!?\n]+[.!?]?/g, (sentence) => {
    if (!/\b(?:pictures?|images?|illustrations?|drawings?)\b/i.test(sentence) ||
        !/\b(?:scenes?|character sheets?|storyboard|idea board|the board|your board)\b/i.test(sentence) ||
        /\b(?:attached|library|here is|here are|here['’]s)\b/i.test(sentence) ||
        /\b(?:pictures?|images?) for scenes? \d+\b/i.test(sentence)) return sentence;
    const space = /^\s*/.exec(sentence)![0];
    return space + protect(sentence.slice(space.length));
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


/** A book may be paused or finished and still have real pictures on its board. */
export function bookMediaProgress(row: {
  status: string;
  stage: string;
  data: {
    brief: { format: string };
    cast: Array<{ sheet?: unknown }>;
    scenes: Array<{ n: number; state: string; shots: Array<{ picture?: unknown }> }>;
  };
}): BookMediaProgress {
  const made = row.data.cast.some((member) => !!member.sheet) ||
    row.data.scenes.some((scene) => scene.shots.some((shot) => !!shot.picture));
  const pendingScenes = row.status === "running"
    ? row.data.scenes.filter((scene) => scene.state !== "done").map((scene) => scene.n)
    : [];
  const making = row.status === "running" && row.data.brief.format !== "audiobook" &&
    (pendingScenes.length > 0 || row.stage === "plan");
  return { pictures: made || making, pendingScenes };
}

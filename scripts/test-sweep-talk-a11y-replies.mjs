import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const s = readFileSync("public/buzzy/talk.html", "utf8");
assert.match(s, /id="chatAnnouncement"[^>]*aria-live="polite"/);
assert.match(s, /id="chatError"[^>]*role="alert"/);
assert.match(s, /announceChatReply\(data\.reply\)/);
assert.match(s, /announceChatReply\(reply\)/);
console.log("pass: replies");

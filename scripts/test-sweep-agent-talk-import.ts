/** BZ007: importing agent/brain helpers must not start a database. */
import assert from "node:assert/strict";

// Keep the startup check hermetic even in a configured shell.
delete process.env.DATABASE_URL;
const { botFolders } = await import("../src/lib/buzzy/brain");
await import("../src/lib/buzzy/agentTalk");
const folders = botFolders([{ id: "one", name: "A" }, { id: "two", name: "A" }]);
assert.equal(new Set(folders.values()).size, folders.size);
const runtime = globalThis as typeof globalThis & { __pgliteInstance__?: unknown };
assert.equal(runtime.__pgliteInstance__, undefined, "pure agent helpers must not bootstrap PGlite");
console.log("PASS agent and memory-tree helpers load without starting a database");

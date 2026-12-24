// npx tsx scripts/test-sweep-app-recipe-shelf.ts
// The app's recipe shelf answers at /api/recipes/local, ahead of the website's registry, only in the
// app and only to its own window; bin/beezilla.mjs calls the same paths. The full run through a
// built app is scripts/test-recipe-local-api.ts.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { H3 } from "h3";
import { RECIPES } from "../src/lib/buzzy/recipes";
import { compileRecipeChecks } from "../src/lib/recipe-checks";
import { generateAuthorKey, sealBundle } from "../src/lib/recipe-seal/bundle";

const dir = mkdtempSync(join(tmpdir(), "bz-shelf-"));
const ours = generateAuthorKey(), theirs = generateAuthorKey();
Object.assign(process.env, { BZ_RUNTIME: "local", BZ_DATA_DIR: dir, BZ_LOCAL_TOKEN: "window", DATABASE_URL: "", BZ_RECIPE_PUBLISHER_KEYS: `${ours.keyId}:${ours.publicKeyRaw}` });
delete process.env.BZ_CATALOG_URL;
const recipe = RECIPES[0]!;
const compiled = compileRecipeChecks(recipe.id, { salt: new Uint8Array(8) });
const seal = (key: ReturnType<typeof generateAuthorKey>) => Buffer.from(sealBundle({
  recipeId: recipe.id, version: "1.0.0",
  semantic: { discovery: recipe.discovery, checklist: recipe.checklist, firstQuestion: recipe.firstQuestion, outputContract: recipe.outputContract, boundary: recipe.boundary },
  checksWasm: compiled.wasm, checks: compiled.manifest,
  capability: { inputs: [{ name: "quotes", type: "file[]", required: true }], outputs: ["document"], tools: recipe.tools, forbidden_tools: ["send"], boundary_summary: "read-only; nothing is sent" },
  author: { id: "acct_test", name: "Test", keyId: key.keyId, privateKey: key.privateKey },
  kek: new Uint8Array(32).fill(7), createdAt: "2026-10-20T12:00:00.000Z", dek: new Uint8Array(32).fill(3), nonce: new Uint8Array(12).fill(5), dekNonce: new Uint8Array(12).fill(9),
}).bytes).toString("base64");

const shelf = (await import("../src/lib/recipe-seal/local-shelf.nitro")).default;
const app = new H3().all("/**", shelf);
const call = async (path: string, body?: unknown, token = "window", host = "127.0.0.1:7331") => {
  const r = await app.fetch(new Request(`http://127.0.0.1:7331${path}`, {
    method: body === undefined ? "GET" : "POST", headers: { host, authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};

const good = seal(ours);
assert.deepEqual((await call("/api/recipes/local")).body, { ok: true, pins: 1, valid: [], rejected: [] });
assert.equal((await call("/api/recipes/local", undefined, "someone-else")).status, 401, "only the app's own window");
assert.equal((await call("/api/recipes/local", undefined, "window", "evil.example")).status, 401, "and only by this computer's name");
assert.equal((await call("/api/recipes/local/verify", { bundle: good })).body.trusted, true);
assert.equal((await call("/api/recipes/local", { bundle: good })).status, 201);
const stranger = await call("/api/recipes/local", { bundle: seal(theirs) });
assert.deepEqual([stranger.status, stranger.body.reason], [422, "UNPINNED_PUBLISHER"]);
assert.deepEqual((await call("/api/recipes/local")).body.valid.map((r: { id: string }) => r.id), [recipe.id]);
assert.equal((await call("/api/recipes/local", {})).status, 400);
assert.equal((await call("/api/recipes/local/catalog")).body.ok, false, "no catalog set: said, nothing fetched");
assert.equal((await call("/api/recipes/local/nothing")).status, 404);
process.env.BZ_RUNTIME = "";
assert.equal((await call("/api/recipes/local")).status, 404, "the website has no shelf");

// The build serves it, before the registry's catch-all.
const vite = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
const at = (route: string) => vite.indexOf(`route: "${route}"`);
assert.ok(at("/api/recipes/local") > 0 && at("/api/recipes/local/**") > 0 && at("/api/recipes/local/**") < at("/api/recipes/**"));
const pg = await (globalThis as { __pgliteInstance__?: Promise<{ close(): Promise<void> }> }).__pgliteInstance__;
await pg?.close();
rmSync(dir, { recursive: true, force: true });
console.log("PASS: the app's recipe shelf");
process.exit(0);

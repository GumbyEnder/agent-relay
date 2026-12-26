// npx tsx scripts/test-sweep-other-sites.ts
// No page on another site can make BeeZilla do anything for the person signed in here. The newer doors all ask
// that in one place (door.ts personDoor). These four are older handlers of their own, and share a board, list one
// or delete a conversation: they ask the same thing, before they look at who it is. Looking is never refused.
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
let failed = 0;
const ok = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try { await fn(); console.log(`ok ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${(e as Error).message}`); }
};
const ask = async (file: string, method: string, path: string, headers: Record<string, string>) => {
  const app = new H3();
  app.all("/**", (await import(`../src/lib/buzzy/${file}.nitro.ts`)).default);
  const res = await app.fetch(new Request(`http://127.0.0.1:8090${path}`, { method, headers: { host: "127.0.0.1:8090", ...headers }, ...(method === "GET" ? {} : { body: "{}" }) }));
  return `${res.status} ${(JSON.parse((await res.text()) || "{}") as { code?: string }).code}`;
};
const WRITES = [
  ["conversations", "DELETE", "/api/buzzy/conversations/sess_1"],
  ["pageShare", "POST", "/api/buzzy/page-shares"],
  ["openBoards", "POST", "/api/buzzy/open-boards/build"],
  ["storeListings", "POST", "/api/buzzy/store-listings"],
] as const;
for (const [file, method, path] of WRITES) {
  await ok(`${method} ${path} from another site is refused, whatever it calls its body`, async () => {
    for (const type of ["text/plain", "application/json"]) {
      for (const origin of ["https://elsewhere.example", "null", "http://127.0.0.1:9999", "http://127.0.0.1.elsewhere.example:8090"]) {
        assert.equal(await ask(file, method, path, { origin, "content-type": type }), "403 bad_origin", `${origin} ${type}`);
      }
    }
  });
  await ok(`${method} ${path} from our own pages is only asked to sign in`, async () => {
    for (const headers of [
      {},                                                                    // no page at all: the app's own calls
      { origin: "http://127.0.0.1:8090" },
      { host: "localhost:3000", origin: "http://localhost:3000" },           // the app's window
      { host: "10.0.0.4:8080", "x-forwarded-host": "beezilla.example, inner.example", origin: "https://BeeZilla.example" }, // behind the proxy
    ] as Record<string, string>[]) assert.equal(await ask(file, method, path, headers), "401 signed_out", JSON.stringify(headers));
  });
  await ok(`looking at ${path} from another site only asks to sign in`, async () => {
    assert.equal(await ask(file, "GET", path, { origin: "https://elsewhere.example" }), "401 signed_out");
  });
}
process.exit(failed ? 1 : 0);

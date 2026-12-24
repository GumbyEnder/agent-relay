/**
 * A turn's cost is a fact about the gateway's published prices, not a guess.
 *
 * `src/lib/buzzy/pricing.ts` was written to read those prices and then imported
 * nowhere, so every assistant row carried `cost_usd = NULL` and `sum()` read
 * that as £0.00. This pins the two things that made the screen lie:
 *
 *   1. a priced model costs exactly prompt × price_in + completion × price_out;
 *   2. an UNPRICED model returns null — never 0 — so "we do not know" cannot be
 *      displayed, or budgeted, as "free".
 *
 * Runs against a local stand-in gateway: no key, no network, no spend.
 *
 *   npx tsx scripts/test-message-cost.ts
 */
import { createServer } from "node:http";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const PRICED = "google/gemini-3.1-flash-lite";
const UNPRICED = "moonshotai/kimi-k3";
// USD per single token, as the gateway publishes them.
const PROMPT_PRICE = 0.0000004; // $0.40 / 1M
const COMPLETION_PRICE = 0.0000016; // $1.60 / 1M

let modelHits = 0;

function startGateway(): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      if (req.method === "GET" && /\/models$/.test(req.url || "")) {
        modelHits += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              { id: PRICED, pricing: { prompt: String(PROMPT_PRICE), completion: String(COMPLETION_PRICE) }, frontier: true, context_length: 131072 },
              // A model the gateway serves but does not price: kimi here.
              { id: UNPRICED, pricing: {}, frontier: false, context_length: 131072 },
            ],
          }),
        );
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
    });
    srv.listen(0, "127.0.0.1", () => resolve({ port: (srv.address() as { port: number }).port, close: () => srv.close() }));
  });
}

async function main() {
  const gw = await startGateway();
  process.env.BZ_CHAT_BASE_URL = `http://127.0.0.1:${gw.port}`;
  process.env.BZ_CHAT_KEY = "stand-in";
  // Imported after the env is set: the module reads the base URL at load.
  const { costOf, frontierModels, priceTable } = await import("@/lib/buzzy/pricing");

  const priced = await costOf(PRICED, 1000, 500);
  const expected = 1000 * PROMPT_PRICE + 500 * COMPLETION_PRICE;
  check("a priced model costs tokens × published price", Math.abs((priced ?? -1) - expected) < 1e-12, String(priced));
  check("the cost is a positive number", (priced ?? 0) > 0, String(priced));

  const unpriced = await costOf(UNPRICED, 1000, 500);
  check("an unpriced model is null, never 0", unpriced === null, String(unpriced));

  const unknown = await costOf("nobody/never-heard-of-it", 1000, 500);
  check("an unknown model is null", unknown === null, String(unknown));

  check("a usage that says zero tokens costs 0", (await costOf(PRICED, 0, 0)) === 0, String(await costOf(PRICED, 0, 0)));
  check("NO usage is null, not 0 (unknown is not free)", (await costOf(PRICED, null, null)) === null);

  const before = modelHits;
  await costOf(PRICED, 10, 10);
  check("prices are cached, not refetched per turn", modelHits === before, `${before} → ${modelHits}`);

  const frontier = await frontierModels();
  check("the frontier list comes from the gateway, not a constant", frontier.includes(PRICED) && !frontier.includes(UNPRICED), JSON.stringify(frontier));

  const table = await priceTable();
  const row = table.find((t) => t.model === PRICED);
  check(
    "the table reports per-million prices for the owner screen",
    !!row && Math.abs(row.promptPerMTok - 0.4) < 1e-6 && Math.abs(row.completionPerMTok - 1.6) < 1e-6,
    JSON.stringify(row),
  );

  gw.close();
  console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
  if (failures > 0) process.exit(1);
}

main().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});

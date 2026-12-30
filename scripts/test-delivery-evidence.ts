/**
 * #223 — a delivery's links are checked, and the board is told when they are not there.
 *
 * The review: 136/817 deliveries carried usage data and **none** had its artifacts
 * verified. A board could show Done with three dead URLs under it and nothing
 * anywhere said so; the trust story rested entirely on harness honesty.
 *
 * This drives the real deliver verb with a stubbed network:
 *   · a 404 link is recorded as a mission comment naming the URL;
 *   · the delivery still succeeds — evidence is a record, not a gate;
 *   · all-good deliveries write no comment (no noise on a healthy board);
 *   · a file path is skipped rather than judged;
 *   · 403/405 counts as "there but refusing", which is a different fact from 404;
 *   · a timeout says "no answer in 2 s", not "missing";
 *   · a link that points at loopback, a private range, link-local (169.254.169.254)
 *     or a name that resolves there is refused **before any request**, including
 *     when it is reached through a redirect — and it is recorded as "not checked",
 *     never as "missing".
 *
 * Run: `npx tsx scripts/test-delivery-evidence.ts` (wired into `test:ci`).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleAgentApiRequest } from "../src/lib/agent-api.server";
import { ensureBoardReady, boardOps } from "../src/lib/board-server";
import { getSql } from "../src/lib/db";
import {
  checkArtifacts,
  evidenceNote,
  probeArtifact,
  withEstimatedSource,
  type ProbeOptions,
} from "../src/lib/deliveryEvidence";
import { addSplit, EMPTY_SPLIT, splitUsage } from "../src/lib/usageSplit";

let passed = 0;
function check(ok: boolean, what: string) {
  if (!ok) throw new assert.AssertionError({ message: "FAIL " + what });
  passed += 1;
  console.log("  ok   " + what);
}

const KEY = "k_test_evidence";
process.env.AGENT_RELAY_API_KEY = KEY;
process.env.AGENT_INGEST_PER_KEY_DAY = "0"; // quotas are #221's test, not this one
process.env.AGENT_REQUESTS_PER_MIN = "0";

const ORIGIN = "http://127.0.0.1:8090";
const realFetch = globalThis.fetch;

/** A network where anything with "bad" in it is missing. */
function stubFetch(map: Record<string, number | "timeout">) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    const hit = Object.entries(map).find(([frag]) => url.includes(frag));
    if (!hit) return new Response(null, { status: 200 });
    if (hit[1] === "timeout") {
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    }
    return new Response(null, { status: hit[1] });
  }) as typeof fetch;
}

async function call(path: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {
    host: "127.0.0.1:8090",
    authorization: `Bearer ${KEY}`,
    "content-type": "application/json",
  };
  const res = await handleAgentApiRequest(
    new Request(ORIGIN + path, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    }),
  );
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch { /* not json */ }
  return { status: res.status, json };
}

await ensureBoardReady();
const sql = await getSql();

// ── the mapping, one case at a time ──────────────────────────────────────
stubFetch({ bad: 404, private: 403, nohead: 405, silent: "timeout" });
check((await probeArtifact("https://ok.example/a.pdf")).reachable === true, "a 200 is reachable");
const missing = await probeArtifact("https://bad.example/b.pdf");
check(missing.reachable === false && missing.status === 404, "a 404 is not reachable, and the code is kept");
const locked = await probeArtifact("https://private.example/c.pdf");
check(locked.reachable === true && locked.status === 403, "a 403 is 'there but refusing' — not 'missing'");
const noHead = await probeArtifact("https://nohead.example/d.pdf");
check(noHead.reachable === true && noHead.status === 405, "a 405 is the same distinction");
const silent = await probeArtifact("https://silent.example/e.pdf");
check(silent.reachable === false && silent.status === null, "a timeout is unreachable with no status");
check(/no answer in 2 s/.test(silent.note), "and says it did not answer rather than that it is absent");
const local = await probeArtifact("artifacts/report.pdf");
check(local.reachable === null, "a file path is not judged");
check((await probeArtifact("https://ok.example/a.pdf")).status === 200, "the probe keeps the status it saw");

// ── a private address is refused before any request ─────────────────────
// The artifact URL comes from an agent. Any of these used to be fetched and its
// status written into a mission comment.
const stubResolve = async (host: string) =>
  /internal|private|corp\.example/.test(host) ? ["127.0.0.1"] : ["93.184.216.34"];
const probe = (u: string, extra: ProbeOptions = {}) =>
  probeArtifact(u, { resolve: stubResolve, ...extra });

const touched: string[] = [];
const watching = (async (input: RequestInfo | URL) => {
  touched.push(String(input));
  return new Response(null, { status: 200 });
}) as typeof fetch;

const blockedTargets = [
  "http://169.254.169.254/latest/meta-data/",
  "http://127.0.0.1:8090/admin",
  "http://localhost:3000/report.pdf",
  "http://10.1.2.3/report.pdf",
  "https://172.16.5.4/report.pdf",
  "http://192.168.1.10/report.pdf",
  "http://100.64.0.1/report.pdf",
  "http://[::1]/report.pdf",
  "http://[fe80::1]/report.pdf",
  "http://[fc00::1]/report.pdf",
  "http://2130706433/report.pdf", // decimal 127.0.0.1
  "http://0x7f.1/report.pdf", // hex 127.0.0.1
  "http://[::ffff:127.0.0.1]/report.pdf", // IPv4-mapped loopback
  "https://internal.example/report.pdf", // a name that resolves to loopback
  "https://metadata.google.internal/computeMetadata/v1/",
];
let allRefusedQuietly = true;
for (const target of blockedTargets) {
  const c = await probe(target, { fetchImpl: watching });
  check(c.blocked === true, `refused without a request: ${target}`);
  allRefusedQuietly = allRefusedQuietly && c.reachable === null && c.status === null;
}
check(allRefusedQuietly, "a refused link is 'not checked', never 'missing'");
check(touched.length === 0, `no socket was opened for any of the ${blockedTargets.length} blocked targets`);
check((await probe("https://ok.example/a.pdf", { fetchImpl: watching })).reachable === true, "a public address is still probed");
check(touched.length === 1, "and that one did make a request");

// A redirect is checked hop by hop, so it cannot be used to reach inward.
const hops: string[] = [];
const redirectFetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  hops.push(url);
  if (url.includes("/inward")) {
    return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
  }
  if (url.includes("/offsite")) {
    return new Response(null, { status: 301, headers: { location: "https://cdn.example/report.pdf" } });
  }
  return new Response(null, { status: 200 });
}) as typeof fetch;
const bounced = await probe("https://docs.example/inward", { fetchImpl: redirectFetch });
check(bounced.blocked === true, "a redirect onto a metadata address is refused");
check(!hops.some((u) => u.includes("169.254")), "and the metadata address is never requested");
const followed = await probe("https://docs.example/offsite", { fetchImpl: redirectFetch });
check(followed.reachable === true && followed.status === 200, "a redirect to another public host is followed");
check(hops.some((u) => u.includes("cdn.example")), "and that second hop was requested");

const refusedNote = evidenceNote(
  await checkArtifacts(["http://169.254.169.254/latest/meta-data/"], { resolve: stubResolve, fetchImpl: watching }),
);
check(refusedNote !== null, "a delivery whose only link is private still records a line");
check(/169\.254\.169\.254/.test(refusedNote!) && /not checked/i.test(refusedNote!), "naming the link and saying it was not checked");
check(!/1 link checked/.test(refusedNote!), "without claiming it was checked");

// ── the comment text ────────────────────────────────────────────────────
const allGood = await checkArtifacts(["https://ok.example/a.pdf"]);
check(evidenceNote(allGood) === null, "a healthy delivery writes no comment");
const mixed = await checkArtifacts(["https://ok.example/a.pdf", "https://bad.example/b.pdf"]);
const note = evidenceNote(mixed);
check(note !== null && /Delivery evidence: 2 links checked/.test(note!), "the comment counts what was checked");
check(note!.includes("https://bad.example/b.pdf"), "and names the link that failed");
check(/not blocking/i.test(note!) && /delivery stands/i.test(note!), "and says the delivery still stands");
check(evidenceNote(await checkArtifacts(["artifacts/local.pdf"])) === null, "a delivery of only file paths writes no comment");

// ── end to end through the deliver verb ─────────────────────────────────
const created = await boardOps.createMission({
  title: "Deliver a report",
  objective: "produce the file",
  projectId: "proj_default",
  column: "ready",
});
const mission = (created as any).data.mission as { id: string };
check(typeof mission?.id === "string", "a mission was created to deliver against");
await call(`/api/agent/missions/${mission.id}/claim`, { method: "POST", body: { agent: "forge" } });

const commented = async (missionId: string) => {
  const rows = (await sql`
    select message from ar_events
    where mission_id = ${missionId} and message like '%Delivery evidence%'
  `) as Array<{ message: string }>;
  return rows.map((r) => String(r.message));
};

const delivered = await call(`/api/agent/missions/${mission.id}/deliver`, {
  method: "POST",
  body: {
    agent: "forge",
    summary: "Report attached.",
    artifacts: ["https://ok.example/report.pdf", "https://bad.example/report.pdf"],
  },
});
check(delivered.status < 400, `the delivery is accepted despite the dead link (got ${delivered.status})`);
const afterBad = await commented(mission.id);
check(afterBad.length === 1, "exactly one evidence comment was recorded");
check(afterBad[0].includes("https://bad.example/report.pdf"), "naming the link that failed");

// A second mission, every link good: no comment, no noise.
const cleanCreated = await boardOps.createMission({
  title: "Deliver a clean report",
  objective: "produce the file",
  projectId: "proj_default",
  column: "ready",
});
const clean = (cleanCreated as any).data.mission as { id: string };
await call(`/api/agent/missions/${clean.id}/claim`, { method: "POST", body: { agent: "forge" } });
const cleanDelivered = await call(`/api/agent/missions/${clean.id}/deliver`, {
  method: "POST",
  body: { agent: "forge", summary: "Done.", artifacts: ["https://ok.example/fine.pdf"] },
});
check(cleanDelivered.status < 400, "a clean delivery is accepted");
check((await commented(clean.id)).length === 0, "and writes no evidence comment");

// A delivery whose only artifact points inward: accepted, recorded as not checked,
// and the server never made the request.
const inwardCreated = await boardOps.createMission({
  title: "Deliver an internal link",
  objective: "produce the file",
  projectId: "proj_default",
  column: "ready",
});
const inward = (inwardCreated as any).data.mission as { id: string };
await call(`/api/agent/missions/${inward.id}/claim`, { method: "POST", body: { agent: "forge" } });
const fetchedUrls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  fetchedUrls.push(String(input));
  return new Response(null, { status: 200 });
}) as typeof fetch;
const inwardDelivered = await call(`/api/agent/missions/${inward.id}/deliver`, {
  method: "POST",
  body: { agent: "forge", summary: "Report attached.", artifacts: ["http://169.254.169.254/latest/meta-data/iam/"] },
});
check(inwardDelivered.status < 400, "a delivery with an internal link is still accepted");
check(!fetchedUrls.some((u) => u.includes("169.254")), "and the server never requested the metadata address");
const inwardNotes = await commented(inward.id);
check(inwardNotes.length === 1 && /not checked/i.test(inwardNotes[0]), "the comment says it was not checked");
check(!/not there|is missing|answered/.test(inwardNotes[0]), "and never claims it is missing");

// ── estimated usage names its source ────────────────────────────────────
const estimated = withEstimatedSource({ tokensIn: 1200, tokensOut: 400, model: "x" }, 0.0123);
check(estimated?.pricingSource === "estimated-server", "an estimate is labelled estimated-server");
check(estimated?.estimatedUsd === 0.0123, "and carries the figure");
const reported = withEstimatedSource({ tokensIn: 1, estimatedUsd: 0.5, pricingSource: "provider" }, 9);
check(reported?.pricingSource === "provider" && reported?.estimatedUsd === 0.5, "a reported figure is never overwritten");
check(withEstimatedSource(null, 1) === null, "no usage stays no usage");

// ── analytics tells reported from estimated (#223, third item) ──────────
const providerRow = splitUsage({ tokensIn: 900, tokensOut: 100, estimatedUsd: 0.5, pricingSource: "provider" });
check(providerRow.reportedUsd === 0.5 && providerRow.estimatedUsd === 0, "a provider figure lands in reported, not estimated");
const serverRow = splitUsage({ tokensIn: 1200, tokensOut: 400, estimatedUsd: 0.0123, pricingSource: "estimated-server" });
check(serverRow.estimatedUsd === 0.0123 && serverRow.reportedUsd === 0, "a server estimate lands in estimated, not reported");
check(serverRow.tokensIn === 1200 && serverRow.counted, "and its tokens still count as usage");
const legacyRow = splitUsage({ tokensIn: 10, estimatedUsd: 0.2 });
check(legacyRow.reportedUsd === 0.2, "an unlabelled figure is treated as reported, never as our estimate");
const tokensOnly = splitUsage({ tokensIn: 10, tokensOut: 2 });
check(tokensOnly.counted && tokensOnly.reportedUsd === 0 && tokensOnly.estimatedUsd === 0, "tokens with no money count as usage worth $0");
check(splitUsage(null).counted === false, "no usage is not counted as a usage delivery");
const windowSplit = addSplit(addSplit(EMPTY_SPLIT, providerRow), serverRow);
check(
  Math.abs(windowSplit.reportedUsd - 0.5) < 1e-9 && Math.abs(windowSplit.estimatedUsd - 0.0123) < 1e-9,
  "the window totals keep the two dollars apart",
);
check(windowSplit.tokensIn === 2100 && windowSplit.tokensOut === 500, "and add the tokens");

const panel = readFileSync(new URL("../src/components/analytics-panel.tsx", import.meta.url), "utf8");
check(/import \{[^}]*splitUsage/.test(panel), "the analytics panel splits usage through the shared helper");
check(/const split = splitUsage\(m\?\.usage\)/.test(panel), "per delivery, not per mission total");
check(!/a\.usd \+= m\.usage\.estimatedUsd/.test(panel), "the old single-figure sum is gone");
check(/label="Reported USD"/.test(panel) && /label="Estimated USD"/.test(panel), "the totals name both figures");
check(/usageN \+= a\.usageDeliveries/.test(panel), "'deliveries w/ usage' counts deliveries that carried usage");

// ── wiring ──────────────────────────────────────────────────────────────
const source = readFileSync(new URL("../src/lib/agent-api.server.ts", import.meta.url), "utf8");
check(/await deliverWithEvidence\(id, agent, summary/.test(source), "the /v1 dispatcher records evidence");
check(/await deliverWithEvidence\(missionId!, agent!, summary/.test(source), "and so does POST /missions/:id/deliver");
check(/if \(\(result as \{ ok\?: boolean \}\)\.ok !== false && artifacts\.length\)/.test(source), "evidence runs only after a delivery that stood");
check(/console\.error\("\[delivery-evidence\] could not record:"/.test(source), "a failure to check is logged, not thrown");

globalThis.fetch = realFetch;
console.log(`\nALL ${passed} DELIVERY-EVIDENCE CHECKS PASSED`);

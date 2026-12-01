/**
 * Delivery evidence (#223).
 *
 * The review measured 136/817 deliveries carrying usage data and zero of them
 * having their artifacts checked: a delivery's links were taken on trust, so a
 * board could show Done with three dead URLs under it and nothing anywhere said
 * so. The trust story rested on harness honesty.
 *
 * This checks each artifact when it is delivered and records the result as a
 * mission comment. It is deliberately **not** blocking: a delivery whose link is
 * broken is still a delivery, and turning evidence into a gate would let a flaky
 * CDN fail someone's work. The board gets the fact; the person decides.
 *
 * A check is a HEAD with a short timeout:
 *   · 2xx/3xx          → reachable
 *   · 401/403/405      → reachable but refusing this method — recorded as such,
 *                        because "the file exists and needs auth" is different
 *                        from "the file is not there"
 *   · 404/410          → not found
 *   · timeout / throw  → unreachable (the honest answer when we cannot tell)
 *   · not an http(s) URL (a file path, a `git:` reference) → skipped, not judged
 */
import type { MissionUsage } from "./types";

export interface ArtifactCheck {
  url: string;
  /** true = answered, false = broken, null = not something we can check. */
  reachable: boolean | null;
  status: number | null;
  note: string;
}

const TIMEOUT_MS = 2000;

function isWebUrl(u: string): boolean {
  return /^https?:\/\//i.test(u.trim());
}

/**
 * One artifact. `fetchImpl` exists so a test can answer without a network, and so
 * a future caller can swap in a different prober (a signed GET, a HEAD fallback).
 */
export async function probeArtifact(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = TIMEOUT_MS,
): Promise<ArtifactCheck> {
  const clean = url.trim();
  if (!isWebUrl(clean)) {
    return { url: clean, reachable: null, status: null, note: "not a web address — not checked" };
  }
  try {
    const res = await fetchImpl(clean, {
      method: "HEAD",
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 200 && res.status < 400) {
      return { url: clean, reachable: true, status: res.status, note: "answered" };
    }
    if (res.status === 401 || res.status === 403 || res.status === 405) {
      return {
        url: clean,
        reachable: true,
        status: res.status,
        note: `answered ${res.status} — the file is there but refuses a plain check`,
      };
    }
    return { url: clean, reachable: false, status: res.status, note: `answered ${res.status}` };
  } catch (e) {
    const name = (e as Error)?.name;
    const why = name === "TimeoutError" || name === "AbortError" ? "no answer in 2 s" : "could not be reached";
    return { url: clean, reachable: false, status: null, note: why };
  }
}

export async function checkArtifacts(
  urls: readonly string[],
  fetchImpl: typeof fetch = fetch,
  timeoutMs = TIMEOUT_MS,
): Promise<ArtifactCheck[]> {
  const out: ArtifactCheck[] = [];
  for (const u of urls) out.push(await probeArtifact(u, fetchImpl, timeoutMs));
  return out;
}

/**
 * The comment a board gets. Written for the person reading the board, not for a
 * log: it says what was checked, what failed, and that the delivery still stands.
 */
export function evidenceNote(checks: readonly ArtifactCheck[]): string | null {
  const judged = checks.filter((c) => c.reachable !== null);
  if (!judged.length) return null;
  const broken = judged.filter((c) => c.reachable === false);
  const odd = judged.filter((c) => c.reachable === true && c.status !== null && c.status >= 400);
  if (!broken.length && !odd.length) return null;

  const lines: string[] = [];
  lines.push(
    `Delivery evidence: ${judged.length} link${judged.length === 1 ? "" : "s"} checked — ` +
      `${judged.length - broken.length} answered` +
      (broken.length ? `, ${broken.length} did not` : "") +
      (odd.length ? `, ${odd.length} answered with a refusal` : "") +
      ".",
  );
  for (const c of broken) lines.push(`· ${c.url} — ${c.note}`);
  for (const c of odd) lines.push(`· ${c.url} — ${c.note}`);
  lines.push("Recorded, not blocking: the delivery stands.");
  return lines.join("\n");
}

/**
 * Estimated usage (#223, second half): when a delivery reports tokens but no
 * money, say the cost is an estimate rather than leaving the field empty. The
 * field is what analytics splits on, so it has to name its source.
 */
export function withEstimatedSource(usage: MissionUsage | null, estimateUsd: number | null): MissionUsage | null {
  if (!usage) return usage;
  if (typeof usage.estimatedUsd === "number") return usage;
  if (estimateUsd === null || !Number.isFinite(estimateUsd)) return usage;
  return { ...usage, estimatedUsd: Math.round(estimateUsd * 1e6) / 1e6, pricingSource: "estimated-server" };
}

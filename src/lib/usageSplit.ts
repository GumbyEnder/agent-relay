/**
 * Reported vs estimated usage (#223, third acceptance item).
 *
 * The analytics panel summed `estimatedUsd` into one figure and called the
 * section "self-reported on deliver". That is two different claims in one
 * number: a harness that reported its own cost, and the server estimating a
 * cost from tokens because the harness said nothing. The review asked for the
 * distinction to be visible, so it lives here as a pure function that the panel
 * and the test both call — no React, no node built-ins, safe in the client
 * bundle.
 *
 * The rule is the field the deliver path already sets (`withEstimatedSource` in
 * deliveryEvidence.ts): `pricingSource === "estimated-server"` means the number
 * was computed from tokens, anything else means it came from the harness. A
 * row with no usage numbers at all is counted as neither, so "no usage" cannot
 * quietly inflate the reported total.
 */

import type { MissionUsage } from "./types";

export interface UsageSplit {
  /** Dollars the harness reported itself. */
  reportedUsd: number;
  /** Dollars the server computed from tokens. */
  estimatedUsd: number;
  tokensIn: number;
  tokensOut: number;
  /** True when the row carried any usable usage number. */
  counted: boolean;
}

export const EMPTY_SPLIT: UsageSplit = {
  reportedUsd: 0,
  estimatedUsd: 0,
  tokensIn: 0,
  tokensOut: 0,
  counted: false,
};

export function splitUsage(usage: MissionUsage | null | undefined): UsageSplit {
  if (!usage) return EMPTY_SPLIT;
  const tokensIn = typeof usage.tokensIn === "number" ? usage.tokensIn : 0;
  const tokensOut = typeof usage.tokensOut === "number" ? usage.tokensOut : 0;
  const usd = typeof usage.estimatedUsd === "number" ? usage.estimatedUsd : 0;
  const counted = tokensIn > 0 || tokensOut > 0 || usd > 0;
  if (!counted) return EMPTY_SPLIT;
  const estimated = usage.pricingSource === "estimated-server";
  return {
    reportedUsd: estimated ? 0 : usd,
    estimatedUsd: estimated ? usd : 0,
    tokensIn,
    tokensOut,
    counted: true,
  };
}

/** Add one split into another (the panel accumulates per agent and per window). */
export function addSplit(a: UsageSplit, b: UsageSplit): UsageSplit {
  return {
    reportedUsd: a.reportedUsd + b.reportedUsd,
    estimatedUsd: a.estimatedUsd + b.estimatedUsd,
    tokensIn: a.tokensIn + b.tokensIn,
    tokensOut: a.tokensOut + b.tokensOut,
    counted: a.counted || b.counted,
  };
}

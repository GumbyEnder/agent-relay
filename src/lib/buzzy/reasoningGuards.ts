/**
 * Deterministic backstops for interval-overlap and multi-turn money arithmetic in
 * plain chat turns (buzzygrok Daily E2E 2027-01-02, room 21323; CR-62 / GAP-39).
 *
 * Why code and not only a prompt rule: a chat-mode turn has no calculator tool, so
 * flash-lite does mental interval arithmetic. On 2027-01-02 live runs it:
 *   - H-55 proposed 3:00–3:45 PM for a 45-minute meeting overlapping Cara's
 *     3:30–4:00 PM busy block (2/3 runs);
 *   - H-56 got 41 hours right after a Friday-hours correction but stated gross pay
 *     of $891 or $924 instead of $913, once calling 1h of OT "$44" next to "$33"
 *     (2/3 runs);
 *   - H-22 stated "Total costs: 3,705" beside itemised costs summing to $3,225 —
 *     $3,705 folds the $480 discount back in as a cost — and another run omitted
 *     revenue after discount ($4,320);
 *   - H-46 converted 3:00 PM London to 10:00 AM New York correctly, then said the
 *     10:00–10:45 call "does not overlap" a 9:30–10:15 supplier call (1/3 runs).
 *
 * PRECISION over recall (fail closed on any ambiguity). Each rule:
 *   - reads ONLY the person's own user messages, never earlier model figures;
 *   - is scoped to a current message still talking about the same question;
 *   - bails out (returns null) on hypotheticals, unparsed extra costs/hours, freed
 *     busy blocks, unplaceable corrections, or conditional phrasing;
 *   - leaves a correct reply byte for byte, and only runs on plain chat turns
 *     (server gates on `renderedDocText === null && !turnMakesSomething`).
 */

export interface ReasoningGuardResult {
  text: string;
  fired: string[];
}

// ── shared money / clock helpers ────────────────────────────────────────────

const NUM_SRC = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;

function moneyCents(cents: number): string {
  const neg = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const whole = Math.floor(abs / 100);
  const rem = abs % 100;
  const grouped = whole.toLocaleString("en-US");
  return `${neg}$${grouped}${rem ? "." + String(rem).padStart(2, "0") : ""}`;
}

export function formatClock(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const mm = m % 60;
  const mer = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${mer}`;
}

function formatClockRange(start: number, end: number): string {
  return `${formatClock(start)}–${formatClock(end)}`;
}

function parseSingleClock(rawH: string, meridiem: "AM" | "PM"): number {
  const [hs, ms] = rawH.split(":");
  const h = Number(hs);
  const m = ms ? Number(ms) : 0;
  return (meridiem === "PM" ? (h % 12) + 12 : h % 12) * 60 + m;
}

function pairMinutes(rawStart: string, rawEnd: string, endMer: "AM" | "PM"): [number, number] {
  const sMerMatch = rawStart.match(/\s*(am|pm)$/i);
  const startClean = rawStart.replace(/\s*(am|pm)$/i, "").trim();
  const startMer: "AM" | "PM" = sMerMatch ? (sMerMatch[1]!.toUpperCase() as "AM" | "PM") : endMer;
  const end = parseSingleClock(rawEnd, endMer);
  let start = parseSingleClock(startClean, startMer);
  if (start >= end) start = (start + 12 * 60) % (24 * 60);
  if (start >= end) start -= 12 * 60;
  return [start, end];
}

interface Interval {
  start: number;
  end: number;
}

// ── H-55: busy-blocked free slot, including a changed meeting length ────────

function checkBusyWindowSlot(reply: string, ownerMessages: string[], currentMessage: string): string | null {
  // Turn scope: current message is still about THIS slot/meeting length.
  if (!/\bslot\b|\bmeeting\b|\bminutes?\b|\bmins?\b/i.test(currentMessage)) return null;
  if (/\bnow\s+free\b|\bfreed\s+up\b|\bcancel(?:led)?\b|\bmoved\b|\breschedul\w*\b|\btomorrow\b|\bnext\s+week\b|\bmonday\b|\btuesday\b|\bwednesday\b|\bthursday\b|\bfriday\b/i.test(currentMessage)) return null;
  if (/\bbetween\s+\d{1,2}/i.test(currentMessage) && !/\bsame\s+window\b/i.test(currentMessage)) return null;

  const all = ownerMessages.join("\n");

  const winRe = /\bbetween\s+(\d{1,2}(?::\d{2})?(?:\s*(?:am|pm))?)\s+(?:and|to)\s+(\d{1,2}(?::\d{2})?)\s*(am|pm)\b/gi;
  const winMatches = [...all.matchAll(winRe)];
  if (!winMatches.length) return null;
  const lastWin = winMatches[winMatches.length - 1]!;
  const win = pairMinutes(lastWin[1]!, lastWin[2]!, lastWin[3]!.toUpperCase() as "AM" | "PM");
  if (win[1] <= win[0]) return null;

  // Latest busy statement per person replaces their earlier blocks.
  const perPerson = new Map<string, Interval[]>();
  const busyMsgRe = /\b([a-z]+)\s+(?:is\s+busy|has\s+a\s+conflict|is\s+unavailable)\s+(?:from\s+)?(\d{1,2}(?::\d{2})?)\s*(?:-|–|to)\s*(\d{1,2}(?::\d{2})?)\s*(am|pm)\b/gi;
  for (const msg of ownerMessages) {
    const found: Array<[string, Interval]> = [];
    for (const m of msg.matchAll(busyMsgRe)) {
      const [s, e] = pairMinutes(m[2]!, m[3]!, m[4]!.toUpperCase() as "AM" | "PM");
      if (e > s) found.push([m[1]!.toLowerCase(), { start: s, end: e }]);
    }
    if (found.length) {
      for (const name of new Set(found.map(([n]) => n))) {
        perPerson.set(name, found.filter(([n]) => n === name).map(([, iv]) => iv));
      }
    }
  }
  for (const name of perPerson.keys()) {
    if (new RegExp(`\\b${name}\\s+is\\s+(?:now\\s+)?free\\b`, "i").test(all)) return null;
  }
  if (/\bno\s+longer\s+busy\b/i.test(all)) return null;
  const busy: Interval[] = [...perPerson.values()].flat();
  if (busy.length === 0) return null;

  // Duration from the current message only ("now needs 45 minutes").
  const durMatches = [...currentMessage.matchAll(/\b(\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b/gi)].map((x) => Number(x[1]));
  const dur = durMatches.length ? durMatches[durMatches.length - 1]! : null;
  if (!dur || dur <= 0 || dur > 24 * 60) return null;

  const ws = win[0], we = win[1];
  const clipped = busy
    .map((b) => ({ start: Math.max(ws, b.start), end: Math.min(we, b.end) }))
    .filter((b) => b.end > b.start)
    .sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const b of clipped) {
    const last = merged[merged.length - 1];
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end);
    else merged.push({ ...b });
  }
  const free: Interval[] = [];
  let cursor = ws;
  for (const b of merged) {
    if (b.start > cursor) free.push({ start: cursor, end: b.start });
    cursor = Math.max(cursor, b.end);
  }
  if (cursor < we) free.push({ start: cursor, end: we });

  const fitting = free.filter((f) => f.end - f.start >= dur);

  // Concrete clock ranges in the reply inside the window, excluding restatements
  // of the person's own busy blocks. Short free windows (1:45–2:15 = 30 min) do
  // NOT count as a proposed 45-minute slot.
  const proposed: Interval[] = [];
  const rangeRe = /(\d{1,2}:\d{2}|\d{1,2})\s*(am|pm)?\s*(?:–|—|-|to)\s*(\d{1,2}:\d{2}|\d{1,2})\s*(am|pm)\b/gi;
  for (const m of reply.matchAll(rangeRe)) {
    const mer = m[4]!.toUpperCase() as "AM" | "PM";
    const [s, e] = pairMinutes(`${m[1]}${m[2] ? " " + m[2] : ""}`, m[3]!, mer);
    const restatesBusy = busy.some((b) => b.start === s && b.end === e);
    // A restated search window ("within 1–5 PM") or a long span containing busy
    // blocks is context, not a proposed slot; a real proposal is ~dur long.
    const isWindowRestatement = s === ws && e === we;
    const containsBusy = busy.some((b) => b.start >= s && b.end <= e);
    if (!restatesBusy && !isWindowRestatement && !containsBusy && e - s <= dur + 5 && e > s && e >= ws && s <= we) proposed.push({ start: s, end: e });
  }
  const fitsInFree = (p: Interval) =>
    p.end - p.start >= dur - 1 && free.some((f) => p.start >= f.start && p.end <= f.end);

  if (fitting.length === 0) {
    const badRange = proposed.find((p) => p.end - p.start >= dur - 1);
    if (badRange) {
      const freeText = free.length ? free.map((f) => formatClockRange(f.start, f.end)).join(" and ") : "none";
      return `There isn't a ${dur}-minute slot in that window where everyone is free. The free windows are ${freeText}.`;
    }
    return null;
  }

  if (!/(?:earliest|first|best|slot\s+(?:is|would\s+be)|can\s+meet\s+at|available\s+(?:at|is))/i.test(reply)) return null;
  const badSlot = proposed.find((p) => !fitsInFree(p) && p.end - p.start >= dur - 5);
  if (!badSlot) return null;
  const first = fitting[0]!;
  return `The earliest ${dur}-minute slot where everyone is free is ${formatClockRange(first.start, first.start + dur)}.`;
}

// ── H-46: timezone conversion + overlap with an existing commitment ─────────

function checkTimezoneOverlap(reply: string, ownerMessages: string[], currentMessage: string): string | null {
  if (!/overlap|can\s+i\s+take|conflict/i.test(currentMessage)) return null;
  const all = ownerMessages.join("\n");

  // #21337 item 4: a call that was cancelled / called off / moved / rescheduled
  // invalidates any overlap computed from the schedule as originally stated —
  // fail closed and leave the reply alone.
  if (/\bcancel\w*\b|\bcall(?:ed|s)?\s+off\b|\bmoves?\b|\bmoved\b|\bmoving\b|\breschedul\w*\b|\bpostpon\w*\b|\bpush(?:ed|ping)?\b|\bknock(?:ed|ing)?\s+off\b|\bno\s+longer\b|\bcan(?:no)t\s+make\b|\bfalls?\s+through\b|\bfell\s+through\b|\boff\s+the\s+table\b/i.test(all)) return null;

  const evRe = /at\s+(\d{1,2}(?::\d{2})?)\s*(am|pm)\s+([a-z]+(?:\s+[a-z]+)?)\s+time\s*,?\s*(?:lasting\s+)?(\d+(?:\.\d+)?)\s*(?:minutes?|mins?)\b/gi;
  const cmRe = /from\s+(\d{1,2}(?::\d{2})?)\s*(?:to|-|–)\s+(\d{1,2}(?::\d{2})?)\s*(am|pm)\s+([a-z ]+?)\s+time/gi;

  // #21337 item 4: any clock time that is NOT part of a cleanly matched event
  // or supplier-window statement means the schedule moved in a way this guard
  // cannot model (e.g. "the client call is now at 4:00 PM") — fail closed.
  for (const msg of ownerMessages) {
    const rest = msg.replace(evRe, " ").replace(cmRe, " ");
    if (/\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b\d{1,2}:\d{2}\b/i.test(rest)) return null;
  }

  const evMatches = [...all.matchAll(evRe)];
  if (!evMatches.length) return null;
  const ev = evMatches[evMatches.length - 1]!;

  const offMatches = [...all.matchAll(/([a-z]+(?:\s+[a-z]+)?)\s+is\s+(\d+(?:\.\d+)?)\s+hours?\s+ahead\s+of\s+([a-z]+(?:\s+[a-z]+)?)/gi)];
  if (!offMatches.length) return null;
  const off = offMatches[offMatches.length - 1]!;
  const fromZone = off[1]!.toLowerCase().trim();
  const toZone = off[3]!.toLowerCase().trim();
  if (!ev[3]!.toLowerCase().trim().startsWith(fromZone.split(" ")[0]!)) return null;

  const cmMatches = [...all.matchAll(cmRe)];
  if (!cmMatches.length) return null;
  const cm = cmMatches[cmMatches.length - 1]!;
  const zoneMentioned = cm[4]!.toLowerCase().trim();
  if (zoneMentioned !== toZone && !toZone.includes(zoneMentioned) && !zoneMentioned.includes(toZone)) return null;

  const offsetMin = Number(off[2]) * 60;
  const evLocal = parseSingleClock(ev[1]!, ev[2]!.toUpperCase() as "AM" | "PM");
  const evDur = Number(ev[4]);
  const [cs, ce] = pairMinutes(cm[1]!, cm[2]!, cm[3]!.toUpperCase() as "AM" | "PM");
  const propStart = evLocal - offsetMin;
  const propEnd = propStart + evDur;

  const ovStart = Math.max(propStart, cs);
  const ovEnd = Math.min(propEnd, ce);
  if (ovStart >= ovEnd) return null;

  // Narrow denial: explicit overlap-denial wording, and never a conditional reply.
  if (/\bonly\s+if\b|\bas\s+long\s+as\b|\bprovided\s+you\b|\bif\s+you\s+(?:shorten|move|push)\b/i.test(reply)) return null;
  const denial = /does\s+not\s+overlap|doesn't\s+overlap|do\s+not\s+overlap|no\s+overlap\b|won't\s+overlap/i.test(reply);
  if (!denial) return null;

  const titleZone = (z: string) => z.replace(/\b\w/g, (c) => c.toUpperCase());
  return (
    `For you, the client call is ${formatClock(propStart)} to ${formatClock(propEnd)} ${titleZone(toZone)} time ` +
    `(${formatClock(evLocal)} ${titleZone(ev[3]!.trim())} time). That overlaps your existing ` +
    `${formatClock(cs)} to ${formatClock(ce)} call from ${formatClock(ovStart)} to ${formatClock(ovEnd)} ` +
    `(${ovEnd - ovStart} minutes).`
  );
}

// ── H-56: gross / overtime pay after a correction ───────────────────────────

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

function parseMoneyNumber(raw: string): number {
  return Number(raw.replace(/[$,\s]/g, ""));
}

function checkOvertimePay(reply: string, ownerMessages: string[], currentMessage: string): string | null {
  if (!/gross\s+pay|\bpay\b|how\s+many\s+hours|total\s+hours/i.test(currentMessage)) return null;
  if (/\bif\s+i\b|\bwould\b|\bhypothetical\b/i.test(currentMessage)) return null;
  if (/\bif\s+you\s+(?:work|add|put\s+in)\b|\bwould\s+be\b|\bcould\s+earn\b/i.test(reply)) return null;

  const all = ownerMessages.join("\n");
  // Bail on unmodelled hour/rate updates (added shifts, rate raises, bonuses).
  if (/\balso\s+worked\b|\bextra\s+shift\b|\brate\s+(?:is\s+now|changed|went\s+up)\b|\braise\b|\bbonus\b|\btips?\b/i.test(all)) return null;

  const rateMatches = [...all.matchAll(/\$\s*(\d+(?:\.\d+)?)\s*(?:an\s+hour|per\s+hour|\/\s*hr|an\s+hr|hourly)/gi)];
  if (!rateMatches.length) return null;
  const rateCents = Math.round(Number(rateMatches[rateMatches.length - 1]![1]) * 100);

  const thrMatch = all.match(/\bfirst\s+(\d+(?:\.\d+)?)\s+hours?\b/i) ?? all.match(/\bover\s+(\d+(?:\.\d+)?)\s+hours?\b/i);
  const threshold = thrMatch ? Number(thrMatch[1]) : 40;
  const multMatch = all.match(/\bpaid\s+at\s+(\d+(?:\.\d+)?)\s*(?:times|x)\b/i) ?? all.match(/\b(\d+(?:\.\d+)?)\s*times\s+(?:the\s+)?(?:regular|rate)\b/i);
  if (!multMatch) return null;
  const mult = Number(multMatch[1]);

  const listRe = /\bworked\s+([\d.,\s]+?(?:\s+and\s+\d+(?:\.\d+)?)?)\s*(?:hours?|hrs?)\b/gi;
  // #21337 item 4: walk the thread IN ORDER. A fresh complete hours statement
  // replaces the whole daily array (earlier per-day corrections must never be
  // merged onto a newer list), and corrections only apply to the list that was
  // current when they were stated. A correction that cannot be placed cleanly
  // bails the whole guard (never pin a pre-correction total).
  const corrRe = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b\s+(?:was|were)\s+(?:only\s+)?(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)?\s*,?\s*(?:not\s+(\d+(?:\.\d+)?))?/gi;
  // "correction: thursday 11 hours" style single-day restatements (no was/were).
  const corrDayRe = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b\s*:?\s+(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\b/gi;
  const prefix = WEEKDAYS.slice(0, 5);
  let hours: number[] | null = null;
  let appliedAny = false;

  const applyCorrection = (dayRaw: string, newH: number, oldH: number | null): boolean => {
    if (!hours) return false;
    let idx = -1;
    if (oldH !== null) {
      const hits = hours.map((h, i) => (h === oldH ? i : -1)).filter((i) => i >= 0);
      if (hits.length === 1) idx = hits[0]!;
    }
    if (idx < 0) {
      const fullDay = WEEKDAYS.find((d) => d.startsWith(dayRaw.toLowerCase().slice(0, 3)));
      if (fullDay) {
        const viaSeq = prefix.indexOf(fullDay);
        if (viaSeq >= 0 && hours.length === 5 && /\bmon\s+to\s+fri\b/i.test(all)) idx = viaSeq;
        else if (hours.length === 7) idx = WEEKDAYS.indexOf(fullDay);
      }
    }
    if (idx < 0) return false;
    hours[idx] = newH;
    appliedAny = true;
    return true;
  };

  // A bare "thursday 11 hours" outside any correction context is ambiguous (it
  // may restate a list in reversed word order) — only apply it with a cue.
  const CORR_CUE = /\b(correction|correct|actually|oops|fix(?:ed)?|updat(?:e|ed)|instead|rather|make\s+it|revis(?:e|ed)|chang(?:e|ed)|heads\s+up|fyi)\b/i;
  for (const msg of ownerMessages) {
    const lm = [...msg.matchAll(listRe)];
    if (lm.length) {
      const nums = (lm[lm.length - 1]![1]!.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
      if (nums.length < 3 || nums.some((h) => !Number.isFinite(h) || h < 0 || h > 24)) return null;
      hours = nums;
    }
    for (const m of msg.matchAll(corrRe)) {
      if (!applyCorrection(m[1]!, Number(m[2]), m[3] !== undefined ? Number(m[3]) : null)) return null;
    }
    for (const m of msg.matchAll(corrDayRe)) {
      if (!CORR_CUE.test(msg)) return null;
      if (!applyCorrection(m[1]!, Number(m[2]), null)) return null;
    }
  }
  if (!hours || hours.length < 3 || hours.some((h) => !Number.isFinite(h) || h < 0 || h > 24)) return null;
  if (!appliedAny) return null;

  const totalHours = Math.round(hours.reduce((a, b) => a + b, 0) * 100) / 100;
  const regH = Math.min(totalHours, threshold);
  const otH = Math.max(0, Math.round((totalHours - threshold) * 100) / 100);
  const grossCents = Math.round(regH * rateCents) + Math.round(otH * rateCents * mult);
  const otRateCents = Math.round(rateCents * mult);
  const otPayCents = Math.round(otH * rateCents * mult);
  const regPayCents = grossCents - otPayCents;

  // Target ONLY a dollar figure explicitly asserted as the gross pay total
  // ("gross pay is $891", "gross pay: $924"). Never the first $ figure in a wider
  // window such as "$22" in "gross pay: 40 hours at $22 = $880".
  const grossRe = new RegExp(String.raw`\bgross\s+pay\s+(?:(?:is|was|now\s+is|comes\s+to|totals?)\s*(?:now\s+)?)?\$(${NUM_SRC})(?!\s*(?:%|\/\s*(?:hr|hour)|per\s+(?:hr|hour)|an\s+hour))`, "gi");
  const out = reply.replace(grossRe, (whole, num: string) => {
    if (Math.round(parseMoneyNumber(num) * 100) === grossCents) return whole;
    return whole.replace(new RegExp(NUM_SRC), moneyCents(grossCents).slice(1));
  });
  if (out === reply) return null;

  // Keep a sentence internally consistent if it also misstated an OT dollar
  // figure (e.g. "overtime at $44" when OT rate and OT pay are $33).
  const sentences = out.split(/(?<=[.!?])\s+/);
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i]!;
    if (!/\bgross\s+pay\b/i.test(s) || !/overtime/i.test(s)) continue;
    const moneyVals = [...s.matchAll(/\$\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)/g)].map((m) => Math.round(parseMoneyNumber(m[1]!) * 100));
    const allowed = new Set([grossCents, rateCents, otRateCents, otPayCents, regPayCents]);
    if (moneyVals.some((v) => !allowed.has(v))) {
      const hrsLabel = `${Number(totalHours.toFixed(2))} hour${totalHours === 1 ? "" : "s"}`;
      const otPart = otH > 0
        ? ` plus ${Number(otH.toFixed(2))} hour${otH === 1 ? "" : "s"} of overtime at ${moneyCents(otRateCents)} per hour (${moneyCents(otPayCents)})`
        : "";
      sentences[i] = `Your gross pay is ${moneyCents(grossCents)} for ${hrsLabel} in total: ${Number(regH.toFixed(2))} hours at ${moneyCents(rateCents)} (${moneyCents(regPayCents)})${otPart}.`;
    }
  }
  return sentences.join(" ");
}

// ── H-22: job profit — a discount reduces revenue, it is never a cost ───────

// Modifiers that may precede a job/project noun without naming a NEW subject
// ("the deck job", "this estimate") — a topic-switch bail ignores them.
const TOPIC_STOP_WORDS = new Set([
  "the", "this", "that", "these", "those", "same", "other", "another", "quoted", "quote",
  "actual", "real", "whole", "entire", "original", "first", "last", "next", "previous",
  "my", "our", "your", "his", "her", "their", "its", "a", "an", "what", "which", "any",
  "some", "both", "such", "new", "old", "main", "right", "left", "good", "bad", "big",
  "small", "final", "latest", "correct", "changed", "updated", "revised", "total",
  "profit", "cost", "costs", "money", "cash", "dollar", "dollars", "us", "we", "you",
  "they", "them", "i", "me",
]);

function checkDiscountedJobCosts(reply: string, ownerMessages: string[], currentMessage: string): string | null {
  const all = ownerMessages.join("\n");
  // #21337 item 4: the LATEST stated quote and discount win — a later
  // "correction, quoted 5,000" / "gave them 20% off" supersedes earlier figures.
  const qMatches = [...all.matchAll(/\bquoted\s+\$?\s*([\d,]+(?:\.\d{2})?)/gi)];
  const dMatches = [...all.matchAll(/(\d+(?:\.\d+)?)\s*%\s*off\b/gi)];
  if (!qMatches.length || !dMatches.length) return null;
  const quotedCents = Math.round(parseMoneyNumber(qMatches[qMatches.length - 1]![1]!) * 100);
  const pct = Number(dMatches[dMatches.length - 1]![1]);
  if (quotedCents <= 0 || !(pct > 0 && pct < 100)) return null;

  // #21337 item 4: a turn about a DIFFERENT named job/project is a topic
  // switch — this thread's quote/discount/costs say nothing about it. Bail
  // byte-identical instead of overwriting with stale figures.
  const threadText = ownerMessages.filter((m) => m !== currentMessage).join(" ").toLowerCase();
  for (const m of currentMessage.matchAll(/\b([a-z]+)\s+(?:job|project|deck|roof|floor|estimate|bid)\b/gi)) {
    const mod = m[1]!.toLowerCase();
    if (TOPIC_STOP_WORDS.has(mod)) continue;
    if (!new RegExp(`\\b${mod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(threadText)) return null;
  }

  const discountCents = Math.round((quotedCents * pct) / 100);
  const revenueCents = quotedCents - discountCents;

  const costs: Array<{ label: string; cents: number }> = [];
  const quotedIdx = ownerMessages.findIndex((m) => /\bquoted\b/i.test(m));
  for (let i = 0; i < ownerMessages.length; i++) {
    const msg = ownerMessages[i]!.trim();
    if (!msg || /\?/.test(msg)) continue;
    if (quotedIdx >= 0 && i < quotedIdx) continue;
    if (/\bquoted\b/i.test(msg) || /%\s*off\b/i.test(msg) || /\bdiscount\b/i.test(msg)) continue;
    if (!/\d/.test(msg)) continue;

    const rateHrs = msg.match(/(\d+(?:\.\d+)?)\s*\/\s*(?:hr|hour)\s*(?:x|×|\*)\s*(\d+(?:\.\d+)?)\s*(?:hrs?|hours?)/i);
    if (rateHrs && /\b(paid|pay|labor|labour|helper|wages?)\b/i.test(msg)) {
      costs.push({ label: msg.replace(rateHrs[0], "").trim(), cents: Math.round(Number(rateHrs[1]) * Number(rateHrs[2]) * 100) });
      continue;
    }
    const labelled = msg.match(/^([a-z][a-z +/&-]{1,45}?)\s+\$?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*\.?$/i);
    if (labelled) {
      const label = labelled[1]!.trim();
      if (/^(?:it|this|that|and|but|so|total|they|we|i)\b/i.test(label)) continue;
      costs.push({ label, cents: Math.round(parseMoneyNumber(labelled[2]!) * 100) });
      continue;
    }
    // A numeric expense-like message after the quote that matched NEITHER pattern
    // (e.g. "also 200 on gas for the trip"): cost set may be incomplete -> bail.
    if (/\b(cost|fee|paid|pay|bought|spent|also|plus|on|for)\b|[$€£]\s*\d|^\d/.test(msg)) return null;
  }
  if (costs.length < 2) return null;
  const totalCostsCents = costs.reduce((a, c) => a + c.cents, 0);
  const profitCents = revenueCents - totalCostsCents;

  if (/\bmost\s+profitable\b|\bwhich\s+job\b|\bcompare\b/i.test(currentMessage)) return null;

  let changed = false;
  // Pin a wrong stated "total costs" figure. When the reply itemises costs in
  // parentheses, require the item sum to equal our computed total before
  // rewriting; otherwise only pin on a turn that is itself one of the cost lines.
  let out = reply.replace(
    new RegExp(String.raw`\b(total\s+costs?)\b(\s*(?:are|is|:|of)\s*)\$?(${NUM_SRC})(?!\s*%)`, "gi"),
    (whole, label: string, mid: string, num: string, offset: number, full: string) => {
      const statedCents = Math.round(parseMoneyNumber(num) * 100);
      if (statedCents === totalCostsCents) return whole;
      const tail = full.slice(offset + whole.length, offset + whole.length + 220);
      const paren = tail.match(/^\s*\(([^)]*)\)/);
      if (paren) {
        const items = [...paren[1]!.matchAll(new RegExp(NUM_SRC, "g"))].map((m) => Math.round(parseMoneyNumber(m[0]) * 100));
        const itemSum = items.reduce((a, b) => a + b, 0);
        if (items.length < 2 || itemSum !== totalCostsCents) return whole;
      } else {
        const firstWord = currentMessage.trim().split(/\s+/)[0]!.toLowerCase();
        const curIsCostLine = costs.some((c) => c.label.toLowerCase().startsWith(firstWord));
        if (!curIsCostLine) return whole;
      }
      changed = true;
      const plain = moneyCents(totalCostsCents).slice(1);
      return `${label}${mid}${/\$/.test(whole) ? moneyCents(totalCostsCents) : plain}`;
    },
  );

  // Pin a wrong stated dollar profit figure (never a percentage). When the
  // stated figure already matches the latest recomputation, the reply is
  // verified-correct — no revenue append may then bolt stale context onto it.
  let profitVerified = false;
  out = out.replace(
    new RegExp(String.raw`\bprofit\b\s*(?:is|was|:)\s*\$(${NUM_SRC})(?!\s*%)`, "gi"),
    (whole, num: string) => {
      if (Math.round(parseMoneyNumber(num) * 100) === profitCents) {
        profitVerified = true;
        return whole;
      }
      changed = true;
      return whole.replace(new RegExp(NUM_SRC), moneyCents(profitCents).slice(1));
    },
  );

  // Show revenue after discount when profit is stated without it — only on a turn
  // that is itself part of THIS job's itemised cost / discount sequence.
  const curIsCostInput = costs.some((c) => {
    const key = c.label.trim().toLowerCase().slice(0, 6);
    return key.length >= 3 && currentMessage.trim().toLowerCase().includes(key);
  }) || /%\s*off\b|\bquoted\b/i.test(currentMessage);

  const revPlain = moneyCents(revenueCents).slice(1);
  const hasRevenue = out.includes(revPlain) || out.includes(String(revenueCents / 100));
  const statesDollarProfit = /\bprofit\b[^.!?]*\$\s*\d|\$\s*[\d,]+[^.!?]*\bprofit\b/i.test(reply);
  // #21337 item 4: when the reply's stated profit already matches the latest
  // recomputation and nothing else needed pinning, the reply is complete and
  // correct — never bolt a revenue paragraph onto it.
  const replyComplete = profitVerified && !changed;
  if (!hasRevenue && !replyComplete && curIsCostInput && (statesDollarProfit || (changed && /\bprofit\b/i.test(reply)))) {
    const base = out.trimEnd();
    out = `${base}\n\nRevenue after the ${pct}% discount is ${moneyCents(revenueCents)} (${moneyCents(quotedCents)} minus ${moneyCents(discountCents)} off — the discount reduces revenue, not costs); total costs are ${moneyCents(totalCostsCents)}, leaving ${moneyCents(profitCents)} profit.`;
    changed = true;
  }
  return changed ? out : null;
}

/** Run all deterministic reasoning backstops on a plain chat reply. */
export function applyReasoningGuards(
  reply: string,
  opts: { ownerMessages: Array<string | null | undefined>; message: string },
): ReasoningGuardResult {
  const text0 = String(reply ?? "");
  if (!text0) return { text: text0, fired: [] };
  const owners = opts.ownerMessages.map((m) => String(m ?? "")).filter((s) => s.trim().length > 0);

  let text = text0;
  const fired: string[] = [];
  const run = (name: string, fn: () => string | null) => {
    const next = fn();
    if (next !== null && next !== text) {
      text = next;
      fired.push(name);
      console.warn(`[buzzy/reasoning] ${name} repaired a chat reply`);
    }
  };
  run("timezone_overlap", () => checkTimezoneOverlap(text, owners, opts.message));
  run("busy_window_slot", () => checkBusyWindowSlot(text, owners, opts.message));
  run("overtime_pay", () => checkOvertimePay(text, owners, opts.message));
  run("job_discount_costs", () => checkDiscountedJobCosts(text, owners, opts.message));
  return { text, fired };
}

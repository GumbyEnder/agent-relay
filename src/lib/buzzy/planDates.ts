/**
 * CR-24 — "BeeZilla works out when".
 *
 * The model reads a plan well and does calendar arithmetic badly. So the split is
 * enforced here, in code: the model supplies ORDER, DURATION (working days) and
 * DEPENDENCIES only. This file is the only thing that turns those into dates, and
 * it is pure — no clock of its own, no network, no database, no writes.
 *
 * Rules that do not bend (CR-24 bounds):
 *   1. NO INVENTED DATE. With no start given it counts from today's real date and
 *      says so; with a start given it uses that and says so. The basis is always
 *      printed, so the owner can see what the numbers were counted from.
 *   2. A DATE THE OWNER TYPED (step.fixed) IS KEPT VERBATIM. A knock-on clash is
 *      reported as a note; the owner's date is never moved to make the graph tidy.
 *   3. A STEP THAT MOVES MONEY, OR IS A HEALTH APPOINTMENT, IS NEVER DATED BY
 *      GUESS. It comes back "needs your date" — and so does every step downstream
 *      of it, because a successor of an unknown date is also unknown.
 *   4. WEEKENDS ARE SKIPPED. No holiday calendar is claimed; the basis line says
 *      so rather than implying a precision the shaper does not have.
 *   5. READ-ONLY. This never writes. `data.due_date` stays the only date store in
 *      the product and the owner sets it (PATCH /api/buzzy/jobs/:id).
 */

export type PlanStepKind = "work" | "money" | "health";

export interface PlanStepInput {
  id: string;
  title: string;
  /** Working days this step takes (whole days). */
  days: number;
  dependsOn?: string[];
  /** A date the owner already gave for this step, YYYY-MM-DD. Kept exactly. */
  fixed?: string;
  kind?: PlanStepKind | string;
}

export interface PlanDatesInput {
  /** Plan start, YYYY-MM-DD. Omit to count from today. */
  start?: string;
  steps: PlanStepInput[];
}

export interface PlannedStep {
  id: string;
  title: string;
  days: number;
  after: string[];
  /** "dated" = computed here · "owner_date" = the date the owner typed · "needs_your_date" = refused to guess */
  status: "dated" | "owner_date" | "needs_your_date";
  /** null whenever no date may be stated. */
  start: string | null;
  finish: string | null;
  /** Plain-English reason for a null date, or the clash that was tolerated. */
  reason?: string;
}

export interface PlanDatesOk {
  ok: true;
  basis: string;
  workingDays: string;
  startDate: string;
  steps: PlannedStep[];
  notes: string[];
  /** Ready to hand to the model as a tool result. */
  text: string;
}

export type PlanDatesResult = PlanDatesOk | { ok: false; error: string };

const DAY_MS = 86_400_000;
const MAX_STEPS = 20;
const MAX_DAYS_PER_STEP = 60;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * The two classes the shaper refuses to date. The model also marks a step with
 * `kind`, but a mark is not a guard: the title is screened too, so a forgotten
 * `kind` cannot turn a payment into a guessed date.
 */
const MONEY_RE =
  /\b(pay|pays|paid|payment|payments|invoice|invoices|bill|bills|billing|deposit|deposits|refund|refunds|charge|charges|fee|fees|loan|loans|mortgage|purchase|purchases|buy|buys|payroll|salary|wages|subscription|subscriptions|transfer|transfers)\b/i;
const HEALTH_RE =
  /\b(appointment|appointments|doctor|doctors|dentist|dental|clinic|hospital|surgery|operation|scan|scans|x-ray|xray|blood test|specialist|physio|physiotherapy|therapy|therapist|vaccine|vaccination|checkup|check-up|consultant)\b/i;

function parseIsoDate(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const t = Date.UTC(year, month - 1, day);
  const d = new Date(t);
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return t;
}

function iso(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

// The year is always printed: a plan that crosses New Year must not read
// "Fri 1 Jan" with no way to tell which January it is.
function friendly(t: number): string {
  const d = new Date(t);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function isWorkday(t: number): boolean {
  const d = new Date(t).getUTCDay();
  return d !== 0 && d !== 6;
}

/** First weekday on or after `t`. */
function nextWorkday(t: number): number {
  let x = t;
  while (!isWorkday(x)) x += DAY_MS;
  return x;
}

/** The weekday on which `days` working days have elapsed, counting `start` as day 1. */
function finishAfter(start: number, days: number): number {
  let x = start;
  let left = days;
  for (;;) {
    if (isWorkday(x)) {
      left -= 1;
      if (left <= 0) return x;
    }
    x += DAY_MS;
  }
}

function whyNoGuess(step: PlanStepInput): string | null {
  const kind = typeof step.kind === "string" ? step.kind.trim().toLowerCase() : "";
  if (kind === "money") return "this step moves money — BeeZilla will not date a payment by guess";
  if (kind === "health") return "this is a health appointment — BeeZilla will not date it by guess";
  if (MONEY_RE.test(step.title)) return "this step moves money — BeeZilla will not date a payment by guess";
  if (HEALTH_RE.test(step.title)) return "this is a health appointment — BeeZilla will not date it by guess";
  return null;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * Turn a plan graph into calendar dates.
 *
 * `today` is injected so the shaper is deterministic under test; the executor
 * passes the server's real date. It is only used when no start is given, and the
 * basis string always names which of the two was used.
 */
export function planDates(input: PlanDatesInput, today: string): PlanDatesResult {
  const todayMs = parseIsoDate(today);
  if (todayMs === null) return { ok: false, error: `plan_dates needs a YYYY-MM-DD today, got "${String(today)}".` };

  const rawSteps = Array.isArray(input?.steps) ? input.steps : [];
  if (!rawSteps.length) return { ok: false, error: "plan_dates needs at least one step (id, title, days, dependsOn)." };
  if (rawSteps.length > MAX_STEPS) {
    return { ok: false, error: `plan_dates takes at most ${MAX_STEPS} steps — split the plan, or summarise the far end.` };
  }

  const steps: PlanStepInput[] = [];
  const adjustments: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawSteps) {
    if (!raw || typeof raw !== "object") return { ok: false, error: "plan_dates: every step must be an object." };
    const id = String(raw.id ?? "").trim().slice(0, 40);
    const title = String(raw.title ?? "").trim().slice(0, 120);
    if (!id) return { ok: false, error: "plan_dates: every step needs an id (e.g. s1)." };
    if (seen.has(id)) return { ok: false, error: `plan_dates: two steps share the id "${id}".` };
    seen.add(id);
    if (!title) return { ok: false, error: `plan_dates: step ${id} needs a title.` };
    const daysRaw = typeof raw.days === "number" ? raw.days : Number(raw.days);
    if (!Number.isFinite(daysRaw) || daysRaw <= 0) {
      return { ok: false, error: `plan_dates: step ${id} needs a duration in working days (a number above 0).` };
    }
    const days = Math.min(MAX_DAYS_PER_STEP, Math.max(1, Math.round(daysRaw)));
    if (Math.round(daysRaw) !== daysRaw) adjustments.push(`${id}: "${daysRaw}" working days read as ${days}`);
    if (daysRaw > MAX_DAYS_PER_STEP) adjustments.push(`${id}: capped at ${MAX_DAYS_PER_STEP} working days`);
    const dependsOnRaw = Array.isArray(raw.dependsOn) ? raw.dependsOn : [];
    const dependsOn = dependsOnRaw.map((d) => String(d ?? "").trim()).filter(Boolean);
    if (dependsOn.includes(id)) return { ok: false, error: `plan_dates: step ${id} cannot depend on itself.` };
    let fixed: string | undefined;
    if (raw.fixed !== undefined && raw.fixed !== null && String(raw.fixed).trim() !== "") {
      const fixedMs = parseIsoDate(raw.fixed);
      if (fixedMs === null) {
        return {
          ok: false,
          error: `plan_dates: step ${id} has a date "${String(raw.fixed)}" that is not YYYY-MM-DD — pass the owner's date as YYYY-MM-DD, exactly as they said it.`,
        };
      }
      fixed = iso(fixedMs);
    }
    steps.push({ id, title, days, dependsOn, fixed, kind: raw.kind });
  }

  const byId = new Map(steps.map((s) => [s.id, s]));
  for (const s of steps) {
    for (const dep of s.dependsOn ?? []) {
      if (!byId.has(dep)) {
        return { ok: false, error: `plan_dates: step ${s.id} depends on "${dep}", which is not one of the steps.` };
      }
    }
  }

  // Kahn's algorithm, in input order, so the same plan always prints the same way.
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const s of steps) {
    indegree.set(s.id, (s.dependsOn ?? []).length);
    for (const dep of s.dependsOn ?? []) {
      const list = dependents.get(dep) ?? [];
      list.push(s.id);
      dependents.set(dep, list);
    }
  }
  const queue = steps.filter((s) => (indegree.get(s.id) ?? 0) === 0).map((s) => s.id);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift() as string;
    order.push(id);
    for (const next of dependents.get(id) ?? []) {
      const left = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, left);
      if (left === 0) queue.push(next);
    }
  }
  if (order.length !== steps.length) {
    const looped = steps.filter((s) => !order.includes(s.id)).map((s) => s.id);
    return {
      ok: false,
      error: `plan_dates: these steps depend on each other in a loop (${looped.join(", ")}) — break the loop and send the plan again.`,
    };
  }

  const explicitStart = input?.start !== undefined && input.start !== null && String(input.start).trim() !== "";
  let startMs: number;
  if (explicitStart) {
    const parsed = parseIsoDate(input.start);
    if (parsed === null) {
      return { ok: false, error: `plan_dates: the start "${String(input.start)}" is not YYYY-MM-DD.` };
    }
    startMs = nextWorkday(parsed);
  } else {
    startMs = nextWorkday(todayMs);
  }
  const basis = explicitStart
    ? `counted from the start date you gave, ${friendly(startMs)} ${iso(startMs)}`
    : `counted from today, ${friendly(startMs)} ${iso(startMs)} (the server's date)`;

  const planned = new Map<string, PlannedStep>();
  const notes: string[] = [...adjustments];

  // Say it when the beginning had to move: a plan that silently starts on a
  // different day than the one the owner named is exactly the kind of quiet
  // shift this tool exists to prevent.
  if (explicitStart) {
    const given = parseIsoDate(input.start) as number;
    if (given !== startMs) notes.push(`the start date you gave (${iso(given)}) is a weekend, so the plan begins on the next working day, ${iso(startMs)}`);
  } else if (todayMs !== startMs) {
    notes.push(`today (${iso(todayMs)}) is a weekend, so the plan begins on the next working day, ${iso(startMs)}`);
  }

  for (const id of order) {
    const step = byId.get(id) as PlanStepInput;
    const deps = step.dependsOn ?? [];
    const noGuess = whyNoGuess(step);
    const undatedDep = deps.find((d) => planned.get(d)?.finish === null || planned.get(d)?.finish === undefined);

    if (undatedDep && !step.fixed) {
      const blocked = planned.get(undatedDep);
      planned.set(id, {
        id,
        title: step.title,
        days: step.days,
        after: deps,
        status: "needs_your_date",
        start: null,
        finish: null,
        reason: `waits on ${undatedDep} ("${blocked?.title ?? undatedDep}"), which needs your date — a date built on an unknown date would be a guess`,
      });
      continue;
    }
    if (noGuess && !step.fixed) {
      planned.set(id, {
        id,
        title: step.title,
        days: step.days,
        after: deps,
        status: "needs_your_date",
        start: null,
        finish: null,
        reason: noGuess,
      });
      continue;
    }

    // Earliest date this step could start, from its dependencies.
    let earliest = startMs;
    for (const dep of deps) {
      const finish = planned.get(dep)?.finish;
      if (!finish) continue;
      const after = nextWorkday(parseIsoDate(finish)! + DAY_MS);
      if (after > earliest) earliest = after;
    }

    if (step.fixed) {
      const fixedMs = parseIsoDate(step.fixed) as number;
      const finish = finishAfter(fixedMs, step.days);
      const depFinishes = deps
        .map((d) => planned.get(d)?.finish)
        .filter((f): f is string => typeof f === "string")
        .map((f) => parseIsoDate(f) as number);
      if (depFinishes.length < deps.length) {
        notes.push(
          `${id} ("${step.title}") carries the owner's date ${iso(fixedMs)} and follows a step that is still undated — their date was kept as given`,
        );
      } else if (depFinishes.length && fixedMs < earliest) {
        notes.push(
          `${id} ("${step.title}") is dated ${iso(fixedMs)} by the owner, before the earliest start after ${deps.join(", ")} (${friendly(earliest)} ${iso(earliest)}) — your date was kept and the clash is shown, not fixed by moving it`,
        );
      }
      planned.set(id, {
        id,
        title: step.title,
        days: step.days,
        after: deps,
        status: "owner_date",
        start: iso(fixedMs),
        finish: iso(finish),
      });
      continue;
    }

    const start = nextWorkday(earliest);
    const finish = finishAfter(start, step.days);
    planned.set(id, {
      id,
      title: step.title,
      days: step.days,
      after: deps,
      status: "dated",
      start: iso(start),
      finish: iso(finish),
    });
  }

  const outSteps = steps.map((s) => planned.get(s.id) as PlannedStep);

  const lines = outSteps.map((s) => {
    const after = s.after.length ? ` after ${s.after.join(", ")}` : "";
    if (s.status === "needs_your_date") {
      return `- ${s.id} "${s.title}": ${plural(s.days, "working day")}${after} — NEEDS YOUR DATE: ${s.reason}`;
    }
    const span = s.start === s.finish ? `${friendly(parseIsoDate(s.start)!)}` : `${friendly(parseIsoDate(s.start)!)} -> ${friendly(parseIsoDate(s.finish)!)}`;
    const who = s.status === "owner_date" ? " (the date you typed)" : "";
    return `- ${s.id} "${s.title}": ${plural(s.days, "working day")}${after}, ${span}${who}`;
  });

  const text = [
    "plan_dates result — the dates below were computed HERE, not by you; they are the only dates in this plan:",
    `basis: ${basis}. Working days are Mon-Fri (weekends skipped); no public holidays are assumed.`,
    ...lines,
    ...(notes.length ? [`notes: ${notes.join(" | ")}`] : []),
    'Use these dates exactly as written. Where a step says NEEDS YOUR DATE, ask the owner for that date — never propose one, and never shift their other dates to make it fit.',
  ].join("\n");

  return {
    ok: true,
    basis,
    workingDays: "Mon-Fri, weekends skipped, no public holidays assumed",
    startDate: iso(startMs),
    steps: outSteps,
    notes,
    text,
  };
}

/**
 * The server's real date, YYYY-MM-DD, in the server's own timezone. The only
 * clock the shaper ever sees: `planDates` never reads a clock itself, so a test
 * can pin the date instead of freezing time.
 */
export function todayLocalIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Does this message ASK BEEZILLA TO WORK OUT WHEN? Narrow on purpose.
 *
 * An ordinary chat turn is offered no tool list at all (a non-empty list is what
 * turns streaming off — server.ts), and that stays true: only a message that asks
 * for the dates opens the surface. The pattern is deliberately tight, in the same
 * spirit as `asksForPaperCards`:
 *   - "work out when / figure out the dates / what's the timeline / give me a
 *     schedule / how long will this take / when will it be finished";
 *   - NOT a question about a date in the past ("when did I pay the deposit"),
 *     because that is answered from the record, not scheduled.
 */
export function asksForSchedule(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;
  // "What's on my schedule this week?" asks what the week already holds, not when
  // a plan will land: there are no steps to shape, and forcing plan_dates for it
  // answered a plain calendar question with a tool refusal (CR-38c). The same
  // sentence with steps in it ("work out the schedule for the fit-out") still asks.
  if (/\b(?:what'?s|what\s+is|anything)\s+(?:on|in)\s+(?:my|the)\s+(?:schedule|calendar|agenda|week|plate)\b/i.test(m)) return false;
  if (/\b(?:my|the)\s+(?:schedule|calendar|agenda)\s+for\s+(?:today|tomorrow|tonight|this\s+week|next\s+week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(m)) return false;
  if (/\b(work out|figure out|sort out|map out|plan out)\b[^.!?\n]{0,40}\b(dates?|timeline|schedule|when)\b/i.test(m)) return true;
  if (/\b(what'?s|what is|give me|show me|make me|build me)\b[^.!?\n]{0,20}\b(timeline|schedule|plan with dates)\b/i.test(m)) return true;
  if (/\bwhen (will|would|can|could|should)\b[^.!?\n]{0,50}\b(done|finish|finished|start|happen|ready|land|be up)\b/i.test(m)) return true;
  if (/\bhow long (will|would) (this|that|it|they|these|those)\b[^.!?\n]{0,30}\btake\b/i.test(m)) return true;
  if (/\b(break|split) (this|it|that) (in)?to (weeks|a timeline|dates)\b/i.test(m)) return true;
  return false;
}

/** JSON schema for the plan_dates tool. */
export const PLAN_DATES_TOOL = {
  type: "function",
  function: {
    name: "plan_dates",
    description:
      "Work out WHEN the steps of a plan land. Supply the order, the duration of each step in WORKING DAYS, and which steps must finish first. " +
      "Do NOT supply or state any date unless the owner themselves gave one for that step — pass that one as `fixed` and it is kept exactly. " +
      "A deterministic shaper converts the graph to calendar dates; anything that moves money or is a health appointment comes back as needing the owner's date instead of being guessed.",
    parameters: {
      type: "object",
      properties: {
        start: {
          type: "string",
          description: "Plan start as YYYY-MM-DD, ONLY if the owner gave one. Omit to count from today (the shaper says which it used).",
        },
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          description: "The steps, in the order they are written. Order and dependencies decide the dates.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Short id, e.g. s1. Referenced by dependsOn." },
              title: { type: "string", description: "The step in the owner's words." },
              days: { type: "number", description: "Working days this step takes (whole days, 1-60)." },
              dependsOn: {
                type: "array",
                items: { type: "string" },
                description: "Ids of steps that must finish before this one starts. Empty/omitted = can start at the plan start.",
              },
              fixed: {
                type: "string",
                description: "YYYY-MM-DD, ONLY if the owner already gave a date for this step. Kept exactly; never moved.",
              },
              kind: {
                type: "string",
                enum: ["work", "money", "health"],
                description: "money = pays, bills, charges, buys or transfers money; health = a medical appointment or treatment. Both are left undated for the owner to set.",
              },
            },
            required: ["id", "title", "days"],
            additionalProperties: false,
          },
        },
      },
      required: ["steps"],
      additionalProperties: false,
    },
  },
} as const;

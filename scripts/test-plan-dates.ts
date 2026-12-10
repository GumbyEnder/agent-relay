/**
 * CR-24 — tests for the plan_dates shaper and its tool contract.
 *
 * What is pinned here is the set of promises the owner made about dates:
 * no invented date, the owner's date is never moved, money and health steps are
 * never dated by guess, and a broken graph refuses instead of guessing.
 *
 * Run: npx tsx scripts/test-plan-dates.ts
 */
import { planDates, PLAN_DATES_TOOL, type PlanDatesOk } from "../src/lib/buzzy/planDates";
import { offeredToolNames, policyFor, refusalFor } from "../src/lib/buzzy/toolRegistry";
import { asksForSchedule, todayLocalIso } from "../src/lib/buzzy/planDates";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const TODAY = "2026-11-30"; // a Monday
const ok = (r: ReturnType<typeof planDates>): PlanDatesOk => {
  if (!r.ok) throw new Error(`expected a schedule, got: ${r.error}`);
  return r;
};
const stepOf = (r: PlanDatesOk, id: string) => {
  const s = r.steps.find((x) => x.id === id);
  if (!s) throw new Error(`no step ${id}`);
  return s;
};

console.log("a plain chain counts working days, not calendar days:");
{
  const r = ok(
    planDates(
      {
        steps: [
          { id: "s1", title: "Measure the yard", days: 2 },
          { id: "s2", title: "Fit the panels", days: 3, dependsOn: ["s1"] },
          { id: "s3", title: "Paint", days: 1, dependsOn: ["s2"] },
        ],
      },
      TODAY,
    ),
  );
  check("s1 starts today", stepOf(r, "s1").start === "2026-11-30", String(stepOf(r, "s1").start));
  check("s1 finishes on its second working day", stepOf(r, "s1").finish === "2026-12-01", String(stepOf(r, "s1").finish));
  check("s2 starts the next working day", stepOf(r, "s2").start === "2026-12-02", String(stepOf(r, "s2").start));
  check("s2 crosses no weekend by accident", stepOf(r, "s2").finish === "2026-12-04", String(stepOf(r, "s2").finish));
  check("s3 skips the weekend", stepOf(r, "s3").start === "2026-12-07", String(stepOf(r, "s3").start));
  check("every step is dated", r.steps.every((s) => s.status === "dated"));
  check("the basis names today, not a guess", /counted from today/.test(r.basis), r.basis);
}

console.log("weekends are skipped inside a step too:");
{
  const r = ok(planDates({ steps: [{ id: "s1", title: "Render the panels", days: 3, fixed: "2026-12-04" }] }, TODAY));
  check("day 3 of a Friday start is Tuesday", stepOf(r, "s1").finish === "2026-12-08", String(stepOf(r, "s1").finish));
  check("the shaper never claims a holiday calendar", /no public holidays/i.test(r.workingDays), r.workingDays);
}

console.log("parallel steps start together:");
{
  const r = ok(
    planDates(
      {
        steps: [
          { id: "s1", title: "Dig the footings", days: 5 },
          { id: "s2", title: "Order gravel", days: 2, dependsOn: ["s1"] },
          { id: "s3", title: "Book the mixer", days: 1, dependsOn: ["s1"] },
        ],
      },
      TODAY,
    ),
  );
  check("s2 and s3 share a start", stepOf(r, "s2").start === "2026-12-07" && stepOf(r, "s3").start === "2026-12-07", `${stepOf(r, "s2").start}/${stepOf(r, "s3").start}`);
}

console.log("money and health are never dated by guess:");
{
  const r = ok(
    planDates(
      {
        steps: [
          { id: "s1", title: "Agree the scope", days: 1 },
          { id: "s2", title: "Pay the deposit", days: 1, dependsOn: ["s1"], kind: "money" },
          { id: "s3", title: "Deliver the panels", days: 2, dependsOn: ["s2"] },
        ],
      },
      TODAY,
    ),
  );
  check("the money step has no date", stepOf(r, "s2").start === null && stepOf(r, "s2").finish === null);
  check("the money step says why", /money/.test(String(stepOf(r, "s2").reason)), String(stepOf(r, "s2").reason));
  check(
    "a step waiting on it is not dated either",
    stepOf(r, "s3").start === null && /waits on s2/.test(String(stepOf(r, "s3").reason)),
    String(stepOf(r, "s3").reason),
  );
  check("the undated steps are named as such in the text", /NEEDS YOUR DATE/.test(r.text));
}
{
  const r = ok(planDates({ steps: [{ id: "s1", title: "Pay the deposit", days: 1 }] }, TODAY));
  check("a title screen catches an unmarked payment", stepOf(r, "s1").status === "needs_your_date", stepOf(r, "s1").status);
}
{
  const r = ok(planDates({ steps: [{ id: "s1", title: "Dentist appointment", days: 1 }] }, TODAY));
  check("a health appointment is not dated", stepOf(r, "s1").status === "needs_your_date", stepOf(r, "s1").status);
}
{
  const r = ok(planDates({ steps: [{ id: "s1", title: "Final invoice", days: 1, kind: "money", fixed: "2026-12-11" }] }, TODAY));
  check("a date the owner typed on a money step is kept", stepOf(r, "s1").status === "owner_date" && stepOf(r, "s1").start === "2026-12-11", String(stepOf(r, "s1").start));
}
{
  const r = ok(
    planDates(
      {
        steps: [
          { id: "s1", title: "Pay the deposit", days: 1, kind: "money" },
          { id: "s2", title: "Order the gravel", days: 2 },
        ],
      },
      TODAY,
    ),
  );
  check("an undated step does not block an unrelated branch", stepOf(r, "s2").start === "2026-11-30" && stepOf(r, "s2").status === "dated", `${stepOf(r, "s2").status} ${stepOf(r, "s2").start}`);
}

console.log("the owner's date is kept, and a clash is reported not resolved:");
{
  const r = ok(
    planDates(
      {
        steps: [
          { id: "s1", title: "Dig the footings", days: 5 },
          { id: "s2", title: "Pour the slab", days: 1, dependsOn: ["s1"], fixed: "2026-12-02" },
        ],
      },
      TODAY,
    ),
  );
  check("the typed date is untouched", stepOf(r, "s2").start === "2026-12-02", String(stepOf(r, "s2").start));
  check("the clash is on the record", r.notes.length === 1 && /kept/.test(r.notes[0]), JSON.stringify(r.notes));
}
{
  const r = ok(planDates({ start: "2026-12-05", steps: [{ id: "s1", title: "Start on the Saturday you said", days: 1 }] }, TODAY));
  check("an explicit start is used and named", r.startDate === "2026-12-07" && /start date you gave/.test(r.basis), `${r.startDate} · ${r.basis}`);
}

console.log("nothing outside the computed dates appears in the tool result:");
{
  const r = ok(
    planDates(
      {
        steps: [
          { id: "s1", title: "Measure", days: 2 },
          { id: "s2", title: "Pay the deposit", days: 1, dependsOn: ["s1"], kind: "money" },
          { id: "s3", title: "Fit", days: 3, dependsOn: ["s2"] },
        ],
      },
      TODAY,
    ),
  );
  const stated = new Set<string>([r.startDate, ...r.steps.flatMap((s) => [s.start, s.finish]).filter((d): d is string => !!d)]);
  const found = (r.text.match(/\d{4}-\d{2}-\d{2}/g) ?? []).filter((d) => !stated.has(d));
  check("every ISO date in the text is a computed one", found.length === 0, found.join(","));
  check("the text forbids the model from proposing a date", /never propose one/.test(r.text));
}

console.log("a broken graph refuses instead of guessing:");
{
  const r = planDates({ steps: [{ id: "s1", title: "A", days: 1, dependsOn: ["s2"] }, { id: "s2", title: "B", days: 1, dependsOn: ["s1"] }] }, TODAY);
  check("a loop is refused", !r.ok && /loop/.test(r.error), r.ok ? "ok" : r.error);
}
{
  const r = planDates({ steps: [{ id: "s1", title: "A", days: 1, dependsOn: ["s9"] }] }, TODAY);
  check("an unknown dependency is refused", !r.ok && /not one of the steps/.test(r.error), r.ok ? "ok" : r.error);
}
{
  const r = planDates({ steps: [{ id: "s1", title: "A", days: 1, fixed: "next Friday" }] }, TODAY);
  check("a loose date is refused, not parsed by vibes", !r.ok && /YYYY-MM-DD/.test(r.error), r.ok ? "ok" : r.error);
}
{
  const r = planDates({ steps: Array.from({ length: 21 }, (_, i) => ({ id: `s${i}`, title: `Step ${i}`, days: 1 })) }, TODAY);
  check("more than 20 steps is refused", !r.ok && /at most 20/.test(r.error), r.ok ? "ok" : r.error);
}
{
  const r = planDates({ steps: [{ id: "s1", title: "A", days: 0 }] }, TODAY);
  check("a zero duration is refused", !r.ok && /working days/.test(r.error), r.ok ? "ok" : r.error);
}

console.log("durations are whole working days:");
{
  const r = ok(planDates({ steps: [{ id: "s1", title: "A", days: 2.4 }, { id: "s2", title: "B", days: 90, dependsOn: ["s1"] }] }, TODAY));
  check("a fraction rounds to a whole day", stepOf(r, "s1").days === 2, String(stepOf(r, "s1").days));
  check("an absurd duration is capped and the plan still runs", stepOf(r, "s2").days === 60, String(stepOf(r, "s2").days));
}

console.log("the tool contract:");
{
  const closed = offeredToolNames({ draftGateOpen: false });
  check("plan_dates is offered wherever tools are offered", closed.includes("plan_dates"), closed.join(","));
  const policy = policyFor("plan_dates");
  check("it is free and read-only", policy?.cost === "free" && policy?.sideEffects === "read-only", JSON.stringify(policy && { cost: policy.cost, side: policy.sideEffects }));
  check("it has a wall clock and a byte cap", (policy?.timeoutMs ?? 0) > 0 && (policy?.maxResultBytes ?? 0) > 0);
  check("it does not leave BeeZilla", !policy?.egress);
  check("it is allowed in Lockdown (nothing leaves the product)", refusalFor("plan_dates", { draftGateOpen: false, lockdown: true }) === null);
  check("the schema warns the model off dates", /Do NOT supply or state any date/.test(PLAN_DATES_TOOL.function.description));
}

console.log("the trigger opens the surface only when the owner asks for the dates:");
{
  const asked = [
    "work out when the fence will be finished",
    "figure out the dates for the panels",
    "what's the timeline for this?",
    "give me a schedule for the work",
    "when will this be finished?",
    "how long will this take?",
    "break this into weeks",
  ];
  asked.forEach((m) => check(`asks: "${m}"`, asksForSchedule(m) === true));
  const notAsked = [
    "when did I pay the deposit?",
    "how long does a cedar fence last?",
    "what did the contractor say about the panels?",
    "the invoice arrived this morning",
    "can you summarise my notes",
    // CR-38c: a question about the week the person already has is not a request
    // to work out dates for a plan. Forcing plan_dates answered it with a refusal.
    "what's on my schedule this week?",
    "what is on my schedule today",
    "anything on my calendar tomorrow?",
    "what's on my plate this morning?",
    "my schedule for next week",
  ];
  notAsked.forEach((m) => check(`does not ask: "${m}"`, asksForSchedule(m) === false));
  check("an empty message never asks", asksForSchedule("  ") === false);
}

console.log("the clock helper is the server's own date, not UTC-forced:");
{
  const d = new Date(2026, 0, 5, 23, 30, 0); // local 5 Jan
  check("todayLocalIso uses local fields", todayLocalIso(d) === "2026-01-05", todayLocalIso(d));
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nplan_dates: all checks passed");

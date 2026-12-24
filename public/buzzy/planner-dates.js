// Offline, linear subset of BeeZilla's plan_dates (src/lib/buzzy/planDates.ts,
// fdf47c1). The existing Planner serves static JS, so its weekday helpers are
// used here without TypeScript annotations. No clock or scheduler is involved.
(function () {
  "use strict";
  if (!window.beezilla || !["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname)) return;
  const find = id => document.getElementById(id);
  const panel = find("workDatePreview");
  if (!panel) return;

  const DAY_MS = 86_400_000;
  const MAX_STEPS = 20;
  const MAX_DAYS_PER_STEP = 60;

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // The same English title safeguards as the hosted preview complement the explicit checkbox.
  const MONEY_RE =
    /\b(pay|pays|paid|payment|payments|invoice|invoices|bill|bills|billing|deposit|deposits|refund|refunds|charge|charges|fee|fees|loan|loans|mortgage|purchase|purchases|buy|buys|payroll|salary|wages|subscription|subscriptions|transfer|transfers)\b/i;
  const HEALTH_RE =
    /\b(appointment|appointments|doctor|doctors|dentist|dental|clinic|hospital|surgery|operation|scan|scans|x-ray|xray|blood test|specialist|physio|physiotherapy|therapy|therapist|vaccine|vaccination|checkup|check-up|consultant)\b/i;

  // Additional money and health wording covered by hosted calendarDates.ts.
  const PERSONAL_RE = /[$£€]\s?\d|\b(rent|cost|price|wage|budget|owe[sd]?|medical|prescription|medicine|optician|paying|wire)\b/i;

  function parseIsoDate(value) {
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

  // The year is always printed: a plan that crosses New Year must not read
  // "Fri 1 Jan" with no way to tell which January it is.
  function friendly(t) {
    const d = new Date(t);
    return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  }

  function isWorkday(t) {
    const d = new Date(t).getUTCDay();
    return d !== 0 && d !== 6;
  }

  /** First weekday on or after `t`. */
  function nextWorkday(t) {
    let x = t;
    while (!isWorkday(x)) x += DAY_MS;
    return x;
  }

  /** The weekday on which `days` working days have elapsed, counting `start` as day 1. */
  function finishAfter(start, days) {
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

  const form = find("workDateForm");
  const given = find("workDateStart");
  const add = find("workDateAdd");
  const remove = find("workDateRemove");
  const result = find("workDateResult");
  const error = find("workDateError");
  const list = find("workDateList");
  const rows = [];
  let invalid = null;

  function clearPreview() {
    result.hidden = true;
    list.replaceChildren();
    find("workDateBasis").textContent = "";
    error.textContent = "";
    if (invalid) invalid.removeAttribute("aria-invalid");
    invalid = null;
  }

  function problem(control, message) {
    invalid = control;
    control.setAttribute("aria-invalid", "true");
    error.textContent = message;
    control.focus();
  }

  function appendStep() {
    if (rows.length >= MAX_STEPS) return;
    clearPreview();
    const number = rows.length + 1;
    const group = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = "Step " + number;
    const line = document.createElement("div");
    line.className = "date-row";
    group.append(legend, line);

    function field(labelText, type) {
      const label = document.createElement("label");
      const control = document.createElement("input");
      control.type = type;
      if (type === "checkbox") {
        label.className = "owner-date";
        label.append(control, labelText);
        group.append(label);
      } else {
        label.append(labelText, control);
        line.append(label);
      }
      return control;
    }

    const title = field("Step name", "text");
    title.maxLength = 120;
    title.required = true;
    const days = field("Working days (1–60)", "number");
    days.min = "1";
    days.max = String(MAX_DAYS_PER_STEP);
    days.step = "1";
    const personal = field("Needs my own date (payment or health appointment)", "checkbox");
    personal.addEventListener("change", () => { days.disabled = personal.checked; });
    find("workDateSteps").append(group);
    rows.push({ group, title, days, personal });
    add.disabled = rows.length >= MAX_STEPS;
    remove.disabled = rows.length <= 1;
    if (number > 1) title.focus();
  }

  function preview(event) {
    event.preventDefault();
    clearPreview();
    const start = parseIsoDate(given.value);
    if (start === null) return problem(given, "Enter a valid start date.");
    const first = nextWorkday(start);
    let next = first;
    let blockedBy = 0;
    const lines = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const title = row.title.value.trim();
      if (!title) return problem(row.title, "Enter a name for step " + (i + 1) + ".");
      if (blockedBy) {
        lines.push(title + ": waiting for your date for step " + blockedBy + ".");
        continue;
      }
      if (row.personal.checked || MONEY_RE.test(title) || HEALTH_RE.test(title) || PERSONAL_RE.test(title)) {
        blockedBy = i + 1;
        lines.push(title + ": needs your date. No date estimated.");
        continue;
      }
      const days = Number(row.days.value);
      if (!/^\d+$/.test(row.days.value) || !Number.isInteger(days) || days < 1 || days > MAX_DAYS_PER_STEP) {
        return problem(row.days, "Enter 1 to 60 whole working days for step " + (i + 1) + ".");
      }
      const finish = finishAfter(next, days);
      if (new Date(finish).getUTCFullYear() > 9999) return problem(given, "These steps go past year 9999. Choose an earlier start.");
      lines.push(title + ": " + friendly(next) + (days === 1 ? " (1 working day)." :
        " through " + friendly(finish) + " (" + days + " working days)."));
      next = nextWorkday(finish + DAY_MS);
    }

    find("workDateBasis").textContent = blockedBy === 1 ? "Your first step needs a date from you." :
      first === start ? "Day one is " + friendly(start) + "." :
      friendly(start) + " falls on a weekend. Day one is " + friendly(first) + ".";
    for (const line of lines) {
      const item = document.createElement("li");
      item.textContent = line;
      list.append(item);
    }
    result.hidden = false;
    find("workDateHeading").focus();
  }

  form.addEventListener("submit", preview);
  form.addEventListener("input", clearPreview);
  form.addEventListener("change", clearPreview);
  add.addEventListener("click", appendStep);
  remove.addEventListener("click", () => {
    if (rows.length <= 1) return;
    clearPreview();
    rows.pop().group.remove();
    add.disabled = false;
    remove.disabled = rows.length <= 1;
    rows[rows.length - 1].title.focus();
  });
  appendStep();
  panel.hidden = false;
})();

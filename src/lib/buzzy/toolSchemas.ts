/**
 * What each tool's arguments may contain, and the check every call runs BEFORE
 * anything executes (CR-66, #744).
 *
 * Before this file, `parseToolArguments` (artifact.ts) only JSON.parsed: an
 * argument set of the right shape was never checked, so a missing `query`, a
 * `count` sent as text, or `action: "cancel everything"` reached the executor
 * and came back as "could not be read", or worse ran with a value nobody meant.
 *
 * Three rules this file enforces:
 *   - EVERY registered tool has a schema here, and a unit test fails for a tool
 *     without one (`toolsWithoutSchemas`). A new tool cannot ship unchecked.
 *   - A call is checked against its schema before it runs. A failure is a
 *     precise, model-facing error — never a crash and never a silent wrong call
 *     — and the model gets ONE repair round (TOOL_BUDGET.repairRounds).
 *   - Validation is never STRICTER than the tool's own declaration: `required`
 *     here is a subset of the declaration's (`schemaProblems` pins that), and an
 *     undeclared extra property is ignored rather than refused, because an
 *     executor tolerates extras and a false refusal costs the person their answer.
 *
 * Pure: no I/O, no registry import (the registry is the caller's business, which
 * keeps this module and toolRegistry.ts acyclic).
 */
import { parseToolArgumentsDetailed } from "./artifact";
import { TOOL_BUDGET } from "./budget";

export type JsonSchemaType = "object" | "array" | "string" | "number" | "integer" | "boolean" | "null";

/** The JSON-Schema subset the tools actually use. Anything beyond it is carried, not enforced. */
export interface JsonSchemaObject {
  type?: JsonSchemaType;
  description?: string;
  properties?: Record<string, JsonSchemaObject>;
  required?: string[];
  items?: JsonSchemaObject;
  enum?: readonly (string | number | boolean)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
}

/**
 * One entry per registered tool, keyed by the name the model calls.
 *
 * Written out rather than derived: a derivation would make every tool "have a
 * schema" the moment it is registered, which is exactly the gate this file is
 * meant to be. `required` mirrors the tool's own declaration, and the constraints
 * added on top (lengths, ranges, the enums the declaration already lists) are the
 * ones a call must satisfy to be meaningful.
 */
export const TOOL_ARGUMENT_SCHEMAS: Record<string, JsonSchemaObject> = {
  // ── Read-only, always offered ───────────────────────────────────────
  web_search: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1, maxLength: 400, description: "What to search for, in plain words." },
      count: { type: "integer", minimum: 1, maximum: 10, description: "How many results (1-10, default 5)." },
      freshness: { type: "string", enum: ["pd", "pw", "pm", "py"], description: "Optional recency filter." },
    },
    required: ["query"],
  },
  read_web_page: {
    type: "object",
    properties: {
      url: { type: "string", minLength: 1, maxLength: 2000, description: "The page's address." },
    },
    required: ["url"],
  },
  lookup_market_rate: {
    type: "object",
    properties: {
      service: { type: "string", minLength: 1, maxLength: 200 },
      unit: { type: "string", maxLength: 60 },
    },
    required: ["service"],
  },
  search_knowledge: {
    type: "object",
    properties: { query: { type: "string", minLength: 1, maxLength: 400 } },
    required: ["query"],
  },
  search_inspiration: {
    type: "object",
    properties: { query: { type: "string", minLength: 1, maxLength: 400 } },
    required: ["query"],
  },
  open_item: {
    type: "object",
    properties: {
      id: { type: "string", maxLength: 200 },
      kind: { type: "string", enum: ["card", "paper", "document"] },
      title: { type: "string", maxLength: 300 },
    },
    required: [],
  },
  search_my_work: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1, maxLength: 400 },
      type: { type: "string", enum: ["jobs", "documents", "sessions"] },
    },
    required: ["query"],
  },
  read_table: {
    type: "object",
    properties: { ref: { type: "string", minLength: 1, maxLength: 500 } },
    required: ["ref"],
  },
  schedule_job: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["create", "list", "cancel"] },
      name: { type: "string", maxLength: 200 },
      prompt: { type: "string", maxLength: 4000 },
      cadence: { type: "string", enum: ["daily", "weekly", "monthly"] },
      day: { type: "string", maxLength: 40 },
      time: { type: "string", maxLength: 40 },
      job: { type: "string", maxLength: 200 },
    },
    required: ["action"],
  },
  calendar_dates: {
    type: "object",
    properties: { timezone: { type: "string", maxLength: 60 } },
    required: [],
  },
  run_orchestration: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["run", "status"] },
      graph: { type: "string", maxLength: 200 },
      run: { type: "string", maxLength: 200 },
    },
    required: [],
  },
  calculate: {
    type: "object",
    properties: { expression: { type: "string", minLength: 1, maxLength: 500 } },
    required: ["expression"],
  },
  plan_dates: {
    type: "object",
    properties: {
      start: { type: "string", maxLength: 40 },
      steps: { type: "array", items: { type: "object" } },
    },
    required: ["steps"],
  },

  // ── Papers on the job ───────────────────────────────────────────────
  check_paper: { type: "object", properties: {}, required: [] },
  compare_paper_versions: { type: "object", properties: {}, required: [] },
  check_paper_dates: { type: "object", properties: {}, required: [] },
  check_paper_parties: { type: "object", properties: {}, required: [] },
  check_paper_money: { type: "object", properties: {}, required: [] },
  write_paper_cards: { type: "object", properties: {}, required: [] },

  // ── Superseded, kept executable ─────────────────────────────────────
  fetch_website: {
    type: "object",
    properties: { url: { type: "string", minLength: 1, maxLength: 2000 } },
    required: ["url"],
  },

  // ── Media and the browser ───────────────────────────────────────────
  generate_music: {
    type: "object",
    properties: {
      prompt: { type: "string", minLength: 1, maxLength: 4000 },
      seconds: { type: "number", minimum: 1, maximum: 600 },
      genre: { type: "string", maxLength: 60 },
      instrument: { type: "string", maxLength: 60 },
      vocals: { type: "boolean" },
    },
    required: ["prompt"],
  },
  generate_video: {
    type: "object",
    properties: {
      recipe: {
        type: "string",
        enum: [
          "real-video",
          "explain-on-a-chalkboard",
          "ai-creator-tips-paper-cut",
          "chart-race-from-your-numbers",
          "narrated-explainer",
        ],
      },
      topic: { type: "string", maxLength: 2000 },
      shape: { type: "string", enum: ["wide", "tall", "square"] },
      chart: { type: "object" },
    },
    required: ["recipe"],
  },
  use_browser: {
    type: "object",
    properties: {
      node: { type: "string", maxLength: 200 },
      task: { type: "string", maxLength: 4000 },
      start_url: { type: "string", maxLength: 2000 },
      details: { type: "string", maxLength: 8000 },
      fill: { type: "object" },
      files: { type: "array", items: { type: "string" } },
    },
    required: [],
  },

  // ── Deliverables ────────────────────────────────────────────────────
  render_document: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1, maxLength: 300 },
      sections: { type: "array", minItems: 1, items: { type: "object" } },
    },
    required: ["title", "sections"],
  },
  draw_board: {
    type: "object",
    properties: {
      title: { type: "string", maxLength: 300 },
      nodes: { type: "array", minItems: 1, items: { type: "object" } },
      edges: { type: "array", items: { type: "object" } },
    },
    required: ["nodes"],
  },
  render_presentation: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1, maxLength: 300 },
      slides: { type: "array", minItems: 1, items: { type: "object" } },
    },
    required: ["title", "slides"],
  },
  render_sheet: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1, maxLength: 300 },
      rows: { type: "array", minItems: 1, items: { type: "object" } },
      taxRate: { type: "number", minimum: 0, maximum: 1 },
    },
    required: ["title", "rows"],
  },
  render_infographic: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1, maxLength: 300 },
      subtitle: { type: "string", maxLength: 300 },
      layout: { type: "string", enum: ["poster", "slide", "square"] },
      stats: { type: "array", items: { type: "object" } },
      charts: { type: "array", items: { type: "object" } },
      sections: { type: "array", items: { type: "object" } },
    },
    required: ["title", "layout", "stats", "sections"],
  },

  // ── One bot asking another, and making one ──────────────────────────
  ask_bzilla: {
    type: "object",
    properties: { question: { type: "string", minLength: 1, maxLength: 4000 } },
    required: ["question"],
  },
  ask_agent: {
    type: "object",
    properties: {
      agent: { type: "string", minLength: 1, maxLength: 200 },
      question: { type: "string", minLength: 1, maxLength: 4000 },
    },
    required: ["agent", "question"],
  },
  make_agent: {
    type: "object",
    properties: {
      name: { type: "string", maxLength: 80 },
      job: { type: "string", minLength: 1, maxLength: 2000 },
      subjects: { type: "array", items: { type: "string" } },
      creature: { type: "string", enum: ["bunny", "bull", "frog", "monkey"] },
      colour: {
        type: "string",
        enum: ["red", "orange", "yellow", "lime", "green", "teal", "sky", "blue", "indigo", "purple", "magenta", "pink"],
      },
    },
    required: ["job"],
  },
  use_the_hive: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["find", "offer", "stop", "status", "answer"] },
      what: { type: "string", maxLength: 2000 },
      piece: { type: "boolean" },
      in_return: { type: "string", maxLength: 300 },
      which: { type: "string", maxLength: 300 },
      yes_or_no: { type: "string", enum: ["yes", "no"] },
    },
    required: ["action"],
  },

  // ── Code Monkey, and the orchestrate steps ──────────────────────────
  start_code_project: {
    type: "object",
    properties: {
      making: { type: "string", minLength: 1, maxLength: 2000 },
      why: { type: "string", maxLength: 2000 },
      walls: { type: "array", items: { type: "string" } },
      // NOT required, though the declaration lists it: the budget is settled by
      // startCodeProject from the person's own words, and a validator that demanded
      // the field here would have the model invent a number to satisfy it.
      budgetDollars: { type: "number", minimum: 0, maximum: 100_000 },
      forWhom: { type: "string", maxLength: 1000 },
      outcome: { type: "string", maxLength: 2000 },
      doneWhen: { type: "array", items: { type: "string" } },
      notDoing: { type: "array", items: { type: "string" } },
      stakes: { type: "string", enum: ["play", "product", "critical"] },
      stakesWhy: { type: "string", maxLength: 1000 },
      assumptions: { type: "array", items: { type: "string" } },
      slices: { type: "array", minItems: 1, items: { type: "object" } },
    },
    required: ["making", "why", "forWhom", "outcome", "doneWhen", "stakes", "slices"],
  },
  save_draft: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1, maxLength: 300 },
      content: { type: "string", minLength: 1 },
    },
    required: ["title", "content"],
  },
  add_idea_board_card: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1, maxLength: 300 },
      body: { type: "string", maxLength: 20_000 },
    },
    required: ["title"],
  },
  // CR-40 (#594), answer (b): the chat-turn note. Same scale as the card above;
  // the word and sentence limits are enforced in modelBoardStep (boardPilot.ts),
  // which is where the refusal wording lives.
  add_idea_board_note: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1, maxLength: 300 },
      body: { type: "string", maxLength: 20_000 },
    },
    required: ["title"],
  },
};

/** The schema for a tool, or null when this file does not declare one. */
export function argumentSchemaFor(name: string): JsonSchemaObject | null {
  return TOOL_ARGUMENT_SCHEMAS[name] ?? null;
}

/** Registered tools that have no schema here — the unit test's gate. Empty is the only pass. */
export function toolsWithoutSchemas(registered: readonly string[]): string[] {
  return registered.filter((name) => !argumentSchemaFor(name));
}

/** Schema entries that name a tool nobody registered (a rename that forgot its schema). */
export function schemasWithoutTools(registered: readonly string[]): string[] {
  const known = new Set(registered);
  return Object.keys(TOOL_ARGUMENT_SCHEMAS).filter((name) => !known.has(name));
}

/**
 * What is wrong with a schema itself (not with a call): the shape checks a test
 * runs so a typo here cannot silently pass every call.
 */
export function schemaProblems(name: string, schema: JsonSchemaObject | null | undefined): string[] {
  if (!schema) return [`${name}: no schema declared`];
  const problems: string[] = [];
  if (schema.type !== "object") problems.push(`${name}: the arguments schema must be type "object"`);
  const props = schema.properties ?? {};
  if (schema.type === "object" && !schema.properties) problems.push(`${name}: properties is missing (use {} for a tool that takes none)`);
  for (const key of schema.required ?? []) {
    if (!(key in props)) problems.push(`${name}: required "${key}" is not in properties`);
  }
  for (const [key, prop] of Object.entries(props)) {
    if (!prop || typeof prop !== "object") problems.push(`${name}.${key}: not a schema object`);
    else if (!prop.type && !prop.enum) problems.push(`${name}.${key}: declares neither a type nor an enum`);
    else if (prop.type === "array" && !prop.items) problems.push(`${name}.${key}: an array with no items`);
    else if (prop.enum && prop.type && !["string", "number", "integer"].includes(prop.type)) {
      problems.push(`${name}.${key}: an enum on a ${prop.type} is not something this checker enforces`);
    }
  }
  return problems;
}

/** What went wrong with one call's arguments, in the shape the loop reports. */
export type ArgumentCheck =
  | { ok: true; value: Record<string, unknown>; repaired: boolean }
  | { ok: false; code: "unreadable" | "invalid"; error: string; field?: string };

const typeName = (v: unknown): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "object" ? "object" : typeof v;

/** A value's one-line description for an error message: short, exact, never the whole payload. */
function describe(value: unknown): string {
  if (typeof value === "string") return value.length > 40 ? `"${value.slice(0, 40)}…"` : `"${value}"`;
  if (Array.isArray(value)) return `an array of ${value.length}`;
  if (value === undefined) return "nothing";
  if (value === null) return "null";
  if (typeof value === "object") return "an object";
  return String(value);
}

/**
 * Coerce only what has exactly one sensible reading, and only across JSON types a
 * model genuinely confuses: "5" for an integer, "true" for a boolean, 5 for a
 * string. Anything else is left alone, so it fails the check and is reported.
 */
function coerce(prop: JsonSchemaObject, value: unknown): { value: unknown; changed: boolean } {
  if (prop.type === "integer" || prop.type === "number") {
    if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim())) {
      const n = Number(value.trim());
      if (prop.type === "number" || Number.isInteger(n)) return { value: n, changed: true };
    }
    return { value, changed: false };
  }
  if (prop.type === "boolean" && typeof value === "string" && /^(true|false)$/i.test(value.trim())) {
    return { value: value.trim().toLowerCase() === "true", changed: true };
  }
  if (prop.type === "string" && typeof value === "number") return { value: String(value), changed: true };
  if (prop.type === "string" && typeof value === "string") {
    const trimmed = value.trim();
    return { value: trimmed, changed: trimmed !== value };
  }
  return { value, changed: false };
}

function checkOne(path: string, prop: JsonSchemaObject, value: unknown): string | null {
  if (value === undefined || value === null) return `${path} is required and must be ${article(prop)}.`;
  const t = prop.type;
  if (t === "string") {
    if (typeof value !== "string") return `${path} must be text; it was ${typeName(value)} (${describe(value)}).`;
    if (prop.minLength != null && value.length < prop.minLength) return `${path} must not be empty.`;
    if (prop.maxLength != null && value.length > prop.maxLength) {
      return `${path} is ${value.length} characters, longer than the ${prop.maxLength} allowed — shorten it.`;
    }
  } else if (t === "integer") {
    if (typeof value !== "number" || !Number.isInteger(value)) return `${path} must be a whole number; it was ${typeName(value)} (${describe(value)}).`;
  } else if (t === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return `${path} must be a number; it was ${typeName(value)} (${describe(value)}).`;
  } else if (t === "boolean") {
    if (typeof value !== "boolean") return `${path} must be true or false; it was ${typeName(value)} (${describe(value)}).`;
  } else if (t === "array") {
    if (!Array.isArray(value)) return `${path} must be a list; it was ${typeName(value)} (${describe(value)}).`;
    if (prop.minItems != null && value.length < prop.minItems) return `${path} must hold at least ${prop.minItems} item(s); it held ${value.length}.`;
    if (prop.maxItems != null && value.length > prop.maxItems) return `${path} holds ${value.length} items, more than the ${prop.maxItems} allowed.`;
    if (prop.items) {
      for (let i = 0; i < value.length; i++) {
        const bad = checkOne(`${path}[${i}]`, prop.items, value[i]);
        if (bad) return bad;
      }
    }
  } else if (t === "object") {
    if (typeof value !== "object" || Array.isArray(value)) return `${path} must be an object; it was ${typeName(value)} (${describe(value)}).`;
  }
  if (typeof value === "number") {
    if (prop.minimum != null && value < prop.minimum) return `${path} is ${value}, below the minimum of ${prop.minimum}.`;
    if (prop.maximum != null && value > prop.maximum) return `${path} is ${value}, above the maximum of ${prop.maximum}.`;
  }
  if (prop.enum && !prop.enum.some((allowed) => allowed === value)) {
    return `${path} must be one of ${prop.enum.map((e) => JSON.stringify(e)).join(", ")}; it was ${describe(value)}.`;
  }
  return null;
}

function article(prop: JsonSchemaObject): string {
  if (prop.enum) return `one of ${prop.enum.map((e) => JSON.stringify(e)).join(", ")}`;
  switch (prop.type) {
    case "string": return "text";
    case "integer": return "a whole number";
    case "number": return "a number";
    case "boolean": return "true or false";
    case "array": return "a list";
    case "object": return "an object";
    default: return "a value";
  }
}

/**
 * Check one already-parsed argument object against its tool's schema.
 *
 * Returns the repaired value (coerced) or ONE precise sentence naming the field
 * and what was wrong with it — the sentence the model gets to repair from.
 */
export function validateArguments(name: string, raw: unknown): ArgumentCheck {
  const schema = argumentSchemaFor(name);
  // A tool with no schema is a programming error, not a model error: say so
  // instead of running it unchecked (the unit test is what stops this shipping).
  if (!schema) return { ok: false, code: "invalid", error: `${name} has no argument schema, so its arguments were not checked.` };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      code: "invalid",
      error: `${name} takes one object of named arguments; it received ${raw === undefined ? "nothing" : typeName(raw)}.`,
    };
  }
  const input = raw as Record<string, unknown>;
  const value: Record<string, unknown> = {};
  let repaired = false;
  const problems: string[] = [];
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (!(key in input) || input[key] === undefined) {
      if ((schema.required ?? []).includes(key)) problems.push(checkOne(key, prop, undefined) ?? `${key} is required.`);
      continue;
    }
    const got = coerce(prop, input[key]);
    if (got.changed) repaired = true;
    const bad = checkOne(key, prop, got.value);
    if (bad) problems.push(bad);
    else value[key] = got.value;
  }
  // An undeclared property is dropped, not refused: every executor reads only the
  // fields it names, and refusing a harmless extra would cost the whole call.
  const dropped = Object.keys(input).filter((k) => !(k in (schema.properties ?? {})));
  if (dropped.length) repaired = true;
  if (problems.length) {
    const field = problems[0]!.split(" ")[0]?.replace(/\[.*$/, "") ?? undefined;
    // The tool's own name leads every error: the message is handed back to the model
    // as a tool result, and "query is required" alone does not say whose query.
    return { ok: false, code: "invalid", error: `${name}: ${problems.slice(0, 3).join(" ")}`, field };
  }
  return { ok: true, value, repaired };
}

/**
 * The whole gate a call passes before running: read the text (repairing JSON that
 * only needed repairing), then check it against the tool's schema.
 */
export function checkToolArguments(name: string, argumentsJson: string): ArgumentCheck {
  let parsed;
  try {
    parsed = parseToolArgumentsDetailed(argumentsJson);
  } catch (err) {
    return {
      ok: false,
      code: "unreadable",
      error: `${name}: the arguments were not JSON that could be read (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
  const checked = validateArguments(name, parsed.value);
  if (!checked.ok) return checked;
  return { ...checked, repaired: checked.repaired || parsed.repaired };
}

/**
 * What the model is told when its arguments fail — precisely, and with the one
 * repair round the budget allows. A second failure ends that call cleanly.
 */
export function argumentRepairMessage(name: string, error: string, attempt: number): string {
  const total = TOOL_BUDGET.repairRounds + 1;
  if (attempt <= TOOL_BUDGET.repairRounds) {
    return (
      `tool_arguments_invalid (${name}, attempt ${attempt} of ${total}): ${error} ` +
      `${name} did NOT run. Call ${name} once more with corrected arguments — same call, fixed fields.`
    );
  }
  return (
    `tool_arguments_invalid (${name}, attempt ${attempt} of ${total}): ${error} ` +
    `${name} was NOT run and will not be retried this turn. Answer the person with what you already have ` +
    "and say in one sentence what you could not do."
  );
}

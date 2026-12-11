/**
 * CR-46 (#600) — the spreadsheet and data journey's deterministic checks.
 *
 * What is pinned here, and why each one matters (the four ruling fixtures first):
 *
 *   FIXTURE A — a known-cell question answered from that cell SURVIVES the guard.
 *   FIXTURE B — an invented figure is REMOVED, and only its sentence goes; the
 *               sourced part of the reply stands and the guard is idempotent.
 *   FIXTURE C — render_sheet built from the SAME parsed rows renders, and every
 *               figure in it traces to the table (buildSheetContent + the real
 *               renderSheet, not a copy of its logic).
 *   FIXTURE D — a cross-account asset id is refused (CR-41 case 9 re-tested at
 *               the recipe layer): readTable answers not_found, so no payload
 *               exists and another account's figures cannot ride the turn.
 *
 *   Plus the wiring the research-brief suite established as the baseline:
 *   recipe and starter validate through both doors, discovery ids are stable and
 *   unique, the playbook resolves, and the guard is inert without a table.
 *
 * Runs the REAL modules; the cross-account fixture runs the REAL readTable on
 * PGlite with the REAL migrations.
 *
 *   npx tsx scripts/test-data-sheet.ts
 */
import { RECIPES, validateRecipe } from "../src/lib/buzzy/recipes";
import { STARTERS, discoveryFor } from "../src/lib/buzzy/starters";
import { TYPE_PLAYBOOKS } from "../src/lib/buzzy/playbooks";
import {
  DATA_SHEET_DISCOVERY,
  DATA_SHEET_RULE,
  DATA_SHEET_UNVERIFIED_FIGURE,
  DATA_SHEET_UNVERIFIED_CELL,
  buildSheetContent,
  stripUnverifiedTableFigures,
  tableFigureKeys,
  type TablePayload,
} from "../src/lib/buzzy/dataSheet";
import { renderSheet } from "../src/lib/buzzy/artifact";
import { parseTableBytes, readTable } from "../src/lib/buzzy/tableRead";
import { getSql } from "../src/lib/db";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

// ── The fixture table: what read_table would have returned for budget.csv ──
const TABLE: TablePayload = {
  headers: ["Item", "Amount", "Date"],
  rows: [
    ["Widget", "1,250.75", "2026-01-05"],
    ["Gadget", "842", "2026-02-11"],
  ],
  rowCount: 2,
};

async function main() {
  // ── 0. Both doors validate (the research-brief baseline) ────────────────
  const recipe = RECIPES.find((r) => r.id === "data-sheet");
  check("the data-sheet recipe exists", !!recipe);
  check("…and validates clean", recipe ? validateRecipe(recipe).length === 0 : false, recipe ? validateRecipe(recipe).join("; ") : "missing");
  check(
    "…and permits read, calculate and sheet, never a send",
    !!recipe &&
      recipe.tools.includes("read_table") &&
      recipe.tools.includes("calculate") &&
      recipe.tools.includes("render_sheet") &&
      !recipe.tools.some((t) => /send|email|publish|pay/i.test(t)),
    recipe ? recipe.tools.join(",") : "",
  );

  const starter = STARTERS.find((s) => s.id === "data-sheet");
  check("the data-sheet starter exists", !!starter);
  check("…and points at the data_sheet playbook", starter?.playbook === "data_sheet", starter?.playbook);

  const ids = DATA_SHEET_DISCOVERY.map((q) => q.id);
  check("discovery asks three things", ids.length === 3, ids.join(","));
  check("…with unique ids", new Set(ids).size === ids.length, ids.join(","));
  check(
    "…and both doors persist them under those ids",
    (recipe?.discoveryIds ?? []).join(",") === ids.join(",") && discoveryFor("data-sheet").map((q) => q.id).join(",") === ids.join(","),
    (recipe?.discoveryIds ?? []).join(","),
  );

  const playbook = TYPE_PLAYBOOKS.data_sheet;
  check("the data_sheet playbook is registered", !!playbook);
  check("…with the discovery attached", (playbook?.extraQuestions ?? []).length === 3, String(playbook?.extraQuestions?.length));
  check("…and its artifact hint carries the rule", !!playbook && playbook.artifactHint.includes(DATA_SHEET_RULE));

  // ── FIXTURE A: a known-cell question answered from that cell survives ───
  const a = stripUnverifiedTableFigures(
    "In budget.csv, Widget is listed at $1,250.75 and Gadget at 842. The table holds 2 rows.",
    { tables: [TABLE] },
  );
  check("FIXTURE A: the answer is untouched", a.text === "In budget.csv, Widget is listed at $1,250.75 and Gadget at 842. The table holds 2 rows.", a.text);
  check("FIXTURE A: nothing was stripped", a.stripped.length === 0, a.stripped.join(","));

  // Separators and trailing zeros are presentation — same key space as replyGuards.
  const aNorm = stripUnverifiedTableFigures("Widget is 1250.750 exactly.", { tables: [TABLE] });
  check("…a re-formatted cell value still matches", aNorm.text === "Widget is 1250.750 exactly." && aNorm.stripped.length === 0, aNorm.text);

  // The rowCount blesses the row count; dates/years/ordinals/row indices are calendars, not data.
  const cal = stripUnverifiedTableFigures(
    "Reported December 11 and in 2024; the 3rd row is Widget, and row 2 agrees.",
    { tables: [TABLE] },
  );
  check("…dates, years, ordinals and row indices are not judged", cal.text.includes("December 11") && cal.text.includes("2024") && cal.stripped.length === 0, cal.text);

  // ── FIXTURE B: an invented figure is removed, its sentence only ─────────
  const b = stripUnverifiedTableFigures(
    "Widget is listed at 1,250.75 in your file. The combined total is $9,999.99.",
    { tables: [TABLE] },
  );
  check("FIXTURE B: the invented figure is gone", !b.text.includes("9,999"), b.text);
  check("FIXTURE B: the honest sentence stands in its place", b.text.includes(DATA_SHEET_UNVERIFIED_FIGURE), b.text);
  check("FIXTURE B: the sourced sentence survives", b.text.includes("1,250.75"), b.text);
  check("FIXTURE B: the catch is named", b.stripped.includes("9,999.99"), b.stripped.join(","));
  const b2 = stripUnverifiedTableFigures(b.text, { tables: [TABLE] });
  check("…and the guard is idempotent", b2.text === b.text && b2.stripped.length === 0, b2.text);

  // Bare integers are figures too — "the total is 4200" with no 4200 anywhere.
  const bare = stripUnverifiedTableFigures("The total is 4200.", { tables: [TABLE] });
  check("…a bare invented integer is caught", !bare.text.includes("4200") && bare.stripped.includes("4200"), bare.text);

  // A table row keeps its shape; only the token goes.
  const rowLine = stripUnverifiedTableFigures("| Total | 9999 |\n| Widget | 1,250.75 |", { tables: [TABLE] });
  check(
    "…a structured line keeps its shape and carries the placeholder",
    rowLine.text === `| Total | ${DATA_SHEET_UNVERIFIED_CELL} |\n| Widget | 1,250.75 |`,
    rowLine.text,
  );

  // ── The calculator blesses its own working ──────────────────────────────
  const calcOk = stripUnverifiedTableFigures("Added together, the total comes to 2,092.75.", {
    tables: [TABLE],
    calcTexts: ["1,250.75 + 842 = 2,092.75. 2092.75"],
  });
  check("a calculate result vouches for its figures", calcOk.stripped.length === 0 && calcOk.text.includes("2,092.75"), calcOk.text);

  // The person's own words are evidence (journey-guards parity).
  const ownerWords = stripUnverifiedTableFigures("Yes — the 45-day term is in there.", {
    tables: [TABLE],
    ownerText: "can you check the 45-day term against the sheet?",
  });
  check("the owner's own figures are evidence", ownerWords.stripped.length === 0, ownerWords.text);

  // Inert without a table: a chat turn with no read_table is untouched.
  const inert = stripUnverifiedTableFigures("The rent is $2,400 a month.", { tables: [] });
  check("the guard is inert when no table was read", inert.text === "The rent is $2,400 a month." && inert.stripped.length === 0, inert.text);

  // List-shaped tokens are not numbers and never judged.
  const listy = stripUnverifiedTableFigures("Pick options 1,2,3 from the list.", { tables: [TABLE] });
  check("a list-shaped token is not judged", listy.text === "Pick options 1,2,3 from the list." && listy.stripped.length === 0, listy.text);

  // ── FIXTURE C: render_sheet built from the SAME parsed rows ─────────────
  const csv = new TextEncoder().encode("Item,Amount\nWidget,\"1,250.75\"\nGadget,842\n");
  let parsed: Awaited<ReturnType<typeof parseTableBytes>> | null = null;
  try {
    parsed = await parseTableBytes(csv, "budget.csv", "text/csv");
  } catch {
    parsed = null;
  }
  check("the fixture CSV parses", !!parsed);
  if (parsed) {
    const payload: TablePayload = { headers: parsed.headers, rows: parsed.rows, rowCount: parsed.rows.length };
    const built = buildSheetContent({ ...payload, sourceFilename: "budget.csv" });
    check("FIXTURE C: the rows map onto a sheet", !!built && built.rows.length === 2, JSON.stringify(built));
    check("…titled from the file", built?.title === "budget", built?.title ?? "");
    check("…one row per data row, label + amount", built?.rows[0]?.label === "Widget" && built?.rows[0]?.amount === 1250.75 && built?.rows[1]?.label === "Gadget" && built?.rows[1]?.amount === 842, JSON.stringify(built?.rows));
    if (built) {
      // Every figure the sheet carries is a figure the table stated — nothing
      // invented rides into the deliverable.
      const allowed = tableFigureKeys(payload);
      const sheetFigures = built.rows.flatMap((r) => [String(r.amount)]);
      check(
        "…every sheet figure traces to the parsed cells",
        sheetFigures.every((f) => allowed.has(String(Number(f)))),
        sheetFigures.join(","),
      );
      // And the real renderer packs it — not a copy of its logic.
      const rendered = await renderSheet(built);
      check("…and renderSheet packs it", rendered.ok === true && (rendered.bytes?.length ?? 0) > 0, rendered.ok ? "" : rendered.error);
    }
    // A table that does not map cleanly is refused, not improvised.
    const noNumbers = buildSheetContent({ headers: ["Name", "Note"], rows: [["Alice", "hi"], ["Bob", "there"]], rowCount: 2 });
    check("…a table without a numeric column maps to nothing", noNumbers === null, JSON.stringify(noNumbers));
    const negative = buildSheetContent({ headers: ["Item", "Amount"], rows: [["Refund", "-40"]], rowCount: 1 });
    check("…a negative amount maps to nothing", negative === null, JSON.stringify(negative));
  }

  // ── FIXTURE D: a cross-account asset id is refused (recipe layer) ───────
  // CR-41 case 9 re-tested here: the OTHER account's file must answer not_found,
  // so a data-sheet turn can never carry another person's cells as evidence.
  const run = Date.now().toString(36);
  const USER = `cr46_${run}`;
  const OTHER = `cr46o_${run}`;
  const sql = await getSql();
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${USER}, ${USER}, 'cr46') ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${OTHER}, ${OTHER}, 'cr46o') ON CONFLICT DO NOTHING`;

  const crypto = await import("node:crypto");
  const sha = crypto.createHash("sha256").update(csv).digest("hex");
  await sql`
    INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body)
    VALUES (${OTHER}, ${sha}, ${`other-${run}.csv`}, ${"/uploads/other-" + run + ".csv"}, ${"text/csv"}, ${csv.length}, ${csv})
    ON CONFLICT DO NOTHING
  `;
  const otherRows = await sql`SELECT id FROM buzzy_assets WHERE user_id = ${OTHER} AND filename = ${`other-${run}.csv`} LIMIT 1`;
  const otherId = String(otherRows[0].id);

  const refused = await readTable(sql, USER, otherId);
  check("FIXTURE D: another account's asset is refused", refused.ok === false, refused.ok ? "ok" : "");
  check("…with the named code not_found", refused.ok === false && refused.code === "not_found", refused.ok === false ? refused.code : "");

  // With no payload from that read, the guard has nothing to vouch from — and a
  // figure quoting the refused file is unsourced like any other: on a turn that
  // DID read its own table, it is stripped exactly like an invented one.
  const mixed = stripUnverifiedTableFigures("Your file says 842. The other account's sheet says 77,777.", {
    tables: [TABLE],
  });
  check(
    "…so another account's figures cannot ride the turn",
    mixed.text.includes("842") && !mixed.text.includes("77,777") && mixed.stripped.includes("77,777"),
    mixed.text,
  );

  console.log(failures === 0 ? "\ndata-sheet: all checks passed" : `\ndata-sheet: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
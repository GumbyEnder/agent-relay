/**
 * The owner's own words for a work item, assembled from what was persisted:
 * the journey's discovery answers plus the four universal statements.
 *
 * ONE implementation, shared by every journey's executable checks (the overdue
 * reminder's and the customer proposal's). It used to live inside
 * overdueReminder.ts as `reminderOwnerText`; the proposal needed exactly the
 * same reader, and a second copy would be a second set of edge cases to keep in
 * step. `reminderOwnerText` remains an alias so the reminder path — and its
 * tests — call the same function they always did.
 *
 * The draft is deliberately absent: a draft must never become its own evidence.
 */
export function ownerWordsFromJobData(data: unknown): string {
  if (!data) return "";
  let row: unknown = data;
  if (typeof row === "string") {
    try { row = JSON.parse(row); } catch { return ""; }
  }
  if (!row || typeof row !== "object" || Array.isArray(row)) return "";
  const d = row as Record<string, unknown>;
  const lines: string[] = [];
  const collect = (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    for (const v of Object.values(value as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) lines.push(v.trim());
    }
  };
  collect(d.discovery);
  collect(d.statements);
  return lines.join("\n");
}

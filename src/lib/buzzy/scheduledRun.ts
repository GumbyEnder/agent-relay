/**
 * One due scheduled job, run to its draft. The route (/api/buzzy/scheduled/run) asks which jobs
 * are due; this runs one of them and records how it went.
 *
 * In Lockdown the job still runs, because the person set it up, but as a Lockdown turn: no web
 * and no makers, on their own AI when they saved a key, and on one model only.
 */
import type { Sql } from "@/lib/db";
import type { ChatRequest, ChatResponse } from "./server";
import { lockdownNow } from "./lockdown";
import { markScheduledRun, saveScheduledDraft, type DueJob } from "./scheduled";
import { OwnKeyUnusable, onTheirAi } from "./theirAi";

export interface ScheduledOutcome { id: string; draftId?: string; error?: string }

export async function runScheduledJob(
  sql: Sql,
  job: DueJob,
  deps: { turn: (req: ChatRequest) => Promise<ChatResponse> },
): Promise<ScheduledOutcome> {
  try {
    const lockdown = await lockdownNow(sql, job.user_id);
    const result = await onTheirAi(sql, job.user_id, () => deps.turn({
      userId: job.user_id,
      jobId: null,
      sessionId: null,
      message: job.prompt + "\n\n(This is a scheduled run — produce the draft; it will wait for approval.)",
      unattended: true,   // nobody is there to be asked
      jobContext: undefined,
      companyName: null,
      companyFacts: [],
      ...(lockdown ? { privacy: "lockdown" as const } : {}),
    }));
    if (result.ok && result.reply) {
      const draftId = await saveScheduledDraft(sql, job, result.reply);
      await markScheduledRun(sql, job, "draft created: " + draftId);
      return { id: job.id, draftId };
    }
    await markScheduledRun(sql, job, "run failed: " + (result.error ?? "unknown"));
    return { id: job.id, error: result.error ?? "unknown" };
  } catch (err) {
    if (err instanceof OwnKeyUnusable) {
      await markScheduledRun(sql, job, "run failed: " + err.message);
      return { id: job.id, error: err.message };
    }
    await markScheduledRun(sql, job, "run threw: " + String(err));
    return { id: job.id, error: String(err) };
  }
}

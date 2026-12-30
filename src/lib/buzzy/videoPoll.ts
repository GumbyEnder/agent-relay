/** Persist the effective state, including a provider completion with no video. */
export async function recordPolledVideoState(
  note: (id: string, state: string, message: string | null) => Promise<void>,
  jobId: string,
  job: { state: string; message?: string | null; files?: { video?: string | null } | null },
): Promise<string> {
  const missing = job.state === "done" && !job.files?.video;
  const state = missing ? "failed" : job.state;
  await note(jobId, state, missing ? "the kit finished without an mp4" : job.message ?? null);
  return state;
}

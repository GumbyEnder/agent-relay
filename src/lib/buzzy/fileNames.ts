/**
 * What a saved file is called on screen. BeeZilla names its own files after the minute or the job they were made in
 * ("art-2026-12-22-05-10-22.png"): that keeps them apart, and says nothing about the work. Owner, 23 December 2026:
 * "All of these have like music, 2026, 12, 22, blah, blah, blah. Instead, they should have actual names." A song is
 * called by its genre, instrument and voice (songNames.ts); anything else by the sentence its search words start
 * with (tags.ts), which says what it shows.
 */
import { songTitleOf } from "./songNames";

/** A name made from a date. What a person named themselves always stands. */
export const MADE_NAME = /^(?:art|music|video|model|model3d|clip|track)-\d{4}-\d\d-\d\d(?:-(?=[a-f]*\d)[0-9a-f]+)*(?:\.[a-z0-9]{2,5})?$/i;
/** A name made from a job's number: "model-1a2b3c4d.glb", "video-job1764f09a21b.mp4". */
const JOB_NAME = /^(?:model-[0-9a-f-]{8}|video-(?=[a-z_-]*\d)[A-Za-z0-9_-]{8,24})\.[a-z0-9]{2,5}$/i;

/** The name to show, or "" when the file's own name is the one to show (or nothing is known about it). */
export function fileTitleOf(filename: string, about: { description?: string | null; tags?: string | null } = {}): string {
  const song = songTitleOf(filename, about);
  if (song) return song;
  if (!MADE_NAME.test(filename) && !JOB_NAME.test(filename)) return "";
  let said = String(about.description ?? "").replace(/\s+/g, " ").trim().replace(/[.!]+$/, "");
  if (/^a saved /i.test(said)) return "";
  said = said.replace(/^a (?:picture|video|3d model|document|file) of /i, "").replace(/^(?:an?|the) /i, "");
  if (said.length > 90) said = said.slice(0, 91).replace(/\s+\S*$/, "") + "…";
  return said.charAt(0).toUpperCase() + said.slice(1);
}

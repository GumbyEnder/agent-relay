/**
 * The ways of doing things a person has: their own, written down, or taken from the Hive.
 * (Being built. The shapes below are settled: docs/beezilla/HIVE.md.)
 */
import type { Sql } from "@/lib/db";
import { said, type PersonRoute } from "./door";

export interface Skill {
  id: string;
  title: string;
  about: string;
  topic: string;
  /** Words that say when to use it, besides its title. */
  words: string;
  kind: "skill" | "recipe" | "work";
  body: string;
  source: "yours" | "hive";
  fingerprint: string;
  cautions: string[];
  paid: number;
  earned: number;
  active: boolean;
  used: number;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export type NewSkill = Pick<Skill, "title" | "about" | "body" | "source"> & Partial<Pick<Skill, "topic" | "words" | "kind" | "fingerprint" | "cautions" | "paid" | "active">>;

export async function saveSkill(_sql: Sql, _userId: string, _skill: NewSkill): Promise<Skill> { throw new Error("skills: not built yet"); }
export async function skillById(_sql: Sql, _userId: string, _id: string): Promise<Skill | null> { return null; }
export async function listSkills(_sql: Sql, _userId: string): Promise<Skill[]> { return []; }
export async function updateSkill(_sql: Sql, _userId: string, _id: string, _change: Partial<Pick<Skill, "title" | "about" | "body" | "words" | "topic" | "active" | "earned" | "paid">>): Promise<Skill | null> { return null; }
export async function removeSkill(_sql: Sql, _userId: string, _id: string): Promise<boolean> { return false; }
/** The person's skills that fit this message, best first, at most `most`. Only the ones that are on. */
export async function skillsFor(_sql: Sql, _userId: string, _message: string, _most = 2): Promise<Skill[]> { return []; }

export const skillsRoute: PersonRoute = async () => said(501, "not_built", "Not built yet.");

// npx tsx scripts/test-sweep-lockdown-now.ts
// One question, "is this account in Lockdown now?": what it answers, and that it remembers nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Sql } from "../src/lib/db";
import { lockdownNow } from "../src/lib/buzzy/lockdown";

const answering = (rows: () => unknown[]) => (async () => rows()) as unknown as Sql;
const failing = (err: unknown) => (async () => { throw err; }) as unknown as Sql;

test("only a saved Lockdown is Lockdown", async () => {
  assert.equal(await lockdownNow(answering(() => [{ mode: "lockdown" }]), "u"), true);
  assert.equal(await lockdownNow(answering(() => [{ mode: "advocate" }]), "u"), false);
  assert.equal(await lockdownNow(answering(() => [{ mode: "open" }]), "u"), false);
  assert.equal(await lockdownNow(answering(() => []), "u"), false);
});

test("a mode that cannot be read counts as Lockdown", async () => {
  assert.equal(await lockdownNow(failing(new Error("connection reset")), "u"), true);
  assert.equal(await lockdownNow(failing(Object.assign(new Error("denied"), { code: "42501" })), "u"), true);
  assert.equal(await lockdownNow(failing(null), "u"), true);
});

test("a database older than the modes has nobody in Lockdown", async () => {
  assert.equal(await lockdownNow(failing(Object.assign(new Error("no table"), { code: "42P01" })), "u"), false);
});

test("nothing is remembered between two questions", async () => {
  let mode = "advocate";
  const sql = answering(() => [{ mode }]);
  assert.equal(await lockdownNow(sql, "u"), false);
  mode = "lockdown";
  assert.equal(await lockdownNow(sql, "u"), true);
  mode = "advocate";
  assert.equal(await lockdownNow(sql, "u"), false);
});

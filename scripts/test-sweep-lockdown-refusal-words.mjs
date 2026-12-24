#!/usr/bin/env node
// node scripts/test-sweep-lockdown-refusal-words.mjs
// A turn Lockdown refused never reached any AI. Talk must say the server's own reason, not that the
// server couldn't be reached. Runs the real expression from talk.html on made-up errors.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const talk = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const from = talk.indexOf('document.getElementById("chatError").textContent =\n          err &&');
const expression = talk.slice(talk.indexOf("=", from) + 1, talk.indexOf(";\n", from));
const says = (err) => runInNewContext(`(${expression})`, { err });

test("the reason a refused turn gives is the one shown", () => {
  assert.ok(from > 0, "Talk's error line");
  for (const code of ["own_key_unusable", "lockdown_voice"]) {
    assert.equal(says({ status: 409, code, message: "Your own AI key can't be used right now." }), "Your own AI key can't be used right now.");
  }
});

test("every other failure keeps its words", () => {
  assert.match(says({ status: 401 }), /sign in again/);
  assert.match(says({ status: 429 }), /allowance/);
  assert.match(says({ name: "TimeoutError" }), /too long/);
  assert.match(says({ status: 500, message: "secret stack" }), /Couldn't reach the server/);
  assert.match(says({ status: 409, code: "own_key_unusable" }), /Couldn't reach the server/);
});

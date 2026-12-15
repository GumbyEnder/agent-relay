import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSettingsHandlers } from "../desktop/settings.mjs";
import { saveInference } from "./lib/inference.mjs";

const names = ["BZ_CHAT_KEY", "BZ_CHAT_BASE_URL", "BZ_CHAT_MODEL"];
function fixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), "bz-provider-status-"));
  const previous = new Map(names.map(name => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    // Fake cipher whose sole purpose is to exercise the encrypted flag safely.
    const cipher = { encrypt: text => Buffer.from(text), decrypt: buf => buf.toString() };
    const resolve = () => createSettingsHandlers({ dataDir: () => dir, cipher }).status().inference;
    return fn(cfg => saveInference(dir, cfg, cipher), resolve);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}
const key = "sk-fixture-for-provider-status-only";
test("matching mirrored BYOK key keeps saved identity and effective runtime parameters", () => fixture((save, status) => {
  save({ provider: "byok", key, baseUrl: "http://127.0.0.1:1/v1", model: "fixture-default" });
  process.env.BZ_CHAT_KEY = key;
  process.env.BZ_CHAT_MODEL = "fixture-active";
  const result = status();
  assert.equal(result.provider, "byok");
  assert.equal(result.source, "store");
  assert.equal(result.encrypted, true);
  assert.equal(result.baseUrl, "http://127.0.0.1:1/v1");
  assert.equal(result.model, "fixture-active");
  assert.ok(result.key && !result.key.includes(key));
}));
test("a matching mirrored managed key retains provider and expiry instead of looking like BYOK", () => fixture((save, status) => {
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  save({ provider: "beezilla", key, baseUrl: "http://127.0.0.1:1/v1", expiresAt });
  process.env.BZ_CHAT_KEY = key;
  const result = status();
  assert.equal(result.provider, "beezilla");
  assert.equal(result.source, "store");
  assert.equal(result.expired, false);
  assert.equal(result.expiresAt, expiresAt);
}));
test("a different explicit environment key is not misreported as the stored provider", () => fixture((save, status) => {
  save({ provider: "beezilla", key, baseUrl: "http://127.0.0.1:1/v1" });
  process.env.BZ_CHAT_KEY = "another-fixture-key";
  const result = status();
  assert.equal(result.provider, "env");
  assert.equal(result.source, "env");
  assert.equal(result.encrypted, null);
}));

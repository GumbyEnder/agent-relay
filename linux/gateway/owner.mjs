import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import {
  chmodSync, closeSync, constants, fchmodSync, fchownSync, fstatSync, linkSync,
  lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync,
} from "node:fs";
import { isIP } from "node:net";
import { join, resolve } from "node:path";
import { clientIpGroup } from "./client-ip.mjs";
import { promisify } from "node:util";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SETUP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const SETUP_SYMBOLS = new RegExp("^[" + SETUP_ALPHABET + "]{10}$");
const HEX_HASH = /^[0-9a-f]{64}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;
const SCRYPT_PARAMS = [15, 8, 3];
const SCRYPT_MAXMEM = 96 * 1024 * 1024;
const OWNER_RECOVERY = "BeeZilla could not read the owner credentials. Run sudo beezilla password to set a new password.";
const commonPasswords = new Set(
  readFileSync(new URL("./common-passwords.txt", import.meta.url), "utf8")
    .split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#")),
);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const normalizeCode = (value) => value.toUpperCase().replace(/[\s-]/gu, "");
const displayCode = (value) => value.slice(0, 5) + "-" + value.slice(5);
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isHash = (value) => typeof value === "string" && value.length === 64 && HEX_HASH.test(value);
const isSessionId = (value) => typeof value === "string" && value.length === 43 && SESSION_ID.test(value);

function ownerError(code, message) {
  return Object.assign(new Error(message), { code });
}

function validatePassword(password) {
  // A Unicode code point takes at most two UTF-16 units. Reject very large
  // inputs without allocating an array for the whole request body.
  const length = typeof password !== "string" ? 0 : password.length > 512 ? 257 : [...password].length;
  if (length < 15) {
    throw ownerError("invalid_password", "Use at least 15 characters — a short sentence works well, like “purple bees build tall hives”.");
  }
  if (length > 256) {
    throw ownerError("invalid_password", "Use at most 256 characters for your password.");
  }

  // Fold only for the checks. The password entered by the owner is what scrypt receives.
  const folded = password.toLowerCase().replace(/\s/gu, "");
  if (commonPasswords.has(folded)) {
    throw ownerError("invalid_password", "That password is commonly used. Choose a less familiar sentence.");
  }
  const symbols = [...folded];
  for (let size = 1; size <= Math.min(16, symbols.length / 2); size++) {
    if (symbols.length % size === 0 && symbols.every((symbol, index) => symbol === symbols[index % size])) {
      throw ownerError("invalid_password", "Choose a password that does not repeat the same character or short phrase.");
    }
  }
  if (symbols.length < 2) {
    throw ownerError("invalid_password", "Choose a password that does not repeat the same character or short phrase.");
  }
}

function parsePasswordHash(stored) {
  if (typeof stored !== "string") return null;
  const parts = /^scrypt\$(\d{1,2})\$(\d{1,2})\$(\d{1,2})\$([A-Za-z0-9+/]{43}=)\$([A-Za-z0-9+/]{86}==)$/.exec(stored);
  if (!parts) return null;
  const [, logNText, rText, pText, salt, hash] = parts;
  const [logN, r, p] = [Number(logNText), Number(rText), Number(pText)];
  const N = 2 ** logN;
  if (logN < 1 || r < 1 || p < 1 || p > 32 || 128 * r * (N + p + 2) > SCRYPT_MAXMEM) return null;
  return { logN, r, p, salt: Buffer.from(salt, "base64"), hash: Buffer.from(hash, "base64") };
}

const runScrypt = promisify(scrypt);
let activeHashes = 0;
const hashQueue = [];

async function derivePassword(password, salt, [logN, r, p]) {
  // Hand a finishing job's slot straight to the next waiter. Decrementing first
  // would let another caller take the same slot before the waiter wakes up.
  if (activeHashes < 2) activeHashes++;
  else await new Promise((resolve) => hashQueue.push(resolve));
  try {
    return await runScrypt(password, salt, 64, { N: 2 ** logN, r, p, maxmem: SCRYPT_MAXMEM });
  } finally {
    const next = hashQueue.shift();
    if (next) next();
    else activeHashes--;
  }
}

async function hashPassword(password) {
  const salt = randomBytes(32);
  const hash = await derivePassword(password, salt, SCRYPT_PARAMS);
  return ["scrypt", ...SCRYPT_PARAMS, salt.toString("base64"), hash.toString("base64")].join("$");
}

async function verifyHash(password, stored) {
  if (typeof password !== "string" || password.length > 512 || [...password].length > 256) return false;
  const { logN, r, p, salt, hash } = parsePasswordHash(stored);
  return timingSafeEqual(hash, await derivePassword(password, salt, [logN, r, p]));
}

const ownerQueues = new Map();

function createThrottle(now) {
  const byIp = new Map();
  const byDevice = new Map();
  const global = [];
  const window = 15 * MINUTE;

  function recent(failures, at, duration) {
    while (failures.length && failures[0] <= at - duration) failures.shift();
    return failures;
  }

  function identity(ip, deviceId) {
    return deviceId && (byDevice.get(deviceId)?.total ?? 0) < 10
      ? { deviceId, failures: byDevice.get(deviceId)?.failures ?? [] }
      : { ipKey: clientIpGroup(ip), failures: byIp.get(clientIpGroup(ip)) ?? [] };
  }

  return {
    trustsDevice(deviceId) {
      return Boolean(deviceId && (byDevice.get(deviceId)?.total ?? 0) < 10);
    },
    check(ip, deviceId) {
      const at = now();
      const selected = identity(ip, deviceId);
      const failures = recent(selected.failures, at, window);
      recent(global, at, MINUTE);
      const delay = failures.length >= 3 ? Math.min(window, 1000 * 2 ** (failures.length - 3)) : 0;
      const ipRetry = delay ? failures.at(-1) + delay - at : 0;
      const globalRetry = !selected.deviceId && global.length >= 30 ? global[0] + MINUTE - at : 0;
      const retryAfterMs = Math.max(0, ipRetry, globalRetry);
      return { allowed: retryAfterMs === 0, retryAfterMs };
    },
    record(ip, ok, deviceId) {
      const at = now();
      const selected = identity(ip, deviceId);
      if (ok) {
        byIp.delete(clientIpGroup(ip));
        // A correct password on another device restores trust. Ordinary IP
        // failures never affect an already trusted device.
        for (const [id, entry] of byDevice) {
          if (entry.total >= 10 && id === deviceId) continue;
          if (id === deviceId || entry.total >= 10) byDevice.delete(id);
        }
        return;
      }
      const failures = recent(selected.failures, at, window);
      failures.push(at);
      if (selected.deviceId) {
        byDevice.set(selected.deviceId, { failures, total: (byDevice.get(selected.deviceId)?.total ?? 0) + 1 });
        return;
      }
      recent(global, at, MINUTE).push(at);
      if (global.length > 30) global.shift();
      // Updating insertion order makes the least recently failing address the
      // first to be evicted and avoids scanning the whole map per request.
      byIp.delete(selected.ipKey);
      byIp.set(selected.ipKey, failures);
      if (byIp.size > 10_000) byIp.delete(byIp.keys().next().value);
    },
  };
}

export function createOwnerStore({ stateDir, now = () => Date.now(), log = () => {} }) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const state = lstatSync(stateDir);
  if (!state.isDirectory()) throw new Error("Use a BeeZilla gateway state directory that is not a symbolic link.");
  if ((state.mode & 0o7777) !== 0o700) chmodSync(stateDir, 0o700);

  const path = (name) => join(stateDir, name);
  const ownerFile = "owner.json";
  const sessionFile = "sessions.json";
  const setupFile = "setup-code";
  const setupTextFile = "setup-code.txt";

  const queueKey = resolve(stateDir);
  function serialize(operation) {
    const task = (ownerQueues.get(queueKey) ?? Promise.resolve()).then(operation);
    const end = task.catch(() => {});
    ownerQueues.set(queueKey, end);
    void end.then(() => { if (ownerQueues.get(queueKey) === end) ownerQueues.delete(queueKey); });
    return task;
  }

  function secureFile(fd) {
    // The root CLI writes alongside the service. A root-owned 0600 replacement
    // would prevent the running service from reading its new credentials.
    if (process.getuid() === 0) fchownSync(fd, state.uid, state.gid);
    fchmodSync(fd, 0o600);
  }

  function writeAtomic(name, contents, { exclusive = false } = {}) {
    const target = path(name);
    const tmp = target + "." + randomBytes(8).toString("hex") + ".tmp";
    const fd = openSync(tmp, "wx", 0o600);
    try {
      try {
        secureFile(fd);
        writeFileSync(fd, contents);
      } finally {
        closeSync(fd);
      }
      // Two processes can verify a setup code before either finishes scrypt.
      // A hard link publishes the first owner atomically and refuses the second.
      if (exclusive) linkSync(tmp, target);
      else renameSync(tmp, target);
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  const writeJson = (name, value, options) => writeAtomic(name, JSON.stringify(value) + "\n", options);

  function readState(name, validate, { strict = false } = {}) {
    try {
      const value = JSON.parse(readFileSync(path(name), "utf8"));
      if (validate(value)) return value;
    } catch (err) {
      if (err.code === "ENOENT") return null;
    }
    if (strict) throw ownerError("owner_unreadable", OWNER_RECOVERY);
    log("BeeZilla could not read " + name + ". It will treat the file as missing.");
    return null;
  }

  const readOwner = () => readState(ownerFile, (value) => Boolean(parsePasswordHash(value?.passwordHash)), { strict: true });
  const hasOwner = () => readOwner() !== null;
  function requireSetup() {
    if (hasOwner()) throw ownerError("owner_exists", "This server already has an owner. Sign in with the owner password.");
  }

  const readSetup = () => readState(setupFile, (value) => isHash(value?.hash) && Number.isFinite(value.expiresAt));
  function removeSetup() {
    rmSync(path(setupTextFile), { force: true });
    rmSync(path(setupFile), { force: true });
  }

  function ensureSetupCode({ rotate = false } = {}) {
    requireSetup();
    const current = readSetup();
    if (!rotate && current && current.expiresAt > now()) {
      // A crash between publishing the two files can leave them out of step.
      // Reissue the code if there is no readable copy that the verifier accepts.
      try {
        const normalized = normalizeCode(readFileSync(path(setupTextFile), "utf8"));
        if (SETUP_SYMBOLS.test(normalized) && sha256(normalized) === current.hash) {
          return { code: displayCode(normalized), expiresAt: current.expiresAt };
        }
      } catch (err) {
        if (err.code !== "ENOENT") log("BeeZilla could not read setup-code.txt. It will issue a new setup code.");
      }
    }

    const normalized = Array.from({ length: 10 }, () => SETUP_ALPHABET[randomInt(SETUP_ALPHABET.length)]).join("");
    const code = displayCode(normalized);
    const expiresAt = now() + DAY;
    writeJson(setupFile, { hash: sha256(normalized), expiresAt });
    writeAtomic(setupTextFile, code + "\n");
    if (hasOwner()) {
      removeSetup();
      requireSetup();
    }
    return { code, expiresAt };
  }

  function checkSetupCode(input) {
    requireSetup();
    const normalized = typeof input === "string" ? normalizeCode(input) : "";
    const typo = /[O0I1L]/.exec(normalized);
    if (typo) {
      return { ok: false, code: "invalid_code", reason: "The character " + typo[0] + " is never in a setup code. Check the code from sudo beezilla setup." };
    }
    if (!SETUP_SYMBOLS.test(normalized)) {
      return { ok: false, code: "invalid_code", reason: "Enter the 10-character setup code from sudo beezilla setup." };
    }
    const setup = readSetup();
    if (!setup || setup.expiresAt <= now()) {
      return { ok: false, code: "code_expired", reason: "Run sudo beezilla setup to get a current setup code." };
    }
    const matches = timingSafeEqual(Buffer.from(setup.hash, "hex"), Buffer.from(sha256(normalized), "hex"));
    return matches ? { ok: true } : { ok: false, code: "invalid_code", reason: "That setup code does not match. Check the code from sudo beezilla setup." };
  }

  function requireCode(code) {
    const result = checkSetupCode(code);
    if (!result.ok) throw ownerError(result.code, result.reason);
  }

  async function completeSetup({ code, password, ip, userAgent }) {
    requireCode(code);
    validatePassword(password);
    const passwordHash = await hashPassword(password);
    return serialize(() => {
      requireCode(code); // The code can expire, be rotated, or be used while scrypt is running.
      try {
        writeJson(ownerFile, { passwordHash }, { exclusive: true });
      } catch (err) {
        if (err.code === "EEXIST") requireSetup();
        throw err;
      }
      removeSetup();
      audit("setup-completed", { ip });
      return issueSession({ ip, userAgent }, passwordHash);
    });
  }

  async function verifiedPasswordHash(password) {
    const stored = readOwner()?.passwordHash;
    if (!stored || !(await verifyHash(password, stored))) return null;
    return readOwner()?.passwordHash === stored ? stored : null;
  }

  async function verifyPassword(password) {
    return Boolean(await verifiedPasswordHash(password));
  }

  function updatePassword(passwordHash, event) {
    // Each new hash has a fresh salt. Binding sessions to that hash makes the
    // same rename replace the credential and revoke old cookies, even from the CLI.
    writeJson(ownerFile, { passwordHash });
    audit(event);
  }

  async function changePassword({ current, next }) {
    const previous = await verifiedPasswordHash(current);
    if (!previous) throw ownerError("invalid_password", "The current owner password is incorrect. Try again.");
    validatePassword(next);
    const passwordHash = await hashPassword(next);
    return serialize(() => {
      if (readOwner()?.passwordHash !== previous) {
        throw ownerError("password_changed", "The owner password changed while you were updating it. Sign in again and retry.");
      }
      updatePassword(passwordHash, "password-changed");
    });
  }

  async function resetPassword(next) {
    validatePassword(next);
    const passwordHash = await hashPassword(next);
    return serialize(() => {
      // An existing but corrupt owner file must be recoverable through this command.
      try {
        if (!hasOwner()) throw ownerError("owner_missing", "Run sudo beezilla setup to create the owner first.");
      } catch (err) {
        if (err.code !== "owner_unreadable") throw err;
      }
      updatePassword(passwordHash, "password-reset");
    });
  }

  const validateSessions = (value) => isHash(value?.ownerVersion) && isRecord(value.sessions)
    && Object.entries(value.sessions).every(([hash, entry]) => isHash(hash)
      && Number.isFinite(entry?.createdAt) && Number.isFinite(entry.lastSeenAt)
      && entry.lastSeenAt >= entry.createdAt && typeof entry.ip === "string" && typeof entry.ua === "string");

  function readSessions(passwordHash) {
    const ownerVersion = sha256(passwordHash);
    const current = readState(sessionFile, validateSessions);
    return current?.ownerVersion === ownerVersion ? current : { ownerVersion, sessions: {} };
  }

  function sessionActive(session, at) {
    return at < session.lastSeenAt + 14 * DAY && at < session.createdAt + 30 * DAY;
  }

  function sessionDetails({ createdAt, lastSeenAt, ip, ua }) {
    return { createdAt, lastSeenAt, ip, ua };
  }

  function issueSession({ ip, userAgent }, passwordHash) {
    const id = randomBytes(32).toString("base64url");
    const at = now();
    const current = readSessions(passwordHash);
    for (const [hash, session] of Object.entries(current.sessions)) {
      if (!sessionActive(session, at)) delete current.sessions[hash];
    }
    current.sessions[sha256(id)] = {
      createdAt: at, lastSeenAt: at,
      ip: typeof ip === "string" ? ip : "",
      ua: typeof userAgent === "string" ? userAgent.slice(0, 512) : "",
    };
    writeJson(sessionFile, current);
    return { id, expiresAt: at + 30 * DAY };
  }

  async function signIn({ password, ip, userAgent }) {
    const passwordHash = await verifiedPasswordHash(password);
    if (!passwordHash) return null;
    return serialize(() => readOwner()?.passwordHash === passwordHash
      ? issueSession({ ip, userAgent }, passwordHash) : null);
  }

  const verifySession = (id) => serialize(() => {
    if (!isSessionId(id)) return null;
    const owner = readOwner();
    if (!owner) return null;
    const current = readSessions(owner.passwordHash);
    const session = current.sessions[sha256(id)];
    const at = now();
    if (!session || !sessionActive(session, at)) return null;
    if (at - session.lastSeenAt >= MINUTE) {
      session.lastSeenAt = at;
      writeJson(sessionFile, current);
    }
    return { ...sessionDetails(session), expiresAt: session.createdAt + 30 * DAY };
  });

  const endSession = (id) => serialize(() => {
    if (!isSessionId(id)) return;
    const owner = readOwner();
    if (!owner) return;
    const current = readSessions(owner.passwordHash);
    const hash = sha256(id);
    if (!Object.hasOwn(current.sessions, hash)) return;
    delete current.sessions[hash];
    writeJson(sessionFile, current);
  });

  const endAllSessions = () => serialize(() => {
    const owner = readOwner();
    if (owner) writeJson(sessionFile, { ownerVersion: sha256(owner.passwordHash), sessions: {} });
  });

  const listSessions = () => serialize(() => {
    const owner = readOwner();
    if (!owner) return [];
    const at = now();
    return Object.values(readSessions(owner.passwordHash).sessions)
      .filter((session) => sessionActive(session, at)).map(sessionDetails);
  });

  let deviceKey;
  function deviceMac(value) {
    if (!deviceKey) {
      const file = "device.key";
      try {
        deviceKey = readFileSync(path(file));
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
        try { writeAtomic(file, randomBytes(32), { exclusive: true }); }
        catch (writeError) { if (writeError.code !== "EEXIST") throw writeError; }
        deviceKey = readFileSync(path(file));
      }
      if (deviceKey.length !== 32) {
        deviceKey = undefined;
        throw new Error("BeeZilla could not read the device cookie key.");
      }
    }
    return createHmac("sha256", deviceKey).update(value).digest();
  }

  const devices = {
    verify(cookie) {
      const format = /^([\w-]{43})\.(\d{1,16})\.([\w-]{43})$/.exec(cookie);
      if (!format || Number(format[2]) <= now()) return null;
      try {
        const signature = Buffer.from(format[3], "base64url");
        return timingSafeEqual(signature, deviceMac(format[1] + "." + format[2])) ? format[1] : null;
      } catch { return null; }
    },
    issue(id = randomBytes(32).toString("base64url")) {
      const value = id + "." + (now() + 365 * DAY);
      try { return value + "." + deviceMac(value).toString("base64url"); }
      catch {
        // A missing device cookie must not prevent an otherwise valid login.
        log("BeeZilla could not remember this device. Check the gateway state directory.");
        return null;
      }
    },
  };

  function audit(event, fields = {}) {
    // Event names are fixed labels from the gateway. Admit only known metadata
    // so a request body, user agent, header, or credential never enters this log.
    const name = String(event).toLowerCase().replace(/[ _]+/g, "-");
    if (!/^[a-z][a-z0-9.-]{0,63}$/.test(name)) {
      throw new Error("Use a fixed event name when recording a BeeZilla audit entry.");
    }
    const entry = { ts: new Date(now()).toISOString(), event: name };
    if (typeof fields.ip === "string" && isIP(fields.ip) && !fields.ip.includes("%")) entry.ip = fields.ip;
    if (typeof fields.ok === "boolean") entry.ok = fields.ok;
    if (["inference", "search", "music"].includes(fields.kind)) entry.kind = fields.kind;
    if (["beezilla", "byok", "elevenlabs"].includes(fields.provider)) entry.provider = fields.provider;

    const failedSignIn = ["sign-in-failed", "signin-failed", "login-failed"].includes(name)
      || ((name === "sign-in" || name === "signin") && entry.ok === false);
    const summary = failedSignIn ? "sign-in failed for " + (entry.ip ?? "unknown IP") : name.replace(/[.-]/g, " ");
    log("beezilla-gateway: " + summary);

    // O_APPEND and one write keep concurrent CLI/service entries together
    // without copying an ever-growing file for every authentication attempt.
    try {
      const { O_APPEND, O_CREAT, O_NONBLOCK, O_NOFOLLOW, O_WRONLY } = constants;
      const fd = openSync(path("audit.log"), O_APPEND | O_CREAT | O_NONBLOCK | O_NOFOLLOW | O_WRONLY, 0o600);
      try {
        // A root CLI must never change the ownership or mode of a linked file.
        const file = fstatSync(fd);
        if (!file.isFile() || file.nlink !== 1) throw new Error("Unsafe audit file.");
        secureFile(fd);
        const line = Buffer.from(JSON.stringify(entry) + "\n");
        if (writeSync(fd, line) !== line.length) throw new Error("Incomplete audit write.");
      } finally {
        closeSync(fd);
      }
    } catch {
      log("BeeZilla could not append to audit.log. Check the gateway directory permissions and free disk space.");
    }
  }

  return {
    hasOwner, ensureSetupCode, checkSetupCode, completeSetup, verifyPassword, signIn,
    changePassword, resetPassword, verifySession, endSession, endAllSessions,
    listSessions, devices, throttle: createThrottle(now), audit,
  };
}

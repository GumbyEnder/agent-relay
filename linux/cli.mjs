#!/usr/bin/env node
// Root manages /etc/beezilla, systemd, the firewall and journal. BeeZilla state
// is read and written by the beezilla user, including when root runs this CLI.
// The service user can use data commands. Management commands require sudo.
// All other users are directed to sudo without opening config or state files.

import { createHash, randomBytes, X509Certificate } from "node:crypto";
import {
  accessSync, chownSync, closeSync, constants, createReadStream, createWriteStream, existsSync,
  fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync,
  statfsSync, writeFileSync,
} from "node:fs";
import { arch, hostname, tmpdir, totalmem } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isIP } from "node:net";
import { createInterface, emitKeypressEvents } from "node:readline";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setupLinks } from "./gateway.mjs";
import { loadCipher, loadGatewayCipher } from "./gateway/cipher.mjs";
import { accountCredentialDiagnostic, createConnect } from "./gateway/connect.mjs";
import { createOwnerStore } from "./gateway/owner.mjs";
import { clearManagedAccount, isRelayUrl } from "./gateway/runtime-env.mjs";
import { CHECK_FINGERPRINT, createTls, loopbackHost } from "./gateway/tls.mjs";
import { createUpdates, DEFAULT_FEED } from "./gateway/updates.mjs";
import { isExpired, loadInference, redactKey } from "../scripts/lib/inference.mjs";
import { extractBackup, writeBackup } from "./cli/archive.mjs";
import {
  certificateFile, command, endpoint, iptablesInputBlocked, nftInputBlocked, parseListen, probeHealth, probePort, readConfig, readOptional,
  readRegular, updateConfig, waitForHealth, writeAtomic,
} from "./cli/system.mjs";

const APP = fileURLToPath(new URL("../", import.meta.url));
const CLI = fileURLToPath(import.meta.url);
const LEGACY = join(APP, "bin/beezilla.mjs");
const TEST = process.env.BZ_TEST === "1";
const UID = TEST && /^\d+$/.test(process.env.BZ_FAKE_UID ?? "") ? Number(process.env.BZ_FAKE_UID) : process.geteuid();
const ETC = resolve(process.env.BZ_ETC_DIR || "/etc/beezilla");
const STATE = resolve(process.env.BZ_STATE_DIR || "/var/lib/beezilla");
const OPT = resolve(process.env.BZ_OPT_DIR || "/opt/beezilla");
const DATA = join(STATE, "data");
const GATEWAY = join(STATE, "gateway");
const CONFIG = join(ETC, "beezilla.conf");
const CTL = process.env.BZ_SYSTEMCTL || "systemctl";
const JOURNAL = process.env.BZ_JOURNALCTL || "journalctl";
const FIREWALL = process.env.BZ_FIREWALL_CMD || "firewall-cmd";
const UFW = process.env.BZ_UFW || "ufw";
const GIB = 1024 ** 3;
const TLS_MODES = ["self-signed", "letsencrypt", "proxy", "files", "off"];
const HELP = {
  setup: "Print the first-use links and code [--new-code].",
  password: "Reset the owner password and sign out every browser [--stdin].",
  status: "Show service, configuration, owner, and update status.",
  connect: "Connect this server to your BeeZilla account.",
  disconnect: "Remove this server's BeeZilla account connection.",
  logs: "Read the service journal or gateway log [-f] [-n N].",
  listen: "Set <address> and restart [--open-firewall].",
  tls: "Set <self-signed|letsencrypt|proxy|files|off> [--domain D] [--email E] [--staging] [--cert F --key F] [--open-firewall].",
  backup: "Archive state to [file] [--include-secrets].",
  restore: "Restore <file> and retain the previous state [--include-secrets].",
  doctor: "Check this server and run the local runtime diagnostics.",
  update: "Check the release feed [--apply].",
  version: "Print the installed version.",
  help: "List BeeZilla commands.",
  serve: "Start the underlying local runtime.",
  stop: "Stop the underlying local runtime.",
  run: "Run a chat turn in the local runtime.",
  export: "Export local data as a ZIP.",
  key: "Manage local runtime credentials.",
  recipe: "Manage local runtime recipes.",
};
const LEGACY_VERBS = ["serve", "stop", "run", "export", "key", "recipe"];

function usage(message) {
  throw Object.assign(new Error(message), { exitCode: 2 });
}

function rootOnly(verb) {
  if (UID === 0) return true;
  console.error("Run `sudo beezilla " + verb + "`.");
  return false;
}

function options(args, definitions = {}, positionals = 0) {
  let parsed;
  try {
    parsed = parseArgs({ args, options: { json: { type: "boolean" }, ...definitions }, allowPositionals: positionals > 0 });
  } catch (err) { usage(err.message); }
  if (parsed.positionals.length > positionals) usage("Too many arguments. Run beezilla help.");
  return parsed;
}

function show(json, value, lines) {
  if (json) console.log(JSON.stringify(value));
  else for (const line of lines) if (line) console.log(line);
}

const ctl = (action, opts) => command(CTL, [action, "beezilla"], opts);
const settings = () => readConfig(readOptional(CONFIG));
const keyPath = (config = settings()) => config.BZ_SECRET_KEY_FILE?.trim() || join(ETC, "secret.key");

function version() {
  const installed = readOptional(join(OPT, "VERSION")).trim();
  if (installed) return installed;
  try { return JSON.parse(readRegular(join(APP, "desktop/package.json"))).version; } catch { return "unknown"; }
}

function installedFeed() {
  const feed = process.env.BZ_LINUX_FEED_URL || settings().BZ_LINUX_FEED_URL || DEFAULT_FEED;
  if (!TEST && URL.parse(feed)?.origin !== "https://github.com") throw new Error("Use the GitHub Linux release feed.");
  return feed;
}

function updates(cacheFile = join(GATEWAY, "updates.json")) {
  return createUpdates({ feedUrl: installedFeed(), installedVersion: version(), cacheFile });
}

function program(name) {
  const paths = name.includes("/") ? [name] : (process.env.PATH ?? "").split(delimiter).map((dir) => join(dir || ".", name));
  return paths.find((path) => {
    try { accessSync(path, constants.X_OK); return true; } catch { return false; }
  });
}

async function accountId(kind) {
  const result = await command("id", [kind, "beezilla"]);
  if (result.code === 0 && /^[1-9]\d*$/.test(result.stdout.trim())) return Number(result.stdout.trim());
  if (TEST) return 991;
  return null;
}

async function asService(executable, args, opts = {}) {
  const env = { ...process.env, BZ_DATA_DIR: DATA, ...opts.env };
  if (UID !== 0) return command(executable, args, { ...opts, env });
  const uid = await accountId("-u");
  if (!uid) throw new Error("The beezilla service user is missing. Repair the BeeZilla installation.");
  if (TEST) env.BZ_FAKE_UID = String(uid);
  const cmd = [executable, ...args];
  if (program("runuser")) return command("runuser", ["-u", "beezilla", "--", ...cmd], { ...opts, env });
  const gid = await accountId("-g");
  if (gid && program("setpriv")) return command("setpriv", ["--reuid=" + uid, "--regid=" + gid, "--init-groups", "--", ...cmd], { ...opts, env });
  if (program("su")) return command("su", ["-m", "-s", "/bin/sh", "-c", 'exec "$@"', "beezilla", "--", "beezilla", ...cmd], { ...opts, env });
  throw new Error("Install runuser, setpriv, or su so BeeZilla can access state as its service user.");
}

async function worker(action, args = [], opts) {
  const result = await asService(process.execPath, [CLI, "--internal", action, ...args], opts);
  if (result.code !== 0) {
    throw Object.assign(new Error(result.stderr.trim() || "BeeZilla could not finish " + action + " as its service user."), {
      exitCode: result.code === 2 ? 2 : 1,
    });
  }
  return result.stdout;
}

function archiveTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function safeName(value) {
  return value.replace(/[^a-zA-Z0-9_.-]+/g, "-");
}

function bytesOnDisk(path) {
  let stat;
  try { stat = lstatSync(path); } catch (err) { if (err.code === "ENOENT") return 0; throw err; }
  if (stat.isDirectory()) return readdirSync(path).reduce((bytes, name) => bytes + bytesOnDisk(join(path, name)), 0);
  return stat.isFile() ? stat.size : 0;
}

function storedCipher(config) {
  const cipher = loadCipher({ keyFile: keyPath(config) });
  if (cipher.missing && (process.env.BZ_CONTAINER ?? config.BZ_CONTAINER) === "1") {
    return loadCipher({ keyFile: join(GATEWAY, "secret.key") });
  }
  return cipher;
}

async function ownerState() {
  const ownerPath = join(GATEWAY, "owner.json");
  const config = settings();
  const cipher = storedCipher(config);
  const stored = loadInference(DATA, cipher);
  const connect = serviceConnect(config, cipher);
  const connection = connect.status();
  connect.close();
  let account = { state: "none" };
  if (stored?.provider === "beezilla" && isRelayUrl(stored.baseUrl)) {
    account = { state: connection.state === "connected" ? "connected" : "needs sign-in", provider: "beezilla", key: null };
  } else if (stored && !isExpired(stored)) {
    account = { state: stored.provider === "beezilla" ? "connected" : "own key", provider: stored.provider, key: redactKey(stored.key) };
  }
  return {
    owner: existsSync(ownerPath) && createOwnerStore({ stateDir: GATEWAY }).hasOwner(),
    connection,
    account,
    encrypted: cipher.encrypted,
    dataBytes: bytesOnDisk(DATA),
    updates: updates().status(),
    certificate: storedCertificate(config, endpoint(config)),
  };
}

function serviceConnect(config, cipher) {
  return createConnect({
    stateDir: GATEWAY, dataDir: DATA, cipher, version: version(), hostname: hostname(),
    cloudUrl: process.env.BZ_CLOUD_URL || config.BZ_CLOUD_URL,
    allowPlaintextKeys: (process.env.BZ_ALLOW_PLAINTEXT_KEYS ?? config.BZ_ALLOW_PLAINTEXT_KEYS) === "1",
    publicHost: URL.parse(config.BZ_PUBLIC_URL ?? "")?.host,
    audit: createOwnerStore({ stateDir: GATEWAY }).audit,
    onChange: (event) => event === "disconnected" ? { cleared: clearManagedAccount(DATA) } : {},
  });
}

async function accountWorker(action) {
  const config = settings();
  const cipher = loadGatewayCipher({
    keyFile: keyPath(config), gatewayDir: GATEWAY, container: (process.env.BZ_CONTAINER ?? config.BZ_CONTAINER) === "1",
  });
  if (action === "connect" && !cipher.encrypted && (process.env.BZ_ALLOW_PLAINTEXT_KEYS ?? config.BZ_ALLOW_PLAINTEXT_KEYS) !== "1") {
    throw new Error("BeeZilla cannot encrypt keys right now: " + cipher.reason + ". Fix the key file or run sudo beezilla doctor.");
  }
  const connect = serviceConnect(config, cipher);
  try {
    if (action === "disconnect") {
      const result = await connect.disconnect();
      console.log(result.cloudDisconnected ? "BeeZilla account disconnected."
        : "BeeZilla account disconnected locally. Revoke the grant from Your servers on the BeeZilla website.");
      return;
    }
    const { userCode, verificationUri, verificationUriComplete } = await connect.start();
    console.log("Enter " + userCode + " at " + verificationUri + ".");
    console.log("Approval link: " + verificationUriComplete);
    console.log("Approve only if you started this on your own server.");
    let state = connect.status();
    while (state.state === "pending") {
      await delay(500);
      state = connect.status();
    }
    if (state.state !== "connected" || state.lastError) throw new Error(state.lastError || "BeeZilla account sign-in did not complete.");
    console.log("Connected to BeeZilla as " + (state.account.name || state.account.email || "your account")
      + (state.account.name && state.account.email ? " <" + state.account.email + ">" : "") + ".");
  } finally {
    connect.close();
  }
}

async function manageAccount(verb) {
  if (!rootOnly(verb)) return 1;
  const active = ["active", "activating"].includes(await serviceState());
  let result;
  // Socket sessions are private to the gateway process. Stop its token manager
  // while the service-user worker takes ownership of the same credential files.
  const onInterrupt = () => {};
  process.on("SIGINT", onInterrupt);
  try {
    if (active) await control("stop");
    result = await asService(process.execPath, [CLI, "--internal", "account-" + verb], { stdio: "inherit" });
  } finally {
    process.off("SIGINT", onInterrupt);
    if (active || (verb === "connect" && result?.code === 0)) await control("restart");
  }
  return result.code ?? 1;
}

function certificateDetails(cert) {
  return {
    fingerprint: cert.fingerprint256,
    validFrom: cert.validFromDate.toISOString(),
    expiresAt: cert.validToDate.toISOString(),
    selfSigned: cert.subject === cert.issuer && cert.verify(cert.publicKey),
  };
}

function storedCertificate(config, target) {
  const path = certificateFile(config, target, STATE);
  if (!path) return null;
  try { return certificateDetails(new X509Certificate(readRegular(path))); } catch { return null; }
}

function ownerLinks(target, code) {
  const result = setupLinks({ ...target, code });
  if (loopbackHost(target.listen.host) || !result.urls.length) {
    const scheme = target.secure ? "https" : "http";
    const url = new URL(scheme + "://localhost:" + target.listen.port + "/_bz/setup");
    if (code) url.hash = "code=" + encodeURIComponent(code);
    result.urls.push(url.href);
  }
  return result;
}

async function setup(rotate) {
  const owner = createOwnerStore({ stateDir: GATEWAY });
  if (owner.hasOwner()) return { owner: true };
  const config = settings();
  const target = endpoint(config);
  const setup = owner.ensureSetupCode({ rotate });
  const links = ownerLinks(target, setup.code);
  let certificate;
  if (target.mode === "self-signed") {
    const live = await probeHealth(target);
    certificate = live.ok && live.certificate ? certificateDetails(live.certificate) : storedCertificate(config, target);
    if (!certificate) {
      const publicHost = target.publicOrigin && new URL(target.publicOrigin).hostname;
      const tls = createTls({
        ...target, stateDir: STATE,
        hosts: [...(config.BZ_PUBLIC_HOSTS ?? "").split(",").map((host) => host.trim()).filter(Boolean), ...(publicHost ? [publicHost] : [])],
      });
      try { certificate = certificateDetails(new X509Certificate(tls.options().cert)); } finally { tls.close(); }
    }
  }
  return { owner: false, ...links, ...setup, expiresAt: new Date(setup.expiresAt).toISOString(), fingerprint: certificate?.fingerprint };
}

async function passwordLine(prompt) {
  const input = process.stdin;
  if (!input.isTTY || !input.setRawMode) usage("Use an interactive terminal or pass one line with --stdin.");
  process.stderr.write(prompt);
  emitKeypressEvents(input);
  let value = [];
  const raw = Boolean(input.isRaw);
  input.setRawMode(true);
  input.resume();
  let keypress;
  try {
    return await new Promise((resolve, reject) => {
      keypress = (text, key) => {
        if (key.ctrl && ["c", "d"].includes(key.name)) reject(new Error("Password entry cancelled."));
        else if (["return", "enter"].includes(key.name)) resolve(value.join(""));
        else if (key.name === "backspace") value.pop();
        else if (key.ctrl && key.name === "u") value = [];
        // eslint-disable-next-line no-control-regex -- deliberate: a control key is not part of a password
        else if (text && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(text)) {
          value.push(...text);
          if (value.length > 256) reject(new Error("Use at most 256 characters for your password."));
        }
      };
      input.on("keypress", keypress);
    });
  } finally {
    input.off("keypress", keypress);
    input.setRawMode(raw);
    input.pause();
    process.stderr.write("\n");
  }
}

async function resetPassword(stdin) {
  let password;
  if (stdin) {
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
    try {
      for await (const line of lines) { password = line; break; }
    } finally { lines.close(); }
    if (password === undefined) usage("Pass one password line on stdin.");
  } else {
    password = await passwordLine("New owner password: ");
    if (password !== await passwordLine("Repeat owner password: ")) throw new Error("The two passwords did not match.");
  }
  await createOwnerStore({ stateDir: GATEWAY }).resetPassword(password);
}

async function waitAndReport(config) {
  const target = endpoint(config);
  if (TEST && process.env.BZ_TEST_HEALTH_PORT) target.listen.port = parseListen(":" + process.env.BZ_TEST_HEALTH_PORT).port;
  const health = await waitForHealth(target);
  if (!health) throw new Error("BeeZilla did not answer /_bz/health within 60 seconds. Run sudo beezilla logs.");
  return health.certificate ? certificateDetails(health.certificate) : null;
}

async function requireSuccess(executable, args, opts = {}) {
  const output = await command(executable, args, opts);
  if (output.code !== 0) throw new Error("Could not run " + basename(executable) + " " + args.join(" ") + "." +
    (output.stderr.trim() ? " " + output.stderr.trim() : ""));
  return output.stdout;
}

async function control(action) {
  const result = await ctl(action, { stdio: "inherit" });
  if (result.code !== 0) throw new Error("Systemd could not " + action + " BeeZilla. Run sudo beezilla logs.");
}

async function serviceState() {
  const result = await ctl("is-active");
  return result.stdout.trim() || "unavailable";
}

async function firewall() {
  const firewalld = await command(FIREWALL, ["--state"]);
  if (firewalld.code === 0 && firewalld.stdout.trim() === "running") return { type: "firewalld" };
  const ufw = await command(UFW, ["status", "verbose"]);
  if (ufw.code === 0 && /^Status:\s*active\b/im.test(ufw.stdout)) return { type: "ufw", status: ufw.stdout };
  return { type: null };
}

async function openFirewall(ports) {
  const active = await firewall();
  if (active.type === "firewalld") {
    for (const port of ports) {
      await requireSuccess(FIREWALL, ["--permanent", "--add-port=" + port + "/tcp"]);
      await requireSuccess(FIREWALL, ["--add-port=" + port + "/tcp"]);
    }
    return "Firewalld accepted TCP ports " + ports.join(", ") + " in the default zone.";
  }
  if (active.type === "ufw") {
    for (const port of ports) await requireSuccess(UFW, ["allow", port + "/tcp"]);
    return "UFW accepted TCP ports " + ports.join(", ") + ".";
  }
  return "Allow TCP ports " + ports.join(", ") + " in your host and cloud provider firewalls.";
}

const cloudFirewall = "Cloud firewalls and security groups are separate. Allow the same TCP ports there if needed.";

async function selinux() {
  const result = await command("getenforce", []);
  if (result.code === 0 && result.stdout.trim()) return result.stdout.trim();
  const enabled = await command("selinuxenabled", []);
  if (enabled.code === 0 || existsSync("/sys/fs/selinux/enforce")) return "Enabled";
  return "Disabled or unavailable";
}

async function relabel(paths, knownMode) {
  const mode = knownMode ?? await selinux();
  if (["Enforcing", "Permissive", "Enabled"].includes(mode)) await requireSuccess("restorecon", ["-R", ...paths]);
}

export function proxySnippets(domain, secret, selinuxEnabled) {
  return [
    "Caddy",
    `${domain} {
    reverse_proxy 127.0.0.1:7331 {
        header_up X-BeeZilla-Proxy ${secret}
        flush_interval -1
    }
}`,
    "nginx (inside the HTTPS server block)",
    `location / {
    proxy_pass http://127.0.0.1:7331;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-BeeZilla-Proxy "${secret}";
    proxy_buffering off;
    proxy_read_timeout 3600s;
    client_max_body_size 1g;
}`,
    "Apache / cPanel (inside the HTTPS virtual host)",
    `ProxyPreserveHost On
RequestHeader set X-Forwarded-Proto https
RequestHeader set X-BeeZilla-Proxy "${secret}"
ProxyPass / http://127.0.0.1:7331/ upgrade=websocket flushpackets=on timeout=3600
ProxyPassReverse / http://127.0.0.1:7331/`,
    "For cPanel, save the Apache snippet in /etc/apache2/conf.d/userdata/ssl/2_4/<user>/<domain>/beezilla.conf, then run /scripts/rebuildhttpdconf and reload Apache.",
    selinuxEnabled && "On SELinux, run sudo setsebool -P httpd_can_network_connect 1 to let nginx or Apache reach BeeZilla.",
  ].filter(Boolean);
}

async function installConfig(values) {
  const config = updateConfig(CONFIG, values, await accountId("-g"));
  await relabel([CONFIG]);
  return config;
}

async function digestFd(fd) {
  const hash = createHash("sha256");
  for await (const data of createReadStream(null, { fd, start: 0, autoClose: false })) hash.update(data);
  return hash.digest("hex");
}

function archiveInState(path) {
  const target = join(realpathSync(dirname(path)), basename(path));
  const state = existsSync(STATE) ? realpathSync(STATE) : STATE;
  const fromState = relative(state, target);
  return !isAbsolute(fromState) && fromState !== ".." && !fromState.startsWith(".." + sep);
}

function openBackupFile(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Choose a regular BeeZilla backup file.");
    return fd;
  } catch (err) {
    closeSync(fd);
    throw err;
  }
}

// Removes the file only if it is still the one that was opened; already gone is fine.
function removeSameFile(path, opened) {
  try {
    const current = lstatSync(path);
    if (opened.dev === current.dev && opened.ino === current.ino) rmSync(path);
  } catch (err) { if (err.code !== "ENOENT") throw err; }
}

async function backup(file, includeSecrets) {
  const name = resolve(file || "beezilla-backup-" + safeName(hostname()) + "-" + archiveTimestamp() + ".tar.gz");
  if (archiveInState(name)) throw new Error("Save the backup outside BeeZilla's state directory.");
  const fd = openSync(name, "wx+", 0o600);
  let complete = false;
  let stopped = false;
  try {
    await control("stop");
    stopped = true;
    let failure;
    let saved;
    try {
      await worker("archive", includeSecrets ? ["secrets"] : [], { stdio: ["ignore", fd, "pipe"] });
      const sha256 = await digestFd(fd);
      const size = fstatSync(fd).size;
      complete = true;
      saved = { file: name, size, sha256, includeSecrets };
    } catch (err) {
      failure = err;
    }
    // BeeZilla starts again whether or not the backup worked.
    try { await control("start"); } catch (err) {
      if (failure) throw new Error(failure.message + " " + err.message);
      throw new Error(err.message + " The backup is at " + name + ".");
    }
    if (failure) throw failure;
    return saved;
  } finally {
    const stat = fstatSync(fd);
    closeSync(fd);
    if (!complete) removeSameFile(name, stat);
    // If stop itself fails, the archive is untouched and no start was issued.
    if (stopped && !complete) process.stderr.write("The incomplete backup was discarded.\n");
  }
}

async function restore(file, includeSecrets) {
  const path = resolve(file);
  const insideState = archiveInState(path);
  const fd = insideState ? undefined : openBackupFile(path);
  let scratch;
  let old;
  let stopped = false;
  let installed = false;
  let keyChanged = false;
  let recoveryIncomplete = false;
  const keyFile = keyPath();
  let oldKey;
  let hadKey = false;
  let keyMode;
  const stamp = archiveTimestamp();
  const labels = [];
  try {
    scratch = mkdtempSync(join(dirname(STATE), "." + basename(STATE) + "-restore-"));
    const [uid, gid] = await Promise.all([accountId("-u"), accountId("-g")]);
    if (!uid || !gid) throw new Error("The beezilla service account is missing.");
    if (process.geteuid() === 0 && !TEST) chownSync(scratch, uid, gid);
    const result = JSON.parse(await worker("extract", [scratch, includeSecrets ? "secrets" : "state", ...(insideState ? [path] : [])], {
      stdio: [fd ?? "ignore", "pipe", "pipe"],
    }));
    await control("stop");
    stopped = true;
    if (existsSync(STATE)) {
      if (!lstatSync(STATE).isDirectory()) throw new Error("BeeZilla state must be a directory.");
      const previous = STATE + ".before-restore-" + stamp;
      if (existsSync(previous)) throw new Error("A previous restore already used " + previous + ".");
      renameSync(STATE, previous);
      old = previous;
    }
    renameSync(scratch, STATE);
    installed = true;
    labels.push(STATE);
    if (result.key) {
      hadKey = existsSync(keyFile);
      oldKey = readOptional(keyFile);
      keyMode = { uid: 0, gid, mode: 0o640 };
      writeAtomic(keyFile, result.key, keyMode);
      keyChanged = true;
      labels.push(keyFile);
    }
    await relabel(labels);
    await control("start");
    await waitAndReport(settings());
    return { savedState: old ?? null, restoredSecrets: keyChanged, healthy: true };
  } catch (err) {
    if (stopped) {
      try {
        if (installed) {
          await control("stop");
          renameSync(STATE, scratch);
        }
        if (old && existsSync(old)) renameSync(old, STATE);
        if (keyChanged) {
          if (hadKey) writeAtomic(keyFile, oldKey, keyMode);
          else rmSync(keyFile);
        }
        if (existsSync(STATE)) await relabel([STATE, ...(keyChanged && hadKey ? [keyFile] : [])]);
        await control("start");
      } catch (rollback) {
        recoveryIncomplete = true;
        throw new Error(err.message + " Restore recovery also failed. " + rollback.message +
          (old && existsSync(old) ? " The previous state remains at " + old + "." : "") +
          (scratch && existsSync(scratch) ? " The staged state remains at " + scratch + "." : ""));
      }
    }
    throw err;
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (!recoveryIncomplete && scratch && existsSync(scratch)) {
      try {
        await worker("clean", [scratch]);
        rmdirSync(scratch);
      } catch {
        console.error("Remove the unused restore directory with sudo after checking its contents, " + scratch + ".");
      }
    }
  }
}

async function firewallCheck(port) {
  const active = await firewall();
  if (active.type === "firewalld") {
    const direct = await command(FIREWALL, ["--query-port=" + port + "/tcp"]);
    if (direct.code === 0) return { ok: true, detail: "Firewalld allows TCP port " + port + " in the default zone." };
    if (port === 7331 && (await command(FIREWALL, ["--query-service=beezilla"])).code === 0) {
      return { ok: true, detail: "Firewalld allows the BeeZilla service in the default zone." };
    }
    const zone = await command(FIREWALL, ["--list-all"]);
    if (zone.code === 0 && /^\s*target:\s*ACCEPT\s*$/im.test(zone.stdout)) {
      return { ok: true, detail: "The firewalld default zone accepts unmatched inbound traffic." };
    }
    return { ok: false, detail: "The firewalld default zone does not list an allow rule for TCP port " + port + "." };
  } else if (active.type === "ufw") {
    const matching = active.status.split(/\r?\n/).map((line) =>
      /^\s*(\d+)(?::(\d+))?(?:\/tcp)?(?:\s+\(v6\))?\s+(ALLOW|DENY|REJECT)(?!\s+(?:OUT|FWD)\b)\s+/i.exec(line))
      .find((rule) => rule && Number(rule[1]) <= port && port <= Number(rule[2] ?? rule[1]));
    if (matching?.[3].toUpperCase() === "ALLOW") return { ok: true, detail: "UFW lists an allow rule for TCP port " + port + "." };
    if (matching) return { ok: false, detail: "UFW lists a blocking rule for TCP port " + port + "." };
    if (/^Default:\s*allow\s+\(incoming\)/im.test(active.status)) {
      return { ok: true, detail: "UFW defaults to allowing incoming traffic." };
    }
    return { ok: false, detail: "UFW is active and does not list an inbound allow rule for TCP port " + port + "." };
  }
  const tables = [
    ["nft", ["-j", "list", "ruleset"], (text) => text.trim() ? nftInputBlocked(JSON.parse(text), port) : null],
    ...["iptables", "ip6tables"].map((tool) => [tool, ["-S", "INPUT"], (text) => iptablesInputBlocked(text, port)]),
  ];
  let unverified = false;
  const allowed = [];
  for (const [tool, args, blocked] of tables) {
    const result = await command(tool, args);
    if (result.code === 127) continue;
    if (result.code !== 0) { unverified = true; continue; }
    try {
      const policy = blocked(result.stdout);
      if (policy === true) {
        return { ok: false, detail: tool + " has a restrictive input policy and no matching accept rule for TCP " + port + "." };
      }
      if (policy === false) allowed.push(tool);
    } catch { unverified = true; }
  }
  if (allowed.length && !unverified) {
    return { ok: true, detail: "Found TCP " + port + " accept rules for restrictive input policies in " + allowed.join(", ") + "." };
  }
  return { ok: true, detail: unverified ? "No blocking input policy was found. Some host rules could not be read."
    : "No host firewall blocks TCP " + port + "; cloud firewalls are separate." };
}

function checkDisk(path) {
  const fs = statfsSync(path);
  const bytes = fs.bavail * fs.bsize;
  return { ok: bytes >= GIB, detail: path + " has " + (bytes / GIB).toFixed(2) + " GiB free." };
}

async function glibc() {
  const libc = await command("getconf", ["GNU_LIBC_VERSION"]);
  let version = /^glibc\s+(\d+)\.(\d+)/.exec(libc.stdout);
  if (!version) {
    const ldd = await command("ldd", ["--version"]);
    version = /(?:GNU libc|glibc)[^\n]*?\s(\d+)\.(\d+)\s*$/im.exec(ldd.stdout);
  }
  if (!version) return { ok: false, detail: "glibc was not detected." };
  return {
    ok: Number(version[1]) > 2 || (version[1] === "2" && Number(version[2]) >= 28),
    detail: "glibc " + version[1] + "." + version[2] + ".",
  };
}

async function reachCloud() {
  const target = TEST && process.env.BZ_TEST_CLOUD_URL || "https://beezilla.net";
  try {
    const response = await fetch(target, { method: "HEAD", signal: AbortSignal.timeout(5000) });
    return { ok: response.ok, detail: "BeeZilla cloud returned HTTP " + response.status + "." };
  } catch { return { ok: false, detail: "BeeZilla cloud could not be reached." }; }
}

async function doctor(config, json) {
  const target = endpoint(config);
  const check = async (name, fix, run) => {
    try { return { name, fix, ...await run() }; }
    catch (err) { return { name, fix, ok: false, detail: err.message }; }
  };
  const health = probeHealth(target);
  const mode = selinux();
  const checks = await Promise.all([
    check("Service active", "Run sudo systemctl start beezilla and check sudo beezilla logs.", async () => {
      const state = await serviceState();
      return { ok: state === "active", detail: "Systemd reports " + state + "." };
    }),
    check("Listen address", "Check BZ_LISTEN, port conflicts, and sudo beezilla logs.", async () => ({
      ok: await probePort(target.listen), detail: "Configured address is " + target.address + ".",
    })),
    check("Gateway health", "Run sudo beezilla logs and repair the local runtime.", async () => ({
      ok: (await health).ok, detail: "Checked /_bz/health.",
    })),
    check("Firewall", "Check the active firewall and allow TCP port " + target.listen.port + " if remote access is needed.", () => firewallCheck(target.listen.port)),
    check("SELinux", "Inspect the reported AVCs and restore BeeZilla's file labels with restorecon.", async () => {
      const current = await mode;
      if (!program("ausearch") || current.startsWith("Disabled")) return { ok: true, detail: current + ". Recent AVC search is unavailable." };
      const audit = await command("ausearch", ["-m", "avc", "-ts", "recent"]);
      const denials = audit.stdout.split("\n").filter((line) => /beezilla/i.test(line));
      if (denials.length) return { ok: false, detail: current + ". Found " + denials.length + " recent BeeZilla AVC entries." };
      const readable = audit.code === 0 || (audit.code === 1 && /no matches/i.test(audit.stdout + audit.stderr));
      return { ok: readable, detail: current + (readable ? ". No recent BeeZilla AVC entries." : ". Could not read recent AVC entries.") };
    }),
    check("State disk", "Free at least 1 GiB on the state filesystem.", () => checkDisk(dirname(STATE))),
    check("Install disk", "Free at least 1 GiB on the installation filesystem.", () => checkDisk(existsSync(OPT) ? OPT : dirname(OPT))),
    check("Memory", "Provide at least 1 GiB of RAM.", () => ({ ok: totalmem() >= GIB, detail: (totalmem() / GIB).toFixed(2) + " GiB of RAM." })),
    check("glibc", "Use a Linux system with glibc 2.28 or newer.", glibc),
    check("Bundled Node", "Reinstall BeeZilla to restore its bundled Node 24.", async () => {
      const node = await command(join(OPT, "node/bin/node"), ["--version"]);
      return { ok: node.code === 0 && /^v24\./.test(node.stdout), detail: node.stdout.trim() || "The bundled Node could not run." };
    }),
    check("Secret key", "Restore the original secret key with owner root, group beezilla and mode 0640.", async () => {
      const encrypted = JSON.parse(await worker("key-state"));
      return { ok: encrypted, detail: encrypted ? "The service can read the key for encrypting saved credentials." : "The service cannot read a valid secret key." };
    }),
    check("Account credential", "Fix the secret key and run sudo beezilla connect to save a fresh encrypted credential.",
      async () => JSON.parse(await worker("account-credential"))),
    check("TLS certificate", "Check sudo beezilla logs and renew or correct the configured TLS certificate.", async () => {
      if (!target.secure) return { ok: true, detail: target.mode === "proxy" ? "TLS terminates at the configured reverse proxy." : "TLS is off by configuration." };
      const peer = (await health).certificate;
      if (!peer) return { ok: false, detail: "The configured listener did not present a certificate." };
      const cert = certificateDetails(peer);
      const now = Date.now();
      return {
        ok: Date.parse(cert.validFrom) <= now && Date.parse(cert.expiresAt) > now
          && !(target.mode === "letsencrypt" && cert.selfSigned),
        detail: (cert.selfSigned ? "Self-signed. " : "") + "Expires " + cert.expiresAt + ".",
      };
    }),
    check("Package config", "Compare the saved package config with beezilla.conf and merge the needed settings.", () => {
      const pending = readdirSync(ETC).filter((name) => /\.(?:rpmnew|dpkg-dist)$/.test(name));
      return { ok: pending.length === 0, detail: pending.length ? "Pending config files include " + pending.join(", ") + "." : "No pending .rpmnew or .dpkg-dist files." };
    }),
    check("BeeZilla cloud", "Check DNS and outbound HTTPS access to beezilla.net.", reachCloud),
  ]);
  const runtime = await asService(process.execPath, [LEGACY, "doctor"], { stdio: json ? ["ignore", "pipe", "pipe"] : "inherit" });
  const result = {
    name: "Runtime doctor", ok: runtime.code === 0, detail: "Local runtime doctor exited " + runtime.code + ".",
    fix: "Repair the failing runtime checks printed by the local doctor.",
  };
  const results = [...checks, result];
  if (json) show(true, { checks: results, runtime: runtime.stdout }, []);
  else for (const { name, ok, detail, fix } of results) console.log((ok ? "✓ " : "✗ ") + name + ". " + detail + (ok ? "" : " " + fix));
  return results.every(({ ok }) => ok) ? 0 : 1;
}

async function installedFormat() {
  if ((await command("rpm", ["-q", "beezilla"])).code === 0) return "rpm";
  const deb = await command("dpkg-query", ["-W", "-f=${db:Status-Status}", "beezilla"]);
  if (deb.code === 0 && deb.stdout.trim() === "installed") return "deb";
  return "tar";
}

async function downloadPackage(file, path) {
  const response = await fetch(file.url, { cache: "no-store", signal: AbortSignal.timeout(15 * 60_000) });
  if (!response.ok || !response.body) throw new Error("Could not download " + file.name + " (HTTP " + response.status + ").");
  const hash = createHash("sha256");
  let size = 0;
  await pipeline(Readable.fromWeb(response.body), new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;
      if (file.size !== undefined && size > file.size) callback(new Error("The download exceeded its announced size."));
      else { hash.update(chunk); callback(null, chunk); }
    },
  }), createWriteStream(path, { flags: "wx", mode: 0o600 }));
  if (hash.digest("hex") !== file.sha256 || (file.size !== undefined && size !== file.size)) {
    throw new Error("The downloaded package failed its SHA-256 or size check.");
  }
}

async function installUpdate() {
  // Recheck the feed as root. A service-writable cache never supplies a root
  // package URL or checksum. The download stays in a root-owned directory.
  const state = await createUpdates({ feedUrl: installedFeed(), installedVersion: version() }).check();
  if (!state.available) return state;
  const format = await installedFormat();
  const machine = { x64: "x86_64", arm64: "aarch64" }[arch()];
  const file = state.files.find((entry) => entry.format === format && entry.arch === machine);
  if (!file) throw new Error("The release has no " + format + " package for " + (machine ?? arch()) + ".");
  const work = mkdtempSync(join(tmpdir(), "beezilla-update-"));
  try {
    const path = join(work, file.name);
    await downloadPackage(file, path);
    if (format === "rpm") {
      const manager = ["dnf", "yum", "zypper"].find(program);
      if (!manager) throw new Error("Install dnf, yum, or zypper to update the RPM.");
      const args = manager === "zypper" ? ["--non-interactive", "install", path] : ["-y", "install", path];
      await requireSuccess(manager, args, { stdio: ["inherit", 2, 2] });
    } else if (format === "deb") {
      await requireSuccess("apt-get", ["-y", "-o", "Dpkg::Options::=--force-confdef",
        "-o", "Dpkg::Options::=--force-confold", "install", path], {
        stdio: ["ignore", 2, 2],
        env: { ...process.env, DEBIAN_FRONTEND: "noninteractive", NEEDRESTART_MODE: "a", NEEDRESTART_SUSPEND: "1" },
      });
    } else {
      let installer = join(OPT, "app/linux/install.sh");
      if (!existsSync(installer)) {
        // Older tarball installations lack install.sh. The verified release
        // tarball contains its installer as a top-level companion to opt/.
        const member = "beezilla-" + state.available + "-linux-" + machine + "/install.sh";
        installer = join(work, "install.sh");
        const fd = openSync(installer, "wx", 0o600);
        try { await requireSuccess("tar", ["-xOzf", path, member], { stdio: ["ignore", fd, "pipe"] }); }
        finally { closeSync(fd); }
      }
      writeFileSync(join(work, "linux.json"), JSON.stringify({ version: state.available, files: [file] }), { mode: 0o600 });
      await requireSuccess("sh", [installer, "--version", state.available, "--yes", "--format", "tar", "--from-dir", work], { stdio: ["inherit", 2, 2] });
    }
    await waitAndReport(settings());
    const installed = version();
    if (installed !== state.available) throw new Error("BeeZilla is healthy, but VERSION still reports " + installed + ".");
    return { ...state, installed, applied: true };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function configureTls(values, args) {
  const [mode] = args;
  if (!TLS_MODES.includes(mode)) usage("Choose self-signed, letsencrypt, proxy, files, or off for TLS.");
  const config = settings();
  const domains = [...new Set(values.domain ?? [])].map((domain) => domain.toLowerCase().replace(/\.$/, ""));
  if (domains.some((domain) => !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain) || domain.length > 253)) {
    usage("Each --domain must be a DNS name, such as beezilla.example.org.");
  }
  if ((values.email || values.staging || values["open-firewall"]) && mode !== "letsencrypt") {
    usage("Use --email, --staging, and --open-firewall with TLS mode letsencrypt.");
  }
  if ((values.cert || values.key) && mode !== "files") usage("Use --cert and --key with TLS mode files.");
  const next = { BZ_TLS: mode };
  if (domains.length || mode === "letsencrypt") next.BZ_PUBLIC_HOSTS = domains.join(",");
  const lines = [];
  if (mode === "letsencrypt") {
    if (values.email !== undefined && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.email)) usage("Pass a valid email address to --email.");
    next.BZ_LISTEN = ":443";
    next.BZ_ACME_STAGING = values.staging ? "1" : "0";
    if (values.email) next.BZ_ACME_EMAIL = values.email;
    if (!domains.length) {
      const canonical = URL.parse(config.BZ_PUBLIC_URL ?? "");
      if (canonical && !isIP(canonical.hostname.replace(/^\[|\]$/g, ""))) {
        next.BZ_PUBLIC_URL = "";
        lines.push("Cleared the canonical public URL so Let's Encrypt can select the server's public IP address.");
      }
      lines.push("Let's Encrypt will request a short-lived certificate for the server's public IP address.");
    }
    lines.push("Ports 80 and 443 must be reachable from the internet.",
      values["open-firewall"] ? null : "Use --open-firewall to allow TCP ports 80 and 443 on this host.", cloudFirewall);
  } else if (mode === "proxy") {
    next.BZ_LISTEN = "127.0.0.1:7331";
    // Keep a provisioned secret when reprinting snippets for deployed proxies.
    next.BZ_PROXY_SECRET = /^[a-f0-9]{64}$/i.test(config.BZ_PROXY_SECRET ?? "")
      ? config.BZ_PROXY_SECRET : randomBytes(32).toString("hex");
  } else if (mode === "off") {
    if (!loopbackHost(parseListen(config.BZ_LISTEN?.trim() || ":7331").host) && config.BZ_ALLOW_PLAIN_HTTP !== "1") {
      next.BZ_LISTEN = "127.0.0.1:7331";
      lines.push("Plain HTTP is configured on loopback.");
    }
  } else if (mode === "files") {
    const cert = values.cert || config.BZ_TLS_CERT;
    const key = values.key || config.BZ_TLS_KEY;
    if (!cert || !key) usage("Pass both --cert and --key in files mode.");
    next.BZ_TLS_CERT = resolve(cert);
    next.BZ_TLS_KEY = resolve(key);
  }
  const applied = await installConfig(next);
  if (mode === "letsencrypt" && values["open-firewall"]) lines.push(await openFirewall([80, 443]));
  await control("restart");
  const certificate = await waitAndReport(applied);
  if (mode === "proxy") {
    const domain = domains[0] || URL.parse(config.BZ_PUBLIC_URL ?? "")?.hostname || "beezilla.example.org";
    lines.push(...proxySnippets(domain, applied.BZ_PROXY_SECRET, !(await selinux()).startsWith("Disabled")));
  }
  if (mode === "letsencrypt" && certificate?.selfSigned) lines.push("The listener is using a self-signed certificate while ACME issuance is pending.");
  show(values.json, { mode, listen: endpoint(applied).address, healthy: true, certificate, instructions: lines.filter(Boolean) },
    ["BeeZilla answered /_bz/health with TLS mode " + mode + ".", ...lines]);
}

async function logs(values) {
  if (values.lines !== undefined && !/^[1-9]\d{0,5}$/.test(values.lines)) usage("Pass a line count from 1 through 999999 to -n.");
  if (values.json && values.follow) usage("Use --json without -f.");
  const lines = values.lines ?? "50";
  const args = ["-u", "beezilla", "-n", lines, "--no-pager"];
  const available = await command(JOURNAL, args);
  if (available.code === 0 && !/no journal files|-- no entries --/i.test(available.stdout + available.stderr)) {
    if (values.follow) return (await command(JOURNAL, [...args, "-f"], { stdio: "inherit" })).code;
    if (values.json) show(true, { source: "journal", lines: available.stdout.trimEnd().split("\n").filter(Boolean) }, []);
    else process.stdout.write(available.stdout);
    return 0;
  }
  const fallback = await worker("logs", [lines, ...(values.follow ? ["follow"] : [])], values.follow ? { stdio: "inherit" } : {});
  if (values.json) show(true, { source: "gateway", lines: fallback.trimEnd().split("\n").filter(Boolean) }, []);
  else if (!values.follow) process.stdout.write(fallback);
  return 0;
}

async function runInternal([action, ...args]) {
  switch (action) {
    case "setup": console.log(JSON.stringify(await setup(args[0] === "rotate"))); break;
    case "password": await resetPassword(args[0] === "stdin"); break;
    case "status": console.log(JSON.stringify(await ownerState())); break;
    case "account-connect": await accountWorker("connect"); break;
    case "account-disconnect": await accountWorker("disconnect"); break;
    case "account-credential": {
      const config = settings();
      console.log(JSON.stringify(accountCredentialDiagnostic({
        stateDir: GATEWAY, cipher: storedCipher(config),
        allowPlaintextKeys: (process.env.BZ_ALLOW_PLAINTEXT_KEYS ?? config.BZ_ALLOW_PLAINTEXT_KEYS) === "1",
      })));
      break;
    }
    case "key-state": console.log(JSON.stringify(storedCipher(settings()).encrypted)); break;
    case "archive": await writeBackup({ stateDir: STATE, keyFile: args[0] === "secrets" ? keyPath() : null, output: process.stdout }); break;
    case "extract": {
      const fd = args[2] ? openBackupFile(args[2]) : undefined;
      let key;
      try {
        key = await extractBackup(fd === undefined ? process.stdin : createReadStream(null, { fd, autoClose: false }), args[0]);
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
      console.log(JSON.stringify({ key: args[1] === "secrets" ? key : undefined }));
      break;
    }
    case "clean":
      for (const name of readdirSync(args[0])) rmSync(join(args[0], name), { recursive: true, force: true });
      break;
    case "logs": {
      const path = join(GATEWAY, "gateway.log");
      if (!existsSync(path)) throw new Error("The journal and the BeeZilla gateway log are unavailable.");
      const result = await command("tail", ["-n", args[0], ...(args[1] === "follow" ? ["-F"] : []), path],
        args[1] === "follow" ? { stdio: "inherit" } : {});
      if (result.code !== 0) throw new Error("The gateway log could not be read.");
      process.stdout.write(result.stdout);
      break;
    }
    case "check": console.log(JSON.stringify(await updates().check())); break;
    case "cached-update": console.log(JSON.stringify(updates().status())); break;
    default: usage("Unknown BeeZilla service operation.");
  }
  return 0;
}

async function main([verb = "help", ...args]) {
  if (verb === "--help" || verb === "-h") verb = "help";
  if (verb === "--version") verb = "version";
  const service = UID !== 0 && UID === await accountId("-u");
  if (UID !== 0 && !service) {
    console.error("Run `sudo beezilla " + (verb.replace(/[^a-zA-Z0-9_-]/g, "") || "help") + "`.");
    return 1;
  }
  if (verb === "--internal") {
    if (!service) throw new Error("BeeZilla state operations require the beezilla service user.");
    return runInternal(args);
  }
  if (LEGACY_VERBS.includes(verb) || !Object.hasOwn(HELP, verb)) {
    const result = await asService(process.execPath, [LEGACY, verb, ...args], { stdio: "inherit" });
    return [0, 2].includes(result.code) ? result.code : 1;
  }
  switch (verb) {
    case "help": {
      const { values } = options(args);
      show(values.json, HELP, ["BeeZilla commands", ...Object.entries(HELP).map(([name, detail]) => "  " + name.padEnd(10) + detail)]);
      return 0;
    }
    case "version": {
      const { values } = options(args);
      const current = version();
      show(values.json, { version: current }, ["BeeZilla " + current + "."]);
      return 0;
    }
    case "setup": {
      const { values } = options(args, { "new-code": { type: "boolean" } });
      const result = JSON.parse(await worker("setup", values["new-code"] ? ["rotate"] : []));
      if (result.owner) show(values.json, result, ["An owner is already set up. Run beezilla password to reset the owner password."]);
      else show(values.json, result, [
        "Set up BeeZilla with one of these links.", ...result.urls, result.tunnel,
        "Setup code: " + result.code, "Code expires " + result.expiresAt + ".",
        result.fingerprint && "Server certificate fingerprint: " + result.fingerprint, result.fingerprint && CHECK_FINGERPRINT,
      ]);
      return 0;
    }
    case "password": {
      const { values } = options(args, { stdin: { type: "boolean" } });
      const result = await asService(process.execPath, [CLI, "--internal", "password", ...(values.stdin ? ["stdin"] : [])],
        { stdio: "inherit" });
      if (result.code !== 0) return result.code === 2 ? 2 : 1;
      show(values.json, { reset: true, sessionsRevoked: true }, ["Owner password reset. Every browser was signed out."]);
      return 0;
    }
    case "status": {
      const { values } = options(args);
      const target = endpoint(settings());
      const service = await serviceState();
      const [data, live] = await Promise.all([worker("status").then(JSON.parse),
        service === "active" && target.secure ? probeHealth(target) : null]);
      const certificate = live?.certificate ? certificateDetails(live.certificate) : data.certificate;
      const urls = ownerLinks(target).urls.map((url) => new URL(url).origin);
      const current = version();
      const result = { ...data, service, version: current, listen: target.address, urls, tls: target.mode, certificate };
      show(values.json, result, [
        "Systemd reports " + service + ".",
        "BeeZilla " + current + " is configured for " + target.address + " with TLS mode " + target.mode + ".",
        ...urls, target.secure && (certificate ? "Certificate expires " + certificate.expiresAt + "." : "The certificate is unavailable."),
        data.owner ? "Owner setup is complete." : "Owner setup is pending.",
        data.connection.state === "connected" ? "Connected to BeeZilla as " +
          (data.connection.account.name || data.connection.account.email || "your account") + "."
          : data.connection.lastError || "No BeeZilla account is connected.",
        data.account.state === "needs sign-in" ? "BeeZilla inference needs a fresh account connection."
          : data.account.state === "none" ? "No inference key is configured."
            : data.account.key ? "Inference uses " + data.account.state + " (" + data.account.provider + ", " + data.account.key + ")."
              : "Inference uses the BeeZilla account.",
        data.updates.available ? "BeeZilla " + data.updates.available + " is available."
          : data.updates.checkedAt ? "No newer BeeZilla release was available at the last check." : "Updates have not been checked. Run beezilla update.",
        "Local data uses " + data.dataBytes.toLocaleString("en-US") + " bytes.",
      ]);
      return 0;
    }
    case "connect":
    case "disconnect": {
      options(args);
      if (args.includes("--json")) usage("Use beezilla " + verb + " without --json for account operations.");
      return manageAccount(verb);
    }
    case "logs": {
      const { values } = options(args, { follow: { type: "boolean", short: "f" }, lines: { type: "string", short: "n" } });
      return logs(values);
    }
    case "listen": {
      const { values, positionals: [address] } = options(args, { "open-firewall": { type: "boolean" } }, 1);
      if (!address) usage("Use beezilla listen <address> [--open-firewall].");
      if (!rootOnly(verb)) return 1;
      let target;
      try { target = parseListen(address); } catch (err) { usage(err.message); }
      const config = settings();
      const { mode } = endpoint(config);
      if (mode === "letsencrypt" && (target.host || target.port !== 443)) usage("Let's Encrypt uses :443. Change TLS mode to configure another address.");
      if ((mode === "proxy" || (mode === "off" && config.BZ_ALLOW_PLAIN_HTTP !== "1")) && !loopbackHost(target.host)) {
        usage("Use a loopback address with the current TLS mode.");
      }
      await installConfig({ BZ_LISTEN: address });
      await control("restart");
      const instructions = [];
      if (values["open-firewall"]) instructions.push(await openFirewall(mode === "letsencrypt" ? [80, 443] : [target.port]));
      instructions.push(cloudFirewall);
      const state = await serviceState();
      show(values.json, { listen: address, service: state, instructions },
        ["Configured BeeZilla to listen on " + address + ". Systemd reports " + state + ".", ...instructions]);
      return 0;
    }
    case "tls": {
      const { values, positionals } = options(args, {
        domain: { type: "string", multiple: true }, email: { type: "string" }, cert: { type: "string" },
        key: { type: "string" }, staging: { type: "boolean" }, "open-firewall": { type: "boolean" },
      }, 1);
      if (!rootOnly(verb)) return 1;
      await configureTls(values, positionals);
      return 0;
    }
    case "backup": {
      const { values, positionals: [file] } = options(args, { "include-secrets": { type: "boolean" } }, 1);
      if (!rootOnly(verb)) return 1;
      const result = await backup(file, Boolean(values["include-secrets"]));
      show(values.json, result, ["Saved " + result.file + " (" + result.size.toLocaleString("en-US") + " bytes).",
        "SHA-256 " + result.sha256 + ".", result.includeSecrets && "This backup unlocks saved API keys. Keep it private."]);
      return 0;
    }
    case "restore": {
      const { values, positionals: [file] } = options(args, { "include-secrets": { type: "boolean" } }, 1);
      if (!file) usage("Use beezilla restore <file> [--include-secrets].");
      if (!rootOnly(verb)) return 1;
      const result = await restore(file, Boolean(values["include-secrets"]));
      show(values.json, result, ["BeeZilla state was restored and /_bz/health answered.",
        result.savedState && "Previous state is at " + result.savedState + ".",
        result.restoredSecrets && "Restored the secret key that unlocks saved API keys."]);
      return 0;
    }
    case "doctor": {
      const { values } = options(args);
      if (!rootOnly(verb)) return 1;
      return doctor(settings(), values.json);
    }
    case "update": {
      const { values } = options(args, { apply: { type: "boolean" } });
      if (values.apply && !rootOnly(verb)) return 1;
      let result;
      let failure;
      try {
        result = values.apply ? await installUpdate() : JSON.parse(await worker("check"));
      } catch (err) {
        failure = err;
        result = JSON.parse(await worker("cached-update").catch(() => JSON.stringify({ installed: version(), available: null })));
      }
      show(values.json, failure ? { ...result, error: failure.message } : result, [
        "Installed BeeZilla " + result.installed + ".",
        result.applied ? "Update applied and the gateway answered /_bz/health."
          : result.available ? (failure ? "Last cached update was BeeZilla " : "Available update is BeeZilla ") + result.available + "."
            : !failure && "No newer stable release is available.",
        failure && failure.message,
      ]);
      return failure ? 1 : 0;
    }
    default: usage("Unknown BeeZilla command.");
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = err.exitCode ?? 1;
  }
}

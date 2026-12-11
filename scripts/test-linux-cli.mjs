#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { arch } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { createKeyFile, loadCipher } from "../linux/gateway/cipher.mjs";
import { createOwnerStore } from "../linux/gateway/owner.mjs";
import { createTls } from "../linux/gateway/tls.mjs";
import { createUpdates } from "../linux/gateway/updates.mjs";
import { saveInference } from "./lib/inference.mjs";
import { readConfig } from "../linux/cli/system.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const cacheRoot = join(root, "linux/.cache");
mkdirSync(cacheRoot, { recursive: true });
const scratch = mkdtempSync(join(cacheRoot, "test-cli-"));
const bins = join(scratch, "bin");
const etc = join(scratch, "etc");
const opt = join(scratch, "opt");
const state = join(scratch, "state");
const data = join(state, "data");
const gateway = join(state, "gateway");
const conf = join(etc, "beezilla.conf");
const keyFile = join(etc, "secret.key");
const journalPath = join(scratch, "commands.log");
const cli = join(root, "linux/cli.mjs");
const machine = { arm64: "aarch64", x64: "x86_64" }[arch()];
const archivePath = join(scratch, "backup.tar.gz");
const archiveSecret = join(scratch, "backup-with-key.tar.gz");
const fixture = Buffer.from("BeeZilla package fixture\n");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const mode = (path) => statSync(path).mode & 0o777;
const log = () => existsSync(journalPath) ? readFileSync(journalPath, "utf8").trim().split("\n").filter(Boolean).map((line) => line.split("\t")) : [];
let failures = 0;
let savedOwner;

async function check(name, task) {
  try {
    await task();
    console.log("PASS  " + name);
  } catch (err) {
    failures++;
    console.error("FAIL  " + name + " — " + (err.stack || err.message));
  }
}

for (const path of [bins, etc, data, gateway, join(opt, "node/bin")]) mkdirSync(path, { recursive: true, mode: 0o700 });
writeFileSync(join(opt, "VERSION"), "0.3.7\n");
createKeyFile(keyFile);
const originalKey = readFileSync(keyFile, "utf8");
writeFileSync(join(gateway, "gateway.log"), "gateway first line\ngateway second line\n", { mode: 0o600 });
const shim = join(bins, "shim");
writeFileSync(shim, [
  "#!/bin/sh",
  'name=${0##*/}',
  'line=$name',
  'for arg do line="$line\t$arg"; done',
  'printf "%s\\n" "$line" >> "$FIXTURE_COMMAND_LOG"',
  'case "$name" in',
  '    id) if [ "$1" = -u ]; then echo 991; else echo 992; fi ;;',
  '    runuser) shift 3; exec "$@" ;;',
  '    systemctl) if [ "$1" = is-active ]; then echo "${FIXTURE_SERVICE:-active}"; [ "${FIXTURE_SERVICE:-active}" = active ] || exit 3; fi ;;',
  '    firewall-cmd)',
  '      case "$1" in',
  '        --state) [ "$FIXTURE_FIREWALL" = firewalld ] || exit 252; echo running ;;',
  '        --query-port=*) [ "$1" = "--query-port=$FIXTURE_FIREWALL_PORT/tcp" ] ;;',
  '        --query-service=beezilla) [ "$FIXTURE_FIREWALL_SERVICE" = yes ] ;;',
  '        --list-all) [ -z "$FIXTURE_FIREWALL_TARGET" ] || printf "  target: %s\\n" "$FIXTURE_FIREWALL_TARGET" ;;',
  '      esac ;;',
  '    ufw) if [ "$FIXTURE_FIREWALL" = ufw ]; then echo "Status: active"; printf "%s\\n" "$FIXTURE_UFW_RULES"; else echo "Status: inactive"; fi ;;',
  '    nft) [ -n "$FIXTURE_NFT" ] || exit 127; printf "%s\\n" "$FIXTURE_NFT" ;;',
  '    iptables) [ -n "$FIXTURE_IPTABLES" ] || exit 127; printf "%s\\n" "$FIXTURE_IPTABLES" ;;',
  '    ip6tables) [ -n "$FIXTURE_IP6TABLES" ] || exit 127; printf "%s\\n" "$FIXTURE_IP6TABLES" ;;',
  '    journalctl) [ -z "$FIXTURE_NO_JOURNAL" ] || exit 1; echo "fixture journal line" ;;',
  '    getenforce) echo Enforcing ;;',
  '    ausearch) echo "<no matches>"; exit 1 ;;',
  '    getconf) echo "glibc 2.34" ;;',
  '    node) echo v24.24.0 ;;',
  '    rpm) [ "$FIXTURE_FORMAT" = rpm ] || exit 1 ;;',
  '    dpkg-query) [ "$FIXTURE_FORMAT" = deb ] || exit 1; echo installed ;;',
  '    apt-get)',
  '      [ "$DEBIAN_FRONTEND:$NEEDRESTART_MODE:$NEEDRESTART_SUSPEND" = noninteractive:a:1 ] || exit 4',
  '      if IFS= read -r unexpected; then exit 5; fi',
  '      echo 0.4.0 > "$BZ_OPT_DIR/VERSION" ;;',
  '    dnf) echo 0.4.0 > "$BZ_OPT_DIR/VERSION" ;;',
  'esac',
  "",
].join("\n"), { mode: 0o755 });
for (const name of ["id", "runuser", "systemctl", "firewall-cmd", "ufw", "journalctl", "getenforce",
  "ausearch", "restorecon", "getconf", "rpm", "dpkg-query", "dnf", "apt-get", "nft", "iptables", "ip6tables"]) symlinkSync(shim, join(bins, name));
symlinkSync(shim, join(opt, "node/bin/node"));

let manifest;
let packageBytes = fixture;
const requests = [];
const deviceCredential = "bzd_cli_device_fixture";
const cloudAccount = { name: "Fixture Account", email: "fixture@example.test" };
let disconnectCalls = 0;
const http = createServer(async (req, res) => {
  requests.push({ url: req.url, cache: req.headers["cache-control"], method: req.method });
  if (req.url.startsWith("/linux.json")) {
    res.setHeader("content-type", "application/json");
    return res.end(JSON.stringify(manifest));
  }
  if (req.url === "/_bz/health" || req.url === "/cloud") return res.end('{"ok":true}');
  if (req.url.startsWith("/api/device/")) {
    for await (const _ of req) { /* The fake cloud consumes the request before replying. */ }
    const token = req.headers.authorization === "Bearer " + deviceCredential;
    let answer;
    if (req.url === "/api/device/code") answer = {
      device_code: "cli_fixture_code", user_code: "BEEZ-1234", verification_uri: feed + "/device",
      verification_uri_complete: feed + "/device?code=BEEZ-1234", expires_in: 600, interval: 1,
    };
    else if (req.url === "/api/device/token") answer = { credential: deviceCredential, account: cloudAccount, grant_id: "cli-fixture-grant" };
    else if (req.url === "/api/device/mint" && token) answer = {
      ok: true, account: cloudAccount, inference: { ok: true, token: "bz1.cli.fixture", expiresInSeconds: 3600, baseUrl: feed + "/inference" },
      search: { ok: false, notDeployed: true }, music: { ok: false, notDeployed: true },
    };
    else if (req.url === "/api/device/disconnect" && token) {
      disconnectCalls++;
      answer = { ok: true };
    }
    res.writeHead(answer ? 200 : 401, { "content-type": "application/json" });
    return res.end(JSON.stringify(answer ?? { ok: false, code: "device_revoked" }));
  }
  if (/\.(?:rpm|deb|tar\.gz)$/.test(req.url)) return res.end(packageBytes);
  res.writeHead(404).end();
});
const tls = createTls({ stateDir: state, listen: { host: "127.0.0.1", port: 7331 }, ips: [] });
const https = createSecureServer(tls.options(), (req, res) => {
  if (req.url === "/_bz/health") res.end('{"ok":true}');
  else res.writeHead(404).end();
});

async function start(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

const httpPort = await start(http);
const httpsPort = await start(https);
const feed = "http://127.0.0.1:" + httpPort;
const defaults = {
  ...process.env,
  PATH: bins + ":" + process.env.PATH, TMPDIR: scratch,
  BZ_TEST: "1", BZ_FAKE_UID: "0", BZ_ETC_DIR: etc, BZ_STATE_DIR: state, BZ_OPT_DIR: opt,
  BZ_SYSTEMCTL: join(bins, "systemctl"), BZ_JOURNALCTL: join(bins, "journalctl"),
  BZ_FIREWALL_CMD: join(bins, "firewall-cmd"), BZ_UFW: join(bins, "ufw"),
  BZ_LINUX_FEED_URL: feed, BZ_TEST_CLOUD_URL: feed + "/cloud",
  FIXTURE_COMMAND_LOG: journalPath,
};
const files = (version, format = "rpm") => {
  const name = format === "tar" ? "beezilla-" + version + "-linux-" + machine + ".tar.gz"
    : format === "deb" ? "beezilla_" + version + "-1_" + (machine === "x86_64" ? "amd64" : "arm64") + ".deb"
      : "beezilla-" + version + "-1." + machine + ".rpm";
  return [{ name, arch: machine, format, size: packageBytes.length, sha256: sha256(packageBytes), url: feed + "/" + name }];
};
const setConfig = (lines) => writeFileSync(conf, lines.join("\n") + "\n", { mode: 0o640 });
const readSettings = () => readConfig(readFileSync(conf, "utf8"));
const owner = () => createOwnerStore({ stateDir: gateway });
const expectedPassword = "purple bees build tall hives";
const newPassword = "these gardens grow after the morning rain";

async function run(args, { code = 0, input = "", env = {} } = {}) {
  const child = spawn(process.execPath, [cli, ...args], { env: { ...defaults, ...env }, stdio: "pipe", cwd: scratch });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.stdin.on("error", (err) => { if (err.code !== "EPIPE") throw err; });
  child.stdin.end(input);
  const timer = setTimeout(() => child.kill("SIGKILL"), 180_000);
  try {
    const [actual] = await once(child, "close");
    assert.equal(actual, code, args.join(" ") + "\n" + stdout + stderr);
    return { stdout, stderr, json: () => JSON.parse(stdout) };
  } finally { clearTimeout(timer); }
}

try {
  setConfig(["# BeeZilla test", "BZ_TLS=self-signed", "BZ_LISTEN=127.0.0.1:" + httpsPort]);
  await check("setup prints the HTTPS link, code, expiry, and live fingerprint, and rotation invalidates the old code", async () => {
    const first = await run(["setup"]);
    const code = /^Setup code: ([A-Z2-9-]+)$/m.exec(first.stdout)?.[1];
    assert.ok(code);
    assert.ok(first.stdout.includes("https://localhost:" + httpsPort + "/_bz/setup#code=" + code));
    assert.ok(first.stdout.includes(tls.fingerprint()));
    assert.match(first.stdout, /Code expires \d{4}-/);
    const rotated = (await run(["setup", "--new-code", "--json"])).json();
    assert.notEqual(rotated.code, code);
    assert.equal(rotated.fingerprint, tls.fingerprint());
    assert.equal(owner().checkSetupCode(code).ok, false);
    assert.equal(owner().checkSetupCode(rotated.code).ok, true);
    savedOwner = await owner().completeSetup({ code: rotated.code, password: expectedPassword });
    assert.ok(await owner().verifySession(savedOwner.id));
    assert.match((await run(["setup"])).stdout, /already set up.*beezilla password/i);
    assert.ok(log().some((line) => line[0] === "runuser" && line.slice(1, 4).join(" ") === "-u beezilla --"));
  });

  await check("password --stdin rejects a short password and revokes every session after reset", async () => {
    const extra = await owner().signIn({ password: expectedPassword });
    const rejected = await run(["password", "--stdin"], { code: 1, input: "short\n" });
    assert.match(rejected.stderr, /at least 15/);
    assert.ok(await owner().verifySession(savedOwner.id));
    assert.match((await run(["password", "--stdin"], { input: newPassword + "\nignored\n" })).stdout, /every browser was signed out/i);
    assert.equal(await owner().verifySession(savedOwner.id), null);
    assert.equal(await owner().verifySession(extra.id), null);
    assert.equal(await owner().verifyPassword(newPassword), true);
    assert.equal(await owner().verifyPassword(expectedPassword), false);
  });

  await check("status reports service, certificate, owner, redacted encrypted key, data and version", async () => {
    const key = "fixture-secret-key-9527";
    saveInference(data, { provider: "byok", key }, loadCipher({ keyFile }));
    const result = await run(["status", "--json"]);
    const status = result.json();
    assert.equal(status.service, "active");
    assert.equal(status.version, "0.3.7");
    assert.equal(status.tls, "self-signed");
    assert.equal(status.certificate.fingerprint, tls.fingerprint());
    assert.equal(status.owner, true);
    assert.equal(status.account.state, "own key");
    assert.equal(status.account.provider, "byok");
    assert.match(status.account.key, /fix.*9527/);
    assert.ok(status.dataBytes > 0);
    assert.ok(!result.stdout.includes(key));
  });

  await check("logs passes journal options and falls back to the gateway log", async () => {
    assert.match((await run(["logs", "-f", "-n", "2"])).stdout, /fixture journal line/);
    assert.ok(log().some((line) => line[0] === "journalctl" && line.join(" ").includes("-u beezilla -n 2") && line.includes("-f")));
    const result = (await run(["logs", "-n", "1", "--json"], { env: { FIXTURE_NO_JOURNAL: "1" } })).json();
    assert.deepEqual(result, { source: "gateway", lines: ["gateway second line"] });
  });

  await check("listen preserves comments and assignments, rejects invalid addresses, and requires the firewall flag", async () => {
    const before = "# keep this exactly\r\nBZ_TLS=self-signed\r\n# BZ_LISTEN=:42\r\n  BZ_LISTEN = \"localhost:7331\"\r\nOTHER='with # hash'\r\n";
    writeFileSync(conf, before);
    const started = log().length;
    for (const bad of ["127.0.0.1:0", "1.2.3.4:65536", "[bad]:7331", "2001:db8::1:42", "host:7\nBZ_TLS=off"]) {
      await run(["listen", bad, "--open-firewall"], { code: 2 });
    }
    assert.equal(readFileSync(conf, "utf8"), before);
    assert.equal(log().slice(started).filter(([name]) => name === "systemctl" || name === "firewall-cmd").length, 0);
    const configured = await run(["listen", "[::1]:7331"], { env: { FIXTURE_FIREWALL: "firewalld" } });
    assert.match(configured.stdout, /cloud firewalls.*separate/i);
    assert.equal(readFileSync(conf, "utf8"), before.replace('  BZ_LISTEN = "localhost:7331"', "BZ_LISTEN=[::1]:7331"));
    assert.equal(log().slice(started).filter(([name]) => name === "firewall-cmd").length, 0);
    setConfig(["# BZ_LISTEN=:9000", "OTHER=value"]);
    await run(["listen", ":7443"]);
    assert.equal(readFileSync(conf, "utf8"), "# BZ_LISTEN=:9000\nOTHER=value\nBZ_LISTEN=:7443\n");
  });

  await check("listen opens ports only through the active firewall and explains manual rules", async () => {
    for (const type of ["firewalld", "ufw", "none"]) {
      const offset = log().length;
      const result = await run(["listen", ":7444", "--open-firewall"], { env: { FIXTURE_FIREWALL: type } });
      const actions = log().slice(offset).filter((args) => args.some((arg) => /add-port|^allow$/.test(arg)));
      if (type === "firewalld") assert.deepEqual(actions, [["firewall-cmd", "--permanent", "--add-port=7444/tcp"], ["firewall-cmd", "--add-port=7444/tcp"]]);
      if (type === "ufw") assert.deepEqual(actions, [["ufw", "allow", "7444/tcp"]]);
      if (type === "none") {
        assert.deepEqual(actions, []);
        assert.match(result.stdout, /allow TCP ports 7444/i);
      }
    }
  });

  await check("tls proxy saves loopback, checks real HTTP health, and prints all three proxy snippets", async () => {
    const result = await run(["tls", "proxy", "--domain", "beezilla.example.org"], { env: { BZ_TEST_HEALTH_PORT: String(httpPort) } });
    assert.equal(readSettings().BZ_TLS, "proxy");
    assert.equal(readSettings().BZ_LISTEN, "127.0.0.1:7331");
    const secret = readSettings().BZ_PROXY_SECRET;
    assert.match(secret, /^[a-f0-9]{64}$/);
    assert.ok(result.stdout.includes("header_up X-BeeZilla-Proxy " + secret));
    assert.ok(result.stdout.includes('proxy_set_header X-BeeZilla-Proxy "' + secret + '";'));
    assert.ok(result.stdout.includes('RequestHeader set X-BeeZilla-Proxy "' + secret + '"'));
    for (const snippet of [/reverse_proxy 127\.0\.0\.1:7331/, /flush_interval -1/, /proxy_http_version 1\.1/, /proxy_set_header Upgrade/,
      /proxy_buffering off/, /proxy_read_timeout 3600s/, /client_max_body_size 1g/, /RequestHeader set X-Forwarded-Proto https/,
      /ProxyPass .*flushpackets=on/, /\/scripts\/rebuildhttpdconf/, /setsebool -P httpd_can_network_connect 1/]) assert.match(result.stdout, snippet);
  });

  await check("tls letsencrypt without a domain uses :443 and explains short-lived IP certificates and ports 80/443", async () => {
    const offset = log().length;
    const result = await run(["tls", "letsencrypt", "--email", "ops@example.org", "--staging", "--open-firewall"],
      { env: { BZ_TEST_HEALTH_PORT: String(httpsPort), FIXTURE_FIREWALL: "firewalld" } });
    assert.equal(readSettings().BZ_LISTEN, ":443");
    assert.equal(readSettings().BZ_PUBLIC_HOSTS, "");
    assert.equal(readSettings().BZ_ACME_EMAIL, "ops@example.org");
    assert.equal(readSettings().BZ_TLS_EMAIL, undefined);
    assert.equal(readSettings().BZ_ACME_STAGING, "1");
    assert.match(result.stdout, /short-lived.*public IP/);
    assert.match(result.stdout, /Ports 80 and 443/);
    assert.match(result.stdout, /ACME issuance is pending/);
    assert.ok(log().slice(offset).some((args) => args.includes("--add-port=80/tcp")));
    assert.ok(log().slice(offset).some((args) => args.includes("--add-port=443/tcp")));
    setConfig(["BZ_TLS=off", "BZ_LISTEN=127.0.0.1:" + httpPort]);
  });

  await check("backup and restore preserve data, files and modes, keep old state, and include the key only on request", async () => {
    setConfig(["BZ_TLS=off", "BZ_LISTEN=127.0.0.1:" + httpPort]);
    const deep = join(data, "long-" + "x".repeat(115));
    mkdirSync(deep, { mode: 0o750 });
    const message = join(deep, "message.txt");
    writeFileSync(message, "original content", { mode: 0o640 });
    const result = (await run(["backup", archivePath, "--json"])).json();
    assert.equal(mode(archivePath), 0o600);
    assert.equal(result.size, statSync(archivePath).size);
    assert.equal(result.sha256, sha256(readFileSync(archivePath)));
    assert.match(execFileSync("tar", ["-tzf", archivePath], { encoding: "utf8" }), /state\/data\/long-x+\/message\.txt/);
    assert.match((await run(["backup", archiveSecret, "--include-secrets"])).stdout, /unlocks saved API keys/);
    const replacement = "b".repeat(64) + "\n";
    writeFileSync(keyFile, replacement);
    writeFileSync(message, "changed");
    chmodSync(message, 0o600);
    const stagedArchive = join(data, "incoming.tar.gz");
    assert.match((await run(["backup", stagedArchive], { code: 1 })).stderr, /outside BeeZilla's state directory/);
    writeFileSync(stagedArchive, readFileSync(archivePath), { mode: 0o600 });
    const restored = (await run(["restore", stagedArchive, "--include-secrets", "--json"])).json();
    assert.ok(restored.savedState.startsWith(state + ".before-restore-"));
    assert.equal(readFileSync(join(restored.savedState, "data", "long-" + "x".repeat(115), "message.txt"), "utf8"), "changed");
    assert.equal(readFileSync(message, "utf8"), "original content");
    assert.equal(mode(deep), 0o750);
    assert.equal(mode(message), 0o640);
    assert.equal(mode(state), 0o700);
    assert.equal(readFileSync(keyFile, "utf8"), replacement);
    assert.equal((await run(["restore", archiveSecret, "--include-secrets", "--json"])).json().restoredSecrets, true);
    assert.equal(readFileSync(keyFile, "utf8"), originalKey);
    assert.equal(mode(keyFile), 0o640);
  });

  await check("restore rejects an unrelated archive before stopping, and a failed backup restarts the service", async () => {
    const invalid = join(scratch, "unrelated.tar.gz");
    writeFileSync(invalid, gzipSync(Buffer.alloc(1024)));
    let offset = log().length;
    assert.match((await run(["restore", invalid], { code: 1 })).stderr, /BeeZilla state directory/);
    assert.ok(!log().slice(offset).some((args) => args[0] === "systemctl" && args[1] === "stop"));
    const failed = join(scratch, "failed.tar.gz");
    symlinkSync(keyFile, join(data, "unsafe"));
    try {
      offset = log().length;
      await run(["backup", failed], { code: 1 });
      assert.ok(!existsSync(failed));
      assert.deepEqual(log().slice(offset).filter(([name]) => name === "systemctl"), [
        ["systemctl", "stop", "beezilla"], ["systemctl", "start", "beezilla"],
      ]);
    } finally { rmSync(join(data, "unsafe")); }
  });

  await check("doctor runs gateway and runtime checks, prints a fix for failure, and exits nonzero", async () => {
    const result = await run(["doctor"], { code: 1, env: { FIXTURE_SERVICE: "inactive", FIXTURE_FIREWALL: "firewalld" } });
    for (const label of ["Service active", "Listen address", "Gateway health", "Firewall", "SELinux", "State disk", "Install disk",
      "Memory", "glibc", "Bundled Node", "Secret key", "Account credential", "TLS certificate", "Package config", "BeeZilla cloud", "Runtime doctor"]) {
      assert.match(result.stdout, new RegExp("^[✓✗] " + label, "m"));
    }
    assert.match(result.stdout, /✗ Service active.*sudo systemctl start/);
    assert.ok(requests.some((entry) => entry.url === "/cloud" && entry.method === "HEAD"));
    assert.ok(log().some((args) => args[0] === "runuser" && args.at(-1) === "doctor" && args.includes(join(root, "bin/beezilla.mjs"))));
  });

  await check("doctor reports missing, encrypted, and ignored plaintext account credentials", async () => {
    const devicePath = join(gateway, "device.json");
    const env = { BZ_ALLOW_PLAINTEXT_KEYS: "0" };
    const diagnostic = (result) => result.json().checks.find(({ name }) => name === "Account credential");
    const none = diagnostic(await run(["doctor", "--json"], { env }));
    assert.equal(none.ok, true);
    assert.match(none.detail, /No BeeZilla account is connected/);
    try {
      const cipher = loadCipher({ keyFile });
      writeFileSync(devicePath, JSON.stringify({
        encrypted: true, credential: cipher.encrypt(deviceCredential).toString("base64"), account: cloudAccount,
      }), { mode: 0o600 });
      const result = await run(["doctor", "--json"], { env });
      assert.equal(diagnostic(result).ok, true);
      assert.match(diagnostic(result).detail, /connected.*encrypted/);
      assert.ok(!result.stdout.includes(deviceCredential));
      writeFileSync(devicePath, JSON.stringify({ encrypted: false, credential: deviceCredential, account: cloudAccount }));
      const invalid = await run(["doctor"], { code: 1, env });
      assert.match(invalid.stdout, /✗ Account credential.*ignored an unencrypted.*sudo beezilla connect/);
      assert.ok(!invalid.stdout.includes(deviceCredential));
    } finally { rmSync(devicePath, { force: true }); }
  });

  await check("doctor distinguishes open, allowed, and blocking host firewall configurations", async () => {
    const port = httpPort;
    const base = { family: "inet", table: "filter", name: "input", hook: "input" };
    const accept = { rule: { family: "inet", table: "filter", chain: "input", expr: [
      { match: { op: "==", left: { payload: { protocol: "tcp", field: "dport" } }, right: { set: [80, port] } } },
      { accept: null },
    ] } };
    const output = (...nftables) => JSON.stringify({ nftables });
    const cases = [
      ["firewalld open port", true, { FIXTURE_FIREWALL: "firewalld", FIXTURE_FIREWALL_PORT: String(port) }],
      ["firewalld missing port", false, { FIXTURE_FIREWALL: "firewalld" }],
      ["firewalld accepts by default", true, { FIXTURE_FIREWALL: "firewalld", FIXTURE_FIREWALL_TARGET: "ACCEPT" }],
      ["UFW active with IPv6 inbound rule", true, { FIXTURE_FIREWALL: "ufw", FIXTURE_UFW_RULES: port + "/tcp (v6) ALLOW IN Anywhere (v6)" }],
      ["UFW active with a port range", true, { FIXTURE_FIREWALL: "ufw", FIXTURE_UFW_RULES: (port - 1) + ":" + port + "/tcp ALLOW IN Anywhere" }],
      ["UFW active with only an outbound rule", false, { FIXTURE_FIREWALL: "ufw", FIXTURE_UFW_RULES: port + "/tcp ALLOW OUT Anywhere" }],
      ["UFW accepts by default", true, { FIXTURE_FIREWALL: "ufw", FIXTURE_UFW_RULES: "Default: allow (incoming), allow (outgoing)" }],
      ["UFW has an explicit deny despite accepting by default", false, {
        FIXTURE_FIREWALL: "ufw", FIXTURE_UFW_RULES: "Default: allow (incoming), allow (outgoing)\n" + port + "/tcp DENY IN Anywhere",
      }],
      ["no firewall tools", true, {}],
      ["empty nftables", true, { FIXTURE_NFT: output({ metainfo: {} }) }],
      ["nftables accepts by default", true, { FIXTURE_NFT: output({ chain: { ...base, policy: "accept" } }) }],
      ["nftables drop without a rule", false, { FIXTURE_NFT: output({ chain: { ...base, policy: "drop" } }) }],
      ["nftables drop with an allow rule", true, { FIXTURE_NFT: output({ chain: { ...base, policy: "drop" } }, accept) }],
      ["iptables accepts by default", true, { FIXTURE_IPTABLES: "-P INPUT ACCEPT" }],
      ["iptables drop allows TCP but IPv6 also drops", false, {
        FIXTURE_IPTABLES: "-P INPUT DROP\n-A INPUT -p tcp -m multiport --dports 80," + port + " -j ACCEPT",
        FIXTURE_IP6TABLES: "-P INPUT DROP",
      }],
      ["iptables drop with accept rule", true, { FIXTURE_IPTABLES: "-P INPUT DROP\n-A INPUT -p tcp -m tcp --dport " + port + " -j ACCEPT" }],
    ];
    for (const [label, ok, env] of cases) {
      // Other doctor checks use the real loopback server; make only firewall
      // assertions from its per-check JSON output.
      const result = await run(["doctor", "--json"], { code: ok ? 0 : 1, env });
      const check = result.json().checks.find(({ name }) => name === "Firewall");
      assert.equal(check.ok, ok, label + " — " + check.detail);
      if (label === "empty nftables") assert.equal(check.detail, "No host firewall blocks TCP " + port + "; cloud firewalls are separate.");
    }
    const recorded = readFileSync(conf, "utf8");
    try {
      setConfig(["BZ_TLS=off", "BZ_LISTEN=127.0.0.1:7331"]);
      const result = await run(["doctor", "--json"], {
        code: 1, env: { FIXTURE_FIREWALL: "firewalld", FIXTURE_FIREWALL_SERVICE: "yes", FIXTURE_SERVICE: "inactive" },
      });
      assert.match(result.json().checks.find(({ name }) => name === "Firewall").detail, /allows the BeeZilla service/);
    } finally { writeFileSync(conf, recorded); }
  });

  await check("update refreshes the cache over loopback, uses semver and skips prereleases", async () => {
    manifest = { version: "0.10.0", notes: "Stable notes", files: files("0.10.0") };
    const found = (await run(["update", "--json"])).json();
    assert.equal(found.installed, "0.3.7");
    assert.equal(found.available, "0.10.0");
    assert.equal(found.notes, "Stable notes");
    assert.equal(mode(join(gateway, "updates.json")), 0o600);
    assert.equal((await run(["status", "--json"])).json().updates.available, "0.10.0");
    for (const release of [{ version: "1.0.0-rc.1" }, { version: "1.0.0", prerelease: true }]) {
      manifest = release;
      assert.match((await run(["update"])).stdout, /No newer stable/);
    }
    const checked = requests.filter(({ url }) => /^\/linux\.json\?t=\d+$/.test(url));
    assert.ok(checked.length >= 3 && checked.every(({ cache }) => cache === "no-cache"));
  });

  await check("CLI connects as the service user, reports the account, and revokes it on disconnect", async () => {
    const offset = log().length;
    const env = { BZ_CLOUD_URL: feed };
    const connected = await run(["connect"], { env });
    assert.match(connected.stdout, /Enter BEEZ-1234 at http:\/\/127\.0\.0\.1:\d+\/device/);
    assert.match(connected.stdout, /Connected to BeeZilla as Fixture Account <fixture@example.test>/);
    assert.doesNotMatch(connected.stdout + connected.stderr, /bzd_|bz1\./);
    const raw = readFileSync(join(gateway, "device.json"), "utf8");
    assert.doesNotMatch(raw, /bzd_/);
    assert.equal(loadCipher({ keyFile }).decrypt(JSON.parse(raw).credential), deviceCredential);
    assert.deepEqual((await run(["status", "--json"])).json().connection.account, cloudAccount);
    const disconnected = await run(["disconnect"], { env });
    assert.match(disconnected.stdout, /BeeZilla account disconnected\./);
    assert.equal(disconnectCalls, 1);
    assert.equal(existsSync(join(gateway, "device.json")), false);
    assert.equal(existsSync(join(data, "identity.json")), false);
    assert.deepEqual(log().slice(offset).filter(([name, action]) => name === "systemctl" && ["stop", "restart"].includes(action)),
      [["systemctl", "stop", "beezilla"], ["systemctl", "restart", "beezilla"],
        ["systemctl", "stop", "beezilla"], ["systemctl", "restart", "beezilla"]]);
  });

  await check("installer keeps edited DEB configuration and disables apt and needrestart prompts", () => {
    const shell = readFileSync(join(root, "linux/install.sh"), "utf8");
    assert.match(shell, /DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1/);
    assert.match(shell, /apt-get install -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "\.\/\$name" <\/dev\/null/);
  });

  await check("installer warns on Ubuntu 20.04 and Debian 11 and continues to package selection", () => {
    const hostTools = join(scratch, "installer-host-tools");
    const offline = join(scratch, "unpopulated-offline-feed");
    const osRelease = join(scratch, "os-release");
    const init = join(scratch, "pid1");
    const installer = join(scratch, "install.sh");
    mkdirSync(hostTools);
    mkdirSync(offline);
    writeFileSync(init, "systemd\n");
    for (const [name, response] of Object.entries({
      id: "0", getconf: "glibc 2.31", uname: "x86_64",
      df: "Filesystem 1024-blocks Used Available Capacity Mounted on\nfixture 10000000 1000 9999000 1% /",
    })) writeFileSync(join(hostTools, name), "#!/bin/sh\nprintf '%s\\n' '" + response + "'\n", { mode: 0o755 });
    writeFileSync(installer, readFileSync(join(root, "linux/install.sh"), "utf8")
      .replaceAll("/etc/os-release", '"$FIXTURE_OS_RELEASE"')
      .replaceAll("/proc/1/comm", '"$FIXTURE_INIT"')
      .replaceAll("/tmp/beezilla-install.XXXXXX", '"$TMPDIR/beezilla-install.XXXXXX"'));
    for (const [id, release, replacement] of [
      ["ubuntu", "20.04", "Ubuntu 22.04"], ["debian", "11", "Debian 12"],
      ["ubuntu", "22.04", ""], ["debian", "12", ""],
    ]) {
      writeFileSync(osRelease, "ID=" + id + "\nVERSION_ID=" + release + "\n");
      const result = spawnSync("sh", [installer, "--from-dir", offline], {
        env: { ...defaults, PATH: hostTools + ":" + defaults.PATH, FIXTURE_OS_RELEASE: osRelease, FIXTURE_INIT: init },
        encoding: "utf8",
      });
      assert.equal(result.status, 1, result.stderr);
      assert.ok(result.stdout.includes("Selected the deb package for " + id + " " + release));
      assert.match(result.stderr, /could not read .*linux\.json/);
      const warnings = result.stderr.split("\n").filter((line) => line.includes("no longer receives regular security updates"));
      assert.equal(warnings.length, replacement ? 1 : 0);
      if (replacement) assert.ok(warnings[0].includes("upgrade to " + replacement + " or later"));
    }
  });

  await check("update module rejects unsafe assets and preserves its last validated cache through a feed error", async () => {
    const client = createUpdates({ feedUrl: feed, installedVersion: "0.9.0", cacheFile: join(gateway, "direct.json"), now: () => 1_000 });
    manifest = { version: "0.10.0", files: files("0.10.0") };
    assert.equal((await client.check()).available, "0.10.0");
    manifest.files[0].url = "https://invalid.example.org/package.rpm";
    await assert.rejects(client.check(), /invalid package/);
    assert.equal(client.status().available, "0.10.0");
    manifest.files = files("0.10.0");
    manifest.files[0].sha256 = "not-a-checksum";
    await assert.rejects(client.check(), /invalid package/);
    assert.ok(requests.some(({ url }) => url === "/linux.json?t=1000"));
  });

  await check("update --apply rejects a bad download and verifies installed version after running RPM, DEB, or tar tools", async () => {
    setConfig(["BZ_TLS=off", "BZ_LISTEN=127.0.0.1:" + httpPort]);
    manifest = { version: "0.4.0", files: files("0.4.0") };
    manifest.files[0].sha256 = "f".repeat(64);
    let offset = log().length;
    const bad = (await run(["update", "--apply", "--json"], { code: 1, env: { FIXTURE_FORMAT: "rpm" } })).json();
    assert.match(bad.error, /SHA-256/);
    assert.ok(!log().slice(offset).some(([name]) => name === "dnf"));
    const installer = join(opt, "app/linux/install.sh");
    mkdirSync(join(opt, "app/linux"), { recursive: true });
    writeFileSync(installer, '#!/bin/sh\nprintf "%s\\n" "$@" > "$BZ_OPT_DIR/installer-args"\nprintf "0.4.0\\n" > "$BZ_OPT_DIR/VERSION"\n');
    for (const format of ["rpm", "deb", "tar"]) {
      writeFileSync(join(opt, "VERSION"), "0.3.7\n");
      manifest = { version: "0.4.0", files: files("0.4.0", format) };
      offset = log().length;
      const applied = (await run(["update", "--apply", "--json"], { input: "must not reach apt\n", env: { FIXTURE_FORMAT: format } })).json();
      assert.equal(applied.applied, true);
      assert.equal(applied.installed, "0.4.0");
      if (format === "tar") assert.match(readFileSync(join(opt, "installer-args"), "utf8"), /--version\n0\.4\.0\n--yes\n--format\ntar\n--from-dir/);
      else assert.ok(log().slice(offset).some(([name, ...args]) => name === (format === "rpm" ? "dnf" : "apt-get") &&
        args.at(-1).endsWith(manifest.files[0].name)));
      if (format === "deb") {
        const apt = log().slice(offset).find(([name]) => name === "apt-get");
        assert.deepEqual(apt.slice(1, -1), ["-y", "-o", "Dpkg::Options::=--force-confdef",
          "-o", "Dpkg::Options::=--force-confold", "install"]);
      }
    }
  });

  await check("a tar update can run the installer from the verified archive on older installations", async () => {
    writeFileSync(join(opt, "VERSION"), "0.3.7\n");
    const bundled = "beezilla-0.4.0-linux-" + machine;
    const installed = join(opt, "app/linux/install.sh");
    mkdirSync(join(scratch, bundled));
    writeFileSync(join(scratch, bundled, "install.sh"), readFileSync(installed));
    rmSync(installed);
    packageBytes = execFileSync("tar", ["-czf", "-", "-C", scratch, bundled]);
    try {
      manifest = { version: "0.4.0", files: files("0.4.0", "tar") };
      assert.equal((await run(["update", "--apply", "--json"])).json().applied, true);
      assert.match(readFileSync(join(opt, "installer-args"), "utf8"), /--version\n0\.4\.0\n--yes/);
    } finally {
      packageBytes = fixture;
    }
  });

  await check("ordinary users get one sudo sentence and the service account can run data commands", async () => {
    const denied = await run(["setup"], { code: 1, env: { BZ_FAKE_UID: "12345" } });
    assert.equal(denied.stdout, "");
    assert.equal(denied.stderr, "Run `sudo beezilla setup`.\n");
    assert.match((await run(["setup"], { env: { BZ_FAKE_UID: "991" } })).stdout, /already set up/);
    assert.match((await run(["listen", ":7331"], { code: 1, env: { BZ_FAKE_UID: "991" } })).stderr, /sudo beezilla listen/);
    assert.match((await run(["version"])).stdout, /0\.4\.0/);
  });
} finally {
  tls.close();
  await Promise.all([new Promise((done) => http.close(done)), new Promise((done) => https.close(done))]);
  rmSync(scratch, { recursive: true, force: true });
}
process.exitCode = failures ? 1 : 0;
console.log(failures ? failures + " Linux CLI check(s) failed." : "All Linux CLI checks passed.");

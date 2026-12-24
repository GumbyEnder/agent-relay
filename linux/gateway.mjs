#!/usr/bin/env node
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { RuntimeSupervisor } from "../desktop/supervisor.mjs";
import { createBridge } from "./gateway/bridge-routes.mjs";
import { loadGatewayCipher } from "./gateway/cipher.mjs";
import { createConnect } from "./gateway/connect.mjs";
import { createOwnerStore } from "./gateway/owner.mjs";
import { createProxy, responseHeaders } from "./gateway/proxy.mjs";
import { createRelay } from "./gateway/relay.mjs";
import { clearManagedAccount, createRuntimeEnv, storeManagedAccount } from "./gateway/runtime-env.mjs";
import { journalRuntime, redactRuntimeLine, waitForRuntimeExit } from "./gateway/runtime-process.mjs";
import { authority, createGatewayServer } from "./gateway/server.mjs";
import { STAGING_DIRECTORY } from "./gateway/acme.mjs";
import { ipBytes } from "./gateway/der.mjs";
import { CHECK_FINGERPRINT, createTls, interfaceIPs, loopbackHost } from "./gateway/tls.mjs";
import { createUpdates, watchUpdates } from "./gateway/updates.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const LOG_LIMIT = 5 * 1024 * 1024;
const LOG_FILES = 3;
const RUNTIME_ENTRY = join(ROOT, ".output/server/index.mjs");

function config(env) {
  const mode = env.BZ_TLS?.trim() || "self-signed";
  const listen = env.BZ_LISTEN?.trim() || ":7331";
  const address = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9._-]*)):(\d{1,5})$/i.exec(listen);
  if (!address || Number(address[3]) > 65535 || (!address[1] && listen.startsWith("["))) {
    throw new Error("Set BZ_LISTEN to a host and port, such as 127.0.0.1:7331, [::1]:7331, or :7331.");
  }
  const configuredHost = address[1] || address[2] || undefined;
  const host = configuredHost?.toLowerCase() === "localhost" ? "127.0.0.1" : configuredHost;
  if (address[1] && !authority("[" + address[1] + "]")) {
    throw new Error("Set BZ_LISTEN to a valid IPv6 address and port.");
  }
  let publicOrigin;
  if (env.BZ_PUBLIC_URL?.trim()) {
    let url;
    try { url = new URL(env.BZ_PUBLIC_URL.trim()); } catch { /* not an address: refused just below */ }
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password
      || url.pathname !== "/" || url.search || url.hash || !authority(url.host)) {
      throw new Error("Set BZ_PUBLIC_URL to an HTTP or HTTPS origin, such as https://beezilla.example.org.");
    }
    publicOrigin = url.origin;
  }
  const hosts = env.BZ_PUBLIC_HOSTS?.split(",").map((value) => value.trim()).filter(Boolean) ?? [];
  const publicHosts = hosts.map(authority);
  if (publicHosts.includes(null)) {
    throw new Error("Set BZ_PUBLIC_HOSTS to a comma-separated list of host names or addresses.");
  }
  const listener = mode === "letsencrypt" ? { port: 443 } : { host, port: Number(address[3]) };
  const requestedRuntimePort = env.BZ_RUNTIME_PORT?.trim() || "17331";
  let runtimePort = Number(requestedRuntimePort);
  if (!/^\d{1,5}$/.test(requestedRuntimePort) || runtimePort < 1 || runtimePort > 65511) {
    throw new Error("Set BZ_RUNTIME_PORT to an integer from 1 through 65511 so the launcher can scan 25 TCP ports.");
  }
  // The runtime starts first. Reserve the entire public listener set so even
  // when the base is busy, the launcher cannot take a port we still need.
  const publicPorts = mode === "letsencrypt" ? [80, listener.port] : [listener.port];
  for (const port of publicPorts) {
    if (port >= runtimePort && port < runtimePort + 25) runtimePort = port + 1;
  }
  if (runtimePort > 65511) {
    throw new Error("Choose a lower BZ_RUNTIME_PORT so the launcher can scan 25 TCP ports without using the gateway listener.");
  }
  return {
    listen: listener, runtimePort, publicOrigin, publicHosts, mode,
    trustProxy: env.BZ_TRUST_PROXY === "loopback", proxySecret: env.BZ_PROXY_SECRET?.trim(),
    container: env.BZ_CONTAINER === "1", allowPlaintextKeys: env.BZ_ALLOW_PLAINTEXT_KEYS === "1",
    stateDir: env.BZ_STATE_DIR?.trim() || "/var/lib/beezilla",
    keyFile: env.BZ_SECRET_KEY_FILE?.trim() || "/etc/beezilla/secret.key",
    certFile: env.BZ_TLS_CERT?.trim(), tlsKey: env.BZ_TLS_KEY?.trim(),
    allowPlainHttp: env.BZ_ALLOW_PLAIN_HTTP === "1",
    acme: {
      directoryUrl: env.BZ_ACME_DIRECTORY_URL?.trim() || (env.BZ_ACME_STAGING === "1" ? STAGING_DIRECTORY : undefined),
      profile: env.BZ_ACME_PROFILE?.trim(), email: env.BZ_ACME_EMAIL?.trim() || env.BZ_TLS_EMAIL?.trim(),
    },
  };
}

function secureDirectory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

function serviceLogs(dir) {
  const file = join(dir, "gateway.log");
  const pathAt = (index) => index === 0 ? file : file + "." + index;
  function log(message, error = false) {
    // eslint-disable-next-line no-control-regex -- deliberate: matches control bytes so they can be stripped
    const safe = String(message).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ");
    if (error) console.error(safe);
    else console.log(safe);
    const line = new Date().toISOString() + " " + safe + "\n";
    try {
      let size = 0;
      try { size = statSync(file).size; } catch (err) { if (err.code !== "ENOENT") throw err; }
      if (size + Buffer.byteLength(line) > LOG_LIMIT) {
        for (let index = LOG_FILES - 1; index > 0; index--) {
          try { renameSync(pathAt(index - 1), pathAt(index)); } catch (err) { if (err.code !== "ENOENT") throw err; }
        }
      }
      appendFileSync(file, line, { mode: 0o600 });
    } catch {
      console.error("BeeZilla could not write the gateway log. Check the state directory permissions and free disk space.");
    }
  }
  function tail() {
    const lines = [];
    for (let index = 0; index < LOG_FILES && lines.length < 500; index++) {
      try {
        lines.unshift(...readFileSync(pathAt(index), "utf8").trimEnd().split("\n").slice(-500));
      } catch (err) {
        if (err.code !== "ENOENT") log("BeeZilla could not read a gateway log file.", true);
      }
    }
    return lines.slice(-500).join("\n");
  }
  return { log, tail, paths: () => ({ dir, file }) };
}

function appVersion() {
  // The packaged version sits next to app/. The checkout's root package has
  // the shared engine version, so use the desktop BeeZilla release version.
  try { return readFileSync(join(ROOT, "../VERSION"), "utf8").trim(); } catch { /* not packaged: ask the checkout next */ }
  try { return JSON.parse(readFileSync(join(ROOT, "desktop/package.json"), "utf8")).version; } catch { /* neither is there: "unknown" */ }
  return "unknown";
}

const bracket = (host) => isIP(host) === 6 ? "[" + host + "]" : host;
const linkLocal = (ip) => isIP(ip) === 6 && ipBytes(ip)[0] === 0xfe && (ipBytes(ip)[1] & 0xc0) === 0x80;

export function setupLinks({ listen, publicOrigin, secure, code, ips = interfaceIPs() }) {
  const { host, port } = listen;
  const scheme = secure ? "https" : "http";
  const suffix = "/_bz/setup" + (code ? "#code=" + encodeURIComponent(code) : "");
  const urls = new Set();
  if (publicOrigin) {
    const canonical = new URL(publicOrigin);
    if (secure) canonical.protocol = "https:";
    urls.add(canonical.origin + suffix);
  }
  if (loopbackHost(host)) {
    const target = host.toLowerCase() === "localhost" ? "localhost" : bracket(host);
    const tunnel = "For private access, run ssh -L " + port + ":" + target + ":" + port
      + " user@server, then open " + scheme + "://localhost:" + port + suffix + ".";
    return { urls: [...urls], tunnel };
  }
  const any = !host || (isIP(host) && ipBytes(host).every((byte) => byte === 0));
  for (const address of any ? ips : [host]) {
    const ip = address.split("%", 1)[0];
    if (!linkLocal(ip) && !loopbackHost(ip)) urls.add(new URL(scheme + "://" + bracket(ip) + ":" + port).origin + suffix);
  }
  return { urls: [...urls] };
}

function showSetup(options, port, tls, { code }) {
  const { urls, tunnel } = setupLinks({ ...options, listen: { ...options.listen, port }, secure: tls.enabled, code: options.container ? code : undefined });
  // Container stdout is the admin console. Systemd journals hold a setup
  // address only, so the code requires access to the service's private state.
  console.log(["Set up BeeZilla with one of these links:", ...urls, ...(tunnel ? [tunnel] : []),
    ...(tls.selfSigned() ? ["Server certificate fingerprint: " + tls.fingerprint(), CHECK_FINGERPRINT] : []),
    options.container ? "Setup code: " + code : "Run sudo beezilla setup to see the one-time setup code.",
  ].join("\n"));
}

export function createAcmeListener({ tls, publicOrigin, publicHosts = [] }) {
  return createServer({ headersTimeout: 30_000, requestTimeout: 30_000 }, (req, res) => {
    const send = (status, headers, body = "") => {
      res.writeHead(status, responseHeaders({ "content-length": Buffer.byteLength(body), ...headers }));
      res.end(req.method === "HEAD" ? undefined : body);
    };
    // eslint-disable-next-line no-control-regex -- deliberate: an address may not hold control bytes
    if (!["GET", "HEAD"].includes(req.method) || !/^\/(?!\/)[^\\\x00-\x20\x7f]*$/.test(req.url)) {
      return send(400);
    }
    const challengePath = "/.well-known/acme-challenge/";
    if (req.url.startsWith(challengePath)) {
      const answer = tls.challenge(req.url.slice(challengePath.length));
      return answer ? send(200, { "content-type": "text/plain", "cache-control": "no-store" }, answer) : send(404);
    }
    const host = authority(req.headers.host);
    if (!host || (publicHosts.length && !publicHosts.includes(host) && !publicHosts.includes(new URL("http://" + host).hostname))) {
      return send(400);
    }
    const target = new URL(publicOrigin ?? "http://" + host);
    target.protocol = "https:";
    if (!publicOrigin) target.port = "";
    return send(301, { location: target.origin + req.url });
  });
}

function startupError(err, port) {
  if (err.code === "EADDRINUSE") return "BeeZilla cannot start because port " + port + " is already in use by another program.";
  if (err.code === "EACCES" && port > 0 && port < 1024) {
    return "BeeZilla needs CAP_NET_BIND_SERVICE to listen on port " + port + ". Check the systemd service capability settings.";
  }
  // eslint-disable-next-line no-control-regex -- deliberate: matches control bytes so they can be stripped
  if (err.code === "BUILD_MISSING") return ("The built local runtime is missing from " + RUNTIME_ENTRY + ".").replace(/[\x00-\x1f\x7f-\x9f]/g, " ");
  const code = err.code ? err.code + " " : "";
  return "BeeZilla could not start. " + redactRuntimeLine(code + err.message);
}

async function main() {
  let options;
  try {
    options = config(process.env);
  } catch (err) {
    console.error(startupError(err));
    process.exitCode = 1;
    return;
  }
  const dataDir = join(options.stateDir, "data");
  const gatewayDir = join(options.stateDir, "gateway");
  secureDirectory(options.stateDir);
  secureDirectory(dataDir);
  secureDirectory(gatewayDir);
  const { log, paths, tail } = serviceLogs(gatewayDir);

  let tls;
  try {
    const canonicalHost = options.publicOrigin ? new URL(options.publicOrigin).hostname : undefined;
    tls = createTls({
      ...options, stateDir: options.stateDir, hosts: [...options.publicHosts, ...(canonicalHost ? [canonicalHost] : [])],
      acmeHosts: options.publicHosts.length ? options.publicHosts : canonicalHost ? [canonicalHost] : [],
      keyFile: options.tlsKey, log,
    });
  } catch (err) {
    log(startupError(err), true);
    process.exitCode = 1;
    return;
  }
  const owner = createOwnerStore({ stateDir: gatewayDir, log });
  const cipher = loadGatewayCipher({ ...options, gatewayDir, log });
  // The runtime seals the Hive's passes and Honey Drops, and the key of the linked account, in its
  // database. From the server key, which is not in the data directory, so a backup without the
  // secrets can't open them. Without that key the launcher keeps one beside the data (seal.key).
  if (cipher.encrypted && !process.env.BZ_KEY_SEAL_SECRET?.trim()) process.env.BZ_KEY_SEAL_SECRET = cipher.secretFor("runtime-seal");
  if (!cipher.encrypted) {
    log(options.allowPlaintextKeys ? "BeeZilla was explicitly configured to allow plaintext keys."
      : "BeeZilla disabled saving keys because " + cipher.reason + ".");
  }
  if ((options.trustProxy || tls.trustProxy) && !options.proxySecret) {
    log("Trusted proxy mode has no BZ_PROXY_SECRET. Local users can spoof client addresses.", true);
  }
  const supervisor = new RuntimeSupervisor({ root: ROOT, dataDir });
  const version = appVersion();
  let upstream = null;
  let launcherExit = null;
  let runtimePid;
  let stopping = false;
  let restarting = false;
  let restart;
  let initialRuntime;
  let stopUpdateChecks;
  const sockets = new Set();
  const proxy = createProxy({ getUpstream: () => upstream, log });
  const runtimeAccountEnv = () => [
    "BZ_CHAT_KEY", "BZ_CHAT_BASE_URL", "BZ_CHAT_MODEL", "BZ_MUSIC_VIA_GATEWAY", "BZ_MANAGED_EXPIRED",
    "BZ_LOCAL_OWNER_NAME", "BZ_LOCAL_OWNER_EMAIL", "BZ_SEARCH_TOKEN", "BZ_SEARCH_GATEWAY_URL", "BZ_SEARCH_EXPIRED",
  ].map((name) => process.env[name]);
  const connect = createConnect({
    stateDir: gatewayDir, dataDir, cipher, version, log, audit: owner.audit, allowPlaintextKeys: options.allowPlaintextKeys,
    publicHost: options.publicOrigin ? new URL(options.publicOrigin).host : undefined,
    onChange: (change) => bridge.serialize(async () => {
      if (stopping) throw new Error("BeeZilla is stopping.");
      const cleared = change === "disconnected" ? clearManagedAccount(dataDir) : undefined;
      let restarted = false;
      if (initialRuntime) {
        await initialRuntime;
        const before = runtimeAccountEnv();
        applyRuntimeEnv();
        if (runtimeAccountEnv().some((value, index) => value !== before[index])) {
          await restartRuntime();
          restarted = true;
        }
      }
      return { cleared, restarted };
    }),
  });
  const relay = await createRelay({
    getToken: connect.getToken, allowHttp: connect.allowHttp,
    reservedPorts: [options.listen.port, ...(options.mode === "letsencrypt" ? [80] : [])],
  });
  const runtimeEnv = createRuntimeEnv({ dataDir, cipher, connect, relay, log });
  function applyRuntimeEnv() {
    storeManagedAccount({ dataDir, cipher, connect, relay, writeKeys: cipher.encrypted || options.allowPlaintextKeys });
    runtimeEnv();
  }
  let updates;
  try {
    updates = createUpdates({ feedUrl: process.env.BZ_LINUX_FEED_URL || undefined, installedVersion: version,
      cacheFile: join(gatewayDir, "updates.json") });
  } catch {
    log("BeeZilla could not configure Linux update checks. Check BZ_LINUX_FEED_URL.", true);
  }
  const bridge = createBridge({
    dataDir, supervisor, cipher, restartRuntime, version, connect, relay, updates,
    logPaths: paths, log, audit: owner.audit, applyRuntimeEnv, allowPlaintextKeys: options.allowPlaintextKeys,
  });
  const server = createGatewayServer({
    ...options, root: ROOT, owner, bridge, connect, proxy, log, logTail: tail, isReady: () => Boolean(upstream), tls,
    managedExpired: () => process.env.BZ_MANAGED_EXPIRED === "1" ||
      (process.env.BZ_CHAT_KEY === relay.key && !connect.getToken("inference")),
    trustProxy: options.trustProxy || tls.trustProxy,
  });
  const challengeServer = options.mode === "letsencrypt" ? createAcmeListener({ ...options, tls }) : null;
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  async function startRuntime() {
    if (!existsSync(RUNTIME_ENTRY)) throw Object.assign(new Error("The built local runtime is missing."), { code: "BUILD_MISSING" });
    process.env.PORT = String(options.runtimePort);
    supervisor.stopping = false;
    const ready = supervisor.start();
    const child = supervisor.child;
    if (!child) return ready;
    let builtServerMissing = false;
    let launcherCause;
    journalRuntime(child, (line) => {
      if (line.includes("built server missing:")) builtServerMissing = true;
      if (line.includes("Error: no free loopback port")) launcherCause = "No loopback port was available for the local runtime.";
      if (line.includes("server did not become ready")) launcherCause = "The local runtime did not become ready.";
    });
    launcherExit = new Promise((done) => {
      const exited = (reason) => {
        done(reason);
        if (upstream && !stopping && !restarting) {
          log("The local runtime launcher exited unexpectedly (" + reason + ").", true);
          void shutdown(1);
        }
      };
      child.once("exit", (code, signal) => exited(signal ?? "exit code " + code));
      child.once("error", (err) => exited(err.code ?? "spawn error"));
    });
    const runtime = await Promise.race([
      ready,
      launcherExit.then((reason) => {
        if (builtServerMissing || !existsSync(RUNTIME_ENTRY)) {
          throw Object.assign(new Error("The built local runtime is missing."), { code: "BUILD_MISSING" });
        }
        throw new Error(launcherCause ?? "The local runtime launcher exited before it was ready (" + reason + ").");
      }),
    ]);
    runtimePid = runtime.pid;
    if (stopping) throw new Error("BeeZilla is stopping.");
    upstream = runtime;
    return runtime;
  }

  async function stopRuntime() {
    const child = supervisor.child;
    // The launcher removes the handshake before it signals Nitro. Keep the PID
    // even if the launcher exits first, since systemd kills the remaining cgroup
    // as soon as this gateway exits.
    const pid = runtimePid ?? (child ? supervisor.readRuntimeFile()?.pid : undefined);
    supervisor.stopping = true;
    if (child) {
      child.kill("SIGTERM");
      const exited = launcherExit.then(() => true);
      if (!(await Promise.race([exited, delay(3500, false, { ref: false })]))) {
        child.kill("SIGKILL");
        if (!(await Promise.race([exited, delay(500, false, { ref: false })]))) {
          throw new Error("The local runtime launcher did not stop.");
        }
      }
    }
    await waitForRuntimeExit(pid, { log });
    rmSync(supervisor.runtimeFile, { force: true });
    supervisor.runtime = null;
    runtimePid = undefined;
  }

  function restartRuntime() {
    if (stopping) return Promise.reject(new Error("BeeZilla is stopping."));
    if (restart) return restart;
    restarting = true;
    upstream = null;
    log("BeeZilla is restarting the local runtime.");
    restart = (async () => {
      await stopRuntime();
      if (stopping) throw new Error("BeeZilla is stopping.");
      const runtime = await startRuntime();
      log("BeeZilla restarted the local runtime.");
      return runtime;
    })().catch((err) => {
      if (!stopping) {
        log("BeeZilla could not restart the local runtime.", true);
        void shutdown(1);
      }
      throw err;
    }).finally(() => {
      restarting = false;
      restart = null;
    });
    return restart;
  }

  async function shutdown(exitCode) {
    if (stopping) return;
    stopping = true;
    upstream = null;
    const closingAccount = connect.close();
    stopUpdateChecks?.();
    tls.close();
    server.close();
    server.closeIdleConnections();
    challengeServer?.close();
    challengeServer?.closeAllConnections();
    log("BeeZilla is stopping.");
    try {
      if (restart) await restart.catch(() => {});
      await stopRuntime();
    } catch (err) {
      log("BeeZilla could not stop the local runtime cleanly. " + redactRuntimeLine(err.message), true);
      exitCode = 1;
    } finally {
      for (const socket of sockets) socket.destroy();
      await Promise.all([relay.close(), closingAccount]);
      process.exit(exitCode);
    }
  }

  process.on("SIGTERM", () => void shutdown(0));
  process.on("SIGINT", () => void shutdown(0));
  let listeningPort = options.listen.port;
  try {
    // Fail closed on a corrupt owner record before opening the public listener.
    const setup = owner.hasOwner() ? null : owner.ensureSetupCode();
    if (connect.hasCredential()) await connect.mint();
    if (stopping) return;
    applyRuntimeEnv();
    initialRuntime = startRuntime();
    await initialRuntime;
    server.listen(options.listen);
    await once(server, "listening");
    if (challengeServer) {
      listeningPort = 80;
      challengeServer.listen(80);
      await once(challengeServer, "listening");
      challengeServer.on("error", () => {
        log("BeeZilla encountered an error on its HTTP-01 listener.", true);
        void shutdown(1);
      });
    }
    tls.start((next) => server.setSecureContext({ ...next, minVersion: "TLSv1.2" }));
    server.on("error", () => {
      log("BeeZilla encountered an error on its public listener.", true);
      void shutdown(1);
    });
    log("BeeZilla gateway is listening on port " + server.address().port + ".");
    if (setup) showSetup(options, server.address().port, tls, setup);
    if (updates) stopUpdateChecks = watchUpdates(updates, { log });
  } catch (err) {
    if (!stopping) {
      log(startupError(err, listeningPort), true);
      await shutdown(1);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (err) {
    console.error(startupError(err));
    process.exitCode = 1;
  }
}

#!/usr/bin/env node
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { once } from "node:events";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { RuntimeSupervisor } from "../desktop/supervisor.mjs";
import { createBridge } from "./gateway/bridge-routes.mjs";
import { loadCipher } from "./gateway/cipher.mjs";
import { createOwnerStore } from "./gateway/owner.mjs";
import { createProxy } from "./gateway/proxy.mjs";
import { createRuntimeEnv } from "./gateway/runtime-env.mjs";
import { authority, createGatewayServer } from "./gateway/server.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const LOG_LIMIT = 5 * 1024 * 1024;
const LOG_FILES = 3;

function config(env) {
  const listen = env.BZ_LISTEN?.trim() || "127.0.0.1:7331";
  const address = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9._-]*)):(\d{1,5})$/i.exec(listen);
  if (!address || Number(address[3]) > 65535 || (!address[1] && listen.startsWith("["))) {
    throw new Error("Set BZ_LISTEN to a host and port, such as 127.0.0.1:7331, [::1]:7331, or :7331.");
  }
  const host = address[1] || address[2] || undefined;
  if (address[1] && !authority("[" + address[1] + "]")) {
    throw new Error("Set BZ_LISTEN to a valid IPv6 address and port.");
  }
  let publicOrigin;
  if (env.BZ_PUBLIC_URL?.trim()) {
    let url;
    try { url = new URL(env.BZ_PUBLIC_URL.trim()); } catch {}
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
  return {
    listen: { host, port: Number(address[3]) }, publicOrigin, publicHosts,
    trustProxy: env.BZ_TRUST_PROXY === "loopback",
    stateDir: env.BZ_STATE_DIR?.trim() || "/var/lib/beezilla",
    keyFile: env.BZ_SECRET_KEY_FILE?.trim() || "/etc/beezilla/secret.key",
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
  try { return readFileSync(join(ROOT, "../VERSION"), "utf8").trim(); } catch {}
  try { return JSON.parse(readFileSync(join(ROOT, "desktop/package.json"), "utf8")).version; } catch {}
  return "unknown";
}

function showSetup({ port, address }, canonical, { code }) {
  const addresses = [address, ...Object.values(networkInterfaces()).flat()
    .filter((entry) => !entry.internal && ["IPv4", "IPv6"].includes(entry.family))
    .map((entry) => entry.address)];
  const origins = new Set(canonical ? [canonical] : []);
  for (const ip of addresses) {
    if (ip === "::" || ip === "0.0.0.0") continue;
    const host = ip.includes(":") ? "[" + ip.split("%", 1)[0] + "]" : ip;
    origins.add("http://" + host + ":" + port);
  }
  // This one first-run block is for the service journal. Never place the code
  // or the fragment links in the gateway file, audit log, or any response.
  console.log(["Set up BeeZilla with one of these links:",
    ...[...origins].map((origin) => origin + "/_bz/setup#code=" + code),
    "Setup code: " + code,
  ].join("\n"));
}

async function main() {
  let options;
  try {
    options = config(process.env);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
    return;
  }
  const dataDir = join(options.stateDir, "data");
  const gatewayDir = join(options.stateDir, "gateway");
  secureDirectory(options.stateDir);
  secureDirectory(dataDir);
  secureDirectory(gatewayDir);
  const { log, paths, tail } = serviceLogs(gatewayDir);

  const owner = createOwnerStore({ stateDir: gatewayDir, log });
  const cipher = loadCipher({ keyFile: options.keyFile, log });
  const applyRuntimeEnv = createRuntimeEnv({ dataDir, cipher, log });
  const supervisor = new RuntimeSupervisor({
    root: ROOT, dataDir,
    // Runtime output may contain provider errors or request data. Surface only
    // known startup facts instead of copying arbitrary output into the journal.
    onLog(line) {
      if (line.includes("[beezilla] built server missing:")) {
        log("The built local runtime is missing from .output/server/index.mjs.", true);
      } else if (line.includes("Error: no free loopback port")) {
        log("The local runtime could not bind a loopback port. Check the service's network permissions and available ports.", true);
      } else if (line.includes("[beezilla] server did not become ready")) {
        log("The local runtime did not become ready. Check the installed runtime files.", true);
      }
    },
  });

  let upstream = null;
  let launcherExit = null;
  let stopping = false;
  let restarting = false;
  let restart;
  const sockets = new Set();
  const proxy = createProxy({ getUpstream: () => upstream, log });
  const bridge = createBridge({
    dataDir, supervisor, cipher, restartRuntime, version: appVersion(),
    logPaths: paths, log, audit: owner.audit, applyRuntimeEnv,
  });
  const server = createGatewayServer({
    ...options, root: ROOT, owner, bridge, proxy, log, logTail: tail, isReady: () => Boolean(upstream),
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  async function startRuntime() {
    supervisor.stopping = false;
    const ready = supervisor.start();
    const child = supervisor.child;
    if (!child) return ready;
    launcherExit = new Promise((done) => {
      const exited = (reason) => {
        done(reason);
        if (!stopping && !restarting) {
          log("The local runtime launcher exited unexpectedly (" + reason + ").", true);
          void shutdown(1);
        }
      };
      child.once("exit", (code, signal) => exited(signal ?? "exit code " + code));
      child.once("error", (err) => exited(err.code ?? "spawn error"));
    });
    const runtime = await Promise.race([
      ready,
      launcherExit.then(() => { throw new Error("The local runtime launcher exited before it was ready."); }),
    ]);
    if (stopping) throw new Error("BeeZilla is stopping.");
    upstream = runtime;
    return runtime;
  }

  async function stopRuntime() {
    const child = supervisor.child;
    if (!child) return;
    const exited = launcherExit;
    if (supervisor.runtime) await supervisor.stop();
    else child.kill("SIGTERM");
    // The supervisor waits for the runtime endpoint and handshake to vanish.
    // Wait for the launcher too so its exit handler cannot clear the new child.
    const closed = await Promise.race([exited.then(() => true), delay(5000, false, { ref: false })]);
    if (!closed) {
      child.kill("SIGTERM");
      if (!(await Promise.race([exited.then(() => true), delay(5000, false, { ref: false })]))) {
        throw new Error("The local runtime launcher did not stop.");
      }
    }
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
    server.close();
    server.closeIdleConnections();
    log("BeeZilla is stopping.");
    const deadline = setTimeout(() => process.exit(exitCode), 39_000);
    try {
      if (restart) await restart.catch(() => {});
      await stopRuntime();
    } catch {
      log("BeeZilla could not stop the local runtime cleanly.", true);
    } finally {
      for (const socket of sockets) socket.destroy();
      clearTimeout(deadline);
      process.exit(exitCode);
    }
  }

  process.on("SIGTERM", () => void shutdown(0));
  process.on("SIGINT", () => void shutdown(0));
  try {
    // Fail closed on a corrupt owner record before opening the public listener.
    const setup = owner.hasOwner() ? null : owner.ensureSetupCode();
    applyRuntimeEnv();
    await startRuntime();
    server.listen(options.listen);
    await once(server, "listening");
    server.on("error", () => {
      log("BeeZilla encountered an error on its public listener.", true);
      void shutdown(1);
    });
    log("BeeZilla gateway is listening on port " + server.address().port + ".");
    if (setup) showSetup(server.address(), options.publicOrigin, setup);
  } catch (err) {
    if (!stopping) {
      log(err.code === "owner_unreadable" ? err.message :
        "BeeZilla could not start. Check the runtime files, state directory, and listen address.", true);
      await shutdown(1);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch {
    console.error("BeeZilla could not initialize its state. Check the installed files and directory permissions.");
    process.exitCode = 1;
  }
}

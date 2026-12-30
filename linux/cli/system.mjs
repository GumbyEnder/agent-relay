import { spawn } from "node:child_process";
import { randomBytes, X509Certificate } from "node:crypto";
import {
  chmodSync, chownSync, closeSync, constants, existsSync, fstatSync, lstatSync, openSync,
  readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { connect, isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

export function command(executable, args, { stdio = ["ignore", "pipe", "pipe"], env = process.env, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio, env, signal });
    let stdout = "";
    let stderr = "";
    function collect(stream, setter) {
      stream?.setEncoding("utf8").on("data", setter);
    }
    collect(child.stdout, (data) => { stdout = (stdout + data).slice(-1024 * 1024); });
    collect(child.stderr, (data) => { stderr = (stderr + data).slice(-64 * 1024); });
    child.once("error", (err) => {
      if (err.code === "ENOENT") resolve({ code: 127, stdout, stderr });
      else reject(err);
    });
    child.once("close", (code, signal) => resolve({ code: code ?? 1, signal, stdout, stderr }));
  });
}

const assignment = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

function configValue(value) {
  value = value.trim();
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replace(/\\(["\\$`])/g, "$1");
  return value.replace(/\\(.)/g, "$1");
}

export function readConfig(text) {
  return Object.fromEntries(text.split(/\r?\n/).flatMap((line) => {
    const match = assignment.exec(line);
    return match ? [[match[1], configValue(match[2])]] : [];
  }));
}

export function replaceConfig(text, values) {
  const parts = text.split(/(\r?\n)/);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  for (const [key, value] of Object.entries(values)) {
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f]/.test(value)) throw new Error("BeeZilla settings must fit on one line.");
    // eslint-disable-next-line no-useless-escape
    const encoded = /^[A-Za-z0-9_.:/,@+\[\]-]*$/.test(value) ? value : '"' + value.replace(/["\\]/g, "\\$&") + '"';
    const replacement = key + "=" + encoded;
    const index = parts.findLastIndex((line, i) => i % 2 === 0 && assignment.exec(line)?.[1] === key);
    if (index >= 0) parts[index] = replacement;
    else {
      if (parts.at(-1)) parts.push(newline, "");
      parts[parts.length - 1] = replacement;
      parts.push(newline, "");
    }
  }
  return parts.join("");
}

export function readRegular(path, limit = 256 * 1024) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error("Expected a small regular file at " + path + ".");
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

export function readOptional(path) {
  try { return readRegular(path); } catch (err) { if (err.code === "ENOENT") return ""; throw err; }
}

export function writeAtomic(path, content, { mode = 0o640, uid, gid } = {}) {
  const temp = path + "." + randomBytes(8).toString("hex");
  try {
    writeFileSync(temp, content, { flag: "wx", mode: 0o600 });
    if (process.geteuid() === 0 && uid !== undefined) chownSync(temp, uid, gid);
    chmodSync(temp, mode);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function updateConfig(path, values, gid) {
  const current = readOptional(path);
  let stat;
  try { stat = lstatSync(path); } catch (err) { if (err.code !== "ENOENT") throw err; }
  if (stat && !stat.isFile()) throw new Error("BeeZilla cannot edit a non-regular config file.");
  const text = replaceConfig(current, values);
  writeAtomic(path, text, { uid: stat?.uid ?? 0, gid: stat?.gid ?? gid, mode: stat ? stat.mode & 0o777 : 0o640 });
  return readConfig(text);
}

export function parseListen(value) {
  const match = /^(?:\[([\da-f:.]+)\]|([a-z\d._-]*)):(\d{1,5})$/i.exec(value);
  const host = match?.[1] ?? match?.[2];
  const port = Number(match?.[3]);
  if (!match || (match[1] && isIP(host) !== 6) || (host && !match[1] && !URL.parse("http://" + host)) || port < 1 || port > 65535) {
    throw new Error("Use host:port, [IPv6]:port, or :port with a port from 1 through 65535.");
  }
  const actual = host?.toLowerCase() === "localhost" ? "127.0.0.1" : host || undefined;
  return { host: actual, port };
}

export function endpoint(config) {
  const mode = config.BZ_TLS?.trim() || "self-signed";
  const address = mode === "letsencrypt" ? ":443" : config.BZ_LISTEN?.trim() || ":7331";
  const listen = parseListen(address);
  let publicOrigin;
  if (config.BZ_PUBLIC_URL?.trim()) {
    const url = URL.parse(config.BZ_PUBLIC_URL.trim());
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("Set BZ_PUBLIC_URL to an HTTP or HTTPS origin.");
    }
    publicOrigin = url.origin;
  }
  return { mode, address, listen, publicOrigin, secure: !["proxy", "off"].includes(mode) };
}

export function probeHost(listen) {
  if (!listen.host || listen.host === "0.0.0.0") return "127.0.0.1";
  if (isIP(listen.host) === 6 && new URL("http://[" + listen.host + "]").hostname === "[::]") return "::1";
  return listen.host;
}

export function probePort(listen) {
  return new Promise((resolve) => {
    const socket = connect({ host: probeHost(listen), port: listen.port, timeout: 1500 });
    const finish = (result) => { socket.destroy(); resolve(result); };
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export function probeHealth({ secure, listen }, timeout = 1500) {
  return new Promise((resolve) => {
    const get = secure ? httpsGet : httpGet;
    const request = get({
      host: probeHost(listen), port: listen.port, path: "/_bz/health",
      // A local diagnostic checks the public health response and reads the
      // certificate. It sends no credentials and performs no trusted action.
      rejectUnauthorized: false, agent: false, signal: AbortSignal.timeout(timeout),
    }, (response) => {
      const peer = response.socket.getPeerCertificate?.();
      const certificate = peer?.raw ? new X509Certificate(peer.raw) : null;
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
        if (body.length > 2048) response.destroy(new Error("Invalid BeeZilla health response."));
      });
      response.once("error", () => resolve({ ok: false, certificate }));
      response.on("end", () => {
        let ok = false;
        // eslint-disable-next-line no-empty
        try { ok = response.statusCode === 200 && JSON.parse(body).ok === true; } catch {}
        resolve({ ok, certificate });
      });
    });
    request.once("error", () => resolve({ ok: false, certificate: null }));
  });
}

export async function waitForHealth(target) {
  const stop = Date.now() + 60_000;
  do {
    const result = await probeHealth(target, Math.max(1, Math.min(1500, stop - Date.now())));
    if (result.ok) return result;
    if (Date.now() < stop) await delay(Math.min(500, stop - Date.now()));
  } while (Date.now() < stop);
  return null;
}

export function certificateFile(config, target, stateDir) {
  if (target.mode === "files") return config.BZ_TLS_CERT;
  if (target.mode === "self-signed" || target.mode === "letsencrypt") {
    const cache = stateDir + "/tls/";
    return target.mode === "letsencrypt" && existsSync(cache + "acme.pem") ? cache + "acme.pem" : cache + "self-signed.pem";
  }
}

const restrictive = (policy) => /^(drop|reject)$/i.test(policy);

function portIncludes(value, port) {
  if (Array.isArray(value?.set)) return value.set.some((entry) => portIncludes(entry, port));
  if (Array.isArray(value?.range)) return value.range[0] <= port && port <= value.range[1];
  return typeof value === "number" && value === port;
}

export function nftInputBlocked(ruleset, port) {
  const rows = ruleset.nftables;
  if (!Array.isArray(rows)) throw new Error("Invalid nftables ruleset.");
  const chains = rows.flatMap((row) => row.chain ? [row.chain] : []);
  const rules = rows.flatMap((row) => row.rule ? [row.rule] : []);
  const inputs = chains.filter((chain) => chain.hook === "input"
    && ["ip", "ip6", "inet"].includes(chain.family) && restrictive(chain.policy));
  function allows({ family, table, name }, visited = new Set()) {
    if (visited.has(name)) return false;
    const seen = new Set(visited).add(name);
    return rules.some((rule) => {
      if (rule.family !== family || rule.table !== table || rule.chain !== name) return false;
      const matches = rule.expr.flatMap(({ match }) => match ? [match] : []);
      const portTests = matches.filter(({ left }) => ["tcp", "udp"].includes(left?.payload?.protocol)
        && left.payload.field === "dport");
      const portMatches = portTests.length && portTests.every(({ op, left, right }) =>
        ["==", "in"].includes(op) && left.payload.protocol === "tcp" && portIncludes(right, port));
      const unconditional = !matches.length && rule.expr.every((item) =>
        ["accept", "counter", "comment", "jump", "goto"].some((key) => Object.hasOwn(item, key)));
      if (!unconditional && !portMatches) return false;
      if (rule.expr.some(({ accept }) => accept === null)) return true;
      const jump = rule.expr.find((item) => item.jump || item.goto);
      const target = (jump?.jump ?? jump?.goto)?.target;
      return Boolean(target && allows({ family, table, name: target }, seen));
    });
  }
  return inputs.length ? inputs.some((chain) => !allows(chain)) : null;
}

export function iptablesInputBlocked(rules, port) {
  const lines = rules.split(/\r?\n/);
  if (!lines.some((line) => /^-P INPUT (DROP|REJECT)\s*$/i.test(line))) return null;
  const allows = lines.some((line) => {
    const rule = line.split(/\s+/);
    if (rule[0] !== "-A" || rule[1] !== "INPUT" || !/ -j ACCEPT(?:\s|$)/.test(line)) return false;
    if (/^-A INPUT(?: -p tcp)? -j ACCEPT\s*$/.test(line)) return true;
    if (!/ -p tcp(?:\s|$)/.test(line) || /(?:^|\s)!\s/.test(line)) return false;
    const ports = / --dports? (\d+(?::\d+)?(?:,\d+(?::\d+)?)*)\b/.exec(line)?.[1];
    return ports?.split(",").some((entry) => {
      const [min, max = min] = entry.split(":").map(Number);
      return min <= port && port <= max;
    });
  });
  return !allows;
}

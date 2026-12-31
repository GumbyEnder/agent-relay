import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, X509Certificate } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { createSecureContext } from "node:tls";
import { domainToASCII } from "node:url";
import { createAcme, PRODUCTION_DIRECTORY } from "./acme.mjs";
import { ipBytes, selfSignedCertificate } from "./der.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CLOCK_SKEW = 5 * 60_000;
const ISSUANCE_WINDOW = 7 * DAY;
const retryDelay = (failures) => [HOUR, 6 * HOUR, DAY][Math.min(failures - 1, 2)];
const MODES = ["self-signed", "letsencrypt", "files", "proxy", "off"];
export const CHECK_FINGERPRINT = "If your browser warns about this self-signed certificate, compare its SHA-256 fingerprint with the one in the server’s setup output before continuing.";
export const PLAIN_HTTP_NOTICE = "The microphone needs HTTPS. Open BeeZilla over HTTPS to use it.";

export function loopbackHost(host) {
  const value = host?.toLowerCase();
  if (value === "localhost") return true;
  if (isIP(value ?? "") === 4) return value.startsWith("127.");
  if (isIP(value ?? "") !== 6 || value.includes("%")) return false;
  const hex = ipBytes(value).toString("hex");
  return hex === "00000000000000000000000000000001" || /^0{20}ffff7f/.test(hex);
}

export function interfaceIPs(list = networkInterfaces) {
  let interfaces;
  try { interfaces = list(); } catch { return []; }
  return Object.values(interfaces).flat().filter((entry) => !entry.internal)
    .map(({ address }) => address.split("%", 1)[0]);
}

function ipKey(ip) {
  return ipBytes(ip).toString("hex");
}

function publicAddress(ip) {
  const bytes = ipBytes(ip);
  const [a, b, c] = bytes;
  if (bytes.length === 16) {
    return (a & 0xe0) === 0x20 && !(a === 0x20 && b === 1 && c === 0x0d && bytes[3] === 0xb8)
      && !(a === 0x3f && b === 0xff);
  }
  return !([0, 10, 127].includes(a) || a >= 224 || (a === 100 && b >= 64 && b < 128)
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c))))
    || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
    || (a === 203 && b === 0 && c === 113));
}

function normalizeNames(hosts, ips) {
  const dns = new Set();
  const addresses = new Map();
  for (const raw of [...hosts, ...ips]) {
    let value = raw.toLowerCase();
    if (!isIP(value)) {
      const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
      value = bracket ? bracket[1] : value.replace(/:\d+$/, "");
    }
    if (isIP(value) && !value.includes("%")) addresses.set(ipKey(value), value);
    else {
      const ascii = domainToASCII(value).replace(/\.$/, "");
      if (ascii && ascii.length <= 253 && ascii.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) dns.add(ascii);
    }
  }
  return { dnsNames: [...dns].sort(), ipAddresses: [...addresses.values()] };
}

function ipv6Flags() {
  try { return readFileSync("/proc/net/if_inet6", "utf8"); } catch { return ""; }
}

export function certificateIdentifiers({ hosts = [], ips = interfaceIPs(), ipv6State = ipv6Flags() } = {}) {
  const configured = normalizeNames(hosts, []);
  const dns = configured.dnsNames.filter((name) => name !== "localhost" && !name.endsWith(".localhost"));
  if (dns.length) return dns.map((value) => ({ type: "dns", value }));

  const stable = new Set();
  for (const row of ipv6State.split("\n")) {
    const [ip, , , , flags] = row.trim().split(/\s+/);
    // IFA_F_TEMPORARY (also named SECONDARY), DADFAILED, DEPRECATED, TENTATIVE.
    if (/^[0-9a-f]{32}$/i.test(ip) && /^[0-9a-f]+$/i.test(flags ?? "")
      && !(parseInt(flags, 16) & 0x69)) stable.add(ip.toLowerCase());
  }
  const candidates = hosts.length ? configured.ipAddresses :
    normalizeNames([], ips).ipAddresses.filter((ip) => isIP(ip) === 4 || stable.has(ipKey(ip)));
  return candidates.filter(publicAddress).map((value) => ({ type: "ip", value }));
}

function sameNames(cert, { dnsNames, ipAddresses }) {
  return cert.subjectAltName?.split(", ").length === dnsNames.length + ipAddresses.length
    && dnsNames.every((name) => cert.checkHost(name, { subject: "never", wildcards: false }))
    && ipAddresses.every((ip) => cert.checkIP(ip));
}

function keyPair() {
  return generateKeyPairSync("ec", { namedCurve: "P-256" });
}

function privatePem(key) {
  return key.export({ type: "pkcs8", format: "pem" });
}

function pair(cert, key) {
  cert = cert.trimEnd() + "\n";
  const leaf = new X509Certificate(cert);
  const privateKey = createPrivateKey(key);
  if (!leaf.checkPrivateKey(privateKey)) throw new Error("The TLS private key does not match the certificate.");
  // Validate the entire chain as well as the leaf before replacing a usable context.
  createSecureContext({ cert, key, minVersion: "TLSv1.2" });
  return { cert, key, leaf };
}

function storedPair(path) {
  const pem = readFileSync(path, "utf8");
  return pair(pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g)?.join("\n") ?? "", pem);
}

function store(path, content, exclusive = false) {
  const temp = path + "." + randomBytes(8).toString("hex") + ".tmp";
  try {
    writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    chmodSync(temp, 0o600);
    if (exclusive) linkSync(temp, path);
    else renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function accountKey(path) {
  try { return createPrivateKey(readFileSync(path)); } catch (err) { if (err.code !== "ENOENT") throw err; }
  const { privateKey } = keyPair();
  try { store(path, privatePem(privateKey), true); } catch (err) {
    if (err.code !== "EEXIST") throw err;
    return createPrivateKey(readFileSync(path));
  }
  return privateKey;
}

function fileVersion(path) {
  const { mtimeMs, ino, size } = statSync(path);
  return mtimeMs + ":" + ino + ":" + size;
}

function renewalError(err) {
  if (err.httpStatus === 429 || err.acmeType?.endsWith(":rateLimited")) {
    return "The certificate authority has temporarily rate-limited renewal.";
  }
  if (err.validation || /:(dns|connection|unauthorized|incorrectResponse)$/.test(err.acmeType ?? "")) {
    return "HTTP-01 validation failed. Make sure port 80 is reachable from the internet and DNS points to this server.";
  }
  return "BeeZilla could not obtain a trusted certificate. Check the ACME service, configured names, and public port 80.";
}

export function createTls({
  mode = "self-signed", stateDir, listen, hosts = [], acmeHosts = hosts, ips = interfaceIPs(), certFile, keyFile,
  acme = {}, log = () => {}, now = Date.now, wallNow = Date.now, allowPlainHttp = false,
}) {
  if (!MODES.includes(mode)) throw new Error("Set BZ_TLS to self-signed, letsencrypt, files, proxy, or off.");
  const local = loopbackHost(listen?.host);
  if (mode === "proxy" && !local) throw new Error("Set BZ_LISTEN to a loopback address when BZ_TLS=proxy.");
  if (mode === "off" && !local && !allowPlainHttp) {
    throw new Error("Set BZ_LISTEN to a loopback address, enable TLS, or explicitly set BZ_ALLOW_PLAIN_HTTP=1.");
  }
  const enabled = !["proxy", "off"].includes(mode);
  const selfNames = normalizeNames(["localhost", hostname(), ...hosts], ["127.0.0.1", "::1", ...ips]);
  const identifiers = certificateIdentifiers({ hosts: acmeHosts, ips });
  const acmeNames = normalizeNames(identifiers.map(({ value }) => value), []);
  const namesKey = createHash("sha256").update(identifiers.map(({ type, value }) =>
    type + ":" + (type === "ip" ? ipKey(value) : value)).sort().join("\n")).digest("hex");
  const directory = enabled && mode !== "files" ? join(stateDir, "tls") : null;
  const selfFile = directory && join(directory, "self-signed.pem");
  const acmeFile = directory && join(directory, "acme.pem");
  const historyFile = directory && join(directory, "acme-history.json");
  const controller = new AbortController();
  const challenges = new Map();
  let current;
  let issued = false;
  let warning;
  let warnedExpiry;
  let fileStamp;
  let nextAttempt = 0;
  let issuanceFailures = 0;
  let localFailures = 0;
  let downloaded;
  let history = {};
  let timer;
  let onChange;
  let pending;
  let client;

  if (directory) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
  }

  function use(next, trusted) {
    const before = current?.leaf.fingerprint256;
    const after = next.leaf.fingerprint256;
    const changed = before !== after || current?.cert !== next.cert || issued !== trusted;
    if (changed && onChange) onChange({ cert: next.cert, key: next.key });
    current = next;
    issued = trusted;
    if (before && before !== after) log("BeeZilla replaced TLS certificate " + before + " with " + after + ".");
  }

  function ensureSelfSigned() {
    let previous;
    try { previous = storedPair(selfFile); } catch (err) {
      if (err.code !== "ENOENT") log("BeeZilla could not read its self-signed TLS certificate. It will generate a replacement.");
    }
    previous ??= issued ? undefined : current;
    const at = now();
    if (previous && previous.leaf.validFromDate.getTime() <= at + CLOCK_SKEW
      && previous.leaf.validToDate.getTime() - at > 30 * DAY && sameNames(previous.leaf, selfNames)) {
      // eslint-disable-next-line react-hooks/rules-of-hooks
      return use(previous, false);
    }
    const { privateKey, publicKey } = keyPair();
    const cert = selfSignedCertificate({
      privateKey, publicKey, commonName: "BeeZilla", ...selfNames,
      notBefore: new Date(at - 5 * 60_000), notAfter: new Date(at - 5 * 60_000 + 397 * DAY), serial: randomBytes(16),
    });
    const key = privatePem(privateKey);
    const generated = pair(cert, key);
    // A single private PEM bundle prevents a crash from pairing a new key with
    // an old certificate. The public certificate is still sent over TLS.
    try { store(selfFile, cert + key); } catch (err) {
      if (!current) throw err;
      log("BeeZilla could not save its replacement self-signed certificate. It will serve it from memory.");
    }
    if (!current && previous) log("BeeZilla replaced TLS certificate " + previous.leaf.fingerprint256 + " with " + generated.leaf.fingerprint256 + ".");
    // eslint-disable-next-line react-hooks/rules-of-hooks
    use(generated, false);
  }

  function loadFiles() {
    if (!certFile || !keyFile) throw new Error("Set both BZ_TLS_CERT and BZ_TLS_KEY in files mode.");
    const stamp = fileVersion(certFile) + "/" + fileVersion(keyFile);
    if (stamp !== fileStamp) {
      // eslint-disable-next-line react-hooks/rules-of-hooks
      use(pair(readFileSync(certFile, "utf8"), readFileSync(keyFile, "utf8")), true);
      fileStamp = stamp;
    }
    if (current.leaf.validToDate.getTime() - now() <= 14 * DAY && warnedExpiry !== current.leaf.fingerprint256) {
      warnedExpiry = current.leaf.fingerprint256;
      log("The configured TLS certificate has expired or expires within 14 days. Renew the certificate files.");
    }
  }

  if (mode === "files") loadFiles();
  if (mode === "self-signed") ensureSelfSigned();
  if (mode === "letsencrypt") {
    try {
      history = JSON.parse(readFileSync(historyFile, "utf8"));
      if (!history || typeof history !== "object" || Array.isArray(history)) throw new Error();
    } catch (err) {
      history = {};
      if (err.code !== "ENOENT") {
        warning = "BeeZilla could not read its ACME issuance history. Fix the history file before requesting certificates.";
        log(warning);
        nextAttempt = now() + ISSUANCE_WINDOW;
      }
    }
    try {
      const cached = storedPair(acmeFile);
      const at = now();
      if (sameNames(cached.leaf, acmeNames)) {
        if (cached.leaf.validToDate.getTime() <= at) {
          warning = "The trusted certificate expired. BeeZilla is serving a self-signed certificate.";
          log(warning);
        } else if (cached.leaf.validFromDate.getTime() <= at + CLOCK_SKEW) {
          // eslint-disable-next-line react-hooks/rules-of-hooks
          use(cached, true);
        }
      }
    } catch (err) {
      if (err.code !== "ENOENT") log("BeeZilla could not read the saved ACME certificate. It will request another one.");
    }
    if (!current) ensureSelfSigned();
  }

  function recentIssuances() {
    const cutoff = now() - ISSUANCE_WINDOW;
    for (const [key, values] of Object.entries(history)) {
      const recent = Array.isArray(values) ? values.filter((at) => Number.isFinite(at) && at > cutoff) : [];
      if (recent.length) history[key] = recent;
      else delete history[key];
    }
    return history[namesKey] ?? [];
  }

  function activateDownload() {
    try {
      // Keep a fetched certificate even if any local operation fails. A
      // retry resumes the failed step without spending another ACME order.
      if (!downloaded.recorded) {
        store(historyFile, JSON.stringify(history) + "\n");
        downloaded.recorded = true;
      }
      const { cert, key } = downloaded;
      const next = downloaded.pair ??= pair(cert, key);
      const wallTime = wallNow();
      if (!sameNames(next.leaf, acmeNames) || next.leaf.validFromDate.getTime() > wallTime + CLOCK_SKEW
        || next.leaf.validToDate.getTime() <= wallTime) {
        throw new Error("The issued certificate does not cover the requested names or has invalid dates.");
      }
      if (!downloaded.saved) {
        store(acmeFile, cert.trimEnd() + "\n" + key);
        downloaded.saved = true;
      }
      // eslint-disable-next-line react-hooks/rules-of-hooks
      use(next, true);
      downloaded = undefined;
      warning = undefined;
      nextAttempt = 0;
      localFailures = 0;
    } catch {
      warning = "BeeZilla obtained a trusted certificate but could not save or activate it. It will retry the local step.";
      log(warning);
      nextAttempt = now() + retryDelay(++localFailures);
    }
  }

  function fallbackIfExpired() {
    if (!issued || current.leaf.validToDate.getTime() > now()) return;
    warning = "The trusted certificate expired. BeeZilla is serving a self-signed certificate and has disabled HSTS.";
    ensureSelfSigned();
    log(warning);
  }

  async function renew() {
    fallbackIfExpired();
    if (now() < nextAttempt) return;
    if (downloaded) return activateDownload();
    if (issued) {
      const expires = current.leaf.validToDate.getTime();
      const lifetime = expires - current.leaf.validFromDate.getTime();
      if (expires - now() > lifetime / 3) return;
    }
    const recent = recentIssuances();
    if (recent.length >= 4) {
      warning = "BeeZilla issued four certificates for these names in seven days. It will wait before placing another order.";
      log(warning);
      nextAttempt = Math.min(...recent) + ISSUANCE_WINDOW;
      return;
    }
    try {
      if (!identifiers.length) throw new Error("No public certificate names are configured.");
      client ??= createAcme({
        directoryUrl: acme.directoryUrl ?? PRODUCTION_DIRECTORY, privateKey: accountKey(join(directory, "acme-account.key")),
        email: acme.email, profile: acme.profile, fetch: acme.fetch, signal: controller.signal,
      });
      const { privateKey, publicKey } = keyPair();
      const cert = await client.issue({
        identifiers, privateKey, publicKey,
        setChallenge(token, value) {
          if (value === null) challenges.delete(token);
          else challenges.set(token, value);
        },
      });
      if (controller.signal.aborted) return;
      history[namesKey] = [...recent, now()];
      downloaded = { cert, key: privatePem(privateKey) };
      issuanceFailures = 0;
    } catch (err) {
      if (controller.signal.aborted) return;
      warning = identifiers.length ? renewalError(err) : "No public DNS name or IP address is configured for a trusted certificate.";
      log(warning);
      nextAttempt = now() + Math.max(retryDelay(++issuanceFailures), err.retryAfterMs ?? 0);
      return;
    }
    activateDownload();
  }

  function refresh() {
    if (pending) return pending;
    pending = Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      if (mode === "files") {
        try { loadFiles(); } catch { log("BeeZilla could not reload the TLS certificate and key. It is still serving the previous certificate."); }
      } else if (mode === "self-signed") {
        ensureSelfSigned();
      } else if (mode === "letsencrypt") {
        await renew();
        if (!issued && current.leaf.validToDate.getTime() - now() < 30 * DAY) ensureSelfSigned();
      }
    }).finally(() => { pending = undefined; });
    return pending;
  }

  function schedule() {
    if (controller.signal.aborted || !enabled) return;
    const interval = mode === "files" ? 60_000 : mode === "self-signed" ? 6 * HOUR : (5.5 + Math.random()) * HOUR;
    const at = now();
    const retry = mode === "letsencrypt" && nextAttempt > at ? nextAttempt - at : Infinity;
    const expiry = mode === "letsencrypt" && issued ? Math.max(1000, current.leaf.validToDate.getTime() - at) : Infinity;
    const wait = Math.min(interval, retry, expiry);
    timer = setTimeout(() => {
      refresh().catch(() => log("BeeZilla could not refresh its TLS certificate.")).finally(schedule);
    }, wait).unref();
  }

  return {
    enabled,
    trustProxy: mode === "proxy",
    options: () => current && ({ cert: current.cert, key: current.key, minVersion: "TLSv1.2", ALPNProtocols: ["http/1.1"] }),
    fingerprint: () => current?.leaf.fingerprint256,
    selfSigned: () => enabled && !issued,
    hsts: () => enabled && issued && (mode !== "letsencrypt" || current.leaf.validToDate.getTime() > now()),
    notice: () => (mode === "off" && !local ? PLAIN_HTTP_NOTICE : warning),
    challenge(token) { return challenges.get(token); },
    refresh,
    retryAt: () => nextAttempt,
    start(change) {
      onChange = change;
      if (mode === "letsencrypt") void refresh().catch(() => log("BeeZilla could not refresh its TLS certificate.")).finally(schedule);
      else schedule();
    },
    close() {
      controller.abort();
      clearTimeout(timer);
      challenges.clear();
    },
  };
}

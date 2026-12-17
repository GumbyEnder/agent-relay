#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign, verify, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { Agent, request } from "node:https";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createAcmeListener, setupLinks } from "../linux/gateway.mjs";
import { createAcme } from "../linux/gateway/acme.mjs";
import { certificateSigningRequest, integer, ipBytes, oid, selfSignedCertificate, time } from "../linux/gateway/der.mjs";
import { redactRuntimeLine, waitForRuntimeExit } from "../linux/gateway/runtime-process.mjs";
import { createGatewayServer } from "../linux/gateway/server.mjs";
import { certificateIdentifiers, createTls, interfaceIPs } from "../linux/gateway/tls.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const cache = join(root, "linux/.cache");
mkdirSync(cache, { recursive: true });
const scratch = mkdtempSync(join(cache, "test-tls-"));
const DAY = 86_400_000;
const HOUR = 3_600_000;
const LOOPBACK = { host: "127.0.0.1", port: 0 };
const keys = () => generateKeyPairSync("ec", { namedCurve: "P-256" });
const digest = (value) => createHash("sha256").update(value).digest("hex");
const fingerprint = (value) => new X509Certificate(value).fingerprint256;
const fixtures = new Set();
let failures = 0;

async function check(name, run) {
  try {
    await run();
    console.log("PASS  " + name);
  } catch (err) {
    failures++;
    console.log("FAIL  " + name + " — " + err.message);
    if (process.env.BZ_TEST_STACK === "1") console.error(err.stack);
  }
}

async function waitFor(observed, describe) {
  const deadline = performance.now() + 15_000;
  for (;;) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error("Timed out waiting for " + describe() + ".");
    if (await observed(remaining)) return;
    await delay(Math.min(50, Math.max(0, deadline - performance.now())));
  }
}

function certFixture(dnsNames = ["localhost"], ipAddresses = ["127.0.0.1"], days = 30) {
  const pair = keys();
  const at = Math.floor(Date.now() / 1000) * 1000;
  const notBefore = new Date(at - DAY);
  const notAfter = new Date(at + days * DAY);
  const cert = selfSignedCertificate({
    ...pair, commonName: "BeeZilla test", dnsNames, ipAddresses, notBefore, notAfter, serial: 0x80n,
  });
  return { ...pair, cert, key: pair.privateKey.export({ type: "pkcs8", format: "pem" }), notBefore, notAfter };
}

// Read only the DER lengths and tags we assert on. This does not share the
// encoder code, so a structural error in a CSR or extension cannot agree with itself.
function element(buffer, start = 0) {
  const tag = buffer[start];
  let offset = start + 2;
  let length = buffer[start + 1];
  if (length & 0x80) {
    const widths = length & 0x7f;
    length = 0;
    for (let i = 0; i < widths; i++) length = length * 256 + buffer[offset++];
  }
  const end = offset + length;
  assert.ok(end <= buffer.length);
  return {
    tag, end, encoded: buffer.subarray(start, end), value: buffer.subarray(offset, end),
    children() {
      const items = [];
      for (let at = offset; at < end;) {
        const child = element(buffer, at);
        items.push(child);
        at = child.end;
        assert.ok(at <= end);
      }
      return items;
    },
  };
}

async function listen(server) {
  server.listen(0, LOOPBACK.host);
  await once(server, "listening");
  fixtures.add(server);
  return server.address().port;
}

async function closeServer(server) {
  if (!server?.listening) return;
  fixtures.delete(server);
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeAllConnections?.();
  await closed;
}

function service(tls) {
  return createGatewayServer({ root, tls, owner: { hasOwner: () => false }, bridge: {}, proxy: {} });
}

function httpsGet(port, path, agent) {
  return new Promise((resolve, reject) => {
    const req = request({ ...LOOPBACK, port, path, agent, signal: AbortSignal.timeout(5000) }, async (res) => {
      const peer = res.socket.getPeerCertificate().fingerprint256;
      const socketPort = res.socket.localPort;
      try {
        const chunks = [];
        for await (const part of res) chunks.push(part);
        resolve({ status: res.statusCode, headers: res.headers, peer, socketPort, text: Buffer.concat(chunks).toString() });
      } catch (err) { reject(err); }
    });
    req.once("error", reject);
    req.end();
  });
}

const pebbleVersion = "v2.10.3";
const pebbleHashes = {
  "darwin-amd64": "bc1bbf5f923e355ee7f4f3ca88b9eb606e95ec7c326787ce09e83330bb8480b2",
  "darwin-arm64": "4d829e2bcb4541e6d4ecd0a9cf3d1350e83699d8929a51bba5cb500aef599096",
  "linux-amd64": "7e33cf3e426b67e9e647c44e8cc91683caa8ab331f7a99e5e27fcee291c4c7e2",
  "linux-arm64": "1dc8fa9b1dd68529eb62fe685d3a40d5929cea8a17fefbff0940aed0901a1a47",
};

async function pebbleBinary() {
  const platform = process.platform + "-" + (process.arch === "x64" ? "amd64" : process.arch);
  const [os, arch] = platform.split("-");
  const expected = pebbleHashes[platform];
  if (!expected) throw new Error("no pinned Pebble build for " + platform);
  const asset = "pebble-" + platform + ".tar.gz";
  const archive = join(cache, "pebble-" + pebbleVersion + "-" + platform + ".tar.gz");
  let cached;
  try { cached = readFileSync(archive); } catch (err) { if (err.code !== "ENOENT") throw err; }
  if (!cached || digest(cached) !== expected) {
    const url = "https://github.com/letsencrypt/pebble/releases/download/" + pebbleVersion + "/" + asset;
    const res = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    if (!res.ok) throw new Error("Pebble archive download returned HTTP " + res.status);
    cached = Buffer.from(await res.arrayBuffer());
    if (digest(cached) !== expected) throw new Error("Pebble archive failed SHA-256 verification");
    const staged = join(scratch, asset);
    writeFileSync(staged, cached, { mode: 0o600 });
    renameSync(staged, archive);
  }
  execFileSync("tar", ["-xzf", archive, "-C", scratch], { timeout: 10_000 });
  const binary = join(scratch, "pebble-" + platform, os, arch, "pebble");
  // The published tarball contains a regular file without execute permission.
  chmodSync(binary, 0o700);
  return binary;
}

function httpsFetch(ca) {
  const agent = new Agent({ keepAlive: true, ca });
  return {
    close: () => agent.destroy(),
    fetch: (url, options = {}) => new Promise((resolve, reject) => {
      const req = request(url, { ...options, agent }, async (res) => {
        try {
          const chunks = [];
          for await (const part of res) chunks.push(part);
          resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, { status: res.statusCode, headers: res.headers }));
        } catch (error) { reject(error); }
      });
      req.once("error", reject);
      req.end(options.body);
    }),
  };
}

async function localDns() {
  // Pebble's custom resolver sends length-prefixed DNS messages over TCP.
  function answer(query) {
    let end = 12;
    while (end < query.length && query[end]) end += 1 + query[end];
    if (end + 5 > query.length) return Buffer.alloc(0);
    const answerA = query.readUInt16BE(end + 1) === 1;
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    header.writeUInt16BE(0x8180, 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(answerA ? 1 : 0, 6);
    const address = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 0, 0, 4, 127, 0, 0, 1]);
    return Buffer.concat([header, query.subarray(12, end + 5), ...(answerA ? [address] : [])]);
  }
  const dns = createServer((socket) => {
    let input = Buffer.alloc(0);
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      input = Buffer.concat([input, chunk]);
      if (input.length < 2 || input.length < input.readUInt16BE(0) + 2) return;
      const result = answer(input.subarray(2, input.readUInt16BE(0) + 2));
      const length = Buffer.alloc(2);
      length.writeUInt16BE(result.length);
      socket.end(Buffer.concat([length, result]));
    });
  });
  await listen(dns);
  return dns;
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await closeServer(server);
  return port;
}

async function startPebble(challengePort, dnsPort) {
  const binary = await pebbleBinary();
  const servicePort = await freePort();
  const managementPort = await freePort();
  const { cert, key } = certFixture();
  const certFile = join(scratch, "pebble-cert.pem");
  const keyFile = join(scratch, "pebble-key.pem");
  const configFile = join(scratch, "pebble.json");
  writeFileSync(certFile, cert);
  writeFileSync(keyFile, key, { mode: 0o600 });
  writeFileSync(configFile, JSON.stringify({ pebble: {
    listenAddress: LOOPBACK.host + ":" + servicePort, managementListenAddress: LOOPBACK.host + ":" + managementPort,
    certificate: certFile, privateKey: keyFile, httpPort: challengePort, tlsPort: challengePort,
    retryAfter: { authz: 1, order: 1 }, keyAlgorithm: "ecdsa",
    profiles: {
      default: { description: "DNS certificate", validityPeriod: 90 * 86_400 },
      shortlived: { description: "Short-lived IP certificate", validityPeriod: 160 * 3600 },
    },
  } }));
  const env = { ...process.env, PEBBLE_VA_NOSLEEP: "1", PEBBLE_WFE_NONCEREJECT: "0", PEBBLE_AUTHZREUSE: "0" };
  for (const name of ["PEBBLE_VA_ALWAYS_VALID", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
    "http_proxy", "https_proxy", "all_proxy"]) delete env[name];
  const child = spawn(binary, ["-config", configFile, "-dnsserver", LOOPBACK.host + ":" + dnsPort], {
    cwd: scratch, env, stdio: ["ignore", "pipe", "pipe"],
  });
  const transport = httpsFetch(cert);
  let output = "";
  let spawnError;
  const collect = (chunk) => { output = (output + chunk).slice(-12_000); };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  child.on("error", (err) => { spawnError = err; });
  const closed = once(child, "close").catch(() => {});
  async function close() {
    transport.close();
    if (child.exitCode === null && !child.signalCode) child.kill("SIGTERM");
    await closed;
  }
  const directoryUrl = "https://" + LOOPBACK.host + ":" + servicePort + "/dir";
  let lastProbe;
  try {
    await waitFor(async (remaining) => {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode) throw new Error("Pebble exited before its directory answered: " + output.trim().split("\n").at(-1));
      try {
        const response = await transport.fetch(directoryUrl, {
          headers: { "user-agent": "BeeZilla Pebble test" }, signal: AbortSignal.timeout(Math.min(500, Math.ceil(remaining))),
        });
        if (response.ok) return true;
        lastProbe = "HTTP " + response.status + " " + (await response.text()).slice(0, 220);
      } catch (err) { lastProbe = err.code ?? err.message; }
      return false;
    }, () => "the Pebble directory (" + (lastProbe ?? "no response") + "): " + output.trim().split("\n").at(-1));
    return { directoryUrl, fetch: transport.fetch, close, output: () => output };
  } catch (error) {
    await close();
    throw error;
  }
}

async function acmeChecks() {
  let active;
  let failChallenge = false;
  const validatedTokens = new Set();
  const listener = createAcmeListener({ tls: {
    challenge(token) {
      const answer = active?.challenge(token);
      if (answer) validatedTokens.add(token);
      return answer && failChallenge ? "wrong validation response" : answer;
    },
  } });
  const port = await listen(listener);
  const dns = await localDns();
  let pebble;
  const controllers = [];
  try {
    try {
      pebble = await startPebble(port, dns.address().port);
    } catch (err) {
      console.log("SKIP  acme (" + err.message.replace(/[\r\n]/g, " ") + ")");
      return;
    }
    console.log("INFO  ACME uses Pebble " + pebbleVersion + " with local DNS and real HTTP-01 validation");
    const { directoryUrl } = pebble;
    const dnsName = "bee.example.test";
    const dnsAuthorizations = new Map();
    let validationDetail;
    let orders = 0;
    let ordersUnavailable = false;
    let retryFrom;
    let retriedWithFreshNonce = false;
    async function fetcher(url, options) {
      if (new URL(url).pathname === "/order-plz" && !retriedWithFreshNonce) {
        const jws = JSON.parse(options.body);
        const header = JSON.parse(Buffer.from(jws.protected, "base64url"));
        assert.equal(typeof header.kid, "string");
        if (!retryFrom) {
          retryFrom = { nonce: header.nonce, at: performance.now() };
          return new Response(JSON.stringify({ type: "urn:ietf:params:acme:error:badNonce" }), {
            status: 400, headers: { "retry-after": "1" },
          });
        }
        assert.notEqual(header.nonce, retryFrom.nonce);
        assert.ok(performance.now() - retryFrom.at >= 1000);
        retriedWithFreshNonce = true;
      }
      if (new URL(url).pathname === "/order-plz") {
        orders++;
        if (ordersUnavailable) return new Response("{}", { status: 503 });
      }
      const response = await pebble.fetch(url, options);
      if (new URL(url).pathname.startsWith("/authZ/")) {
        const auth = await response.clone().json();
        if (auth.status === "valid" && auth.identifier?.value === dnsName) {
          const header = JSON.parse(Buffer.from(JSON.parse(options.body).protected, "base64url"));
          dnsAuthorizations.set(url, header.kid);
        }
        validationDetail = auth.challenges?.find((challenge) => challenge.error)?.error?.detail ?? validationDetail;
      }
      return response;
    }
    let at = Date.now() - 60_000;
    const logs = [];
    const stateDir = join(scratch, "acme-dns");
    const options = {
      mode: "letsencrypt", stateDir, listen: LOOPBACK, hosts: [dnsName], ips: [],
      acme: { directoryUrl, fetch: fetcher, profile: "default" },
      now: () => at, wallNow: () => Date.now() - 60_000, log: (message) => logs.push(message),
    };
    const controller = createTls(options);
    controllers.push(controller);
    active = controller;
    async function deactivateDnsAuthorizations() {
      // Pebble v2.10.3 can reuse valid authorizations even at 0% reuse.
      // Deactivate them through ACME so each tested renewal gets a real challenge.
      assert.ok(dnsAuthorizations.size > 0, "Pebble did not report a valid DNS authorization.");
      const key = readFileSync(join(stateDir, "tls/acme-account.key"));
      const signal = AbortSignal.timeout(5000);
      const headers = { "user-agent": "BeeZilla Pebble test" };
      const directory = await pebble.fetch(directoryUrl, { headers, signal });
      assert.ok(directory.ok, "Pebble did not send its ACME directory.");
      const { newNonce } = await directory.json();
      for (const [url, kid] of dnsAuthorizations) {
        const nonceResponse = await pebble.fetch(newNonce, { method: "HEAD", headers, signal });
        const nonce = nonceResponse.headers.get("replay-nonce");
        assert.ok(nonceResponse.ok && nonce, "Pebble did not send a nonce for authorization deactivation.");
        const protectedHeader = Buffer.from(JSON.stringify({ alg: "ES256", nonce, url, kid })).toString("base64url");
        const payload = Buffer.from(JSON.stringify({ status: "deactivated" })).toString("base64url");
        const signature = sign("sha256", Buffer.from(protectedHeader + "." + payload),
          { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
        const response = await pebble.fetch(url, {
          method: "POST", headers: { ...headers, "content-type": "application/jose+json" }, signal,
          body: JSON.stringify({ protected: protectedHeader, payload, signature }),
        });
        assert.equal((await response.json()).status, "deactivated");
      }
      dnsAuthorizations.clear();
    }
    function expireWithinThird(cert) {
      const full = cert.validToDate.getTime() - cert.validFromDate.getTime();
      return Math.ceil(cert.validToDate.getTime() - full / 3);
    }
    async function refreshAfterChallenge(previous, state, description) {
      // Pebble may send duplicate validation requests for one order. Wait for
      // a new token so a late request from the prior order can't satisfy this.
      await Promise.all([
        controller.refresh(),
        waitFor(() => validatedTokens.size > previous && state(),
          () => description + " (HTTP-01 tokens served: " + validatedTokens.size + "). " +
            logs.join(" ") + " " + (validationDetail ?? "") + "\n" + pebble.output()),
      ]);
    }
    await check("Pebble issues a DNS certificate and the gateway hot-swaps the fallback context", async () => {
      assert.equal(controller.selfSigned(), true);
      const old = controller.fingerprint();
      const server = service(controller);
      const tlsPort = await listen(server);
      controller.start((options) => server.setSecureContext(options));
      try {
        await refreshAfterChallenge(0, () => !controller.selfSigned() && controller.notice() === undefined, "the first trusted certificate");
        assert.equal(retriedWithFreshNonce, true);
        assert.equal(controller.selfSigned(), false);
        assert.notEqual(controller.fingerprint(), old);
        const leaf = new X509Certificate(controller.options().cert);
        assert.ok(leaf.checkHost(dnsName));
        assert.ok(leaf.validFromDate.getTime() > at);
        const cached = createTls(options);
        assert.equal(cached.fingerprint(), controller.fingerprint());
        assert.equal(cached.hsts(), true);
        cached.close();
        assert.equal(leaf.validToDate - leaf.validFromDate, 90 * DAY - 1000);
        const agent = new Agent({ rejectUnauthorized: false });
        try {
          const res = await httpsGet(tlsPort, "/_bz/health", agent);
          assert.equal(res.peer, controller.fingerprint());
          assert.equal(res.headers["strict-transport-security"], "max-age=31536000");
        } finally { agent.destroy(); }
        assert.equal(statSync(join(scratch, "acme-dns/tls/acme-account.key")).mode & 0o777, 0o600);
      } finally {
        await closeServer(server);
      }
    });

    await check("Pebble IP identifiers use the 160-hour shortlived profile", async () => {
      // Direct ACME fixture: the production manager orders only public IPs,
      // while Pebble can validate the test listener at a loopback address.
      const challengeMap = new Map();
      const previous = validatedTokens.size;
      active = { challenge: (token) => challengeMap.get(token) };
      const acme = createAcme({ directoryUrl, fetch: fetcher, privateKey: keys().privateKey, profile: "default" });
      const pair = keys();
      const chain = await acme.issue({
        ...pair, identifiers: [{ type: "ip", value: "127.0.0.1" }],
        setChallenge(token, value) {
          if (value === null) challengeMap.delete(token);
          else challengeMap.set(token, value);
        },
      });
      const leaf = new X509Certificate(chain);
      await waitFor(() => validatedTokens.size > previous, () => "Pebble's IP validation request");
      assert.ok(leaf.checkIP("127.0.0.1"));
      assert.equal(leaf.validToDate - leaf.validFromDate, 160 * HOUR - 1000);
      assert.equal(challengeMap.size, 0);
    });

    await check("ACME renews at one third and keeps the old certificate after a real HTTP-01 failure", async () => {
      active = controller;
      const original = controller.fingerprint();
      const before = validatedTokens.size;
      const ordersBeforeRenewal = orders;
      const due = expireWithinThird(new X509Certificate(controller.options().cert));
      at = due - 1000;
      await controller.refresh();
      assert.equal(controller.fingerprint(), original);
      assert.equal(orders, ordersBeforeRenewal);
      await deactivateDnsAuthorizations();
      at = due;
      await refreshAfterChallenge(before, () => controller.fingerprint() !== original, "renewal at one third of the certificate lifetime");
      const replacement = controller.fingerprint();
      assert.notEqual(replacement, original, logs.join(" ") + "\n" + pebble.output());

      await deactivateDnsAuthorizations();
      at = expireWithinThird(new X509Certificate(controller.options().cert));
      failChallenge = true;
      await refreshAfterChallenge(validatedTokens.size, () => controller.retryAt() === at + HOUR, "the first failed HTTP-01 validation");
      assert.equal(controller.fingerprint(), replacement);
      assert.equal(controller.retryAt(), at + HOUR);
      assert.match(controller.notice(), /port 80/);
      const ordersInBackoff = orders;
      await controller.refresh();
      assert.equal(orders, ordersInBackoff);
      at += HOUR;
      await refreshAfterChallenge(validatedTokens.size, () => controller.retryAt() === at + 6 * HOUR, "the second failed HTTP-01 validation");
      assert.equal(controller.retryAt(), at + 6 * HOUR);
      assert.equal(controller.fingerprint(), replacement);
      at += 6 * HOUR;
      await refreshAfterChallenge(validatedTokens.size, () => controller.retryAt() === at + DAY, "the third failed HTTP-01 validation");
      assert.equal(controller.retryAt(), at + DAY);
      // The clock jump passes the retry deadline too. Keep the CA unavailable
      // for this step so a new order cannot obscure the expiry fallback.
      ordersUnavailable = true;
      try {
        at = new X509Certificate(controller.options().cert).validToDate.getTime() + 1000;
        await Promise.all([
          controller.refresh(),
          waitFor(() => controller.selfSigned() && !controller.hsts(), () => "self-signed fallback after expiry: " + logs.join(" ")),
        ]);
        assert.ok(logs.some((line) => line.includes("trusted certificate expired")));
      } finally {
        ordersUnavailable = false;
      }
    });

    await check("ACME retries local save and swap failures without reordering the issued certificate", async () => {
      failChallenge = false;
      at = Date.now();
      const localState = join(scratch, "acme-save-retry");
      const second = createTls({ ...options, stateDir: localState, hosts: ["save.example.test"] });
      controllers.push(second);
      active = second;
      const blocked = join(localState, "tls/acme.pem");
      mkdirSync(blocked);
      let failSwap = true;
      const before = orders;
      second.start(() => { if (failSwap) throw new Error("Fixture swap failure."); });
      await second.refresh();
      assert.equal(orders, before + 1);
      assert.match(second.notice(), /retry the local step/);
      assert.equal(second.selfSigned(), true);
      rmSync(blocked, { recursive: true });
      at += HOUR;
      await second.refresh();
      assert.equal(orders, before + 1);
      assert.equal(second.retryAt(), at + 6 * HOUR);
      failSwap = false;
      at += 6 * HOUR;
      await second.refresh();
      assert.equal(orders, before + 1);
      assert.equal(second.hsts(), true);
      assert.equal(second.notice(), undefined);
    });
  } finally {
    controllers.forEach((controller) => controller.close());
    await pebble?.close();
    await closeServer(dns);
    await closeServer(listener);
  }
}

try {
  await check("DER certificate carries the subject, SANs, validity, signature and required extensions", () => {
    const fixture = certFixture(["bee.example.test"], ["192.0.2.8", "2001:db8:4::17"]);
    const cert = new X509Certificate(fixture.cert);
    assert.equal(cert.subject, "CN=BeeZilla test");
    assert.equal(cert.issuer, cert.subject);
    assert.equal(cert.validFromDate.getTime(), fixture.notBefore.getTime());
    assert.equal(cert.validToDate.getTime(), fixture.notAfter.getTime());
    assert.ok(cert.checkHost("bee.example.test"));
    assert.ok(cert.checkIP("192.0.2.8"));
    assert.ok(cert.checkIP("2001:db8:4::17"));
    assert.ok(cert.verify(fixture.publicKey));
    assert.ok(cert.checkPrivateKey(fixture.privateKey));
    assert.equal(cert.ca, false);
    assert.deepEqual(cert.keyUsage, ["1.3.6.1.5.5.7.3.1"]);
    const extensions = element(cert.raw).children()[0].children().at(-1).children()[0].children();
    const usages = extensions.find((node) => node.children()[0].encoded.equals(oid("2.5.29.15"))).children();
    assert.deepEqual(usages[1].encoded, Buffer.from([1, 1, 255]));
    assert.deepEqual(usages[2].value, Buffer.from([3, 2, 7, 128]));
    assert.equal(integer(128n).toString("hex"), "02020080");
    assert.equal(oid("2.999.3").toString("hex"), "0603883703");
    assert.equal(time(new Date("2049-01-01T00:00:00Z"))[0], 0x17);
    assert.equal(time(new Date("2050-01-01T00:00:00Z"))[0], 0x18);
  });

  await check("PKCS#10 extensionRequest includes DNS and IPv6 SANs and has a valid signature", () => {
    const pair = keys();
    const csr = certificateSigningRequest({ ...pair, dnsNames: ["bee.example.test"], ipAddresses: ["::ffff:192.0.2.1"] });
    const [info, algorithm, signature] = element(csr).children();
    assert.equal(signature.value[0], 0);
    assert.ok(verify("sha256", info.encoded, pair.publicKey, signature.value.subarray(1)));
    assert.deepEqual(algorithm.children()[0].encoded, oid("1.2.840.10045.4.3.2"));
    const attrs = info.children().at(-1);
    assert.equal(attrs.tag, 0xa0);
    const [attribute, values] = attrs.children()[0].children();
    assert.deepEqual(attribute.encoded, oid("1.2.840.113549.1.9.14"));
    const [id, critical, octet] = values.children()[0].children()[0].children();
    assert.deepEqual(id.encoded, oid("2.5.29.17"));
    assert.deepEqual(critical.encoded, Buffer.of(1, 1, 255));
    const [dns, ip] = element(octet.value).children();
    assert.equal(dns.tag, 0x82);
    assert.equal(dns.value.toString(), "bee.example.test");
    assert.equal(ip.tag, 0x87);
    assert.equal(ip.value.length, 16);
    assert.deepEqual(ip.value, ipBytes("::ffff:c000:201"));
  });

  await check("self-signed TLS reuses its private bundle until names change or fewer than 30 days remain", () => {
    const stateDir = join(scratch, "self");
    let at = Date.now() - 60_000;
    const logs = [];
    const options = { stateDir, listen: LOOPBACK, hosts: ["bee.example.test:7331"], ips: ["2001:db8::1"],
      now: () => at, log: (line) => logs.push(line) };
    const first = createTls(options);
    const same = createTls(options);
    const leaf = new X509Certificate(same.options().cert);
    assert.equal(leaf.validToDate - leaf.validFromDate, 397 * DAY);
    assert.equal(first.fingerprint(), same.fingerprint());
    assert.equal(statSync(join(stateDir, "tls/self-signed.pem")).mode & 0o777, 0o600);
    assert.ok(leaf.checkHost("bee.example.test"));
    assert.ok(leaf.checkIP("::1"));
    assert.ok(leaf.checkIP("2001:db8::1"));
    const changed = createTls({ ...options, hosts: ["new.example.test"] });
    assert.notEqual(changed.fingerprint(), first.fingerprint());
    assert.ok(logs.some((line) => line.includes(first.fingerprint()) && line.includes(changed.fingerprint())));
    at = new X509Certificate(changed.options().cert).validToDate.getTime() - 29 * DAY;
    assert.notEqual(createTls({ ...options, hosts: ["new.example.test"] }).fingerprint(), changed.fingerprint());
  });

  await check("a real HTTPS gateway serves health and its exact self-signed fingerprint", async () => {
    const tls = createTls({ stateDir: join(scratch, "health"), listen: LOOPBACK, ips: [] });
    const server = service(tls);
    const port = await listen(server);
    const agent = new Agent({ ca: tls.options().cert });
    try {
      const result = await httpsGet(port, "/_bz/health", agent);
      assert.equal(result.status, 200);
      assert.deepEqual(JSON.parse(result.text), { ok: true });
      assert.equal(result.peer, tls.fingerprint());
      assert.equal(result.headers["strict-transport-security"], undefined);
      const setup = await httpsGet(port, "/_bz/setup", agent);
      assert.ok(setup.text.includes(result.peer));
      assert.match(setup.text, /compare its SHA-256 fingerprint/);
    } finally { agent.destroy(); await closeServer(server); }
  });

  await check("files mode rejects mismatched keys and hot-swaps valid updates on the same listener", async () => {
    const first = certFixture(undefined, undefined, 10);
    const second = certFixture();
    const keyFile = join(scratch, "files.key");
    const certFile = join(scratch, "files.crt");
    const logs = [];
    const config = { mode: "files", listen: LOOPBACK, certFile, keyFile, ips: [], log: (line) => logs.push(line) };
    writeFileSync(certFile, first.cert);
    writeFileSync(keyFile, second.key, { mode: 0o600 });
    assert.throws(() => createTls(config), /does not match/);
    writeFileSync(keyFile, first.key);
    const tls = createTls(config);
    assert.match(logs[0], /within 14 days/);
    const server = service(tls);
    const port = await listen(server);
    tls.start((options) => server.setSecureContext(options));
    const agent = new Agent({ ca: [first.cert, second.cert], keepAlive: true });
    const fresh = new Agent({ ca: second.cert });
    try {
      const initial = await httpsGet(port, "/_bz/health", agent);
      assert.equal(initial.peer, fingerprint(first.cert));
      assert.equal(initial.headers["strict-transport-security"], "max-age=31536000");
      writeFileSync(certFile + ".new", second.cert);
      renameSync(certFile + ".new", certFile);
      await tls.refresh();
      assert.equal(tls.fingerprint(), fingerprint(first.cert));
      writeFileSync(keyFile + ".new", second.key, { mode: 0o600 });
      renameSync(keyFile + ".new", keyFile);
      await tls.refresh();
      const updated = await httpsGet(port, "/_bz/health", fresh);
      assert.equal(updated.peer, fingerprint(second.cert));
      assert.equal(tls.fingerprint(), updated.peer);
      const existing = await httpsGet(port, "/_bz/health", agent);
      assert.equal(existing.socketPort, initial.socketPort);
      assert.equal(existing.status, 200);
    } finally {
      agent.destroy(); fresh.destroy(); tls.close(); await closeServer(server);
    }
  });

  await check("proxy and off enforce loopback by default and off exposes the HTTPS microphone notice", () => {
    const external = { listen: { host: "0.0.0.0", port: 7331 }, ips: [] };
    assert.throws(() => createTls({ mode: "proxy", ...external }), /loopback/);
    assert.throws(() => createTls({ mode: "off", ...external }), /BZ_ALLOW_PLAIN_HTTP=1/);
    const proxy = createTls({ mode: "proxy", listen: LOOPBACK, ips: [] });
    assert.equal(proxy.enabled, false);
    assert.equal(proxy.trustProxy, true);
    assert.match(createTls({ mode: "off", ...external, allowPlainHttp: true }).notice(), /microphone needs HTTPS/);
  });

  await check("interface discovery failure leaves configured links and identifiers usable", () => {
    const ips = interfaceIPs(() => { throw Object.assign(new Error("uv_interface_addresses returned Unknown system error 1"),
      { errno: 1, code: "Unknown system error 1", syscall: "uv_interface_addresses" }); });
    assert.deepEqual(ips, []);
    assert.deepEqual(setupLinks({ secure: true, publicOrigin: "https://bee.example.test",
      listen: { port: 7331 }, ips }).urls, ["https://bee.example.test/_bz/setup"]);
    assert.deepEqual(certificateIdentifiers({ hosts: ["bee.example.org"], ips }),
      [{ type: "dns", value: "bee.example.org" }]);
  });

  await check("setup link scope and HTTP-01 listener redirect match the actual listener", async () => {
    const links = setupLinks({ secure: true, publicOrigin: "https://bee.example.test", code: "ABCDE-FGHJK",
      listen: { port: 7331 }, ips: ["fe80::1", "192.0.2.8", "2001:db8::7"] });
    assert.deepEqual(links.urls, ["https://bee.example.test/_bz/setup#code=ABCDE-FGHJK",
      "https://192.0.2.8:7331/_bz/setup#code=ABCDE-FGHJK", "https://[2001:db8::7]:7331/_bz/setup#code=ABCDE-FGHJK"]);
    assert.deepEqual(setupLinks({ secure: true, listen: { host: "192.0.2.8", port: 7331 },
      ips: ["192.0.2.9"] }).urls, ["https://192.0.2.8:7331/_bz/setup"]);
    const privateLink = setupLinks({ secure: false, listen: { host: "::1", port: 7331 } });
    assert.deepEqual(privateLink.urls, []);
    assert.match(privateLink.tunnel, /ssh -L 7331:\[::1\]:7331/);
    const listener = createAcmeListener({ tls: { challenge: (token) => token === "xyz" && "xyz.thumb" },
      publicOrigin: "https://bee.example.test" });
    const base = "http://127.0.0.1:" + await listen(listener);
    try {
      const challenge = await fetch(base + "/.well-known/acme-challenge/xyz");
      assert.equal(await challenge.text(), "xyz.thumb");
      const absent = await fetch(base + "/.well-known/acme-challenge/missing");
      assert.equal(absent.status, 404);
      const redirected = await fetch(base + "/buzzy/talk", { method: "HEAD", redirect: "manual" });
      assert.equal(redirected.status, 301);
      assert.equal(redirected.headers.get("location"), "https://bee.example.test/buzzy/talk");
      assert.equal((await fetch(base, { method: "POST", redirect: "manual" })).status, 400);
    } finally { await closeServer(listener); }
  });

  await check("Nitro shutdown waits 30 seconds before TERM and five more before KILL", async () => {
    let now = 0;
    let running = true;
    const signals = [];
    const logs = [];
    await waitForRuntimeExit(321, {
      now: () => now, wait: async (ms) => { now += ms; }, log: (line) => logs.push(line),
      signal(pid, action) {
        assert.equal(pid, 321);
        if (action === 0) return running;
        signals.push([action, now]);
        if (action === "SIGKILL") running = false;
        return true;
      },
    });
    assert.deepEqual(signals, [["SIGTERM", 30_000], ["SIGKILL", 35_000]]);
    assert.equal(logs.length, 1);
  });

  await check("runtime journal redaction removes secret shapes and configured values before capping lines", () => {
    process.env.BZ_TEST_KEY = "private-fixture";
    process.env.BZ_ALLOW_PLAINTEXT_KEYS = "1";
    process.env.BZ_SECRET_KEY_FILE = "/etc/beezilla/secret.key";
    try {
      const url = "http://127.0.0.1:27331";
      assert.equal(redactRuntimeLine(url), url);
      assert.equal(redactRuntimeLine(process.env.BZ_SECRET_KEY_FILE), process.env.BZ_SECRET_KEY_FILE);
      assert.equal(redactRuntimeLine("line\nBearer xyz sk-short bz1.test bzd_test " + "f".repeat(40) + " private-fixture"),
        "line [redacted] [redacted] [redacted] [redacted] [redacted] [redacted]");
      assert.equal(redactRuntimeLine("word ".repeat(500)).length, 2000);
    } finally {
      delete process.env.BZ_TEST_KEY;
      delete process.env.BZ_ALLOW_PLAINTEXT_KEYS;
      delete process.env.BZ_SECRET_KEY_FILE;
    }
  });

  await check("installer opens selected ports in both firewalld rulesets without reloading", () => {
    const installer = readFileSync(join(root, "linux/install.sh"), "utf8");
    const section = installer.slice(installer.indexOf("firewall_status=0"), installer.indexOf("systemctl daemon-reload || fail"));
    writeFileSync(join(scratch, "firewall-cmd"),
      '#!/bin/sh\n[ "$1" != --state ] || exit "$TEST_FIREWALL_STATUS"\nprintf "firewall %s\\n" "$*"\n', { mode: 0o700 });
    writeFileSync(join(scratch, "ufw"),
      '#!/bin/sh\nif [ "$1" = status ]; then printf "Status: %s\\n" "$TEST_UFW_STATUS"; else printf "ufw %s\\n" "$*"; fi\n', { mode: 0o700 });
    const simulate = (configured, tls, active, fw) => execFileSync("sh", ["-c",
      'fail() { exit 1; }; configured=$1; tls=$2; open_firewall=1; ' + section,
      "fixture", configured, tls], { encoding: "utf8",
      env: { ...process.env, PATH: scratch + ":/usr/bin:/bin", TEST_FIREWALL_STATUS: fw, TEST_UFW_STATUS: active } });
    assert.equal(simulate(":8443", "self-signed", "inactive", "0"),
      "firewall --permanent --add-port=8443/tcp\nfirewall --add-port=8443/tcp\n");
    assert.equal(simulate(":8443", "letsencrypt", "active", "1"), "ufw allow 80/tcp\nufw allow 443/tcp\n");
    assert.doesNotMatch(simulate(":8443", "off", "inactive", "1"), /^ufw/m);
  });

  await check("ACME uses stable addresses and explicit host configuration overrides discovery", () => {
    const snapshot = [
      "26000000000000000000000000000001 01 40 00 80 eth0",
      "26000000000000000000000000000002 01 40 00 81 eth0",
      "26000000000000000000000000000003 01 40 00 a0 eth0",
    ].join("\n");
    const ips = ["9.9.9.9", "2600::1", "2600::2", "2600::3", "2600::4", "127.0.0.1"];
    assert.deepEqual(certificateIdentifiers({ ips, ipv6State: snapshot }), [
      { type: "ip", value: "9.9.9.9" }, { type: "ip", value: "2600::1" },
    ]);
    assert.deepEqual(certificateIdentifiers({ ips, ipv6State: "" }), [{ type: "ip", value: "9.9.9.9" }]);
    assert.deepEqual(certificateIdentifiers({ hosts: ["[2600::4]:443"], ips, ipv6State: snapshot }),
      [{ type: "ip", value: "2600::4" }]);
    assert.deepEqual(certificateIdentifiers({ hosts: ["bee.example.org"], ips, ipv6State: snapshot }),
      [{ type: "dns", value: "bee.example.org" }]);
  });

  await check("ACME enforces its seven-day issuance budget across restarts", async () => {
    const stateDir = join(scratch, "limited-acme");
    mkdirSync(join(stateDir, "tls"), { recursive: true });
    const at = Date.now();
    const domain = "budget.example.test";
    writeFileSync(join(stateDir, "tls/acme-history.json"), JSON.stringify({
      [digest("dns:" + domain)]: [at - 4000, at - 3000, at - 2000, at - 1000],
    }));
    let requests = 0;
    const limited = createTls({ mode: "letsencrypt", stateDir, listen: LOOPBACK,
      hosts: [domain], ips: [], now: () => at, acme: { fetch: async () => { requests++; } } });
    try {
      await limited.refresh();
      assert.equal(requests, 0);
      assert.equal(limited.retryAt(), at - 4000 + 7 * DAY);
      assert.match(limited.notice(), /four certificates.*seven days/);
    } finally { limited.close(); }
  });

  await acmeChecks();
} finally {
  for (const server of fixtures) await closeServer(server);
  rmSync(scratch, { recursive: true, force: true });
}
if (failures) process.exitCode = 1;

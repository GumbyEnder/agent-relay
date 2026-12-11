#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { isIP } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { proxySnippets } from "../linux/cli.mjs";
import { loadGatewayCipher } from "../linux/gateway/cipher.mjs";
import { createTls } from "../linux/gateway/tls.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const linux = join(root, "linux");
const read = (path) => readFileSync(join(linux, path), "utf8");
const manual = read("README.md");
const container = read("container/Containerfile");
const instructions = container.replace(/\\\r?\n/g, "").split("\n").filter((line) => line && !line.startsWith("#"));

function source(dir) {
  return readdirSync(dir, { withFileTypes: true }).map((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? source(path) : /\.[cm]?js$/.test(entry.name) ? readFileSync(path, "utf8") : "";
  }).join("\n");
}

test("manual verbs exist in CLI help", () => {
  const help = JSON.parse(execFileSync(process.execPath, [join(linux, "cli.mjs"), "help", "--json"], {
    env: { ...process.env, BZ_TEST: "1", BZ_FAKE_UID: "0" }, encoding: "utf8",
  }));
  const verbs = new Set([...manual.matchAll(/\bbeezilla[ \t]+([a-z][\w-]*)(?=[ \t`\r\n.])/g)]
    .map((match) => match[1]));
  assert.ok(verbs.size >= 10);
  for (const verb of verbs) assert.ok(Object.hasOwn(help, verb), "Missing CLI help for " + verb);
});

test("manual settings and relative links exist", () => {
  const supported = read("packaging/beezilla.conf") + read("gateway.mjs") + source(join(linux, "gateway"));
  const variables = new Set(supported.match(/\bBZ_[A-Z0-9_]+\b/g));
  for (const name of new Set(manual.match(/\bBZ_[A-Z0-9_]+\b/g))) {
    assert.ok(variables.has(name), "Unknown setting " + name);
  }
  const links = [...manual.matchAll(/\[[^\]\n]+\]\(([^)\s]+)\)/g)]
    .map((match) => match[1]).filter((path) => !/^(?:[a-z]+:|#|\/)/i.test(path));
  assert.ok(links.length >= 5);
  for (const link of links) {
    assert.ok(statSync(resolve(linux, decodeURIComponent(link.split("#")[0]))).isFile(), "Missing file " + link);
  }
});

test("manual proxy recipes match CLI output", () => {
  const [, caddy, , nginx, , apache] = proxySnippets("beezilla.example.org", "REPLACE_WITH_PRINTED_SECRET", true);
  for (const [syntax, expected] of [["caddy", caddy], ["nginx", nginx], ["apache", apache]]) {
    const block = manual.split("\n```" + syntax + "\n")[1]?.split("\n```")[0];
    assert.equal(block, expected);
  }
  assert.match(manual, /setsebool -P httpd_can_network_connect 1/);
});

function healthCommand() {
  const health = instructions.find((line) => line.startsWith("HEALTHCHECK "));
  return JSON.parse(health.slice(health.indexOf(" CMD ") + 5));
}

test("Containerfile has a verified release stage and a non-root runtime", () => {
  const bases = instructions.filter((line) => line.startsWith("FROM "));
  assert.deepEqual(bases, ["FROM docker.io/almalinux/9-minimal AS release", "FROM docker.io/almalinux/9-minimal"]);
  for (const name of ["BEEZILLA_VERSION", "TARGETARCH", "BEEZILLA_TARBALL"]) assert.ok(instructions.includes("ARG " + name));
  const prepare = instructions.find((line) => line.startsWith("RUN set -eu"));
  assert.match(prepare, /amd64\|x86_64\) arch=x86_64/);
  assert.match(prepare, /arm64\|aarch64\) arch=aarch64/);
  assert.match(prepare, /linux-v.*curl.*SHA256SUMS.*sha256sum --check --strict.*tar --extract/);
  for (const line of instructions.filter((line) => line.startsWith("RUN "))) {
    const syntax = spawnSync("sh", ["-n"], { input: line.slice(4), encoding: "utf8" });
    assert.equal(syntax.status, 0, syntax.stderr);
  }
  for (const line of [
    "USER beezilla", "EXPOSE 7331", "STOPSIGNAL SIGTERM",
    'VOLUME ["/var/lib/beezilla"]', 'ENTRYPOINT ["/opt/beezilla/bin/beezilla-gateway"]',
  ]) assert.ok(instructions.includes(line), line);
  assert.match(container, /groupadd --gid 10001 beezilla/);
  assert.match(container, /useradd --uid 10001 --gid 10001/);
  assert.match(container, /ENV .*BZ_CONTAINER=1/);
  const [node, flag, script] = healthCommand();
  assert.equal(node, "/opt/beezilla/node/bin/node");
  assert.equal(flag, "-e");
  assert.match(script, /\/_bz\/health/);
});

test("container health check exercises real HTTP and self-signed HTTPS readiness", async () => {
  const cache = join(linux, ".cache");
  mkdirSync(cache, { recursive: true });
  const path = mkdtempSync(join(cache, "test-docs-"));
  const cert = createTls({ mode: "self-signed", stateDir: path, listen: { host: "127.0.0.1" }, ips: [] });
  let ready = true;
  const response = (req, res) => {
    assert.equal(req.url, "/_bz/health");
    res.end(JSON.stringify({ ok: ready }));
  };
  const plain = createServer(response);
  const secure = createHttpsServer(cert.options(), response);
  try {
    for (const [server, mode] of [[plain, "off"], [secure, "self-signed"]]) {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      for (const expected of [true, false]) {
        ready = expected;
        const child = spawn(process.execPath, healthCommand().slice(1), {
          env: { ...process.env, BZ_TLS: mode, BZ_LISTEN: ":" + server.address().port },
        });
        const [code] = await once(child, "close");
        assert.equal(code, expected ? 0 : 1);
      }
    }
  } finally {
    cert.close();
    await Promise.all([plain, secure].map((server) => new Promise((done) => server.close(done))));
    rmSync(path, { recursive: true, force: true });
  }
});

test("container mode creates and reuses a private volume encryption key", () => {
  const path = mkdtempSync(join(linux, ".cache", "test-container-key-"));
  try {
    const options = { keyFile: join(path, "unavailable.key"), gatewayDir: path };
    assert.equal(loadGatewayCipher(options).encrypted, false);
    const first = loadGatewayCipher({ ...options, container: true });
    assert.equal(first.encrypted, true);
    assert.equal(statSync(join(path, "secret.key")).mode & 0o777, 0o600);
    const next = loadGatewayCipher({ ...options, container: true });
    assert.equal(next.decrypt(first.encrypt("container fixture")), "container fixture");
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test("Compose and Quadlet map a persistent service and keep the image healthcheck", () => {
  const compose = read("container/compose.yaml");
  for (const regex of [
    /^services:\n  beezilla:/m, /^    image: .*ghcr\.io\/gumbyender\/beezilla:latest/m,
    /^    volumes:\n      - beezilla-data:\/var\/lib\/beezilla$/m,
    /^    ports:\n(?:      #.*\n)*      - "127\.0\.0\.1:7331:7331"$/m,
    /^    restart: unless-stopped$/m, /^    stop_grace_period: 45s$/m,
    /^    healthcheck:\n      interval: 30s\n      timeout: 5s\n      start_period: 90s\n      retries: 3$/m,
    /^volumes:\n  beezilla-data:$/m,
  ]) assert.match(compose, regex);
  assert.match(compose, /bypass UFW/);
  assert.doesNotMatch(compose, /^\s+test:/m);
  const quadlet = read("container/beezilla.container");
  assert.match(quadlet, /^Image=ghcr\.io\/gumbyender\/beezilla:latest$/m);
  assert.match(quadlet, /^Volume=beezilla-data:\/var\/lib\/beezilla:Z$/m);
  assert.match(quadlet, /^PublishPort=7331:7331$/m);
  assert.match(quadlet, /^AutoUpdate=registry$/m);
  assert.match(quadlet, /^WantedBy=multi-user\.target default\.target$/m);
});

test("Fail2ban matches journal IPv4 and IPv6 failures and ships as documentation", () => {
  const filter = read("packaging/fail2ban/beezilla.conf");
  const line = /^failregex\s*=\s*(.+)$/m.exec(filter)?.[1];
  assert.ok(line?.includes("<HOST>"));
  const pattern = new RegExp(line.replace("<HOST>", "(?<host>[0-9a-fA-F:.]+)"));
  const matches = (message) => Boolean(isIP(pattern.exec(message)?.groups.host ?? ""));
  for (const message of [
    "beezilla-gateway: sign-in failed for 192.0.2.13",
    "beezilla-gateway: sign-in failed for 2001:db8::1",
    "vps-1 node[413]: beezilla-gateway: sign-in failed for ::ffff:192.0.2.13",
    "node[12]: beezilla-gateway: sign-in failed for 2001:db8:85a3::8a2e:370:7334",
  ]) assert.ok(matches(message), message);
  for (const message of [
    "beezilla-gateway: sign-in passed for 192.0.2.13",
    "beezilla-gateway: setup failed for 192.0.2.13",
    "beezilla-gateway: sign-in failed for unknown IP",
    "beezilla-gateway: sign-in failed for 999.0.2.13",
    "beezilla-gateway: sign-in failed for 192.0.2.13 extra",
    "remote-example uploaded beezilla-gateway: sign-in failed for 192.0.2.13",
  ]) assert.equal(matches(message), false, message);
  const jail = read("packaging/fail2ban/beezilla.local");
  for (const setting of ["backend = systemd", "journalmatch = _SYSTEMD_UNIT=beezilla.service",
    "port = 7331", "maxretry = 8", "findtime = 10m", "bantime = 1h", "usedns = no"]) assert.ok(jail.includes(setting));
  const packaging = read("packaging/nfpm.yaml");
  for (const file of ["beezilla.conf", "beezilla.local"]) {
    const src = new RegExp("^\\s*- src: (.*fail2ban/" + file.replace(".", "\\.") + ")$", "m").exec(packaging)?.[1];
    assert.ok(src);
    assert.ok(statSync(resolve(linux, "stage", "x86_64", src)).isFile());
    assert.ok(packaging.includes("dst: /usr/share/doc/beezilla/fail2ban/" + file));
  }
  assert.doesNotMatch(packaging, /dst: \/etc\/fail2ban/);
});

test("maintainer workflow has pinned actions and native acceptance matrices", () => {
  const workflow = read("ci/linux-server.yml");
  const actions = workflow.split("\n").filter((line) => /\buses: /.test(line));
  assert.ok(actions.length >= 5);
  for (const action of actions) assert.match(action, /@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  for (const literal of [
    "linux/**", "desktop/**", "scripts/beezilla-local.mjs", "linux-v*", "node linux/dist.mjs all",
    "scripts/test-linux-*.mjs", "ubuntu-24.04-arm", "almalinux/8-init", "almalinux/9-init", "almalinux/10-init",
    "rockylinux/rockylinux:9", "debian:12", "debian:13", "ubuntu:22.04", "ubuntu:24.04",
    "--privileged", "linux/tests/vm-acceptance.sh",
  ]) assert.ok(workflow.includes(literal), literal);
});

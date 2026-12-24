import { setTimeout as delay } from "node:timers/promises";

export function redactRuntimeLine(value) {
  // eslint-disable-next-line no-control-regex -- deliberate: matches control bytes so they can be stripped
  let line = String(value).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ");
  const secrets = Object.entries(process.env)
    .filter(([name, secret]) => /^(?:BZ_.*KEY|.*TOKEN|BZ_PROXY_SECRET$)/i.test(name)
      && /^[A-Za-z0-9][A-Za-z0-9_.+=-]{11,}$/.test(secret) && !/^\d+$/.test(secret))
    .map(([, secret]) => secret).sort((a, b) => b.length - a.length);
  for (const secret of secrets) line = line.replaceAll(secret, "[redacted]");
  return line
    .replace(/\b(?:Bearer\s+\S+|sk[-_][\w-]+|bz1\.[\w.-]+|bzd_[\w-]+|[\w+/=-]{32,})/gi, "[redacted]")
    .slice(0, 2000);
}

export function journalRuntime(child, onLine = () => {}) {
  const seen = [];
  function forward(stream, write) {
    let line = "";
    stream.setEncoding("utf8");
    function emit() {
      if (!line) return;
      const at = Date.now();
      while (seen.length && seen[0] <= at - 60_000) seen.shift();
      if (seen.length < 200) {
        seen.push(at);
        const safe = redactRuntimeLine(line);
        write("[runtime] " + safe);
        onLine(safe);
      }
      line = "";
    }
    stream.on("data", (chunk) => {
      const pieces = chunk.split("\n");
      for (let i = 0; i < pieces.length; i++) {
        line += pieces[i].slice(0, 65_536 - line.length);
        if (i < pieces.length - 1) emit();
      }
    });
    stream.on("end", emit);
  }
  forward(child.stdout, console.log);
  forward(child.stderr, console.error);
}

function signalProcess(pid, signal) {
  try { process.kill(pid, signal); return true; } catch (err) {
    if (err.code === "ESRCH") return false;
    throw err;
  }
}

export async function waitForRuntimeExit(pid, {
  log = () => {}, signal = signalProcess, wait = delay, now = Date.now,
} = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  async function goneWithin(ms) {
    const deadline = now() + ms;
    while (signal(pid, 0)) {
      const remaining = deadline - now();
      if (remaining <= 0) return false;
      await wait(Math.min(100, remaining));
    }
    return true;
  }
  if (await goneWithin(30_000)) return;
  if (!signal(pid, "SIGTERM")) return;
  log("BeeZilla sent SIGTERM after the local runtime stayed alive for 30 seconds and will use SIGKILL if it still runs five seconds later.");
  if (await goneWithin(5000)) return;
  signal(pid, "SIGKILL");
  if (!(await goneWithin(500))) throw new Error("The local runtime process still exists after SIGKILL.");
}

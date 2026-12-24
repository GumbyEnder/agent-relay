/**
 * Test-only, never shipped: loaded into the runtime with NODE_OPTIONS=--require by
 * smoke-features.mjs. Writes down every address the runtime connects to, so "nothing left this
 * computer" is read from the connections themselves and not from what the code says it does.
 * It records and changes nothing: each connection goes on exactly as it would have.
 */
const { appendFileSync } = require("node:fs");
const net = require("node:net");

const file = process.env.BZ_EGRESS_LOG;
if (file) {
  const connect = net.Socket.prototype.connect;
  const target = (args) => {
    // net.connect() hands its already sorted-out arguments over as one array.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (first && typeof first === "object") return first.path ? null : { host: first.host || "localhost", port: Number(first.port) };
    if (typeof first === "string" && !/^\d+$/.test(first)) return null; // a socket file, not the network
    return { host: typeof args[1] === "string" ? args[1] : "localhost", port: Number(first) };
  };
  net.Socket.prototype.connect = function (...args) {
    try {
      const to = target(args);
      if (to) appendFileSync(file, JSON.stringify({ at: Date.now(), pid: process.pid, ...to }) + "\n");
    } catch { /* a line that can't be written must not stop the connection */ }
    return connect.apply(this, args);
  };
  appendFileSync(file, JSON.stringify({ at: Date.now(), pid: process.pid, loaded: true }) + "\n");
}

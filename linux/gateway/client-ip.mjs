import { isIP } from "node:net";
import { ipBytes } from "./der.mjs";

export function clientIpGroup(ip) {
  if (isIP(ip) !== 6) return ip;
  const bytes = ipBytes(ip.split("%", 1)[0]);
  const prefix = bytes.subarray(0, 12).toString("hex");
  if (prefix === "00000000000000000000ffff") return [...bytes.subarray(12)].join(".");
  return bytes.subarray(0, 8).toString("hex") + "/64";
}

// The window where a person's own agents ask each other (agents.js) and the page where BeeZillas trade
// (hive.js) are both called Hive. Once they also asked the same address, and the page's handler answered
// the window. Held here: the window's address goes to the handler that has its lines.
// usage: node scripts/test-sweep-hive-window-door.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const at = read("public/buzzy/agents.js").match(/var HIVE_API = "([^"]+)"/)[1];
const doors = [...read("vite.config.ts").matchAll(/route: "([^"]+)",\s*(?:\/\/[^\n]*\n\s*)*handler: "([^"]+)"/g)].map((m) => ({ route: m[1], handler: m[2] }));
assert.ok(doors.length > 20, "the routes are read from vite.config.ts");
// The exact address first, then the longest one ending in /**.
const door = doors.find((d) => d.route === at) ?? doors.filter((d) => d.route.endsWith("/**") && at.startsWith(d.route.slice(0, -2))).sort((a, b) => b.route.length - a.route.length)[0];
assert.match(door?.handler ?? "", /chat\.nitro\.ts$/, `${at} is answered by ${door?.handler}`);
const chat = read("src/lib/buzzy/chat.nitro.ts"), here = chat.indexOf(`if (path === "${at}")`);
assert.ok(here > 0 && chat.slice(here, here + 1500).includes("listHive("), `chat.nitro.ts answers ${at} with listHive`);
assert.ok(here < chat.indexOf('if (path === "/api/buzzy/agents" ||'), "before the agents' own list, which would take it for an agent");
console.log("the Hive window's door: ok");

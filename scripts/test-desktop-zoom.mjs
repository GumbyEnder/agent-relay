import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const main = readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8");
const install = main.match(/^function installMenu\(\) \{[\s\S]*?^\}/m);
assert.ok(install, "desktop menu installer not found");
assert.match(main, /app\.whenReady\(\)\.then\(async \(\) => \{\s*installMenu\(\);/);

// Exercise the real template without booting Electron, connecting, or reading user settings.
for (const disabled of [false, true]) {
  let installed;
  const Menu = {
    buildFromTemplate: (items) => ({ items }),
    setApplicationMenu: (menu) => { installed = menu; },
  };
  runInNewContext(install[0] + "\ninstallMenu();", {
    Menu, process: { env: disabled ? { BZ_CONNECT_DISABLED: "1" } : {} },
  });
  const submenu = (label) => installed.items.find((item) => item.label === label)?.submenu;
  const roles = (label) => Array.from(submenu(label), (item) => item.role);
  const app = submenu("BeeZilla");
  assert.equal(app.find((item) => item.label === "Settings…").accelerator, "CmdOrCtrl+,");
  assert.equal(app.find((item) => item.label === "Connect BeeZilla account…").enabled, !disabled);
  assert.equal(typeof app.find((item) => item.label === "Open Logs Folder").click, "function");
  assert.deepEqual(roles("BeeZilla").filter(Boolean), ["reload", "toggleDevTools", "quit"]);
  assert.deepEqual(roles("Edit"), ["copy", "paste", "selectAll"]);
  assert.ok(submenu("View"), "missing View menu");
  assert.deepEqual(roles("View"), ["resetZoom", "zoomIn", "zoomOut"]);
  assert.ok(submenu("View").every((item) => !item.accelerator && !item.click),
    "use Electron's native accelerators and focused-window handlers");
}
console.log("Desktop zoom menu passed: connection enabled and disabled");

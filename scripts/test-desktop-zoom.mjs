import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const main = readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8");
const install = main.match(/^function installMenu\(\) \{[\s\S]*?^\}/m);
assert.ok(install, "desktop menu installer not found");
assert.match(main, /app\.whenReady\(\)\.then\(async \(\) => \{\s*if \(!onlyInstance\) return;[^\n]*\n\s*installMenu\(\);/);

// Exercise the real template without booting Electron, connecting, or reading user settings.
for (const [disabled, platform] of [[false, "win32"], [true, "linux"], [false, "darwin"]]) {
  let installed;
  const Menu = {
    buildFromTemplate: (items) => ({ items }),
    setApplicationMenu: (menu) => { installed = menu; },
  };
  runInNewContext(install[0] + "\ninstallMenu();", {
    Menu, process: { platform, env: disabled ? { BZ_CONNECT_DISABLED: "1" } : {} },
  });
  const submenu = (label) => installed.items.find((item) => item.label === label)?.submenu;
  const roles = (label) => Array.from(submenu(label), (item) => item.role);
  const app = submenu("BeeZilla");
  assert.equal(app.find((item) => item.label === "Settings…").accelerator, "CmdOrCtrl+,");
  assert.equal(app.find((item) => item.label === "Connect BeeZilla account…").enabled, !disabled);
  assert.equal(typeof app.find((item) => item.label === "Open Logs Folder").click, "function");
  assert.deepEqual(roles("BeeZilla").filter(Boolean), ["reload", "toggleDevTools", "quit"]);
  // On a Mac the keys for undo, cut and closing a window work only from the menu.
  assert.deepEqual(roles("Edit").filter(Boolean), ["undo", "redo", "cut", "copy", "paste", "selectAll"]);
  assert.equal(platform === "darwin", !!submenu("Window")?.some((item) => item.role === "close"));
  assert.ok(submenu("View"), "missing View menu");
  assert.deepEqual(roles("View"), ["resetZoom", "zoomIn", "zoomOut"]);
  assert.ok(submenu("View").every((item) => !item.accelerator && !item.click),
    "use Electron's native accelerators and focused-window handlers");
}
console.log("Desktop zoom menu passed: connection enabled and disabled");

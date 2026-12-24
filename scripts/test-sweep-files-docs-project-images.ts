// BZ006: recover image membership from the project's existing records, safely.
import assert from "node:assert/strict";
import { projectImageAssetIds } from "../src/lib/buzzy/projectImages";

assert.deepEqual(projectImageAssetIds({}), []);
assert.deepEqual(projectImageAssetIds({
  image: { url: "/api/buzzy/assets/7" },
  artifacts: [{ id: 8 }, { id: "7", url: "/api/buzzy/assets/8" }, null],
  sources: [{ kind: "reference", url: "/api/buzzy/assets/9" }, { kind: "board", url: "/api/buzzy/assets/10" }],
}), ["7", "8", "9"], "Talk, Sketch, and references are read once; a board link is not a file");
assert.deepEqual(projectImageAssetIds({
  image: { url: "https://elsewhere.test/api/buzzy/assets/1" },
  artifacts: [
    { id: { toString: "not callable" } }, { id: -1 }, { id: 1.5 }, { id: "0001" },
    { id: "1); DELETE FROM buzzy_assets" }, { id: "1000000000000000" },
    { url: "/api/buzzy/assets/1/extra" }, { url: "/api/buzzy/assets/1?other=2" },
    { url: "//elsewhere.test/api/buzzy/assets/1" },
  ],
  sources: [null, "reference", { kind: "reference", url: "/api/buzzy/assets/12" }],
}), ["12"], "only local numeric asset references are accepted, and malformed metadata cannot break a project");
console.log("PASS project image links: existing membership, deduplication, local URLs, malformed metadata");

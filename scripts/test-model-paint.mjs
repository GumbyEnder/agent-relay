// The 3D painter's reading of what people ask, its recolouring (public/buzzy/model-paint.js) and its
// patching of a .glb (public/buzzy/glb-patch.js). What it must never do: guess a change the words
// don't ask for, touch a pixel outside the paint, or touch a node, mesh, image or animation that was
// not painted. The browser probes (probe-model-paint.mjs, probe-paint-on-board.mjs) check the rest.
//   node scripts/test-model-paint.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { readInstruction, describeInstruction, recolourPixels, fillChannel, REGIONS, SAVE_LIMIT } from "../public/buzzy/model-paint.js";
import { GlbError, GlbPatch, copyOf, isGlb, readGlb, readModel, writeGlb } from "../public/buzzy/glb-patch.js";
import { textureByteLimit, storedRgbaPng } from "../public/buzzy/png-bound.js";
import { PNG } from "pngjs";
import * as THREE from "../public/buzzy/vendor/three/three.module.min.js";

let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => { if (cond) { pass++; console.log("  ok   " + name); } else { fail++; console.log("  FAIL " + name + (detail ? " — " + detail : "")); } };
const kinds = (list) => list.map((t) => readInstruction(t).kind);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log("Paint snapshot visibility (BZ062)");
{
  const painter = readFileSync(new URL("../public/buzzy/model-paint.js", import.meta.url), "utf8");
  const code = painter.slice(painter.indexOf("  function snapshots("), painter.indexOf("  /** The pixels of the texture"));
  const camera = new THREE.PerspectiveCamera();
  const model = new THREE.Mesh(new THREE.BoxGeometry());
  const part = { triCount: 1, region: [1], world: [-1, -1, 0, 1, -1, 0, 0, 1, 0] };
  for (const savedView of [false, true]) for (const visible of [[], [0], [1]]) {
    const rendered = [], checked = [];
    let encoded = 0;
    const scope = {
      THREE, model, camera, parts: [part], scene: {}, pickFresh: true,
      lastView: savedView ? { 1: { position: camera.position, quaternion: camera.quaternion } } : {},
      showsPaint: (cam, regionId) => { checked.push({ cam, regionId }); return visible.includes(checked.length - 1); },
      renderer: { render: (_, cam) => rendered.push(cam) }, canvas: { width: 100, height: 80 },
      document: { createElement: () => ({ getContext: () => ({ drawImage() {} }), toDataURL: () => { encoded++; return "data:image/png;base64,test"; } }) },
    };
    const snapshots = vm.runInNewContext(code + "\nsnapshots", scope);
    const pictures = snapshots([REGIONS[0]]);
    const expected = visible.some((i) => i < (savedView ? 2 : 1));
    const label = `${savedView ? "saved and outside views" : "outside view only"}, visible candidates ${JSON.stringify(visible)}`;
    ok(`${label}: only verified paint is captured`, pictures.length === Number(expected) && encoded === Number(expected));
    ok(`${label}: all candidates are checked until paint is found`, checked.length === (expected ? visible[0] + 1 : savedView ? 2 : 1) && checked.every((q) => q.regionId === 1));
    ok(`${label}: restores the current view and invalidates picking`, rendered.length === Number(expected) + 1 && rendered.at(-1) === camera && scope.pickFresh === false);
    if (expected) ok(`${label}: captures the candidate that passed`, rendered[0] === checked.at(-1).cam && pictures[0].region === REGIONS[0]);
  }
}

console.log("Clamped texture edge strips (BZ057)");
{
  const painter = readFileSync(new URL("../public/buzzy/model-paint.js", import.meta.url), "utf8");
  const code = painter.slice(painter.indexOf("  function textureMask("), painter.indexOf("  const repaintCache ="));
  const rects = [];
  const context = { fillRect: (...r) => rects.push(r), beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, stroke() {}, getImageData: () => ({ data: new Uint8ClampedArray(100 * 80 * 4) }) };
  const textureMask = vm.runInNewContext(code + "\ntextureMask", { THREE, uvName: () => "uv", document: { createElement: () => ({ getContext: () => context }) } });
  const checkStrip = (name, points, wrapS, wrapT, expected, flipY = false) => {
    rects.length = 0;
    const map = new THREE.Texture();
    Object.assign(map, { wrapS, wrapT, flipY });
    const uv = { getX: (i) => points[i][0] / 100, getY: (i) => flipY ? 1 - points[i][1] / 80 : points[i][1] / 80 };
    textureMask({ mesh: { geometry: { getAttribute: () => uv } }, v: (_, i) => i }, [0], map, 100, 80);
    ok(name, same(rects, expected), JSON.stringify(rects));
  };
  const C = THREE.ClampToEdgeWrapping, R = THREE.RepeatWrapping, M = THREE.MirroredRepeatWrapping;
  checkStrip("clamped U uses repeated V's actual rows", [[120, 100], [140, 100], [120, 120]], C, R, [[99, 20, 1, 20]]);
  checkStrip("clamped U uses negative repeated V's actual rows", [[-40, -60], [-20, -60], [-40, -40]], C, R, [[0, 20, 1, 20]]);
  checkStrip("clamped U mirrors V on an odd tile", [[120, 100], [140, 100], [120, 120]], C, M, [[99, 40, 1, 20]]);
  checkStrip("clamped U mirrors V on a negative odd tile", [[-40, -60], [-20, -60], [-40, -40]], C, M, [[0, 40, 1, 20]]);
  checkStrip("a repeated V seam paints both edge spans", [[120, 72], [140, 72], [120, 88]], C, R, [[99, 72, 1, 8], [99, 0, 1, 8]]);
  checkStrip("flipped textures use the same wrapped image rows", [[120, 100], [140, 100], [120, 120]], C, R, [[99, 20, 1, 20]], true);
  checkStrip("clamped V also uses repeated U's actual columns", [[125, 100], [150, 100], [125, 120]], R, C, [[25, 79, 25, 1]]);
  checkStrip("clamped V also mirrors U on an odd tile", [[125, -40], [150, -40], [125, -20]], M, C, [[50, 0, 25, 1]]);
  checkStrip("ordinary clamped edge spans stay unchanged", [[120, 20], [140, 20], [120, 40]], C, C, [[99, 20, 1, 20]]);
  checkStrip("an interior face needs no edge strips", [[20, 20], [40, 20], [20, 40]], C, C, []);
}

console.log("Bounded repaint textures (BZ051)");
for (const [w, h] of [[1, 1], [256, 256], [16384, 1], [1, 20000]]) {
  const rgba = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 131 + (i >>> 8)) & 255);
  const bytes = storedRgbaPng(rgba, w, h);
  // pngjs checks the independent PNG, CRCs and zlib/Adler checksum, including multiple stored blocks.
  const decoded = PNG.sync.read(Buffer.from(bytes));
  ok(`${w}×${h}: fallback fits the preflight reservation and preserves every RGBA byte`,
    bytes.length <= textureByteLimit(w, h) && decoded.width === w && decoded.height === h && Buffer.from(rgba).equals(decoded.data));
}

console.log("What an instruction asks for");
ok("red and blue brushes", REGIONS.map((r) => r.key).join() === "red,blue");
ok("see-through / glass → glass", ["make it see-through", "glass please", "the windshield should be tinted", "transparent", "turn it into see-through glass", "make it glass"].every((t) => readInstruction(t).kind === "glass"), kinds(["make it see-through", "glass please", "the windshield should be tinted", "transparent"]).join());
ok("clear glass is clearer than tinted", readInstruction("make it clear glass").opacity < readInstruction("tinted dark glass").opacity);
ok("a coloured glass keeps its colour", readInstruction("blue tinted glass").colour === "#1e5bd8");
ok("remove / delete / get rid of, said about the part itself → remove", ["remove it", "delete this part", "get rid of it", "take it off", "cut it off", "hide it", "remove", "remove the red area", "please remove it", "I want you to delete this part", "get rid of the painted area", "delete the part I painted", "take this away"].every((t) => readInstruction(t).kind === "remove"), kinds(["remove it", "delete this part", "get rid of it", "take it off"]).join());
ok("“remove the scratches” is a repaint, never a deletion of faces", readInstruction("remove the scratches").kind === "repaint");
ok("a named thing is not the part itself: nothing is deleted on a guess", ["get rid of the antenna", "delete the dirt", "remove the paint", "hide the logo", "remove the glass", "take off the rust"].every((t) => readInstruction(t).kind === "repaint"), kinds(["get rid of the antenna", "delete the dirt", "remove the paint", "hide the logo"]).join());
ok("“make the windshield opaque” is not glass: it makes the part solid", (() => { const r = readInstruction("make the windshield opaque"); return r.kind === "look" && r.opaque === true && r.opacity === 1 && !r.colour; })());
// Which way, said without where to stop: never applied the wrong way round, never sent to a picture maker that cannot do it.
ok("“less shiny”, “a bit more transparent”, “less transparent”, “more opaque”, “too shiny”, “not shiny”, “shinier” ask for a target", ["make it less shiny", "make it a bit more transparent", "less transparent", "more opaque", "too shiny", "make it not shiny", "make it shinier", "slightly see-through", "make it less see-through"].every((t) => readInstruction(t).kind === "ask"), kinds(["make it less shiny", "less transparent", "too shiny", "shinier"]).join());
ok("…and what they say is the way to ask: a target to name", (() => { const r = readInstruction("make it less shiny"); return /matte/.test(r.why) && /50% see-through/.test(r.why) && /less shiny/.test(r.why) && describeInstruction(r) === r.why; })());
ok("“less shiny” is not read as “shiny”, and “less transparent” is not clear glass", readInstruction("make it less shiny").roughness === undefined && readInstruction("less transparent").kind !== "glass");
ok("a direction next to a colour goes to the picture maker, which can do it: “more red” is not “red”", readInstruction("make it more red").kind === "repaint" && readInstruction("make it a bit less red").kind === "repaint");
ok("a direction next to something that is not a material word is just words: “less dirty”", readInstruction("make the glass less dirty").kind === "repaint");
// An amount of see-through is the part's own look at that opacity, not glass, and never a paid repaint.
ok("“half transparent”, “50% transparent”, “semi-transparent” keep the part's look at half opacity", ["make it half transparent", "50% transparent", "make it semi-transparent", "make it 50 percent see-through"].every((t) => { const r = readInstruction(t); return r.kind === "look" && r.opacity === 0.5 && !r.colour; }), kinds(["make it half transparent", "50% transparent"]).join());
ok("“30% see-through” is 70% opaque, “70% opaque” is 70% opaque", readInstruction("30% see-through").opacity === 0.7 && readInstruction("70% opaque").opacity === 0.7);
// BZ059: decimal amounts survive punctuation cleanup, opacity calculation and the preview.
for (const [words, opacity, preview] of [
  ["12.5% transparent", 0.875, "12.5"],
  ["37.25 percent opaque", 0.3725, "62.75"],
  ["12.5 per cent see-through blue", 0.875, "12.5"],
  ["12.5 transparent", 0.875, "12.5"],
  ["0.1% transparent", 0.999, "0.1"],
  ["0.01% transparent", 0.9999, "0.01"],
  ["0.0000001% transparent", 0.999999999, "1e-7"],
  [".5% transparent", 0.995, "0.5"],
  ["12.3456789% opaque", 0.123456789, "87.6543211"],
]) {
  const want = readInstruction(words);
  ok(`BZ059 ${words}: preserves the fractional opacity`, want.kind === "look" && Math.abs(want.opacity - opacity) < 1e-14, JSON.stringify(want));
  ok(`BZ059 ${words}: preview keeps the fraction without floating-point noise`, describeInstruction(want).includes(`${preview}% see-through`), describeInstruction(want));
}
ok("BZ059 fractional glass amounts remain glass", readInstruction("12.5% transparent glass").kind === "glass" && readInstruction("12.5% transparent glass").opacity === 0.875);
ok("BZ059 decimal amounts keep the existing opacity limits", readInstruction("100.5% opaque").opacity === 1 && readInstruction("99.5% transparent").opacity === 0.05);
ok("BZ059 decimal amounts keep ambiguity and repaint rules", readInstruction("12.5% transparent and 37.25% opaque").kind === "ask" && readInstruction("12.5% bigger").kind === "repaint");
ok("an amount can come with a colour: “40 percent transparent blue”", (() => { const r = readInstruction("make it 40 percent transparent blue"); return r.kind === "look" && r.opacity === 0.6 && r.colour === "#1e5bd8"; })());
ok("an amount of glass is glass at that opacity; “0% transparent” is solid", readInstruction("make it half transparent glass").kind === "glass" && readInstruction("make it half transparent glass").opacity === 0.5 && readInstruction("0% transparent").opacity === 1);
ok("a number that is not about how much shows through is not understood: “50% bigger” is a repaint", readInstruction("make it 50% bigger").kind === "repaint" && readInstruction("make it 5 apples").kind === "repaint");
ok("two amounts, or see-through and solid together, are asked about", readInstruction("50% transparent and 30% opaque").kind === "ask" && readInstruction("opaque glass").kind === "ask");
ok("what an amount will do is said in words", /50% see-through/.test(describeInstruction(readInstruction("half transparent"))) && /solid/.test(describeInstruction(readInstruction("opaque"))));
ok("“not see-through”, “not transparent”, “solid” all say opaque", ["make it not see-through", "make it not transparent", "make it solid", "non-transparent", "no longer see through"].every((t) => { const r = readInstruction(t); return r.kind === "look" && r.opaque === true; }));
ok("words about glass that are not a request for glass go to the picture maker", ["clean the glass", "add cracks to the glass", "fix the windshield", "make the glass dirty", "clear the scratches"].every((t) => readInstruction(t).kind === "repaint"), kinds(["clean the glass", "add cracks to the glass", "fix the windshield"]).join());
ok("a part's name on its own is harmless: “make the windshield black” recolours", (() => { const r = readInstruction("make the windshield black"); return r.kind === "look" && r.colour === "#111111"; })());
ok("“the red area” names the area, it is not the colour red", (() => { const r = readInstruction("make the red area black"); return r.kind === "look" && r.colour === "#111111"; })());
ok("a colour alone → look with that colour", (() => { const r = readInstruction("make it black"); return r.kind === "look" && r.colour === "#111111"; })());
ok("two colours at once are not guessed", readInstruction("make it red and blue").kind === "repaint");
ok("dark / light shades a colour", readInstruction("dark green").colour !== readInstruction("green").colour);
ok("a hex colour is read exactly", readInstruction("make it #ff8800").colour === "#ff8800" && readInstruction("#f80").colour === "#ff8800");
ok("shiny metal → low roughness, metal", (() => { const r = readInstruction("make it shiny metal"); return r.kind === "look" && r.roughness < 0.3 && r.metalness > 0.5; })());
ok("shiny alone is a finish, not metal", (() => { const r = readInstruction("make it shiny"); return r.kind === "look" && r.roughness < 0.3 && r.metalness === null; })());
ok("a colour and a finish are one change", (() => { const r = readInstruction("make it black, shiny metal"); return r.kind === "look" && r.colour === "#111111" && r.metalness > 0.5 && r.roughness < 0.3; })());
ok("matte → rough", readInstruction("make it matte").roughness > 0.8);
ok("anything else goes to the picture maker, words kept", (() => { const r = readInstruction("add rust stains and bullet scratches"); return r.kind === "repaint" && /rust stains/.test(r.words); })());
ok("a colour plus something to draw is a repaint, not a recolour", readInstruction("make it red with a white star").kind === "repaint");
ok("nothing said → nothing done", readInstruction("   ").kind === "none" && readInstruction("make it").kind === "none" && readInstruction("please").kind === "none");
ok("what an instruction will do is said in words", describeInstruction(readInstruction("remove it")) !== "" && /black/.test(describeInstruction(readInstruction("make it black"))) && /see-through/.test(describeInstruction(readInstruction("glass"))) && /picture maker/.test(describeInstruction(readInstruction("add rust"))));

console.log("\nRecolour");
const w = 4, h = 1;
const px = new Uint8ClampedArray([200, 0, 0, 255, 100, 0, 0, 255, 0, 160, 0, 255, 0, 80, 0, 255]);
const before = px.slice();
const mask = new Uint8ClampedArray([255, 255, 0, 0]);
const n = recolourPixels(px, mask, "#0000ff");
ok("recolours exactly the masked pixels", n === 2);
ok("unmasked pixels are byte-for-byte the same", px.slice(8).every((v, i) => v === before[8 + i]));
ok("masked pixels take the colour", px[2] > 150 && px[6] > 60 && px[0] < 10 && px[4] < 10);
ok("…and keep their light and shade (the brighter stays brighter)", px[2] > px[6]);
ok("alpha is left alone", px[3] === 255 && px[7] === 255);
ok("an empty mask changes nothing", recolourPixels(before.slice(), new Uint8ClampedArray(w * h), "#ffffff") === 0);
{
  // A flat black area has no shade to keep: it simply takes the colour (it used to stay black).
  const black = new Uint8ClampedArray(16).fill(0);
  for (let i = 3; i < 16; i += 4) black[i] = 255;
  recolourPixels(black, new Uint8ClampedArray([255, 255, 0, 0]), "#ff0000");
  ok("a flat black area takes a new colour", black[0] === 255 && black[1] === 0 && black[2] === 0 && black[4] === 255 && black[8] === 0 && black[12] === 0, Array.from(black).join());
  const dark = new Uint8ClampedArray([2, 2, 2, 255, 2, 2, 2, 255]);
  recolourPixels(dark, new Uint8ClampedArray([255, 255]), "#00ff00");
  ok("a nearly black area takes it too", dark[1] === 255 && dark[0] === 0 && dark[5] === 255);
  const ch = new Uint8ClampedArray([10, 20, 30, 255, 10, 20, 30, 255]);
  fillChannel(ch, new Uint8ClampedArray([255, 0]), 1, 255);
  ok("one channel of the masked pixels can be set, the rest left", ch[1] === 255 && ch[0] === 10 && ch[2] === 30 && ch[5] === 20);
}

console.log("\nPatching a .glb");
// A small model, by hand: one quad (two faces) used by two nodes (one mesh, shared), a second mesh with
// two primitives, an animation, and a picture whose bytes must come out exactly as they went in.
function buildGlb() {
  const chunks = [];
  let size = 0;
  const add = (bytes) => { const at = size; chunks.push(bytes); size += bytes.length; while (size % 4) { chunks.push(new Uint8Array(1)); size++; } return at; };
  const f32 = (a) => new Uint8Array(Float32Array.from(a).buffer);
  const u16 = (a) => new Uint8Array(Uint16Array.from(a).buffer);
  const pos = f32([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  const idx = u16([0, 1, 2, 2, 1, 3]);
  const times = f32([0, 1]);
  const values = f32([0, 0, 0, 1, 0, 0, 0, 1]);
  const image = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0xff, 0xd9]);     // “a JPEG”
  const json = {
    asset: { version: "2.0" },
    scene: 0, scenes: [{ nodes: [0, 1, 2] }],
    nodes: [{ name: "left wheel", mesh: 0, translation: [-1, 0, 0] }, { name: "right wheel", mesh: 0, translation: [1, 0, 0] }, { name: "body", mesh: 1 }],
    meshes: [
      { name: "wheel", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] },
      { name: "body", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 1 }, { attributes: { POSITION: 0 }, indices: 1, material: 0, mode: 4 }] },
    ],
    materials: [{ name: "rubber", pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, { name: "paint" }],
    textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 9729 }],
    images: [{ bufferView: 4, mimeType: "image/jpeg" }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 6, type: "SCALAR" },
      { bufferView: 2, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
      { bufferView: 3, componentType: 5126, count: 2, type: "VEC3" },
    ],
    animations: [{ name: "roll", channels: [{ sampler: 0, target: { node: 0, path: "translation" } }], samplers: [{ input: 2, output: 3 }] }],
  };
  const views = [pos, idx, times, values, image].map((b) => ({ buffer: 0, byteOffset: add(b), byteLength: b.length }));
  json.bufferViews = views;
  const bin = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bin.set(c, at); at += c.length; }
  json.buffers = [{ byteLength: size }];
  return { json, bin, image };
}
const base = buildGlb();
const bytes = writeGlb(base.json, base.bin);
// BZ056: exercise the painter's actual build closure and inspect its saved GLB.
// No texture work is needed for an opacity/finish change, so only the file and face records are supplied.
{
  const painter = readFileSync(new URL("../public/buzzy/model-paint.js", import.meta.url), "utf8");
  const buildCode = painter.slice(painter.indexOf("  async function build(planned, preflight = false) {"), painter.indexOf("  async function defaultSave("));
  const optical = {
    KHR_materials_transmission: { transmissionFactor: 1 },
    KHR_materials_diffuse_transmission: { diffuseTransmissionFactor: 0.5 },
    KHR_materials_volume: { thicknessFactor: 0.7, attenuationDistance: 2 },
    KHR_materials_dispersion: { dispersion: 0.8 },
  };
  for (const [label, extensions] of [["with clearcoat", { ...optical, KHR_materials_clearcoat: { clearcoatFactor: 0.6 } }], ["optical only", optical], ["volume and dispersion only", { KHR_materials_volume: optical.KHR_materials_volume, KHR_materials_dispersion: optical.KHR_materials_dispersion }], ["no extensions", null]]) {
    for (const words of ["make it solid", "make it opaque", "0% transparent", "make it matte"]) {
      const json = copyOf(base.json);
      const original = json.materials[0] = { name: "windshield", alphaMode: "BLEND", alphaCutoff: 0.3, pbrMetallicRoughness: { baseColorFactor: [0.2, 0.4, 0.8, 0.3] }, ...(extensions ? { extensions: copyOf(extensions) } : {}) };
      const source = readGlb(writeGlb(json, base.bin));
      const part = { assoc: { node: 0, mesh: 0, prim: 0 }, triCount: 2, v: (t, i) => [[0, 1, 2], [2, 1, 3]][t][i] };
      const edit = { part, region: REGIONS[0], prim: source.json.meshes[0].primitives[0], matDef: source.json.materials[0], want: readInstruction(words), faces: [0], mrMode: "" };
      const build = vm.runInNewContext(buildCode + "\nbuild", { GlbPatch, copyOf, source, parts: [part], guard() {} });
      const saved = readGlb(await build({ groups: [], edits: [edit] })).json;
      const prims = saved.meshes[saved.nodes[0].mesh].primitives;
      const changed = saved.materials[prims[1].material];
      const solid = edit.want.opacity === 1;
      ok(`BZ056 ${label}, ${words}: optical extensions ${solid ? "removed" : "preserved"}`,
        Object.keys(optical).every((key) => solid ? changed.extensions?.[key] === undefined : same(changed.extensions?.[key], original.extensions?.[key])));
      ok(`BZ056 ${label}, ${words}: unrelated extensions and unpainted material stay intact`,
        same(changed.extensions?.KHR_materials_clearcoat, original.extensions?.KHR_materials_clearcoat) && same(saved.materials[prims[0].material], original) && same(source.json.materials[0], original) && saved.nodes[1].mesh === 0);
      if (solid) {
        ok(`BZ056 ${label}, ${words}: opaque alpha and no empty extension object`, !changed.alphaMode && changed.alphaCutoff === undefined && changed.pbrMetallicRoughness.baseColorFactor[3] === 1 && (label === "with clearcoat" || changed.extensions === undefined));
      }
    }
  }
}
ok("a .glb is recognised, and read back as it was written", isGlb(bytes) && bytes.length % 4 === 0 && same(readGlb(bytes).json, base.json) && same(Array.from(readGlb(bytes).bin), Array.from(base.bin)));
ok("bytes that are not a .glb say so in words", (() => { try { readGlb(new Uint8Array([123, 34, 97, 34, 58, 49, 125, 0, 0, 0, 0, 0, 0])); return false; } catch (e) { return e instanceof GlbError && /not a \.glb/.test(e.message); } })());
ok("a .glb whose data lives outside the file is refused, not half-changed", (() => { try { new GlbPatch({ json: { buffers: [{ uri: "model.bin", byteLength: 4 }] }, bin: new Uint8Array(0) }); return false; } catch (e) { return e instanceof GlbError; } })());

{
  // The preflight uses the same layout as the real save, including packing, large copied
  // material metadata, image maps, index/vertex accessors, shared meshes and custom chunks.
  const input = readGlb(writeGlb(base.json, base.bin, [{ type: 0x31585859, bytes: new Uint8Array(8) }]));
  const estimate = new GlbPatch(input), actual = new GlbPatch(input);
  for (const p of [estimate, actual]) {
    for (const n of [1, 2, 3, 65535, 100001]) {
      const image = p === estimate ? p.reserveImage(n, "image/png", "new map") : p.addImage(new Uint8Array(n), "image/png", "new map");
      p.addTexture(image, 0, "new map");
    }
    const indices = p.addIndices([0, 1, 70000]);
    const colour = p.addVertexFloats([1, 1, 1, 0.5], 4);
    const mat = p.addMaterial({ name: "copied", extras: { description: "large metadata".repeat(10000) } });
    p.setNodePrimitives(0, [{ ...copyOf(base.json.meshes[0].primitives[0]), indices, material: mat, attributes: { POSITION: 0, COLOR_0: colour } }]);
  }
  ok("a complete packed preflight has exactly the actual saved length (no fixed metadata allowance)", estimate.byteLength() === actual.bytes().length);
  ok("asking for the packed length is repeatable and does not change the saved bytes", actual.byteLength() === actual.bytes().length && estimate.byteLength() === actual.byteLength());
  ok("an estimated image can never accidentally be written as real bytes", (() => { try { estimate.bytes(); return false; } catch (e) { return e instanceof GlbError; } })());
  const large = new GlbPatch(input);
  for (let i = 0; i < 9; i++) large.reserveImage(textureByteLimit(8192, 8192), "image/png", "large map");
  ok("sizing many large repaint reservations cannot overflow a signed 32-bit offset", large.byteLength() > 2 ** 31 && large.json.bufferViews.at(-1).byteOffset > 2 ** 31);
}

{
  // The left wheel's second face is painted and made glass; the right wheel (the same mesh) is not.
  const patch = new GlbPatch(readGlb(bytes));
  const j = patch.json;
  const prim = j.meshes[0].primitives[0];
  const keep = patch.addIndices([0, 1, 2]);
  const glass = patch.addIndices([2, 1, 3]);
  const glassMat = patch.addMaterial({ name: "glass", alphaMode: "BLEND", doubleSided: true });
  patch.setNodePrimitives(0, [{ ...copyOf(prim), indices: keep }, { ...copyOf(prim), indices: glass, material: glassMat }]);
  const out = readGlb(patch.bytes());
  const o = out.json;
  ok("a node that shares its mesh gets a mesh of its own; the other node keeps the original", o.nodes[0].mesh === 2 && o.nodes[1].mesh === 0 && o.meshes.length === 3);
  ok("the shared mesh is exactly as it was", same(o.meshes[0], base.json.meshes[0]));
  ok("the node's own mesh has its two primitives: the kept faces and the changed ones", o.meshes[2].primitives.length === 2 && o.meshes[2].primitives[1].material === glassMat && o.meshes[2].name === "wheel");
  ok("everything not painted is untouched: other meshes, nodes, animations, samplers, images, textures", same(o.meshes[1], base.json.meshes[1]) && same(o.animations, base.json.animations) && same(o.samplers, base.json.samplers) && same(o.textures, base.json.textures) && same(o.images, base.json.images) && same(o.nodes[1], base.json.nodes[1]) && same(o.nodes[2], base.json.nodes[2]) && same(o.nodes[0].translation, [-1, 0, 0]));
  const at = o.bufferViews[o.images[0].bufferView];
  ok("an untouched picture comes out byte for byte", same(Array.from(out.bin.subarray(at.byteOffset, at.byteOffset + at.byteLength)), Array.from(base.image)));
  ok("every original piece of data is still where it was", base.json.bufferViews.every((v, i) => same(o.bufferViews[i], v)));
  ok("the new indices are valid (aligned, inside the data, no empty list)", o.accessors.slice(4).every((a) => a.count > 0 && o.bufferViews[a.bufferView].byteOffset % 4 === 0 && o.bufferViews[a.bufferView].byteOffset + o.bufferViews[a.bufferView].byteLength <= out.bin.length) && o.buffers[0].byteLength === out.bin.length);
  ok("the new indices hold exactly the faces they were given", (() => {
    const a = o.accessors[o.meshes[2].primitives[1].indices];
    const v = o.bufferViews[a.bufferView];
    return a.componentType === 5123 && same(Array.from(new Uint16Array(out.bin.buffer, out.bin.byteOffset + v.byteOffset, a.count)), [2, 1, 3]);
  })());
}
{
  // Every face of the body's first primitive is removed: the primitive goes; the mesh stays for its other primitive.
  const patch = new GlbPatch(readGlb(bytes));
  const keepSecond = copyOf(patch.json.meshes[1].primitives[1]);
  patch.setNodePrimitives(2, [keepSecond]);
  const o = readGlb(patch.bytes()).json;
  ok("a primitive with no faces left is taken out (never an empty index list)", o.meshes[1].primitives.length === 1 && o.meshes[1].primitives[0].material === 0 && !o.accessors.some((a) => a.count === 0));
}
{
  // Everything of a node is removed: it simply has no mesh any more.
  const patch = new GlbPatch(readGlb(bytes));
  patch.setNodePrimitives(2, []);
  const o = readGlb(patch.bytes()).json;
  ok("a node with nothing left loses its mesh, and nothing else changes", o.nodes[2].mesh === undefined && o.nodes[2].name === "body" && same(o.meshes, base.json.meshes) && same(o.animations, base.json.animations));
}
{
  // A new picture (a texture copy) is a new image with a texture sampled like the old one; the old stay.
  const patch = new GlbPatch(readGlb(bytes));
  const img = patch.addImage(new Uint8Array([1, 2, 3, 4, 5]), "image/png", "copy");
  const tex = patch.addTexture(img, 0, "copy");
  const o = readGlb(patch.bytes());
  ok("a texture copy is added beside the original, with the same sampler", tex === 1 && img === 1 && o.json.textures[1].sampler === 0 && o.json.textures[0].source === 0 && o.json.images[1].mimeType === "image/png" && o.json.bufferViews[o.json.images[1].bufferView].byteLength === 5);
  ok("…and the original picture is still the same bytes", (() => { const v = o.json.bufferViews[o.json.images[0].bufferView]; return same(Array.from(o.bin.subarray(v.byteOffset, v.byteOffset + v.byteLength)), Array.from(base.image)); })());
  const big = new GlbPatch(readGlb(bytes));
  const wide = big.addIndices([0, 1, 70000]);
  ok("indices that need 32 bits get them", big.json.accessors[wide].componentType === 5125);
}

{
  // A node that loses its mesh loses the morph-weight animation that had nothing left to move, and no other.
  const j = copyOf(base.json);
  j.animations.push({ name: "morph", channels: [{ sampler: 0, target: { node: 2, path: "weights" } }], samplers: [{ input: 2, output: 2 }] });
  const patch = new GlbPatch({ json: j, bin: base.bin });
  patch.setNodePrimitives(2, []);
  ok("a node that loses its mesh loses its morph-weight animation, and no other animation changes", patch.json.animations.length === 1 && patch.json.animations[0].name === "roll" && same(patch.json.animations[0], base.json.animations[0]));
}

console.log("\nA .gltf with its data inside");
{
  const b64 = (u8) => Buffer.from(u8).toString("base64");
  const gj = copyOf(base.json);
  gj.buffers = [{ byteLength: base.bin.length, uri: "data:application/octet-stream;base64," + b64(base.bin) }];
  gj.images = [{ uri: "data:image/jpeg;base64," + b64(base.image) }];
  const m = readModel(new TextEncoder().encode(JSON.stringify(gj)));
  ok("it is packed the way a .glb is: one binary part, every piece of data in it", m.json.buffers.length === 1 && m.json.bufferViews.every((v) => v.buffer === 0 && v.byteOffset + v.byteLength <= m.bin.length));
  ok("…every piece of data is still the same bytes", same(Array.from(m.bin.subarray(m.json.bufferViews[0].byteOffset, m.json.bufferViews[0].byteOffset + m.json.bufferViews[0].byteLength)), Array.from(base.bin.subarray(0, 48))));
  ok("…and a picture that was an address is a piece of the binary part, with its type and the same bytes", (() => { const im = m.json.images[0]; const v = m.json.bufferViews[im.bufferView]; return im.uri === undefined && im.mimeType === "image/jpeg" && same(Array.from(m.bin.subarray(v.byteOffset, v.byteOffset + v.byteLength)), Array.from(base.image)); })());
  ok("…and it patches like any .glb", (() => { const p = new GlbPatch(m); p.setNodePrimitives(2, []); const o = readGlb(p.bytes()).json; return o.nodes[2].mesh === undefined && same(o.meshes, base.json.meshes); })());
  ok("a .glb is read as it is", same(readModel(bytes).json, base.json));
  const outside = copyOf(base.json);
  outside.buffers = [{ byteLength: 8, uri: "model.bin" }];
  ok("a .gltf that keeps its data in other files says so, in words", (() => { try { readModel(new TextEncoder().encode(JSON.stringify(outside))); return false; } catch (e) { return e instanceof GlbError && /another address or in another file/.test(e.message); } })());
  ok("text that is not a model says so too", (() => { try { readModel(new TextEncoder().encode("hello")); return false; } catch (e) { return e instanceof GlbError && /not a \.glb or \.gltf/.test(e.message); } })());
}

console.log("\nPercent-escaped embedded model data (BZ060)");
{
  const octets = Uint8Array.from({ length: 256 }, (_, i) => i);
  const escaped = (b) => Array.from(b, (v) => "%" + v.toString(16).padStart(2, "0")).join("");
  const variants = [
    ["percent-escaped", (b) => escaped(b)],
    ["escaped base64", (b) => encodeURIComponent(Buffer.from(b).toString("base64")), ";base64"],
  ];
  for (const kind of ["gltf", "glb"]) for (const [encoding, encode, marker = ""] of variants) {
    const j = copyOf(base.json);
    j.buffers = [{ byteLength: base.bin.length, uri: "data:application/octet-stream" + marker + "," + encode(base.bin) }];
    j.images = [{ uri: "data:image/png;name=embedded" + marker + "," + encode(octets) }];
    try {
      const input = kind === "glb" ? writeGlb(j, new Uint8Array(0)) : new TextEncoder().encode(JSON.stringify(j));
      const packed = readModel(input), saved = readGlb(new GlbPatch(packed).bytes());
      const image = saved.json.images[0], view = saved.json.bufferViews[image.bufferView];
      ok(`${kind}, ${encoding}: every geometry byte survives packing and saving`, Buffer.from(saved.bin.subarray(0, base.bin.length)).equals(Buffer.from(base.bin)));
      ok(`${kind}, ${encoding}: all 256 image octets survive without UTF-8 conversion`, image.uri === undefined && image.mimeType === "image/png" && view.byteLength === 256 && Buffer.from(saved.bin.subarray(view.byteOffset, view.byteOffset + view.byteLength)).equals(Buffer.from(octets)));
    } catch (e) { ok(`${kind}, ${encoding}: embedded model opens`, false, e.message); }
  }
  const fromUri = (uri, byteLength = 9) => readModel(new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, buffers: [{ byteLength, uri }] })));
  const packed = fromUri("data:,A+,%00%80%fF%2520");
  ok("literal plus/comma, binary octets and a percent escape are decoded exactly once", same(Array.from(packed.bin.subarray(0, 9)), [65, 43, 44, 0, 128, 255, 37, 50, 48]));
  ok("uppercase data scheme, hex and base64 marker are supported", same(Array.from(fromUri("DATA:application/octet-stream;BASE64,%2B%2F8%3D", 2).bin.subarray(0, 2)), [251, 255]));
  ok("a base64 media parameter is not mistaken for the encoding marker", same(Array.from(fromUri("data:application/octet-stream;base64=no,AQID", 4).bin), [65, 81, 73, 68]));
  ok("an empty percent-encoded payload is accepted", fromUri("data:application/octet-stream,", 0).bin.length === 0);
  for (const payload of ["%", "%0", "%GG"]) {
    let error;
    try { fromUri("data:," + payload); } catch (e) { error = e; }
    ok(`malformed escape ${payload} is refused clearly`, error instanceof GlbError && /invalid percent escape/.test(error.message));
  }
}

console.log("\nMeshopt references survive packing and painting (BZ054)");
{
  // A real quad compressed with meshoptimizer 1.3 (MIT, https://github.com/zeux/meshoptimizer).
  // The fallback and compressed views intentionally live in different buffers. A five-byte
  // first buffer also makes packing add padding before either referenced buffer.
  const positions = new Float32Array([-1, 1, 0, 1, 1, 0, -1, -1, 0, 1, -1, 0]);
  const indices = new Uint16Array([0, 2, 1, 2, 3, 1]);
  const vertexBytes = new Uint8Array(Buffer.from("oAAAAAE/AAAA////AAAAAQwAAAD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAvwAAgD8AAAAA", "base64"));
  const indexBytes = new Uint8Array(Buffer.from("4f4e8AQAdodWZ3iphmWJaJgBaQAA", "base64"));
  const fallback = new Uint8Array(60);
  fallback.set(new Uint8Array(positions.buffer)); fallback.set(new Uint8Array(indices.buffer), 48);
  const compressed = new Uint8Array(60 + indexBytes.length);
  compressed.set(vertexBytes); compressed.set(indexBytes, 60);
  const dataUri = (b) => "data:application/octet-stream;base64," + Buffer.from(b).toString("base64");
  const definition = {
    asset: { version: "2.0" }, extensionsUsed: ["EXT_meshopt_compression"],
    buffers: [new Uint8Array([9, 8, 7, 6, 5]), fallback, compressed].map((b) => ({ uri: dataUri(b), byteLength: b.length })),
    bufferViews: [
      { buffer: 1, byteLength: 48, extensions: { EXT_meshopt_compression: { buffer: 2, byteLength: vertexBytes.length, byteStride: 12, count: 4, mode: "ATTRIBUTES" } } },
      { buffer: 1, byteOffset: 48, byteLength: 12, extensions: { EXT_meshopt_compression: { buffer: 2, byteOffset: 60, byteLength: indexBytes.length, byteStride: 2, count: 6, mode: "TRIANGLES", filter: "NONE" } } },
    ],
  };
  for (const kind of ["gltf", "glb"]) {
    const j = copyOf(definition);
    if (kind === "glb") delete j.buffers[0].uri;
    const input = kind === "glb" ? writeGlb(j, new Uint8Array([9, 8, 7, 6, 5])) : new TextEncoder().encode(JSON.stringify(j));
    const packed = readModel(input);
    const refs = packed.json.bufferViews.map((v) => v.extensions.EXT_meshopt_compression);
    ok(`${kind}: compressed references use their own buffer's aligned base, including an omitted offset`,
      refs[0].buffer === 0 && refs[0].byteOffset === 68 && refs[1].buffer === 0 && refs[1].byteOffset === 128);
    ok(`${kind}: fallback references are rebased independently`, packed.json.bufferViews[0].buffer === 0 && packed.json.bufferViews[0].byteOffset === 8 && packed.json.bufferViews[1].byteOffset === 56);
    const patch = new GlbPatch(packed);
    patch.addIndices([0, 2, 1]); patch.addMaterial({ pbrMetallicRoughness: { roughnessFactor: 0.95 } });
    const saved = readGlb(patch.bytes());
    ok(`${kind}: a paint patch preserves both compressed streams byte for byte`, [vertexBytes, indexBytes].every((b, i) => {
      const ref = saved.json.bufferViews[i].extensions.EXT_meshopt_compression;
      return ref.buffer === 0 && Buffer.from(saved.bin.subarray(ref.byteOffset, ref.byteOffset + ref.byteLength)).equals(Buffer.from(b));
    }));
    ok(`${kind}: codec parameters stay unchanged`, refs.every((ref, i) => same(ref, { ...definition.bufferViews[i].extensions.EXT_meshopt_compression, buffer: 0, byteOffset: i ? 128 : 68 })));
    ok(`${kind}: reopening the saved model does not rebase a second time`, same(readModel(patch.bytes()).json.bufferViews, saved.json.bufferViews));
  }
  // Repacking for an embedded image must also leave already-internal compressed references alone.
  const internal = copyOf(definition);
  internal.buffers = [{ byteLength: 0 }];
  internal.bufferViews.forEach((v, i) => { v.buffer = 0; v.byteOffset = i ? 48 : 0; v.extensions.EXT_meshopt_compression.buffer = 0; v.extensions.EXT_meshopt_compression.byteOffset = i ? 120 : 60; });
  const bin = new Uint8Array(60 + compressed.length); bin.set(fallback); bin.set(compressed, 60);
  internal.buffers[0].byteLength = bin.length;
  internal.images = [{ uri: "data:image/png;base64,AQIDBA==" }];
  const repacked = readModel(writeGlb(internal, bin));
  ok("an internal Meshopt buffer keeps its offsets when an embedded image forces repacking", same(repacked.json.bufferViews.slice(0, 2), internal.bufferViews));
}

console.log("\nNothing is fetched from outside, and nothing in the file is dropped");
{
  // A GLB whose first buffer is its own binary part can still point a picture, or another buffer, at an address.
  const withImage = (uri) => { const j = copyOf(base.json); j.images = [{ uri, mimeType: "image/png" }]; return writeGlb(j, base.bin); };
  const refused = (fn) => { try { fn(); return null; } catch (e) { return e instanceof GlbError && /another address or in another file/.test(e.message) ? "refused" : "wrong error: " + (e && e.message); } };
  ok("a .glb with a picture at an http: address is refused before anything opens it", refused(() => readModel(withImage("https://example.com/maker/tracks.png"))) === "refused");
  ok("…also a picture at a relative file name, and one at a // address", refused(() => readModel(withImage("textures/tracks.png"))) === "refused" && refused(() => readModel(withImage("//example.com/a.png"))) === "refused");
  ok("…a second buffer at an address too", (() => { const j = copyOf(base.json); j.buffers.push({ uri: "https://example.com/more.bin", byteLength: 8 }); return refused(() => readModel(writeGlb(j, base.bin))) === "refused"; })());
  ok("…and a buffer with nothing in it that is not the file's own binary part", (() => { const j = copyOf(base.json); j.buffers.push({ byteLength: 8 }); return refused(() => readModel(writeGlb(j, base.bin))) === "refused"; })());
  ok("…the whole file is refused, not just the part: nothing is read from it", (() => { const j = copyOf(base.json); j.images.push({ uri: "https://example.com/b.png" }); return refused(() => readModel(writeGlb(j, base.bin))) === "refused"; })());
  ok("a picture that is a data: address inside the .glb is the file's own: it is packed into the binary part, nothing else changes", (() => {
    const j = copyOf(base.json);
    j.images = [{ uri: "data:image/png;base64," + Buffer.from(base.image).toString("base64") }];
    const m = readModel(writeGlb(j, base.bin));
    const v = m.json.bufferViews[m.json.images[0].bufferView];
    return m.json.images[0].uri === undefined && m.json.images[0].mimeType === "image/png" && same(Array.from(m.bin.subarray(v.byteOffset, v.byteOffset + v.byteLength)), Array.from(base.image)) && same(m.json.meshes, base.json.meshes) && same(m.json.nodes, base.json.nodes);
  })());
  ok("a .glb with everything inside is read exactly as it is (nothing repacked)", (() => { const m = readModel(bytes); return same(m.json, base.json) && same(Array.from(m.bin), Array.from(base.bin)); })());

  // A GLB may carry application chunks after its binary part.
  const extra = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const withChunk = writeGlb(base.json, base.bin, [{ type: 0x31585859, bytes: extra }, { type: 0x32585859, bytes: new Uint8Array([9, 9, 9, 9]) }]);
  const read = readGlb(withChunk);
  ok("a chunk this file does not know is read, not skipped", read.extra.length === 2 && read.extra[0].type === 0x31585859 && same(Array.from(read.extra[0].bytes), Array.from(extra)));
  const patched = new GlbPatch(readModel(withChunk));
  patched.setNodePrimitives(2, []);
  const back = readGlb(patched.bytes());
  ok("…and written back, byte for byte and in order, whatever the patch changed", back.extra.length === 2 && back.extra[0].type === 0x31585859 && same(Array.from(back.extra[0].bytes), Array.from(extra)) && back.extra[1].type === 0x32585859 && back.json.nodes[2].mesh === undefined);
  ok("a .glb with none has none to keep", readGlb(bytes).extra.length === 0);

  const colours = new GlbPatch(readGlb(bytes));
  const acc = colours.addVertexFloats([1, 1, 1, 0.25, 1, 1, 1, 0.75], 4);
  const ca = colours.json.accessors[acc];
  ok("per-vertex floats are a vertex accessor of their own (four to a vertex)", ca.type === "VEC4" && ca.componentType === 5126 && ca.count === 2 && colours.json.bufferViews[ca.bufferView].target === 34962);
}
console.log("\nOne description, one binary part");
{
  // A .glb built by hand, so it can hold what writeGlb never writes: two descriptions, two binary parts.
  const pad = (u8, fill = 0) => { const out = new Uint8Array(Math.ceil(u8.length / 4) * 4).fill(fill); out.set(u8); return out; };
  const jsonChunk = (j) => ({ type: 0x4e4f534a, bytes: pad(new TextEncoder().encode(JSON.stringify(j)), 0x20) });
  const binChunk = (b) => ({ type: 0x004e4942, bytes: pad(b) });
  const glbOf = (chunks) => {
    let len = 12; chunks.forEach((c) => { len += 8 + c.bytes.length; });
    const out = new Uint8Array(len); const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, len, true);
    let at = 12; for (const c of chunks) { dv.setUint32(at, c.bytes.length, true); dv.setUint32(at + 4, c.type, true); out.set(c.bytes, at + 8); at += 8 + c.bytes.length; }
    return out;
  };
  const ambiguous = (fn) => { try { fn(); return false; } catch (e) { return e instanceof GlbError && /more than one description or binary part/.test(e.message); } };
  const evil = copyOf(base.json); evil.images = [{ uri: "https://example.com/never-asked.png", mimeType: "image/png" }];
  ok("a plain hand-built .glb (one description, one binary part) reads", readModel(glbOf([jsonChunk(base.json), binChunk(base.bin)])).json.nodes.length === base.json.nodes.length);
  ok("a .glb with two descriptions is refused: a viewer takes the last one, this checked the first", ambiguous(() => readModel(glbOf([jsonChunk(base.json), binChunk(base.bin), jsonChunk(evil)]))) && ambiguous(() => readGlb(glbOf([jsonChunk(base.json), jsonChunk(evil), binChunk(base.bin)]))));
  ok("…and one with two binary parts is refused too", ambiguous(() => readModel(glbOf([jsonChunk(base.json), binChunk(base.bin), binChunk(new Uint8Array(8))]))));
  ok("…while any number of chunks it does not know are kept, not refused", readGlb(glbOf([jsonChunk(base.json), binChunk(base.bin), { type: 0x31585859, bytes: new Uint8Array(8) }, { type: 0x32585859, bytes: new Uint8Array(4) }])).extra.length === 2);
  // What the painter hands the loader is rebuilt from what was checked, so the two cannot differ.
  const rebuilt = writeGlb(readModel(glbOf([jsonChunk(base.json), binChunk(base.bin)])).json, base.bin, []);
  const again = readGlb(rebuilt);
  ok("rebuilt from the checked parts, a file reads back as the same description and binary part, and nothing else", same(again.json, base.json) && same(Array.from(again.bin), Array.from(base.bin)) && again.extra.length === 0);
}
{
  // The Library's limit for one file is the server's, kept in step here (a change to one without the other would let a paid
  // repaint through for a file that cannot be saved).
  const server = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
  const m = /const ASSET_MAX_BYTES = (\d+) \* 1024 \* 1024;/.exec(server);
  ok("the painter's save limit is the Library's limit (ASSET_MAX_BYTES in chat.nitro.ts)", !!m && Number(m[1]) * 1024 * 1024 === SAVE_LIMIT, m ? m[0] : "not found");
}

// BZ061: run the board's actual callbacks at both stages of Apply. Only place runs after save.
console.log("\nPainter Library messages (BZ061)");
{
  const board = readFileSync(new URL("../public/buzzy/whiteboard.js", import.meta.url), "utf8");
  const code = board.slice(board.indexOf("    var painterOpen = false;"), board.indexOf("    /** The changed model, its notes and pictures"));
  let opts;
  const sandbox = {
    gone: false, root: { isConnected: true }, state: { cards: [] }, MAX_CARDS: 200,
    document: { activeElement: null }, say() {},
    loadPainter: () => Promise.resolve({ open: (o) => { opts = o; } }),
    placePainted: () => ({ id: "changed" }),
  };
  vm.createContext(sandbox);
  vm.runInContext(code.replace('import("/buzzy/model-paint.js")', "loadPainter()") + '\nopenPainter({ id: "original", url: "/model.glb" });', sandbox);
  await Promise.resolve();
  ok("an open board with room permits Apply", opts.canPlace(3) === "");
  for (const state of ["gone", "disconnected"]) {
    sandbox.gone = state === "gone";
    sandbox.root.isConnected = state !== "disconnected";
    const beforeSave = opts.canPlace(3);
    ok(`${state}: before save, a closed board explains recovery without claiming a Library file`,
      /not open any more/.test(beforeSave) && /Open that conversation again/.test(beforeSave) && !/in your Library/.test(beforeSave), beforeSave);
    const afterSave = opts.place({ saved: { url: "/api/buzzy/assets/123" }, done: [] });
    ok(`${state}: after save, a closed board confirms the Library file and keeps the paint`,
      /in your Library/.test(afterSave) && /your paint is still here/.test(afterSave), afterSave);
  }
}

// ── Which model cards are offered Paint changes (whiteboard.js, in a sandbox) ──────────────────────────
console.log("\nWhich model cards get Paint changes");
{
  const store = new Map();
  const sandbox = {
    console,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } },
    setTimeout: () => 0, clearTimeout: () => {}, fetch: () => Promise.reject(new TypeError("offline")),
    document: {
      getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, addEventListener() {}, setAttribute() {}, focus() {} }),
      addEventListener() {}, body: { appendChild() {}, addEventListener() {}, classList: { add() {}, remove() {} } },
    },
    navigator: { userAgent: "node" },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync("public/buzzy/board-nodes.js", "utf8"), sandbox, { filename: "board-nodes.js" });
  vm.runInContext(readFileSync("public/buzzy/whiteboard.js", "utf8"), sandbox, { filename: "whiteboard.js" });
  const paintable = sandbox.BeeZillaWhiteboard.paintableModel;
  ok("the board offers the check", typeof paintable === "function");
  const yes = (c) => paintable({ kind: "model", ...c }) === true;
  const no = (c) => paintable({ kind: "model", ...c }) === false;
  ok("a glTF type, or a .glb / .gltf name or address, is offered", yes({ title: "Tank", url: "/api/buzzy/assets/5", contentType: "model/gltf-binary" }) && yes({ title: "Tank", url: "/api/buzzy/assets/5", contentType: "model/gltf+json" }) && yes({ title: "tank.glb", url: "/api/buzzy/assets/5" }) && yes({ title: "tank.GLTF", url: "/api/buzzy/assets/5", contentType: "application/octet-stream" }) && yes({ title: "Tank", url: "https://x.example/tank.glb?sig=abc" }) && yes({ title: "Tank (changed)", url: "/api/buzzy/assets/9", contentType: "model/gltf-binary; charset=binary" }));
  ok("an FBX card (the 3D job's quad-mesh copy) is not: by its type, its name or its address", no({ title: "model-1234abcd.fbx", url: "/api/buzzy/assets/77", contentType: "model/fbx" }) && no({ title: "Quad robot", url: "/api/buzzy/assets/77", contentType: "application/x-fbx" }) && no({ title: "model-1234abcd.fbx", url: "/api/buzzy/assets/77" }) && no({ title: "Robot", url: "https://files.example/robot.fbx?token=1" }) && no({ title: "Robot", url: "/api/buzzy/assets/77", contentType: "model/fbx" }));
  ok("…and it stays out when the card's details contradict each other (a .glb name on an fbx type, or the other way round)", no({ title: "robot.glb", url: "/api/buzzy/assets/77", contentType: "model/fbx" }) && no({ title: "robot.fbx", url: "/api/buzzy/assets/77", contentType: "model/gltf-binary" }) && no({ title: "robot", url: "https://x.example/robot.fbx", contentType: "model/gltf-binary" }));
  ok("other models the painter cannot read are not offered either: .obj, .stl, .usdz, .dae, .ply, .3mf, .blend", ["model/obj", "model/stl", "model/vnd.usdz+zip", "model/vnd.collada+xml", "model/ply", "model/3mf"].every((t) => no({ title: "m", url: "/api/buzzy/assets/1", contentType: t })) && ["a.obj", "a.stl", "a.usdz", "a.dae", "a.ply", "a.3mf", "a.blend", "a.step"].every((n) => no({ title: n, url: "/api/buzzy/assets/1" })));
  ok("a card with no file details at all is not offered (an asset number says nothing about the format)", no({ title: "Model", url: "/api/buzzy/assets/5" }) && no({ title: "", url: "" }) && no({}));
}

console.log(`\nmodel paint: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

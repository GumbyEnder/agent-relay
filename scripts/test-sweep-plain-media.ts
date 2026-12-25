/**
 * What goes out with a shared page (plainMedia.ts): the picture, never where it was taken.
 * The files are put together here by hand, with a place in every spot where a phone writes one.
 * Run: npx tsx scripts/test-sweep-plain-media.ts
 */
import { PNG } from "pngjs";
import { imageSize } from "../src/lib/buzzy/art";
import { plainMedia, PLAIN_TYPE } from "../src/lib/buzzy/plainMedia";

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more === "" ? "" : " — " + String(more).slice(0, 300))); }
};
const text = (b: Uint8Array | null) => (b ? Buffer.from(b).toString("latin1") : "");
const HOME = "50.4452N 104.6189W";

// ── JPEG ──
const seg = (marker: number, body: Buffer) => { const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
/** An EXIF block that says "turn it a quarter" (6) and, after it, where it was taken. */
const exif = (turn: number, order = "MM") => {
  const little = order === "II", b = Buffer.alloc(26);
  b.write(order, 0, "latin1");
  const w16 = (v: number, o: number) => (little ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o)), w32 = (v: number, o: number) => (little ? b.writeUInt32LE(v, o) : b.writeUInt32BE(v, o));
  w16(42, 2); w32(8, 4); w16(1, 8); w16(0x0112, 10); w16(3, 12); w32(1, 14); w16(turn, 18);
  return seg(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), b, Buffer.from("GPS " + HOME, "latin1")]));
};
const frame = seg(0xc0, Buffer.from([8, 0, 20, 0, 40, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));   // 40 wide, 20 high as stored
const tables = seg(0xdb, Buffer.alloc(65, 7));
const drawing = Buffer.concat([seg(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0])), Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd3, 0x56, 0x78])]);
const END = Buffer.from([0xff, 0xd9]), START = Buffer.from([0xff, 0xd8]);
const xmp = seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x>" + HOME + "</x>", "latin1"));
const icc = seg(0xe2, Buffer.from("ICC_PROFILE\0\u0001\u0001colours", "latin1")), mpf = seg(0xe2, Buffer.from("MPF\0where the second picture is", "latin1"));
const second = Buffer.concat([START, exif(1), frame, tables, drawing, END]);
const photo = Buffer.concat([START, seg(0xe0, Buffer.from("JFIF\0\u0001\u0002\0\0\u0001\0\u0001\0\0", "latin1")), exif(6), xmp, icc, mpf, seg(0xed, Buffer.from("Photoshop 3.0\0" + HOME, "latin1")), seg(0xfe, Buffer.from("made at " + HOME)), tables, frame, drawing, END, second]);
check("the made-up photo does say where", text(photo).split(HOME).length - 1 === 5, text(photo).split(HOME).length - 1);
let out = plainMedia(photo, "image/jpeg");
check("JPEG: nothing in it says where", out && !text(out).includes("104.6189") && !/xap|Photoshop|MPF/.test(text(out)), text(out));
check("JPEG: the drawing comes through byte for byte", out && text(out).includes(text(tables)) && text(out).includes(text(frame)) && text(out).endsWith(text(Buffer.concat([drawing, END]))));
check("JPEG: it keeps its colours", text(out).includes("ICC_PROFILE") && text(out).includes("JFIF"));
check("JPEG: a photo taken upright still stands upright", JSON.stringify(imageSize(Buffer.from(out!))) === '{"w":20,"h":40}', JSON.stringify(imageSize(Buffer.from(out!))));
out = plainMedia(Buffer.concat([START, exif(8, "II"), tables, frame, drawing, END]), "image/jpeg");
check("JPEG: also from a camera that writes the other way round", JSON.stringify(imageSize(Buffer.from(out!))) === '{"w":20,"h":40}' && !text(out).includes("GPS"));
out = plainMedia(Buffer.concat([START, tables, frame, drawing, END]), "image/jpeg");
check("JPEG: one without notes stays the same", out && Buffer.compare(Buffer.from(out), Buffer.concat([START, tables, frame, drawing, END])) === 0);
out = plainMedia(photo.subarray(0, photo.length - second.length - 5), "image/jpeg");
check("JPEG: one cut off in the middle of its drawing keeps what is there, says nothing about where, and gets an end", out && !text(out).includes("104.6189") && text(out).endsWith("\u00ff\u00d9") && text(out).includes(text(tables)));
for (const [what, b] of [["cut off before its drawing", photo.subarray(0, photo.length - second.length - drawing.length - 12)], ["not a JPEG", Buffer.from("hello, this is no picture at all")], ["empty", Buffer.alloc(0)], ["with a length that lies", Buffer.concat([START, Buffer.from([0xff, 0xe1, 0xff, 0xff, 1, 2])])]] as const) {
  check(`JPEG: ${what} is not passed on`, plainMedia(b, "image/jpeg") === null);
}

// ── PNG ──
const pic = new PNG({ width: 3, height: 2 });
pic.data.fill(200);
const plain = PNG.sync.write(pic);
const crc = (() => { const t = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }); return (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }; })();
const chunk = (kind: string, body: string) => { const d = Buffer.from(kind + body, "latin1"), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(body.length); c.writeUInt32BE(crc(d)); return Buffer.concat([l, d, c]); };
const noted = Buffer.concat([plain.subarray(0, 33), chunk("tEXt", "Location\0" + HOME), chunk("eXIf", "MM\0*" + HOME), chunk("iTXt", "XML:com.adobe.xmp\0\0\0\0\0" + HOME), plain.subarray(33), Buffer.from("after the end: " + HOME)]);
out = plainMedia(noted, "image/png");
check("PNG: nothing in it says where", out && !text(out).includes("104.6189"), text(out));
check("PNG: the same picture", out && Buffer.compare(PNG.sync.read(Buffer.from(out)).data, pic.data) === 0 && Buffer.compare(Buffer.from(out), plain) === 0);
check("PNG: one that is cut off is not passed on", plainMedia(plain.subarray(0, plain.length - 6), "image/png") === null);

// ── WebP ──
const riff = (parts: Array<[string, Buffer]>) => { const all = Buffer.concat(parts.map(([k, d]) => { const h = Buffer.alloc(8); h.write(k, 0, "latin1"); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d, Buffer.alloc(d.length % 2)]); })); const h = Buffer.alloc(12); h.write("RIFF"); h.writeUInt32LE(all.length + 4, 4); h.write("WEBP", 8); return Buffer.concat([h, all]); };
const vp8x = Buffer.from([0x0c | 0x10, 0, 0, 0, 9, 0, 0, 4, 0, 0]);
const webp = riff([["VP8X", vp8x], ["VP8L", Buffer.from("the drawing", "latin1")], ["EXIF", Buffer.from(HOME)], ["XMP ", Buffer.from(HOME)]]);
out = plainMedia(webp, "image/webp");
check("WebP: nothing in it says where, nor that notes follow", out && !text(out).includes("104.6189") && text(out).includes("the drawing") && out[20] === 0x10 && Buffer.from(out).readUInt32LE(4) === out.length - 8, text(out));
check("WebP: its size can still be read", JSON.stringify(imageSize(Buffer.from(out!))) === '{"w":10,"h":5}');

// ── MP4 ──
const atom = (kind: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32BE(body.length + 8, 0); h.write(kind, 4, "latin1"); return Buffer.concat([h, body]); };
const place = "+50.4452-104.6189+577.000/", film = Buffer.from("frames that happen to hold +11.2233-044.5566/ too", "latin1");
const video = Buffer.concat([atom("ftyp", Buffer.from("isom0000")), atom("mdat", film), atom("moov", atom("udta", atom("\u00a9xyz", Buffer.from("\0\u001a\u0015\u00c7" + place, "latin1"))))]);
out = plainMedia(video, "video/mp4");
check("MP4: the place is nowhere, in the same room", out && !text(out).includes("104.6189") && text(out).includes("+00.0000-000.0000+000.000/") && out.length === video.length, text(out));
check("MP4: the film itself is untouched", text(out).includes(text(film)));
check("MP4: the stored file is not changed", text(video).includes(place));
check("other kinds are not passed on", plainMedia(Buffer.from("<svg/>"), "image/svg+xml") === null && plainMedia(Buffer.from("x"), "image/avif") === null && plainMedia(Buffer.from("x"), "text/html") === null && !PLAIN_TYPE.test("model/gltf-binary"));
console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);

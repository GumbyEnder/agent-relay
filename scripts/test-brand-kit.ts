/**
 * CR-45 — one brand kit, saved once, used by the document renderer.
 *
 * What this proves, against the real store (in-memory PGlite, every migration
 * in order) rather than a mock:
 *
 *  1. A kit saves and comes back from a fresh query — logo, 1–4 colours,
 *     heading and body font names, the voice note.
 *  2. It lives in the profile's own account-scoped rows (`buzzy_user_memory`,
 *     `job_id IS NULL`, `profile_brand_*`), not a second table.
 *  3. A second account can neither read nor write the first account's kit, and
 *     cannot point its own logo at the first account's picture.
 *  4. Bad input is refused as a whole: a colour that is not `#rrggbb`, a fifth
 *     colour, a file that is not this account's picture, an over-long voice.
 *  5. A document rendered with a kit carries the colours and font names; a
 *     document rendered without one is unchanged apart from docx's own
 *     created/modified stamp in `docProps/core.xml`.
 *
 *   npx tsx scripts/test-brand-kit.ts
 */
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import type { Sql } from "../src/lib/db";
import {
  getBrandKit,
  getBrandKitLogo,
  saveBrandKit,
  brandForRender,
  EMPTY_BRAND_KIT,
  type BrandKit,
} from "../src/lib/buzzy/profile";
import { renderDocument, renderVersionDocx } from "../src/lib/buzzy/artifact";

let pass = 0;
let fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try {
    await fn();
    pass++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    fail++;
    console.log(`  FAIL ${name} — ${(e as Error).message}`);
  }
};
const eq = (a: unknown, b: unknown, msg = "") => {
  const A = JSON.stringify(a);
  const B = JSON.stringify(b);
  if (A !== B) throw new Error(`${msg} expected ${B}, got ${A}`);
};
const truthy = (v: unknown, msg = "expected truthy") => {
  if (!v) throw new Error(msg);
};

const DOC = {
  title: "Quarterly plan",
  sections: [{ heading: "What we are doing next", paragraphs: ["A paragraph of body text."] }],
};

/**
 * The zip's parts, minus docx's own `docProps/core.xml`, which carries a
 * created/modified timestamp on every call. Everything a person would read —
 * the body, styles, numbering, content types — must be identical.
 */
async function stableParts(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const out: Record<string, string> = {};
  for (const name of Object.keys(zip.files).sort()) {
    if (name === "docProps/core.xml") continue;
    const part = zip.file(name);
    if (!part || part.dir) continue;
    out[name] = await part.async("base64");
  }
  return JSON.stringify(out);
}

async function partText(bytes: Uint8Array, name: string): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const part = zip.file(name);
  return part ? part.async("string") : "";
}

(async () => {
  const db = new PGlite();
  const dir = join(process.cwd(), "migrations");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    try {
      await db.exec(readFileSync(join(dir, f), "utf8"));
    } catch (e) {
      console.error(`migration ${f} failed: ${(e as Error).message}`);
      process.exit(1);
    }
  }
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = "";
    strings.forEach((s, i) => {
      text += s + (i < values.length ? "$" + (i + 1) : "");
    });
    return db.query(text, values).then((r) => r.rows);
  }) as unknown as Sql;
  (sql as unknown as { query: unknown }).query = (text: string, params?: unknown[]) =>
    db.query(text, params ?? []).then((r) => r.rows);

  const userA = "user_a_cr45";
  const userB = "user_b_cr45";
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // A picture on A's account (the logo source), a text file on A's account (not
  // a picture), and a picture on B's account (must not be usable as A's logo).
  const insertAsset = async (userId: string, sha: string, name: string, type: string) => {
    const rows = await db.query<{ id: number }>(
      `INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [userId, sha, name, `brand/${name}`, type, pngBytes.length, pngBytes],
    );
    return String(rows.rows[0]!.id);
  };
  const logoA = await insertAsset(userA, "a".repeat(64), "logo.png", "image/png");
  const notesA = await insertAsset(userA, "b".repeat(64), "notes.txt", "text/plain");
  const logoB = await insertAsset(userB, "c".repeat(64), "b-logo.png", "image/png");

  const countBrandRows = async (userId: string) => {
    const rows = await db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM buzzy_user_memory
       WHERE user_id = $1 AND job_id IS NULL AND key LIKE 'profile_brand_%'`,
      [userId],
    );
    return Number(rows.rows[0]!.n);
  };

  console.log("\nCR-45 — a brand kit saved once and used by the renderer\n");

  await ok("a fresh account has an empty kit, not an error", async () => {
    const kit = await getBrandKit(sql, userA);
    eq(kit, EMPTY_BRAND_KIT);
    eq(brandForRender(kit), undefined, "an empty kit renders nothing");
    eq(await getBrandKitLogo(sql, userA, kit), null);
  });

  let savedKit: BrandKit = EMPTY_BRAND_KIT;

  await ok("a kit saves and a fresh query reads every part back", async () => {
    const res = await saveBrandKit(sql, userA, {
      logoAssetId: logoA,
      colors: ["#1F6FEB", "#E8622C", "#101010"],
      headingFont: "Georgia",
      bodyFont: "Inter",
      voice: "Warm and plain. No exclamation marks.",
    });
    if (!res.ok) throw new Error(res.error);
    truthy(!res.removed, "a kit with content is not a removal");
    savedKit = res.kit;

    const reread = await getBrandKit(sql, userA);
    eq(reread.colors, ["#1f6feb", "#e8622c", "#101010"], "colours, lowercased, in order:");
    eq(reread.headingFont, "Georgia");
    eq(reread.bodyFont, "Inter");
    eq(reread.voice, "Warm and plain. No exclamation marks.");
    eq(reread.logoAssetId, logoA);
    eq(await getBrandKitLogo(sql, userA, reread), {
      id: logoA,
      url: `/api/buzzy/assets/${logoA}`,
      name: "logo.png",
    });
  });

  await ok("the kit lives in the profile's account rows (job_id NULL), not a second table", async () => {
    const rows = await db.query<{ key: string; job_id: string | null }>(
      `SELECT key, job_id FROM buzzy_user_memory
       WHERE user_id = $1 AND key LIKE 'profile_brand_%' ORDER BY key`,
      [userA],
    );
    eq(rows.rows.length, 7, "logo + 3 colours + 2 fonts + voice:");
    for (const r of rows.rows) {
      truthy(r.key.startsWith("profile_brand_"), `key ${r.key} is a brand key`);
      eq(r.job_id, null, `key ${r.key} is account-scoped:`);
    }
  });

  await ok("saving again replaces the kit instead of accumulating rows", async () => {
    const res = await saveBrandKit(sql, userA, {
      logoAssetId: logoA,
      colors: ["#1f6feb"],
      headingFont: "Georgia",
      bodyFont: "Inter",
      voice: "",
    });
    if (!res.ok) throw new Error(res.error);
    const rows = await db.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM buzzy_user_memory
       WHERE user_id = $1 AND job_id IS NULL AND key LIKE 'profile_brand_%'`,
      [userA],
    );
    eq(Number(rows.rows[0]!.n), 4, "one colour, two fonts and the logo:");
    const reread = await getBrandKit(sql, userA);
    eq(reread.colors, ["#1f6feb"]);
    eq(reread.voice, null, "cleared voice is absent:");
    // Put the fuller kit back for the rendering tests below.
    const back = await saveBrandKit(sql, userA, {
      logoAssetId: logoA,
      colors: ["#1F6FEB", "#E8622C", "#101010"],
      headingFont: "Georgia",
      bodyFont: "Inter",
      voice: "Warm and plain.",
    });
    if (!back.ok) throw new Error(back.error);
    savedKit = back.kit;
  });

  await ok("a colour that is not #rrggbb is refused, and nothing is written", async () => {
    const before = await countBrandRows(userA);
    const res = await saveBrandKit(sql, userA, {
      colors: ["#1f6feb", "blurple"],
      headingFont: "Georgia",
    });
    truthy(!res.ok, "an invalid colour must refuse the save");
    eq(await countBrandRows(userA), before, "row count unchanged:");
    eq((await getBrandKit(sql, userA)).colors, ["#1f6feb", "#e8622c", "#101010"], "saved kit unchanged:");
  });

  await ok("a fifth colour is refused", async () => {
    const res = await saveBrandKit(sql, userA, {
      colors: ["#111111", "#222222", "#333333", "#444444", "#555555"],
    });
    truthy(!res.ok, "five colours must be refused");
  });

  await ok("another account's picture is refused as a logo", async () => {
    const res = await saveBrandKit(sql, userA, { logoAssetId: logoB, colors: ["#1f6feb"] });
    truthy(!res.ok, "B's picture must not become A's logo");
  });

  await ok("a file that is not a picture is refused as a logo", async () => {
    const res = await saveBrandKit(sql, userA, { logoAssetId: notesA, colors: ["#1f6feb"] });
    truthy(!res.ok, "a text file must not become the logo");
  });

  await ok("a voice note over the limit is refused", async () => {
    const res = await saveBrandKit(sql, userA, { voice: "x".repeat(281) });
    truthy(!res.ok, "281 characters must be refused");
  });

  await ok("a second account reads nothing and cannot overwrite the kit", async () => {
    eq(await getBrandKit(sql, userB), EMPTY_BRAND_KIT, "B sees no kit:");
    eq(await countBrandRows(userB), 0, "B has no brand rows:");
    // B saves its own kit; A's is untouched.
    const bSave = await saveBrandKit(sql, userB, { colors: ["#00ff00"], headingFont: "Arial" });
    truthy(bSave.ok, "B can save its own kit");
    eq((await getBrandKit(sql, userB)).colors, ["#00ff00"]);
    eq((await getBrandKit(sql, userA)).colors, ["#1f6feb", "#e8622c", "#101010"], "A's kit unchanged by B:");
    eq((await getBrandKit(sql, userA)).headingFont, "Georgia");
  });

  await ok("a document without a kit is byte-identical to today's output (timestamps aside)", async () => {
    const plain = await renderDocument(DOC);
    const explicitNone = await renderDocument(DOC, { brand: undefined });
    const emptyKit = await renderDocument(DOC, { brand: brandForRender(EMPTY_BRAND_KIT) });
    truthy(plain.ok && explicitNone.ok && emptyKit.ok, "all three renders succeed");
    const base = await stableParts(plain.bytes!);
    eq(await stableParts(explicitNone.bytes!), base, "explicitly no brand:");
    eq(await stableParts(emptyKit.bytes!), base, "an empty kit:");
    const styles = await partText(plain.bytes!, "word/styles.xml");
    truthy(!/1f6feb|e8622c|Georgia/i.test(styles), "no brand colour or font leaks into an un-branded document");
  });

  await ok("a document with a kit carries its colours and fonts", async () => {
    const brand = brandForRender(savedKit);
    truthy(brand, "a saved kit renders a brand");
    const branded = await renderDocument(DOC, { brand });
    const plain = await renderDocument(DOC);
    truthy(branded.ok, "the branded document renders");
    const styles = await partText(branded.bytes!, "word/styles.xml");
    truthy(/1F6FEB/i.test(styles), "the first colour is in the styles");
    truthy(/E8622C/i.test(styles), "the second colour is in the styles");
    truthy(/Georgia/.test(styles), "the heading font is in the styles");
    truthy(/Inter/.test(styles), "the body font is in the styles");
    // The words are the same document; only the look changed.
    eq(
      await partText(branded.bytes!, "word/document.xml"),
      await partText(plain.bytes!, "word/document.xml"),
      "the body text is unchanged:",
    );
    truthy((await stableParts(branded.bytes!)) !== (await stableParts(plain.bytes!)), "the branded file is a different file");
  });

  await ok("the docx export of a saved version carries the kit (Talk's Download link)", async () => {
    // The exact QA case from room 13696: save #a1b2c3 + #123abc, Merriweather
    // headings and Georgia body, then download a document made after that save.
    // This is the same function the /api/buzzy/documents/:id?format=docx route
    // calls — the route used to re-render with no brand, so the export was
    // byte-identical to an un-branded file while the (approval-gated) job
    // artifact was branded.
    const saved = await saveBrandKit(sql, userA, {
      colors: ["#a1b2c3", "#123abc"],
      headingFont: "Merriweather",
      bodyFont: "Georgia",
    });
    if (!saved.ok) throw new Error(saved.error);
    const brand = brandForRender(await getBrandKit(sql, userA));
    const versionText = "# What we are doing next\n\nA paragraph of body text.\n";
    const exported = await renderVersionDocx("Quarterly plan", versionText, brand);
    truthy(exported.ok, exported.ok ? "" : `the export renders: ${exported.error}`);
    const styles = await partText(exported.bytes!, "word/styles.xml");
    truthy(/a1b2c3/i.test(styles), "the title colour is in the export");
    truthy(/123abc/i.test(styles), "the heading colour is in the export");
    truthy(/Merriweather/.test(styles), "the heading font is in the export");
    truthy(/Georgia/.test(styles), "the body font is in the export");
    // No kit saved: the export is the un-branded file it always was.
    const plain = await renderVersionDocx("Quarterly plan", versionText);
    truthy(plain.ok, "the un-branded export renders");
    truthy(
      !/a1b2c3|123abc|Merriweather/i.test(await partText(plain.bytes!, "word/styles.xml")),
      "no brand leaks into an export on an account with no kit",
    );
    // Put the fuller kit back for the clearing test at the end.
    const back = await saveBrandKit(sql, userA, {
      logoAssetId: logoA,
      colors: ["#1F6FEB", "#E8622C", "#101010"],
      headingFont: "Georgia",
      bodyFont: "Inter",
      voice: "Warm and plain.",
    });
    if (!back.ok) throw new Error(back.error);
    savedKit = back.kit;
  });

  await ok("a font-only kit still styles headings (not thrown away)", async () => {
    const only = await renderDocument(DOC, { brand: brandForRender({ ...EMPTY_BRAND_KIT, headingFont: "Georgia" }) });
    truthy(only.ok, "font-only kit renders");
    truthy(/Georgia/.test(await partText(only.bytes!, "word/styles.xml")), "the font is applied");
  });

  await ok("clearing the kit removes every brand row; documents fall back", async () => {
    const res = await saveBrandKit(sql, userA, { colors: [], logoAssetId: null, voice: "" });
    truthy(res.ok, "clearing is accepted");
    truthy(res.ok && res.removed, "reported as a removal");
    eq(await countBrandRows(userA), 0, "no brand rows remain:");
    eq(await getBrandKit(sql, userA), EMPTY_BRAND_KIT);
    eq(brandForRender(await getBrandKit(sql, userA)), undefined, "the renderer falls back");
    // B's kit is untouched by A clearing.
    eq((await getBrandKit(sql, userB)).colors, ["#00ff00"]);
  });

  console.log(`\nbrand kit ${pass}/${pass + fail} passed\n`);
  if (fail) process.exit(1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

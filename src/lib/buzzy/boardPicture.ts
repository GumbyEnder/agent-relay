import { normalizeImageUrl } from "./art";
import { hostBlocked } from "./website";

/** Board links are untrusted: apply the existing image URL guard on every hop,
 * download without cookies, and cap the streamed body at the vision reader's limit. */
export async function fetchBoardPicture(raw: string, deps: {
  fetchImpl?: typeof fetch;
  checkHost?: typeof hostBlocked;
} = {}): Promise<
  | { ok: true; bytes: Buffer; contentType: string; filename: string }
  | { ok: false; code: string; error: string }
> {
  const fail = (code: string, error: string) => ({ ok: false as const, code, error });
  const max = 8 * 1024 * 1024;
  const signal = AbortSignal.timeout(12_000);
  let url = normalizeImageUrl(raw);
  try {
    for (let hop = 0; hop < 4; hop++) {
      if (!url || await (deps.checkHost ?? hostBlocked)(new URL(url).hostname) !== "ok") {
        return fail("blocked_url", "Only public HTTPS picture links can be imported.");
      }
      const res = await (deps.fetchImpl ?? fetch)(url, { redirect: "manual", signal });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        await res.body?.cancel();
        if (!location) return fail("download_failed", "The picture link redirected nowhere.");
        url = normalizeImageUrl(new URL(location, url).href);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        return fail("download_failed", `The picture website answered ${res.status}.`);
      }
      const declared = (res.headers.get("content-type") || "").split(";")[0]!.trim().toLowerCase();
      // Ordinary webpage links stay links. No page scraping or SVG execution.
      if (declared && !/^(?:image\/(?:png|jpeg|jpg|gif|webp)|application\/octet-stream)$/.test(declared)) {
        await res.body?.cancel();
        return fail("not_a_picture", "That link is not a PNG, JPEG, GIF or WebP picture.");
      }
      if (Number(res.headers.get("content-length")) > max) {
        await res.body?.cancel();
        return fail("too_big", "The picture is over 8 MB.");
      }
      if (!res.body) return fail("not_a_picture", "The picture is empty.");
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
          await reader.cancel();
          return fail("too_big", "The picture is over 8 MB.");
        }
        chunks.push(value);
      }
      const bytes = Buffer.concat(chunks, size);
      const type = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "png"
        : bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpeg"
          : /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii")) ? "gif"
            : bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP" ? "webp" : "";
      if (!type) return fail("not_a_picture", "That link did not return a readable picture.");
      return { ok: true, bytes, contentType: `image/${type}`, filename: `linked-picture.${type === "jpeg" ? "jpg" : type}` };
    }
    return fail("download_failed", "The picture link redirected too many times.");
  } catch {
    return fail("download_failed", "The picture could not be downloaded from that website.");
  }
}

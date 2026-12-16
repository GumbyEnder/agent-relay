/** Keep active or unknown stored files from executing on the BeeZilla origin. */
export function assetResponsePolicy(type: string): { disposition: 'inline' | 'attachment'; sandbox: boolean; nosniff: true } {
  const safe = /^(?:image\/(?:png|jpeg|gif|webp|avif|bmp)|audio\/(?:mpeg|ogg|wav|webm|mp4|aac|flac)|video\/(?:mp4|webm|ogg|quicktime)|application\/pdf|text\/plain|model\/gltf-binary|model\/gltf\+json)$/i.test(type.split(';')[0].trim());
  return { disposition: safe ? 'inline' : 'attachment', sandbox: !safe, nosniff: true };
}

/**
 * One byte range of a stored video or song (RFC 9110 §14), or the whole file. Only a
 * single range is answered; anything else gets the whole file, as before.
 */
export function mediaRange(
  contentType: string | null | undefined,
  header: string | null | undefined,
  total: number,
): { media: boolean; part?: { start: number; end: number }; unsatisfiable?: boolean } {
  const media = /^(?:video|audio)\//i.test(String(contentType || ""));
  const m = media ? /^bytes=(\d*)-(\d*)$/i.exec(String(header || "").trim()) : null;
  if (!m || (!m[1] && !m[2])) return { media };
  let start: number;
  let end: number;
  if (m[1]) {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
  } else {
    const n = Number(m[2]);
    if (!n) return { media, unsatisfiable: true };
    start = Math.max(0, total - n);
    end = total - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= total || start > end) {
    return { media, unsatisfiable: true };
  }
  return { media, part: { start, end } };
}

/** Keep active or unknown stored files from executing on the BeeZilla origin. */
export function assetResponsePolicy(type: string): { disposition: 'inline' | 'attachment'; sandbox: boolean; nosniff: true } {
  const safe = /^(?:image\/(?:png|jpeg|gif|webp|avif|bmp)|audio\/(?:mpeg|ogg|wav|webm|mp4|aac|flac)|video\/(?:mp4|webm|ogg|quicktime)|application\/pdf|text\/plain|model\/gltf-binary|model\/gltf\+json)$/i.test(type.split(';')[0].trim());
  return { disposition: safe ? 'inline' : 'attachment', sandbox: !safe, nosniff: true };
}

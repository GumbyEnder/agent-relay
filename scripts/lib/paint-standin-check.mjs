// A successful repaint response alone does not prove which provider handled it.
export async function checkPaintStandin(origin, cookie, standin, image) {
  const before = standin.images;
  const response = await fetch(`${origin}/api/buzzy/art`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie },
    body: JSON.stringify({ action: "repaint3d", crop: image, mask: image, instruction: "add rust stains" }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json();
  if (!response.ok || body.ok !== true || body.image !== image || standin.images !== before + 1) {
    throw new Error(`Repaint did not reach this probe's stand-in exactly once and return its image (HTTP ${response.status}, ${standin.images - before} image calls). Start BeeZilla with BZ_CHAT_BASE_URL pointing at BZ_PROBE_STANDIN_PORT.`);
  }
}

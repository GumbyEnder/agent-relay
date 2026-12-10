/**
 * Nitro handler for /api/inference-token
 *
 * The only way a desktop install obtains access to OUR inference: the signed-in
 * owner asks for a short-lived, inference-scoped token. No shared provider key is
 * ever sent to, stored in, or shipped with the app.
 *
 *   200 { ok, token, expiresAt, expiresInSeconds, baseUrl, model }
 *   401 not signed in · 405 not a POST · 503 no signing secret (fail closed)
 */
import { defineEventHandler } from "h3";
import { handleCapabilityToken, INFERENCE_TOKEN_SCOPES, inferenceTarget } from "./capability-token.server";

export default defineEventHandler((event) =>
  // One capsule for the desktop: inference (chat, ASR, voice) and music.
  handleCapabilityToken(event.req as Request, INFERENCE_TOKEN_SCOPES, inferenceTarget, "inference"),
);

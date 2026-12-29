import type { Plugin } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";

/**
 * Finish PGLite bootstrap during dev-server setup (before traffic). Vite awaits
 * async `configureServer` hooks. Production: `src/lib/db` kicks `ensureDbReady`
 * on import.
 */
function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "app-builder:pglite-bootstrap",
    apply: "serve",
    async configureServer(server) {
      try {
        const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
          ensureDbReady?: () => Promise<void>;
        };
        if (typeof mod.ensureDbReady === "function") {
          await mod.ensureDbReady();
        }
      } catch (err) {
        console.error("[app-builder] DB bootstrap failed:", err);
        throw err;
      }
    },
  };
}

/**
 * Live-preview OAuth popup — handled HERE so the agent never has to create a
 * `/auth/popup` route (and cannot break it by scaffolding a React page that
 * paints the full app shell in the popup).
 *
 * `signIn` (client.ts) opens `/auth/popup?providerId=…` in a top-level window.
 * This middleware runs before TanStack Start, calls `handleAuthPopupRequest`,
 * and returns the 302 / completion HTML. Deployed apps do not use the popup
 * (full-page OAuth redirect), so `apply: "serve"` is enough.
 */

/**
 * Agent Relay REST API — five verbs for any harness.
 * Mounted in dev before TanStack Start so agents get JSON, not SPA HTML.
 * Production: also served via Nitro route `server/routes/api/agent/[...].ts`.
 */
function agentApiPlugin(): Plugin {
  return {
    name: "agent-relay:api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = req.url ?? "";
          const pathOnly = rawUrl.split("?", 1)[0] ?? "";
          if (pathOnly !== "/api/agent" && !pathOnly.startsWith("/api/agent/")) {
            next();
            return;
          }

          const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8080");
          const proto = String(
            req.headers["x-forwarded-proto"] ??
              ((req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"),
          );

          const chunks: Buffer[] = [];
          if (req.method !== "GET" && req.method !== "HEAD") {
            await new Promise<void>((resolve, reject) => {
              req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
              req.on("end", () => resolve());
              req.on("error", reject);
            });
          }

          const requestHeaders = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const v of value) requestHeaders.append(key, v);
            } else {
              requestHeaders.set(key, value);
            }
          }
          if (!requestHeaders.has("host")) requestHeaders.set("host", host);

          const request = new Request(`${proto}://${host}${rawUrl}`, {
            method: (req.method ?? "GET").toUpperCase(),
            headers: requestHeaders,
            body: chunks.length > 0 ? new Uint8Array(Buffer.concat(chunks)) : undefined,
            // @ts-expect-error undici Request duplex when body present
            duplex: chunks.length > 0 ? "half" : undefined,
          });

          const mod = (await server.ssrLoadModule("/src/lib/agent-api.server.ts")) as {
            handleAgentApiRequest: (req: Request) => Promise<Response>;
          };
          const response = await mod.handleAgentApiRequest(request);

          res.statusCode = response.status;
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === "set-cookie") return;
            res.setHeader(key, value);
          });
          const body = Buffer.from(await response.arrayBuffer());
          res.end(body);
        } catch (err) {
          console.error("[agent-relay] /api/agent handler failed:", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "agent api failed" }));
          }
        }
      });
    },
  };
}

/**
 * Better Auth HTTP surface in dev (`/api/auth/*`) — same as Nitro production handlers.
 * Must forward Set-Cookie (unlike the agent API middleware).
 */
function betterAuthApiPlugin(): Plugin {
  return {
    name: "agent-relay:better-auth-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = req.url ?? "";
          const pathOnly = rawUrl.split("?", 1)[0] ?? "";
          if (pathOnly !== "/api/auth" && !pathOnly.startsWith("/api/auth/")) {
            next();
            return;
          }

          const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8080");
          const proto = String(
            req.headers["x-forwarded-proto"] ??
              ((req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"),
          );

          const chunks: Buffer[] = [];
          if (req.method !== "GET" && req.method !== "HEAD") {
            await new Promise<void>((resolve, reject) => {
              req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
              req.on("end", () => resolve());
              req.on("error", reject);
            });
          }

          const requestHeaders = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const v of value) requestHeaders.append(key, v);
            } else {
              requestHeaders.set(key, value);
            }
          }
          if (!requestHeaders.has("host")) requestHeaders.set("host", host);

          const request = new Request(`${proto}://${host}${rawUrl}`, {
            method: (req.method ?? "GET").toUpperCase(),
            headers: requestHeaders,
            body: chunks.length > 0 ? new Uint8Array(Buffer.concat(chunks)) : undefined,
            // @ts-expect-error undici Request duplex when body present
            duplex: chunks.length > 0 ? "half" : undefined,
          });

          const mod = (await server.ssrLoadModule("/src/lib/auth/server.ts")) as {
            handleAuthRequest: (req: Request) => Promise<Response>;
          };
          const response = await mod.handleAuthRequest(request);

          res.statusCode = response.status;
          const setCookies: string[] = [];
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === "set-cookie") {
              setCookies.push(value);
              return;
            }
            res.setHeader(key, value);
          });
          if (setCookies.length === 1) res.setHeader("set-cookie", setCookies[0]!);
          else if (setCookies.length > 1) res.setHeader("set-cookie", setCookies);
          const body = Buffer.from(await response.arrayBuffer());
          res.end(body);
        } catch (err) {
          console.error("[agent-relay] /api/auth handler failed:", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "auth api failed" }));
          }
        }
      });
    },
  };
}

/**
 * Buzzy chat API in dev (`/api/buzzy/*`) — same route as Nitro production.
 * Delegates to chat.nitro.ts which handles both /chat and /models.
 */
function buzzApiPlugin(): Plugin {
  return {
    name: "app-builder:buzzy-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = req.url ?? "";
          const pathOnly = rawUrl.split("?", 1)[0] ?? "";
          if (pathOnly !== "/api/buzzy/chat" && pathOnly !== "/api/buzzy/models") {
            next();
            return;
          }

          const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8080");
          const proto = String(
            req.headers["x-forwarded-proto"] ??
              ((req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"),
          );

          const chunks: Buffer[] = [];
          if (req.method !== "GET" && req.method !== "HEAD") {
            await new Promise<void>((resolve, reject) => {
              req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
              req.on("end", () => resolve());
              req.on("error", reject);
            });
          }

          const requestHeaders = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const v of value) requestHeaders.append(key, v);
            } else {
              requestHeaders.set(key, value);
            }
          }
          if (!requestHeaders.has("host")) requestHeaders.set("host", host);

          const request = new Request(`${proto}://${host}${rawUrl}`, {
            method: (req.method ?? "GET").toUpperCase(),
            headers: requestHeaders,
            body: chunks.length > 0 ? new Uint8Array(Buffer.concat(chunks)) : undefined,
            // @ts-expect-error undici Request duplex when body present
            duplex: chunks.length > 0 ? "half" : undefined,
          });

          // Import the Nitro handler module and invoke it
          const mod = (await server.ssrLoadModule("/src/lib/buzzy/chat.nitro.ts")) as {
            default: (event: any) => Promise<any>;
          };
          const handler = mod.default;
          if (typeof handler !== "function") {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ ok: false, error: "buzzy handler not found" }));
            return;
          }

          // Build a minimal h3 event-like object from the Node request
          const event = {
            req,
            path: pathOnly,
            method: (req.method ?? "GET").toUpperCase(),
            headers: requestHeaders,
            context: {},
          };

          const response = await handler(event);

          res.statusCode = response.ok !== false ? 200 : 400;
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify(response));
        } catch (err) {
          console.error("[app-builder] /api/buzzy handler failed:", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "application/json; charset=utf-8");
            res.end(JSON.stringify({ ok: false, error: "buzzy api failed" }));
          }
        }
      });
    },
  };
}

function authPopupPlugin(): Plugin {
  return {
    name: "app-builder:auth-popup",
    apply: "serve",
    configureServer(server) {
      // Register immediately (not in a returned post-hook) so we run BEFORE
      // TanStack Start / the SPA HTML fallback. A model-authored
      // `src/routes/auth/popup.tsx` React page must never win this path.
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = req.url ?? "";
          const pathOnly = rawUrl.split("?", 1)[0] ?? "";
          if (pathOnly !== "/auth/popup") {
            next();
            return;
          }
          if ((req.method ?? "GET").toUpperCase() !== "GET") {
            res.statusCode = 405;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("Method Not Allowed");
            return;
          }

          const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8080");
          const proto = String(
            req.headers["x-forwarded-proto"] ??
              ((req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"),
          );
          const requestHeaders = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const v of value) requestHeaders.append(key, v);
            } else {
              requestHeaders.set(key, value);
            }
          }
          // Ensure Host is the public preview host so Better Auth's dynamic
          // baseURL / redirect_uri match the popup origin.
          if (!requestHeaders.has("host")) requestHeaders.set("host", host);

          const request = new Request(`${proto}://${host}${rawUrl}`, {
            method: "GET",
            headers: requestHeaders,
          });

          const mod = (await server.ssrLoadModule("/src/lib/auth/popup.server.ts")) as {
            handleAuthPopupRequest: (req: Request) => Promise<Response>;
          };
          const response = await mod.handleAuthPopupRequest(request);

          res.statusCode = response.status;
          // Preserve multiple Set-Cookie headers (OAuth state + session).
          const setCookies =
            typeof response.headers.getSetCookie === "function"
              ? response.headers.getSetCookie()
              : [];
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === "set-cookie") return;
            res.setHeader(key, value);
          });
          for (const cookie of setCookies) {
            res.appendHeader("set-cookie", cookie);
          }
          const body = Buffer.from(await response.arrayBuffer());
          res.end(body);
        } catch (err) {
          console.error("[app-builder] /auth/popup handler failed:", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("auth popup failed");
          }
        }
      });
    },
  };
}

// `0.0.0.0:8080` is the live-preview contract — don't change host/port.
// Keep `nitro` gated to `build` (the Vercel deploy target): enabled in dev it
// opens a second dev-server port, which breaks the single-port preview.
// The dev server starts once `src/router.tsx` and `src/routes/` exist — see
// AGENTS.md § "First scaffold".
export default defineConfig(({ command }) => ({
  server: {
    host: "0.0.0.0",
    port: 8080,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  define: {
    "import.meta.env.VITE_BZ_BRAND": JSON.stringify(process.env.BZ_BRAND ?? ""),
  },
  build: {
    // unzipper 0.12.5 (pinned by the override for the Zip Slip alert #206)
    // lazily requires @aws-sdk/client-s3 in its S3 source branch
    // (node_modules/unzipper/lib/Open/index.js). exceljs — the only consumer
    // here — parses in memory (workbook.xlsx.load(buffer), tableRead.ts), so
    // the branch never runs; but rolldown resolves the require at build time
    // and fails the whole build when the module is absent (it is a devDep of
    // unzipper, not of this app). External, like the DB drivers: left as a
    // runtime require that is never called, never bundled.
    rolldownOptions: {
      external: ["@aws-sdk/client-s3"],
    },
  },
  plugins: [
    pgliteBootstrapPlugin(),
    // Before tanstackStart so /auth and /api/* never fall through to the SPA.
    authPopupPlugin(),
    betterAuthApiPlugin(),
    agentApiPlugin(),
    tailwindcss(),
    tanstackStart(),
    ...(command === "build"
      ? [
          nitro({
            preset: "node-server",
            // Keep native/wasm DB drivers out of the bundle
            noExternals: false,
            externals: {
              external: [
                "pg",
                "pg-native",
                "@electric-sql/pglite",
                "@electric-sql/pglite/*",
              ],
            },
            // BeeZilla working for people by itself (advocateWorker.ts): starts with the server.
            plugins: ["./src/lib/logPipe.plugin.ts", "./src/lib/buzzy/advocate.plugin.ts"],
            // Agent REST + Better Auth on the production Node server
            handlers: [
              {
                // Host split first: beezilla.net is the consumer product,
                // app.devboards.ai is the console. Everything below assumes the
                // request has already been classified.
                route: "/**",
                middleware: true,
                handler: "./src/lib/host-router.nitro.ts",
              },
              {
                route: "/api/agent",
                handler: "./src/lib/agent-api.nitro.ts",
              },
              {
                route: "/api/agent/**",
                handler: "./src/lib/agent-api.nitro.ts",
              },
              {
                route: "/api/auth",
                handler: "./src/lib/auth-api.nitro.ts",
              },
              {
                route: "/api/auth/**",
                handler: "./src/lib/auth-api.nitro.ts",
              },
              {
                // Code Monkey's workshop: coding projects, their slices and proof
                // (src/lib/buzzy/codeMonkey.server.ts).
                route: "/api/buzzy/code",
                handler: "./src/lib/buzzy/codeMonkey.nitro.ts",
              },
              {
                route: "/api/buzzy/code/**",
                handler: "./src/lib/buzzy/codeMonkey.nitro.ts",
              },
              {
                // What this deployment can actually do, answered from the same
                // registry the chat loop uses.
                route: "/api/buzzy/capabilities",
                handler: "./src/lib/buzzy/capabilities.nitro.ts",
              },
              {
                // Our inference: the signed-in owner mints a short-lived token
                // (no shared provider key ever reaches the desktop app).
                route: "/api/inference-token",
                handler: "./src/lib/inference-token.nitro.ts",
              },
              {
                route: "/api/device/**",
                handler: "./src/lib/device-grants.nitro.ts",
              },
              {
                route: "/api/music-token",
                handler: "./src/lib/music-token.nitro.ts",
              },
              {
                // The inference gateway itself: holds the provider key and spends it
                // on a token's behalf. Minting without a place to spend the token is
                // how a desktop "connected" and then 401'd on its first message.
                route: "/api/inference",
                handler: "./src/lib/inference-gateway.nitro.ts",
              },
              {
                // OpenAI-shaped clients ALWAYS append `/chat/completions` to the base
                // URL the mint hands them (buzzy/llm.ts, voice.ts, asr.ts all do
                // `BASE_URL + "/chat/completions"`). With only the exact route above,
                // the minted baseUrl produced a 404 on the first message — connect
                // succeeded, chat died. Same handler, both shapes.
                route: "/api/inference/**",
                handler: "./src/lib/inference-gateway.nitro.ts",
              },
              {
                // Our music quota, without our key: a music-scoped token is spent
                // here so a client never holds BZ_ELEVEN_KEY.
                route: "/api/inference/music",
                handler: "./src/lib/music-gateway.nitro.ts",
              },
              {
                // Our search quota: a short-lived, search-scoped token pointed at our
                // gateway, so the Brave key never reaches a client.
                route: "/api/search-token",
                handler: "./src/lib/search-token.nitro.ts",
              },
              {
                // The gateway itself: holds the Brave key, spends our quota on a
                // token's behalf, passes the provider payload through unchanged.
                route: "/api/search",
                handler: "./src/lib/search-gateway.nitro.ts",
              },
              {
                route: "/api/recipes",
                handler: "./src/lib/private/recipes.nitro.ts",
              },
              {
                route: "/api/recipes/**",
                handler: "./src/lib/private/recipes.nitro.ts",
              },
              {
                route: "/api/wallet",
                handler: "./src/lib/wallet/wallet.nitro.ts",
              },
              {
                route: "/api/wallet/**",
                handler: "./src/lib/wallet/wallet.nitro.ts",
              },
              {
                route: "/api/buzzy/chat",
                handler: "./src/lib/buzzy/chat.nitro.ts",
              },
              {
                route: "/api/buzzy/models",
                handler: "./src/lib/buzzy/chat.nitro.ts",
              },
              {
                // The music studio: plan, renders and the edit log.
                route: "/api/buzzy/studio",
                handler: "./src/lib/buzzy/studio.nitro.ts",
              },
              {
                // Explicit, not only regex-matched inside chat.nitro: the parity
                // gate reads this table, and a route it cannot see reads as missing.
                route: "/api/buzzy/projects",
                handler: "./src/lib/buzzy/chat.nitro.ts",
              },
              {
                // The Idea Board's "More" nodes: trying an API, and the server browser a
                // person records a job in. Streams, so it has its own handler.
                route: "/api/buzzy/nodes",
                handler: "./src/lib/buzzy/boardNodes.nitro.ts",
              },
              {
                route: "/api/buzzy/nodes/**",
                handler: "./src/lib/buzzy/boardNodes.nitro.ts",
              },
              {
                // The BeeZilla folder on this computer and Show in folder (localFolder.ts, owner
                // 2026-12-08). Only the app on a computer has one. Before the wildcard.
                route: "/api/buzzy/folder",
                handler: "./src/lib/buzzy/localFolder.nitro.ts",
              },
              {
                // Before the wildcard: the canvas needs its own handler.
                route: "/api/buzzy/art",
                handler: "./src/lib/buzzy/art.nitro.ts",
              },
              {
                // The Orchestration Store's listing side (#604 / CR-50): open-source
                // orchestration listings, signed in only, no public door. Before the
                // wildcards below, like page shares.
                route: "/api/buzzy/store-listings",
                handler: "./src/lib/buzzy/storeListings.nitro.ts",
              },
              {
                route: "/api/buzzy/store-listings/**",
                handler: "./src/lib/buzzy/storeListings.nitro.ts",
              },
              {
                // Sharing a page, only after the person says yes: their own side (preview,
                // share, turn off) and the one public address, /buzzy/p/<token>. Before
                // the wildcards below, so the page handler never serves it.
                route: "/api/buzzy/page-shares",
                handler: "./src/lib/buzzy/pageShare.nitro.ts",
              },
              {
                route: "/api/buzzy/page-shares/**",
                handler: "./src/lib/buzzy/pageShare.nitro.ts",
              },
              {
                route: "/buzzy/p/**",
                handler: "./src/lib/buzzy/pageShare.nitro.ts",
              },
              {
                // Open shares boards with everyone signed in; Advocate looks through them
                // for the person (openBoards.ts, owner 2026-11-28). Before the wildcard.
                route: "/api/buzzy/open-boards",
                handler: "./src/lib/buzzy/openBoards.nitro.ts",
              },
              {
                route: "/api/buzzy/open-boards/**",
                handler: "./src/lib/buzzy/openBoards.nitro.ts",
              },
              {
                // The cloud comes down to a linked computer by itself; what is made on the
                // computer goes up only when the person pushes it (cloudSync.ts, owner
                // 2026-11-30). Before the wildcard.
                route: "/api/buzzy/sync",
                handler: "./src/lib/buzzy/cloudSync.nitro.ts",
              },
              {
                route: "/api/buzzy/sync/**",
                handler: "./src/lib/buzzy/cloudSync.nitro.ts",
              },
              {
                // Deleting one conversation, only after the person says yes in History
                // (deleteConversation.ts). Before the wildcard.
                route: "/api/buzzy/conversations/**",
                handler: "./src/lib/buzzy/conversations.nitro.ts",
              },
              {
                // CR-67 (#745): the person's own usage history and its CSV export. Before
                // the /api/buzzy/** wildcard, so chat.nitro never sees it.
                route: "/api/buzzy/usage",
                handler: "./src/lib/buzzy/usage.nitro.ts",
              },
              {
                route: "/api/buzzy/usage/**",
                handler: "./src/lib/buzzy/usage.nitro.ts",
              },
              {
                // Video books (videoBookJob.ts): status the board polls, the timeline the player
                // plays, captions, stop / keep going / add to the budget. Before the wildcard.
                route: "/api/buzzy/video-books",
                handler: "./src/lib/buzzy/videoBook.nitro.ts",
              },
              {
                route: "/api/buzzy/video-books/**",
                handler: "./src/lib/buzzy/videoBook.nitro.ts",
              },
              {
                // The Hive (src/lib/hive, issue #874): where one person's BeeZilla meets another's.
                // It reads no cookie and knows no account, so it is not under /api/buzzy.
                route: "/api/hive/v1",
                handler: "./src/lib/hive/hive.nitro.ts",
              },
              {
                route: "/api/hive/v1/**",
                handler: "./src/lib/hive/hive.nitro.ts",
              },
              {
                // What BeeZilla asked and the standing answers (approvals.ts). Issue #874. Before the wildcard.
                route: "/api/buzzy/approvals",
                handler: "./src/lib/buzzy/approvals.nitro.ts",
              },
              {
                route: "/api/buzzy/approvals/**",
                handler: "./src/lib/buzzy/approvals.nitro.ts",
              },
              {
                // The share of AI use BeeZilla may spend on its own (advocateShare.ts). Issue #874. Before the wildcard.
                route: "/api/buzzy/advocate",
                handler: "./src/lib/buzzy/advocate.nitro.ts",
              },
              {
                route: "/api/buzzy/advocate/**",
                handler: "./src/lib/buzzy/advocate.nitro.ts",
              },
              {
                // The person's skills, theirs and from the Hive (skills.ts). Issue #874. Before the wildcard.
                route: "/api/buzzy/skills",
                handler: "./src/lib/buzzy/skills.nitro.ts",
              },
              {
                route: "/api/buzzy/skills/**",
                handler: "./src/lib/buzzy/skills.nitro.ts",
              },
              {
                // Getting started (gettingStarted.ts). Issue #874. Before the wildcard.
                route: "/api/buzzy/getting-started",
                handler: "./src/lib/buzzy/gettingStarted.nitro.ts",
              },
              {
                route: "/api/buzzy/getting-started/**",
                handler: "./src/lib/buzzy/gettingStarted.nitro.ts",
              },
              {
                // Sharing one board (boardSharing.ts). Issue #874. Before the wildcard.
                route: "/api/buzzy/board-sharing",
                handler: "./src/lib/buzzy/boardSharing.nitro.ts",
              },
              {
                route: "/api/buzzy/board-sharing/**",
                handler: "./src/lib/buzzy/boardSharing.nitro.ts",
              },
              {
                // Who is in a company, and joining or leaving one (companyPeople.ts). Before the wildcard.
                route: "/api/buzzy/company-people",
                handler: "./src/lib/buzzy/companyPeople.nitro.ts",
              },
              {
                route: "/api/buzzy/company-people/**",
                handler: "./src/lib/buzzy/companyPeople.nitro.ts",
              },
              {
                // Privacy notes on the board (privacyNotes.ts). Issue #874. Before the wildcard.
                route: "/api/buzzy/privacy-notes",
                handler: "./src/lib/buzzy/privacyNotes.nitro.ts",
              },
              {
                route: "/api/buzzy/privacy-notes/**",
                handler: "./src/lib/buzzy/privacyNotes.nitro.ts",
              },
              {
                // The Hive's counter (hiveCounter.ts): passes and Honey Drops, for the person, for a computer
                // they linked and for another agent of theirs with a Hive key. Issue #874. Before
                // "/api/buzzy/hive", which only lets in someone signed in.
                route: "/api/buzzy/hive/counter/**",
                handler: "./src/lib/buzzy/hiveCounter.nitro.ts",
              },
              {
                // The person's own view of the Hive (hivePerson.ts). Not the Hive itself: that is /api/hive/v1. Issue #874. Before the wildcard.
                route: "/api/buzzy/hive",
                handler: "./src/lib/buzzy/hivePerson.nitro.ts",
              },
              {
                route: "/api/buzzy/hive/**",
                handler: "./src/lib/buzzy/hivePerson.nitro.ts",
              },
              {
                route: "/api/buzzy/**",
                handler: "./src/lib/buzzy/chat.nitro.ts",
              },
              {
                route: "/buzzy",
                handler: "./src/lib/buzzy/pages.nitro.ts",
              },
              {
                route: "/buzzy/**",
                handler: "./src/lib/buzzy/pages.nitro.ts",
              },
            ],
          }),
        ]
      : []),
    viteReact(),
  ],
}));

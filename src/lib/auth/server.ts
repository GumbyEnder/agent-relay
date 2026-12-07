/**
 * Self-hosted Better Auth for THIS app (server-only).
 *
 * Pre-wired for live preview + deploy — do not rewrite this file. To enable
 * local email/password, flip the flag in `./email-password` only (see auth skill).
 *
 * The app runs its own Better Auth at `/api/auth/*`, so the session cookie stays
 * on this app's own origin. Sign-in federates to the shared **Grok auth broker**
 * (`GROK_AUTH_ISSUER`) via the `genericOAuth` plugin — the broker brokers the
 * upstream sign-in methods (Google, X, …) and holds their shared secrets; this
 * app only holds its own client id/secret and names the upstream it wants via
 * each provider's `idp` hint.
 *
 * Tri-mode:
 *   - Deployed: the deployer injects a per-app `GROK_AUTH_*` + `BETTER_AUTH_URL`
 *     + `DATABASE_URL`, so real federated auth is persisted in Postgres.
 *   - Sandbox live preview: no injection -> falls back to the shared **preview
 *     client** (`./preview`) and derives the preview's `https://*.grok-sandbox.com`
 *     origin from the request, so real sign-in works (no demo users). Sessions
 *     and identities persist in the embedded PGLite DB (same DB as app data);
 *     the process restart wipes both. Live-preview iframe clients use a bearer
 *     token (partitioned cookies) — see `client.ts`.
 *   - Explicitly off (`VITE_AUTH_ENABLED=false`): no providers; per-user server
 *     functions fall back to a dev user (see `verify.server.ts`).
 *
 * NEVER import this from client code — it pulls in `pg` + the preview secret +
 * server-only Better Auth internals. The client uses `@/lib/auth/client`;
 * components read the user via `@/lib/auth/use-current-user`; server functions get
 * a verified id via `@/lib/auth/middleware`.
 */
import { betterAuth } from "better-auth";
import { bearer, genericOAuth, magicLink } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { getCookie } from "@tanstack/react-start/server";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { ensureDbReady, getPglite } from "../db";
import { emailAndPasswordEnabled } from "./email-password";
import { GROK_PROVIDERS } from "./providers";
import { pgliteDialect } from "./pglite-dialect";
import { isConsumerHost } from "../product-hosts";
import { sendVerificationMail, sendMagicLinkMail, sendPasswordChangedMail } from "../mailer";
import { emailFirst } from "./email-first";
import {
  GROK_ISSUER_DEFAULT,
  PREVIEW_ALLOWED_HOSTS,
  PREVIEW_CLIENT_ID,
  PREVIEW_CLIENT_SECRET,
} from "./preview";

// Kick (and share) PGLite bootstrap as soon as the auth server module loads.
void ensureDbReady();

/**
 * Preview secret must outlive module reloads: PGLite (and its session rows) is
 * stored on `globalThis`, so an HMR re-eval of this file must NOT mint a new
 * signing secret or every existing session becomes invalid mid-dev. Process
 * restart clears both the secret and PGLite together.
 */
const globalAuthRef = globalThis as typeof globalThis & {
  __grokAuthPreviewSecret__?: string;
};
function previewAuthSecret(): string {
  globalAuthRef.__grokAuthPreviewSecret__ ??= randomBytes(32).toString("hex");
  return globalAuthRef.__grokAuthPreviewSecret__;
}

/** Read an env var, treating empty/whitespace as unset. */
const env = (key: string): string | undefined => {
  const value = process.env[key]?.trim();
  return value ? value : undefined;
};

// Explicit off-switch. The deployer sets `VITE_AUTH_ENABLED=true` when it
// provisions auth; set it to "false" to force auth off everywhere (dev user).
const authDisabled = env("VITE_AUTH_ENABLED") === "false";

// Broker federation creds: the deployer injects a per-app client when deployed;
// otherwise fall back to the shared live-preview client, which the broker accepts
// for any `*.grok-sandbox.com` callback (see `./preview`).
const grokIssuer = env("GROK_AUTH_ISSUER") ?? GROK_ISSUER_DEFAULT;
const grokClientId = env("GROK_AUTH_CLIENT_ID") ?? PREVIEW_CLIENT_ID;
const grokClientSecret = env("GROK_AUTH_CLIENT_SECRET") ?? PREVIEW_CLIENT_SECRET;

/** True when federated sign-in is active (real auth is enforced). */
export const authConfigured = !authDisabled && Boolean(grokClientId && grokClientSecret);

// This app's own Better Auth origin. When deployed the deployer injects the
// public URL. In the sandbox live preview there's no fixed URL (each preview gets
// a dynamic `*.grok-sandbox.com` host), so we hand Better Auth a dynamic baseURL:
// it derives the origin per-request from the (proxied) host, validated against the
// preview allowlist, which makes the OAuth `redirect_uri` the concrete preview URL
// the broker's preview client accepts.
// Hosts allowed to act as the auth origin (dynamic baseURL mode).
// A single fixed BETTER_AUTH_URL cannot serve two product domains: the OAuth
// `redirect_uri` and every magic link would point at that one host, so a
// sign-in started on the other domain returns the browser to the wrong site
// and its session cookie never lands where the user is. Setting
// `BETTER_AUTH_ALLOWED_HOSTS=beezilla.net,www.beezilla.net,app.devboards.ai`
// switches Better Auth to its dynamic baseURL mode — the origin is derived per
// request from the (proxied) Host header and validated against this list.
const allowedHostsEnv = (env("BETTER_AUTH_ALLOWED_HOSTS") ?? "")
  .split(",")
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);
const explicitBaseURL = allowedHostsEnv.length ? undefined : env("BETTER_AUTH_URL");
// Explicit `string[]` (not a readonly tuple) — Better Auth's DynamicBaseURLConfig
// requires a mutable `allowedHosts: string[]`.
const previewAllowedHosts: string[] = [...PREVIEW_ALLOWED_HOSTS];
// Local `npm run dev` (port 8080 contract). Browsers may send Origin as any of
// these for the same server — trusting only `localhost` rejects `127.0.0.1` and
// breaks email/password with "Invalid origin".
const LOCAL_DEV_ORIGINS: string[] = [
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://[::1]:8080",
  "http://localhost:8090",
  "http://127.0.0.1:8090",
  "http://[::1]:8090",
];
const baseURL = explicitBaseURL ?? {
  // Include loopback hosts so dynamic baseURL resolves for local email/password
  // (not only the preview wildcard), plus every configured product domain.
  allowedHosts: [...allowedHostsEnv, ...previewAllowedHosts, "localhost", "127.0.0.1", "[::1]"],
  // `auto` → trust both http:// and https:// expansions of allowedHosts
  // (preview is https; local dev is http).
  // With an explicit product-host list we force https: the request reaches the
  // container over plain HTTP behind Railway's proxy, and `auto` derives
  // `http://` from that — which produced `http://app.devboards.ai/...` as the
  // OAuth redirect_uri and broke sign-in. Local dev never sets the list.
  protocol: (allowedHostsEnv.length ? "https" : "auto") as "https" | "auto",
  fallback: "http://localhost:8090",
};

// Origins Better Auth accepts on credentialed POSTs (sign-up/sign-in, etc.).
// Missing entries here surface as FORBIDDEN "Invalid origin".
// Always allow Railway public host + optional extra origins so login works on
// both the *.up.railway.app hostname and the custom domain during DNS cutover.
const railwayPublicHost =
  env("RAILWAY_PUBLIC_DOMAIN") ||
  env("RAILWAY_STATIC_URL") ||
  env("RAILWAY_SERVICE_AGENT_RELAY_URL");
const railwayOrigins = railwayPublicHost
  ? [
      `https://${railwayPublicHost.replace(/^https?:\/\//, "")}`,
      `http://${railwayPublicHost.replace(/^https?:\/\//, "")}`,
    ]
  : [];
const extraTrusted = (env("BETTER_AUTH_TRUSTED_ORIGINS") ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const trustedOrigins: string[] = [
  ...(explicitBaseURL ? [explicitBaseURL] : []),
  // Every configured product domain is a first-class origin, so a credentialed
  // POST from beezilla.net is not rejected as "Invalid origin".
  ...allowedHostsEnv.flatMap((host) => [`https://${host}`, `http://${host}`]),
  ...railwayOrigins,
  ...extraTrusted,
  ...LOCAL_DEV_ORIGINS,
  ...(explicitBaseURL
    ? []
    : [
        ...previewAllowedHosts,
        ...previewAllowedHosts.flatMap((host) => [`https://${host}`, `http://${host}`]),
      ]),
];
const databaseUrl = env("DATABASE_URL");

// Static broker OAuth endpoints (skip OIDC discovery on every sign-in / callback).
// Discovery would cost an extra network hop to the broker before the popup can
// even redirect to Google/X — the live-preview popup felt stuck on the app for
// that whole round-trip. These paths match the broker's discovery document.
const issuerBase = grokIssuer.replace(/\/+$/, "");
const grokAuthorizationUrl = `${issuerBase}/api/auth/oauth2/authorize`;
const grokTokenUrl = `${issuerBase}/api/auth/oauth2/token`;
const grokUserInfoUrl = `${issuerBase}/api/auth/oauth2/userinfo`;

// Real Postgres when `DATABASE_URL` is set (deployed apps), else the app's
// embedded PGLite (preview) via a Kysely dialect — so Better Auth persists to the
// SAME DB as app data, including email/password users. Both use the Better Auth
// schema from `migrations/0001_auth.sql`.
const database = databaseUrl
  ? new Pool({ connectionString: databaseUrl })
  : { dialect: pgliteDialect(() => getPglite()), type: "postgres" as const };

/** Session token cookie name — also read by the live-preview popup completion page. */
export const SESSION_TOKEN_COOKIE = "agent-relay.session_token";

// Built separately so the `betterAuth({...})` call stays easy to edit without
// breaking brackets (models often trip on the conditional plugin spread).
const grokOAuthPlugin = authConfigured
  ? genericOAuth({
      config: GROK_PROVIDERS.map(({ providerId, idp }) => ({
        providerId,
        clientId: grokClientId as string,
        clientSecret: grokClientSecret as string,
        // Prefer static endpoints over `discoveryUrl` so initiating (and
        // completing) OAuth does not wait on a broker discovery fetch.
        authorizationUrl: grokAuthorizationUrl,
        tokenUrl: grokTokenUrl,
        userInfoUrl: grokUserInfoUrl,
        scopes: ["openid", "profile", "email"],
        // `prompt: "login"` forces the broker to re-authenticate against the
        // upstream on every sign-in instead of silently reusing an existing
        // broker session. Combined with the broker sending Google
        // `prompt=select_account`, the user always gets the account chooser
        // and can pick (or switch) which account to sign in with.
        authorizationUrlParams: { idp, prompt: "login" },
      })),
    })
  : null;

/** Native Better Auth social (no Grok broker) when Shane sets app OAuth apps. */
const githubId = env("GITHUB_CLIENT_ID") ?? env("GITHUB_OAUTH_CLIENT_ID");
const githubSecret = env("GITHUB_CLIENT_SECRET") ?? env("GITHUB_OAUTH_CLIENT_SECRET");
const googleId = env("GOOGLE_CLIENT_ID") ?? env("GOOGLE_OAUTH_CLIENT_ID");
const googleSecret = env("GOOGLE_CLIENT_SECRET") ?? env("GOOGLE_OAUTH_CLIENT_SECRET");
const nativeSocialProviders: Record<string, { clientId: string; clientSecret: string }> = {};
if (githubId && githubSecret) {
  nativeSocialProviders.github = { clientId: githubId, clientSecret: githubSecret };
}
if (googleId && googleSecret) {
  nativeSocialProviders.google = { clientId: googleId, clientSecret: googleSecret };
}
export const nativeSocialEnabled = Object.keys(nativeSocialProviders);

export const auth = betterAuth({
  baseURL,
  // Deployed apps inject BETTER_AUTH_SECRET. Preview: process-stable secret on
  // globalThis so HMR doesn't invalidate PGLite-backed sessions (see above).
  secret: env("BETTER_AUTH_SECRET") ?? previewAuthSecret(),
  database,

  // CSRF / origin check for credentialed auth POSTs (email sign-up/sign-in, …).
  // See `trustedOrigins` construction above — must cover live preview hosts AND
  // local loopback variants, or clients get "Invalid origin".
  trustedOrigins,

  // Direct GitHub / Google OIDC when env credentials are set (alongside email/password).
  ...(Object.keys(nativeSocialProviders).length ? { socialProviders: nativeSocialProviders } : {}),

  // Encrypt broker-issued OAuth tokens at rest, and treat the broker's upstreams
  // as trusted first-party identities. The broker owns identity and X emails are
  // synthetic/unverified, so WITHOUT this a login can fail with
  // `account_not_linked` (Better Auth refuses to attach an untrusted, unverified
  // identity to an existing user). Google and X carry DISTINCT emails, so this
  // never merges them into one user — they stay separate identities.
  account: {
    encryptOAuthTokens: true,
    accountLinking: {
      enabled: true,
      trustedProviders: [
        ...GROK_PROVIDERS.map((p) => p.providerId),
        ...Object.keys(nativeSocialProviders),
      ],
      // X's synthetic email is never "verified", so don't gate linking on the
      // local user's email-verified state.
      requireLocalEmailVerified: false,
    },
  },

  // Cache the session in the short-lived signed `session_data` cookie so reads
  // (incl. the client's `/get-session`) skip the DB — this shrinks the "loading"
  // window and reduces auth flicker. See the `auth` skill for the full
  // flicker-prevention guidance (gate on `isPending`; SSR the session).
  //
  // Stay signed in for good: every visit (at most once a day) pushes the
  // session and its cookie another 400 days out — the longest a browser keeps
  // a cookie. Only signing out, or a password reset on another device, ends it.
  // Shared engine: this applies to Dev Boards sign-ins too.
  session: {
    expiresIn: 60 * 60 * 24 * 400,
    updateAge: 60 * 60 * 24,
    cookieCache: { enabled: true, maxAge: 300 },
  },

  // Traditional human auth: register → verify email → sign in.
  ...(emailAndPasswordEnabled
    ? {
        emailAndPassword: {
          enabled: true,
          requireEmailVerification: true,
          minPasswordLength: 8,
        },
        emailVerification: {
          sendOnSignUp: true,
          sendOnSignIn: true,
          // Traditional: verify first, then explicit sign-in on /login.
          autoSignInAfterVerification: false,
          expiresIn: 60 * 60,
          sendVerificationEmail: async ({ user, url }, request) => {
            // Never land on raw JSON from /api/auth/verify-email. The landing
            // page follows the host: beezilla.net is the BeeZilla product and
            // has its own sign-in page, everything else is the Dev Boards app.
            let finalUrl = url;
            let mailHost = "";
            try {
              const u = new URL(url);
              // Prefer the proxy's own host header: `new URL(request.url)` behind
              // Railway carries the internal host, and the brand of the email is
              // decided by the host the browser actually used.
              mailHost =
                requestedHost(request ? request.headers : null) ||
                new URL(request?.url ?? url).hostname;
              u.searchParams.set(
                "callbackURL",
                isConsumerHost(mailHost) ? "/buzzy/login?verified=1" : "/login?verified=1",
              );
              finalUrl = u.toString();
            } catch {
              /* keep original url */
            }
            // The account exists before this mail is attempted. A mail provider
            // that is slow or down must not turn a successful sign-up into a
            // hung request (the UI's "Creating…" for a minute) — and it must not
            // fail the sign-up either, because the user would then retry and be
            // told the address is taken. Log and continue; the resend route and
            // the sign-in page can recover.
            try {
              await sendVerificationMail({
                to: user.email,
                name: user.name,
                url: finalUrl,
                host: mailHost,
              });
            } catch (err) {
              console.error(
                `[auth] verification mail failed for ${user.email}: ${(err as Error)?.message ?? err}`,
              );
            }
          },
        },
      }
    : {}),

  // Session cookies. Prefer plain names (not `__Host-`) so local HTTP on
  // 127.0.0.1:8090 works; production HTTPS still sets Secure via attributes.
  // Railway / public deploy should use HTTPS so Secure cookies stick.
  advanced: {
    useSecureCookies: false,
    defaultCookieAttributes: {
      secure: Boolean(explicitBaseURL?.startsWith("https://")),
      sameSite: "lax" as const,
      path: "/",
    },
    cookies: {
      session_token: { name: "agent-relay.session_token" },
      session_data: { name: "agent-relay.session_data" },
      account_data: { name: "agent-relay.account_data" },
      dont_remember: { name: "agent-relay.dont_remember" },
    },
  },

  plugins: [
    // Magic-link sign-in: emails a one-time URL (Resend via `../mailer`) that
    // both registers and signs the visitor in — works with or without
    // email/password enabled. 15-minute single-use tokens.
    magicLink({
      expiresIn: 60 * 15,
      // Brand the link by the host the browser used (BeeZilla vs Dev Boards):
      // on the email-first page this mail is also the sign-up email.
      sendMagicLink: async ({ email, url }, ctx) => {
        await sendMagicLinkMail({
          to: email,
          url,
          host: requestedHost(ctx?.request?.headers ?? ctx?.headers ?? null),
        });
      },
    }),

    // Email-first "Sign in / Register" page: email lookup, set a password after
    // a link sign-in, and forgot-password (link → new password). See ./email-first.
    emailFirst({
      onPasswordReplaced: (user, headers) =>
        sendPasswordChangedMail({ to: user.email, name: user.name, host: requestedHost(headers) }),
    }),

    // One genericOAuth provider per upstream (when auth is on), all federating
    // to the broker with the SAME client and differing only by the `idp` hint.
    ...(grokOAuthPlugin ? [grokOAuthPlugin] : []),

    // Accept `Authorization: Bearer <session-token>` as an alternative to the
    // cookie. Needed for the LIVE PREVIEW: the app runs in an embedded iframe
    // where cookies are partitioned, so after popup sign-in it authenticates with
    // a bearer token instead (see `client.ts` / the `auth` skill). The hook only
    // fires when an Authorization header is present, so the cookie path
    // (deployed apps) is unaffected.
    bearer(),

    // Bridges Better Auth's Set-Cookie into TanStack Start responses. MUST be
    // last so it runs after every other plugin's hooks.
    tanstackStartCookies(),
  ],
});

export function readSessionToken(): string | null {
  return getCookie(SESSION_TOKEN_COOKIE) ?? null;
}

const VERIFY_EMAIL_OK = "/login?verified=1";
const VERIFY_EMAIL_FAIL = "/login?verified=0";
const VERIFY_EMAIL_OK_BZ = "/buzzy/login?verified=1";
const VERIFY_EMAIL_FAIL_BZ = "/buzzy/login?verified=0";

/** Host the browser used, honouring Railway's proxy headers. */
function requestedHost(headers: Headers | null | undefined): string {
  if (!headers) return "";
  const raw = headers.get("x-forwarded-host") ?? headers.get("host") ?? "";
  return String(raw).split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
}

/**
 * Public origin for a redirect. `new URL(req.url).origin` behind Railway is
 * `http://…` because TLS terminates at the proxy, so every redirect used to be
 * an http URL that cost a browser an extra upgrade round-trip (measured: the
 * verify link took >20s to land on a phone). Build it from the forwarded
 * protocol + host instead.
 */
function requestOrigin(req: Request): string {
  const headers = req.headers;
  const proto =
    (headers.get("x-forwarded-proto") ?? "").split(",")[0].trim() ||
    new URL(req.url).protocol.replace(":", "") ||
    "https";
  const host = requestedHost(headers);
  if (host) return `${proto}://${host}`;
  return new URL(req.url).origin;
}

/** A callbackURL we are willing to follow: same-origin, absolute path only. */
function safeCallback(raw: string | null): string | null {
  if (!raw) return null;
  if (raw.charAt(0) !== "/" || raw.charAt(1) === "/") return null;
  return raw;
}

function isVerifyEmailRequest(req: Request): boolean {
  try {
    const path = new URL(req.url).pathname.replace(/\/+$/, "") || "/";
    return path === "/api/auth/verify-email" || path.endsWith("/verify-email");
  } catch {
    return false;
  }
}

/**
 * Better Auth handler with browser-safe verify-email redirects.
 * Missing callbackURL is filled in; JSON/error responses never reach the browser.
 */
export async function handleAuthRequest(req: Request): Promise<Response> {
  let request = req;
  if (req.method === "GET" && isVerifyEmailRequest(req)) {
    const url = new URL(req.url);
    if (!url.searchParams.get("callbackURL")) {
      url.searchParams.set(
        "callbackURL",
        isConsumerHost(requestedHost(req.headers)) ? VERIFY_EMAIL_OK_BZ : VERIFY_EMAIL_OK,
      );
      request = new Request(url.toString(), req);
    }
  }

  // Intercept sign-up email POSTs: if the email already has an account,
  // return 409 so the UI can tell the user the address is taken instead of
  // Better Auth v1.5.2+ returning 200 (which hides user existence).
  if (req.method === "POST") {
    try {
      const url = new URL(req.url);
      if (url.pathname === "/api/auth/sign-up/email" || url.pathname === "/sign-up/email") {
        const body = await req.json();
        const email = (body?.email ?? "").toString().toLowerCase();
        if (email) {
          const ctx = await auth.$context;
          const existing = await ctx.internalAdapter.findUserByEmail(email);
          if (existing?.user) {
            return new Response(
              JSON.stringify({
                error: {
                  message:
                    "This email is already registered. Try signing in or use a different email.",
                  code: "USER_ALREADY_EXISTS",
                },
              }),
              { status: 409, headers: { "content-type": "application/json" } },
            );
          }
        }
      }
    } catch {
      // If parsing fails (malformed body), fall through to Better Auth's handler.
    }
  }

  const res = await auth.handler(request);
  if (!(req.method === "GET" && isVerifyEmailRequest(req))) return res;

  const origin = requestOrigin(req);
  const consumer = isConsumerHost(requestedHost(req.headers));
  // Follow the callback the email carried (it knows whether this is BeeZilla or
  // Dev Boards). Ignoring it sent every BeeZilla verification to `/login`, which
  // the consumer host then bounced to `/buzzy/talk` — the user never saw the
  // "Email verified" state the link promised.
  const asked = safeCallback(new URL(req.url).searchParams.get("callbackURL"));
  const okPath = asked ?? (consumer ? VERIFY_EMAIL_OK_BZ : VERIFY_EMAIL_OK);
  const failPath = asked
    ? asked.replace("verified=1", "verified=0")
    : consumer
      ? VERIFY_EMAIL_FAIL_BZ
      : VERIFY_EMAIL_FAIL;
  const ok = `${origin}${okPath}`;
  const fail = `${origin}${failPath}`;
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get("location") ?? "";
    if (/[?&]error=/.test(loc)) {
      return copyCookies(res, Response.redirect(fail, 302));
    }
    return res;
  }
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    return copyCookies(res, Response.redirect(res.ok ? ok : fail, 302));
  }
  if (res.status >= 400) {
    return copyCookies(res, Response.redirect(fail, 302));
  }
  return res;
}

function copyCookies(from: Response, to: Response): Response {
  const cookies =
    typeof from.headers.getSetCookie === "function" ? from.headers.getSetCookie() : [];
  for (const c of cookies) to.headers.append("set-cookie", c);
  return to;
}

// Re-exported for convenience; the array lives in the dependency-free
// `providers.ts` so the client can import it too.
export { GROK_PROVIDERS } from "./providers";

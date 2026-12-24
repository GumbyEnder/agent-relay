const escapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const html = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => escapes[character]);

export function safeNext(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/buzzy/talk";
  // Browsers normalize controls and backslashes before resolving Location.
  // eslint-disable-next-line no-control-regex -- deliberate: an address with control bytes is turned down
  if (/[\\\u0000-\u0020\u007f]/.test(value)) return "/buzzy/talk";
  const path = new URL(value, "https://beezilla.invalid").pathname;
  if (path.startsWith("//")) return "/buzzy/talk";
  return value;
}

const style = `*{box-sizing:border-box}
body{margin:0;min-height:100svh;display:grid;place-items:center;padding:1rem;background:#0A0A0A;color:#f4f4f4;font:1rem/1.5 Inter,system-ui,sans-serif;color-scheme:dark}
main{width:min(100%,28rem);min-width:0;padding:clamp(1rem,5vw,2rem);border:1px solid #323232;border-radius:1rem;background:#141414;overflow-wrap:anywhere}
h1{margin:.75rem 0 .5rem;font-size:1.65rem;line-height:1.2}
p{margin:.75rem 0;color:#d0d0d0}
pre{white-space:pre-wrap;overflow-wrap:anywhere}
label{display:block;margin:.85rem 0 .25rem;font-weight:600}
input:not([type=hidden]),button,.approve{width:100%;min-height:2.75rem;border-radius:.5rem;padding:.55rem .7rem;font:inherit}
input:not([type=hidden]){background:#0A0A0A;color:inherit;border:1px solid #737373}
button,.approve{margin-top:1rem;border:0;background:#FFC107;color:#0A0A0A;font-weight:700;cursor:pointer;text-align:center}
.approve:not([hidden]){display:block;text-decoration:none}
.user-code{font:700 2rem ui-monospace,monospace;letter-spacing:.12em}
main a:not(.approve){color:#FFC107}
:focus-visible{outline:2px solid #FFC107;outline-offset:3px}
.error{color:#ffb1b1}`;

function page(title, content, refreshSeconds) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${Number.isInteger(refreshSeconds) && refreshSeconds > 0 ? `<meta http-equiv="refresh" content="${refreshSeconds}">` : ""}
  <title>${html(title)} · BeeZilla</title>
  <style>${style}</style>
</head>
<body>
  <main>
    <img src="/_bz/static/bee.png" width="44" height="44" alt="BeeZilla">
    <h1>${html(title)}</h1>
    ${content}
  </main>
</body>
</html>`;
}

// A hidden username lets password managers associate both forms with one login.
const username = '<input type="hidden" name="username" value="owner" autocomplete="username">';
const errorText = (error) => `<p id="error" class="error" role="alert" aria-live="assertive"${error ? "" : " hidden"}>${html(error)}</p>`;
function retryText(seconds) {
  const retry = Number.isFinite(seconds) ? Math.ceil(seconds) : 0;
  return retry > 0 ? `<p role="status">Try again in ${retry} ${retry === 1 ? "second" : "seconds"}.</p>` : "";
}

export function setupPage({ error, codeHint, fingerprint, fingerprintHint, retryAfterSec } = {}) {
  return page("Set up BeeZilla", `<p>Run <code>sudo beezilla setup</code> on the server to see the one-time setup code.</p>
    ${codeHint ? `<p>${html(codeHint)}</p>` : ""}
    ${fingerprint ? `<p>Server certificate fingerprint <code>${html(fingerprint)}</code></p>` : ""}
    ${fingerprintHint ? `<p>${html(fingerprintHint)}</p>` : ""}
    ${errorText(error)}
    ${retryText(retryAfterSec)}
    <form method="post" action="/_bz/setup">
      ${username}
      <label for="code">Setup code</label>
      <input id="code" name="code" placeholder="XXXXX-XXXXX" autocomplete="off" autocapitalize="characters" spellcheck="false" required>
      <label for="password">Owner password</label>
      <p id="password-hint">Use at least 15 characters. This password is only for this server.</p>
      <input id="password" type="password" name="password" autocomplete="new-password" aria-describedby="password-hint" required>
      <button type="submit">Create owner</button>
    </form>
    <script src="/_bz/static/setup.js" defer></script>`);
}

export function loginPage({ error, next, retryAfterSec, notice } = {}) {
  return page("Sign in", `${notice ? `<p role="status">${html(notice)}</p>` : ""}
    ${errorText(error)}
    ${retryText(retryAfterSec)}
    <form method="post" action="/_bz/login">
      ${username}
      <input type="hidden" name="next" value="${html(safeNext(next))}">
      <label for="password">Owner password</label>
      <input id="password" type="password" name="password" autocomplete="current-password" required>
      <button type="submit">Sign in</button>
    </form>`);
}

export function messagePage({ title, body, status, refreshSeconds } = {}) {
  const heading = title || (status === 404 ? "Page not found" : "BeeZilla");
  return page(heading, `<p>${html(body)}</p>`, refreshSeconds);
}

export function connectPage({ state, userCode, verificationUriComplete, lastError } = {}) {
  const pending = state === "pending";
  const connected = state === "connected" && !lastError;
  return page("Connect BeeZilla", `
    <p id="connect-code" class="user-code"${pending ? "" : " hidden"}>${html(userCode)}</p>
    <a id="connect-approve" class="approve" target="_blank" rel="noopener noreferrer"${pending
      ? ' href="' + html(verificationUriComplete) + '"' : " hidden"}>Open beezilla.net to approve</a>
    <p>Approve only if you started this on your own server.</p>
    <p id="connect-status" role="status" aria-live="polite">${html(lastError || (pending ? "Waiting for approval…"
      : connected ? "Connected — you can close this tab." : "Start to get a device sign-in code."))}</p>
    <button id="connect-start" type="button"${pending || connected ? " hidden" : ""}>${lastError ? "Start again" : "Start sign-in"}</button>
    <p><a href="/buzzy/talk">Back to Talk</a></p>
    <script src="/_bz/static/connect.js" defer></script>`);
}

export function logsPage(lines) {
  return page("BeeZilla logs", `<pre>${html(lines)}</pre>`);
}

import { createHash, createPublicKey, sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { certificateSigningRequest } from "./der.mjs";

export const PRODUCTION_DIRECTORY = "https://acme-v02.api.letsencrypt.org/directory";
export const STAGING_DIRECTORY = "https://acme-staging-v02.api.letsencrypt.org/directory";

function retryAfter(response) {
  const header = response.headers.get("retry-after");
  if (header === null) return null;
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const until = Date.parse(header);
  return Number.isFinite(until) ? Math.max(0, until - Date.now()) : null;
}

export function createAcme({
  directoryUrl = PRODUCTION_DIRECTORY, privateKey, email, profile, fetch: fetcher = globalThis.fetch, signal,
}) {
  const { crv, kty, x, y } = createPublicKey(privateKey).export({ format: "jwk" });
  const jwk = { crv, kty, x, y }; // RFC 7638 requires these members in lexical order.
  const thumbprint = createHash("sha256").update(JSON.stringify(jwk)).digest("base64url");
  let nonce;
  let kid;

  async function request(url, options = {}) {
    const timeout = AbortSignal.timeout(20_000);
    return fetcher(url, {
      ...options, headers: { "user-agent": "BeeZilla ACME", ...options.headers },
      redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
  }

  async function signed(directory, url, body, useJwk = false) {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (!nonce) {
        const result = await request(directory.newNonce, { method: "HEAD" });
        nonce = result.headers.get("replay-nonce");
        if (!result.ok || !nonce) throw new Error("The certificate authority did not supply a replay nonce.");
      }
      const header = { alg: "ES256", nonce, url, ...(useJwk ? { jwk } : { kid }) };
      nonce = undefined;
      const protectedHeader = Buffer.from(JSON.stringify(header)).toString("base64url");
      const payload = body === undefined ? "" : Buffer.from(JSON.stringify(body)).toString("base64url");
      const signature = sign("sha256", Buffer.from(protectedHeader + "." + payload), {
        key: privateKey, dsaEncoding: "ieee-p1363",
      }).toString("base64url");
      const response = await request(url, {
        method: "POST", headers: { "content-type": "application/jose+json" },
        body: JSON.stringify({ protected: protectedHeader, payload, signature }),
      });
      nonce = response.headers.get("replay-nonce");
      if (response.ok) return response;
      const problem = await response.json().catch(() => ({}));
      const wait = retryAfter(response);
      if (problem.type?.endsWith(":badNonce") && (wait ?? 0) <= 60_000) {
        if (wait) await delay(wait, undefined, { signal });
        continue;
      }
      throw Object.assign(new Error("The certificate authority rejected an ACME request."),
        { acmeType: problem.type, httpStatus: response.status, retryAfterMs: wait });
    }
    throw new Error("The certificate authority repeatedly rejected fresh replay nonces.");
  }

  async function poll(directory, url, response, acceptable, type) {
    const deadline = Date.now() + 4 * 60_000;
    for (;;) {
      const value = await response.json();
      if (acceptable.includes(value.status)) return value;
      if (!["pending", "processing", "ready"].includes(value.status)) {
        const problem = value.error ?? value.challenges?.find((entry) => entry.error)?.error;
        throw Object.assign(new Error("The certificate authority could not validate the " + type + "."),
          { acmeType: problem?.type, validation: type === "authorization" });
      }
      const wait = Math.max(250, retryAfter(response) ?? 1000);
      if (Date.now() + wait > deadline) {
        throw Object.assign(new Error("The certificate authority is still processing the " + type + "."),
          { retryAfterMs: wait, validation: type === "authorization" });
      }
      await delay(wait, undefined, { signal });
      response = await signed(directory, url);
    }
  }

  async function issue({ identifiers, privateKey: certKey, publicKey, setChallenge }) {
    const response = await request(directoryUrl);
    if (!response.ok) throw Object.assign(new Error("The ACME directory is unavailable."), { httpStatus: response.status });
    const directory = await response.json();
    nonce = response.headers.get("replay-nonce");
    if (!kid) {
      const account = await signed(directory, directory.newAccount, {
        termsOfServiceAgreed: true, ...(email ? { contact: ["mailto:" + email] } : {}),
      }, true);
      kid = account.headers.get("location");
      await account.text();
      if (!kid) throw new Error("The certificate authority did not return the account URL.");
    }

    const selected = identifiers.some(({ type }) => type === "ip") ? "shortlived" : profile;
    const created = await signed(directory, directory.newOrder, { identifiers, ...(selected ? { profile: selected } : {}) });
    const orderUrl = created.headers.get("location");
    if (!orderUrl) throw new Error("The certificate authority did not return the order URL.");
    const order = await created.json();

    for (const url of order.authorizations) {
      const auth = await (await signed(directory, url)).json();
      if (auth.status === "valid") continue;
      const challenge = auth.challenges?.find((item) => item.type === "http-01");
      if (!challenge || !/^[A-Za-z0-9_-]+$/.test(challenge.token)) {
        throw Object.assign(new Error("The certificate authority did not offer a usable HTTP-01 challenge."), { validation: true });
      }
      setChallenge(challenge.token, challenge.token + "." + thumbprint);
      try {
        const acknowledged = await signed(directory, challenge.url, {});
        const wait = retryAfter(acknowledged);
        await acknowledged.text();
        if (wait) {
          if (wait > 4 * 60_000) throw Object.assign(new Error("The ACME challenge asked to retry later."), { retryAfterMs: wait });
          await delay(wait, undefined, { signal });
        }
        await poll(directory, url, await signed(directory, url), ["valid"], "authorization");
      } finally {
        setChallenge(challenge.token, null);
      }
    }

    await poll(directory, orderUrl, await signed(directory, orderUrl), ["ready", "valid"], "order");
    const csr = certificateSigningRequest({
      privateKey: certKey, publicKey,
      dnsNames: identifiers.filter(({ type }) => type === "dns").map(({ value }) => value),
      ipAddresses: identifiers.filter(({ type }) => type === "ip").map(({ value }) => value),
    });
    const finalized = await signed(directory, order.finalize, { csr: csr.toString("base64url") });
    const valid = await poll(directory, orderUrl, finalized, ["valid"], "order");
    if (!valid.certificate) throw new Error("The ACME order did not include a certificate URL.");
    return (await signed(directory, valid.certificate)).text();
  }

  return { issue };
}

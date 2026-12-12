// Server-side GitHub access for the admin panel, through the existing GitHub App.
//
// The app signs a short JWT with its private key and exchanges it for an *installation* token:
// valid for 1 hour, limited to this one repository and to Contents read/write. No GitHub user
// signs in, and the token never leaves the server: api/github.js adds it to the CMS's requests.
//
// Required environment variables:
//   GITHUB_APP_ID           – the App ID (or Client ID) shown on the GitHub App's settings page
//   GITHUB_APP_PRIVATE_KEY  – the .pem private key generated there (the whole file, or base64 of it)
// Optional:
//   GITHUB_APP_INSTALLATION_ID – looked up from the repository when not set

import { createPrivateKey, sign } from "node:crypto";

export const REPO = "JohanLiebert363/profarb"; // keep in step with backend.repo in admin/config.yml
export const GITHUB_API = "https://api.github.com";
const TIMEOUT_MS = 10_000;

function parseKey(raw) {
  let pem = String(raw || "").trim();
  if (!pem) return null;
  if (!pem.includes("-----BEGIN")) {
    try {
      pem = Buffer.from(pem, "base64").toString("utf8").trim();
    } catch {
      return null;
    }
  }
  pem = pem.replace(/\\n/g, "\n"); // a key pasted with literal \n
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === "rsa" ? key : null;
  } catch {
    return null;
  }
}

export function githubConfig() {
  const appId = (process.env.GITHUB_APP_ID || "").trim();
  const installationId = (process.env.GITHUB_APP_INSTALLATION_ID || "").trim();
  const key = parseKey(process.env.GITHUB_APP_PRIVATE_KEY);
  if (!/^[A-Za-z0-9.]{1,64}$/.test(appId) || !key) return null;
  if (installationId && !/^\d{1,20}$/.test(installationId)) return null;
  const [owner, repo] = REPO.split("/");
  return { appId, key, installationId, owner, repo };
}

const b64url = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

export function appJwt(gh, now = Math.floor(Date.now() / 1000)) {
  // iat is set 60 s in the past against clock drift; GitHub allows at most 10 minutes
  const data = `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url({ iat: now - 60, exp: now + 540, iss: gh.appId })}`;
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), gh.key).toString("base64url")}`;
}

const ghHeaders = (auth) => ({
  Accept: "application/vnd.github+json",
  Authorization: auth,
  "User-Agent": "profarb-admin",
  "X-GitHub-Api-Version": "2022-11-28",
});

export class GithubSetupError extends Error {}

let cached = null; // { id, token, expires (ms) }

export function forgetInstallationToken() {
  cached = null;
}

/** A cached or new installation token for the repository, valid for at least 5 more minutes. */
export async function installationToken(gh) {
  const id = `${gh.appId}/${gh.installationId}`;
  if (cached && cached.id === id && cached.expires - Date.now() > 5 * 60_000) return cached.token;

  const jwt = `Bearer ${appJwt(gh)}`;
  let installationId = gh.installationId;
  if (!installationId) {
    const r = await fetch(`${GITHUB_API}/repos/${gh.owner}/${gh.repo}/installation`, {
      headers: ghHeaders(jwt),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok || !body.id) throw new GithubSetupError(`installation lookup failed (${r.status})`);
    installationId = String(body.id);
  }

  const r = await fetch(`${GITHUB_API}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: { ...ghHeaders(jwt), "Content-Type": "application/json" },
    // narrower than the installation itself: one repository, contents only
    body: JSON.stringify({ repositories: [gh.repo], permissions: { contents: "write", metadata: "read" } }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || typeof body.token !== "string") throw new GithubSetupError(`token request failed (${r.status})`);
  cached = { id, token: body.token, expires: Date.parse(body.expires_at) || Date.now() + 50 * 60_000 };
  return cached.token;
}

// /api/github/* – the admin panel's only way to reach GitHub.
//
// Sveltia CMS is configured (admin/config.yml) to send its GitHub API calls here instead of to
// api.github.com:
//   /api/github/api/v3/<path>  → https://api.github.com/<path>   (REST)
//   /api/github/graphql        → https://api.github.com/graphql  (GraphQL)
// (vercel.json rewrites /api/github/<path> to this function as /api/github?path=<path>.)
//
// Every request needs a valid admin session cookie. Writes must come from this site's origin.
// The request is forwarded with a GitHub App installation token added on the server, and only
// this repository's endpoints are reachable. The Authorization header the CMS sends is a
// placeholder and is dropped.
import {
  BodyTooLarge,
  adminConfig,
  getSession,
  isSameOrigin,
  methodNotAllowed,
  readBody,
  sendJson,
} from "./_admin.js";
import { GITHUB_API, forgetInstallationToken, githubConfig, installationToken } from "./_github.js";

const METHODS = ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE"];
const MAX_BODY = 4_500_000; // Vercel's own request limit; the CMS splits bigger commits on 413
const UPSTREAM_TIMEOUT_MS = 50_000;
const PASS_RESPONSE_HEADERS = [
  "content-type",
  "etag",
  "last-modified",
  "retry-after",
  "x-github-request-id",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-ratelimit-resource",
  "x-ratelimit-used",
];

/**
 * Works out which GitHub endpoint a request is for. Returns null for anything outside the
 * allowlist: GraphQL, the CMS's "who am I" call, and this repository's REST endpoints.
 */
export function resolveRoute(rawUrl, gh) {
  const u = new URL(rawUrl, "http://localhost");
  let path;
  if (u.pathname.startsWith("/api/github/")) {
    path = u.pathname.slice("/api/github/".length);
  } else {
    path = u.searchParams.get("path") ?? "";
    u.searchParams.delete("path");
    try {
      path = encodeURI(path); // the rewrite hands the path over decoded
    } catch {
      return null;
    }
  }
  // no dot segments, encoded slashes or dots, or backslashes
  if (!path || /\\|%2e|%2f|%5c|(^|\/)\.\.?(\/|$)|\/\//i.test(path)) return null;
  const search = u.searchParams.toString();
  const query = search ? `?${search}` : "";

  if (path === "graphql") return { kind: "graphql", target: `${GITHUB_API}/graphql` };
  if (path === "api/v3/user") return { kind: "user" };
  if (!path.startsWith("api/v3/")) return null;

  const rest = path.slice("api/v3".length);
  const repoPath = `/repos/${gh.owner}/${gh.repo}`;
  if (rest.toLowerCase() !== repoPath.toLowerCase() && !rest.toLowerCase().startsWith(repoPath.toLowerCase() + "/")) {
    return null;
  }
  const target = new URL(GITHUB_API + rest + query);
  // the URL parser must not have moved the path outside the repository
  if (target.origin !== GITHUB_API || !target.pathname.toLowerCase().startsWith(repoPath.toLowerCase())) return null;
  return { kind: rest.toLowerCase() === repoPath.toLowerCase() ? "repo" : "rest", target: target.toString() };
}

export default async function handler(req, res) {
  if (!METHODS.includes(req.method)) return methodNotAllowed(res, METHODS);

  const cfg = adminConfig();
  const gh = githubConfig();
  if (!cfg || !gh) return sendJson(res, 503, { message: "Administracija nije podešena na serveru." });
  if (!["GET", "HEAD"].includes(req.method) && !isSameOrigin(req, cfg.origin)) {
    return sendJson(res, 403, { message: "Zahtev nije poslat sa ovog sajta." });
  }

  let session;
  try {
    session = await getSession(req, cfg);
  } catch (e) {
    console.error("session check failed:", e.message);
    return sendJson(res, 503, { message: "Prijava trenutno nije dostupna." });
  }
  if (!session) return sendJson(res, 401, { message: "Sesija je istekla. Prijavite se ponovo." });

  const route = resolveRoute(req.url, gh);
  if (!route) return sendJson(res, 404, { message: "Not Found" });

  if (route.kind === "user") {
    if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
    // The CMS asks who is signed in. That is the site's administrator, not a GitHub user.
    return sendJson(res, 200, {
      id: 1,
      login: session.username,
      name: session.username,
      email: null,
      avatar_url: null,
      html_url: cfg.origin,
      type: "User",
    });
  }
  if (route.kind === "graphql" && req.method !== "POST") return methodNotAllowed(res, ["POST"]);

  let body;
  if (!["GET", "HEAD"].includes(req.method)) {
    try {
      body = await readBody(req, MAX_BODY);
    } catch (e) {
      if (e instanceof BodyTooLarge) return sendJson(res, 413, { message: "Zahtev je prevelik." });
      throw e;
    }
  }

  let upstream;
  try {
    const token = await installationToken(gh);
    const headers = {
      Accept: req.headers.accept || "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "profarb-admin",
      "X-GitHub-Api-Version": req.headers["x-github-api-version"] || "2022-11-28",
    };
    if (body) headers["Content-Type"] = req.headers["content-type"] || "application/json";
    upstream = await fetch(route.target, {
      method: req.method,
      headers,
      body,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (e) {
    console.error("GitHub request failed:", e.message);
    const timeout = e.name === "TimeoutError";
    return sendJson(res, timeout ? 504 : 502, {
      message: timeout ? "GitHub nije odgovorio na vreme." : "Veza sa GitHub-om nije uspela.",
    });
  }
  if (upstream.status === 401) forgetInstallationToken();

  let data = Buffer.from(await upstream.arrayBuffer());
  if (route.kind === "repo" && req.method === "GET" && upstream.ok) {
    // An installation token's repository response has no "permissions". The CMS reads them to
    // decide whether it may write; the installation has Contents read/write, so say so.
    try {
      const repo = JSON.parse(data.toString("utf8"));
      repo.permissions = { admin: false, maintain: false, push: true, triage: true, pull: true };
      data = Buffer.from(JSON.stringify(repo));
    } catch {}
  }

  res.statusCode = upstream.status;
  for (const h of PASS_RESPONSE_HEADERS) {
    const v = upstream.headers.get(h);
    if (v) res.setHeader(h, v);
  }
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.end(req.method === "HEAD" ? undefined : data);
}

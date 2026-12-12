import assert from "node:assert/strict";
import { generateKeyPairSync, createPublicKey, verify as verifySig } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { Algorithm, hash } from "@node-rs/argon2";
import login from "../api/login.js";
import logout from "../api/logout.js";
import session from "../api/session.js";
import github, { resolveRoute } from "../api/github.js";
import { LOGIN_LIMITS, SESSION_COOKIE, resetDevStore, validPasswordHash } from "../api/_admin.js";
import { REPO, appJwt, forgetInstallationToken, githubConfig } from "../api/_github.js";

const ORIGIN = "https://site.example";
const PASSWORD = "correct horse battery staple";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" });
let ENV;
const realFetch = globalThis.fetch;

before(async () => {
  ENV = {
    ADMIN_USERNAME: "vlasnik",
    // minimum allowed cost keeps the tests fast
    ADMIN_PASSWORD_HASH: await hash(PASSWORD, { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }),
    ADMIN_DEV_MEMORY_STORE: "1",
    SITE_URL: ORIGIN,
    GITHUB_APP_ID: "123456",
    GITHUB_APP_PRIVATE_KEY: PEM,
    GITHUB_APP_INSTALLATION_ID: "987",
  };
});
beforeEach(() => {
  Object.assign(process.env, ENV);
  delete process.env.VERCEL;
  resetDevStore();
  forgetInstallationToken();
});
afterEach(() => {
  for (const k of Object.keys(ENV)) delete process.env[k];
  globalThis.fetch = realFetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: "" };
  res.setHeader = (k, v) => (res.headers[k.toLowerCase()] = v);
  res.end = (b = "") => (res.body = Buffer.isBuffer(b) ? b.toString("utf8") : b);
  res.json = () => JSON.parse(res.body);
  return res;
}

function mockReq({ method = "GET", url = "/", headers = {}, body } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))];
  return Object.assign(Readable.from(chunks), { method, url, headers, socket: { remoteAddress: "10.0.0.1" } });
}

const loginReq = (body, headers = {}) =>
  mockReq({
    method: "POST",
    url: "/api/login",
    headers: { origin: ORIGIN, "content-type": "application/json", "x-real-ip": "203.0.113.5", ...headers },
    body,
  });

async function signIn() {
  const res = mockRes();
  await login(loginReq({ username: "vlasnik", password: PASSWORD }), res);
  assert.equal(res.statusCode, 200, res.body);
  return res.headers["set-cookie"].split(";")[0]; // "__Host-profarb_admin=…"
}

// ---------- configuration ----------

test("password hash must be Argon2id with at least the OWASP minimum cost", () => {
  assert.ok(validPasswordHash(ENV.ADMIN_PASSWORD_HASH));
  assert.ok(!validPasswordHash(ENV.ADMIN_PASSWORD_HASH.replace("argon2id", "argon2i")));
  assert.ok(!validPasswordHash(ENV.ADMIN_PASSWORD_HASH.replace("m=19456", "m=4096")));
  assert.ok(!validPasswordHash(ENV.ADMIN_PASSWORD_HASH.replace("t=2", "t=1")));
  assert.ok(!validPasswordHash("$2b$12$abcdefghijklmnopqrstuuJ8fDq0x0x0x0x0x0x0x0x0x0x0x0x0"));
  assert.ok(!validPasswordHash("hunter2"));
});

test("everything fails closed without configuration", async () => {
  for (const missing of ["ADMIN_USERNAME", "ADMIN_PASSWORD_HASH", "ADMIN_DEV_MEMORY_STORE", "SITE_URL"]) {
    Object.assign(process.env, ENV);
    delete process.env[missing];
    let res = mockRes();
    await login(loginReq({ username: "vlasnik", password: PASSWORD }), res);
    assert.equal(res.statusCode, 503, missing);
    res = mockRes();
    await session(mockReq({ url: "/api/session" }), res);
    assert.equal(res.statusCode, 503, missing);
    res = mockRes();
    await github(mockReq({ url: "/api/github/api/v3/user" }), res);
    assert.equal(res.statusCode, 503, missing);
  }
});

test("the in-memory store is refused on Vercel", async () => {
  process.env.VERCEL = "1";
  const res = mockRes();
  await login(loginReq({ username: "vlasnik", password: PASSWORD }), res);
  assert.equal(res.statusCode, 503);
});

test("the proxy fails closed without the GitHub App key", async () => {
  const cookie = await signIn();
  for (const bad of ["", "not a key", "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----"]) {
    process.env.GITHUB_APP_PRIVATE_KEY = bad;
    const res = mockRes();
    await github(mockReq({ url: "/api/github/api/v3/user", headers: { cookie } }), res);
    assert.equal(res.statusCode, 503);
  }
});

test("REPO matches backend.repo in admin/config.yml", async () => {
  const yml = await readFile(new URL("../admin/config.yml", import.meta.url), "utf8");
  assert.equal(yml.match(/^\s+repo:\s*(\S+)/m)[1], REPO);
});

// ---------- login ----------

test("login sets a secure HttpOnly SameSite=Strict session cookie", async () => {
  const res = mockRes();
  await login(loginReq({ username: "vlasnik", password: PASSWORD }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true, username: "vlasnik" });
  assert.match(
    res.headers["set-cookie"],
    new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43}; Path=/; Max-Age=28800; HttpOnly; Secure; SameSite=Strict$`),
  );
  assert.equal(res.headers["cache-control"], "no-store");
  assert.ok(!res.body.includes("argon2"));
});

test("login refuses wrong credentials with one generic message", async () => {
  for (const body of [
    { username: "vlasnik", password: "wrong password!" },
    { username: "drugi", password: PASSWORD },
    { username: "VLASNIK", password: PASSWORD },
  ]) {
    const res = mockRes();
    await login(loginReq(body, { "x-real-ip": `198.51.100.${Math.random() * 200 | 0}` }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, "Pogrešno korisničko ime ili lozinka.");
    assert.equal(res.headers["set-cookie"], undefined);
  }
});

test("login validates the request", async () => {
  let res = mockRes();
  await login(mockReq({ method: "GET", url: "/api/login" }), res);
  assert.equal(res.statusCode, 405);

  res = mockRes();
  await login(loginReq({ username: "vlasnik", password: PASSWORD }, { origin: "https://evil.example" }), res);
  assert.equal(res.statusCode, 403);

  res = mockRes();
  const noOrigin = loginReq({ username: "vlasnik", password: PASSWORD });
  delete noOrigin.headers.origin;
  await login(noOrigin, res);
  assert.equal(res.statusCode, 403);

  res = mockRes();
  await login(loginReq("username=vlasnik", { "content-type": "application/x-www-form-urlencoded" }), res);
  assert.equal(res.statusCode, 415);

  res = mockRes();
  await login(loginReq("{not json"), res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await login(loginReq({ username: "vlasnik" }), res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await login(loginReq({ username: "vlasnik", password: "x".repeat(5000) }), res);
  assert.equal(res.statusCode, 413);
});

test("login is rate limited per IP, and a success clears the count", async () => {
  const wrong = { username: "vlasnik", password: "wrong password!" };
  for (let i = 0; i < LOGIN_LIMITS.ip.max; i++) {
    const res = mockRes();
    await login(loginReq(wrong), res);
    assert.equal(res.statusCode, 401);
  }
  // even the right password is not checked while the address is blocked
  let res = mockRes();
  await login(loginReq({ username: "vlasnik", password: PASSWORD }), res);
  assert.equal(res.statusCode, 429);
  assert.ok(Number(res.headers["retry-after"]) > 0);
  assert.match(res.json().error, /Previše/);

  // another address is not affected
  res = mockRes();
  await login(loginReq({ username: "vlasnik", password: PASSWORD }, { "x-real-ip": "203.0.113.9" }), res);
  assert.equal(res.statusCode, 200);
  res = mockRes();
  await login(loginReq(wrong, { "x-real-ip": "203.0.113.9" }), res);
  assert.equal(res.statusCode, 401, "the successful login reset the count for that address");
});

test("login has an overall limit across addresses", async () => {
  for (let i = 0; i < LOGIN_LIMITS.all.max; i++) {
    const res = mockRes();
    await login(loginReq({ username: "x", password: "wrong password!" }, { "x-real-ip": `192.0.2.${i}` }), res);
    assert.equal(res.statusCode, 401);
  }
  const res = mockRes();
  await login(loginReq({ username: "vlasnik", password: PASSWORD }, { "x-real-ip": "192.0.2.250" }), res);
  assert.equal(res.statusCode, 429);
});

// ---------- session and logout ----------

test("session reports the signed-in admin only with a valid cookie", async () => {
  let res = mockRes();
  await session(mockReq({ url: "/api/session" }), res);
  assert.equal(res.statusCode, 401);

  res = mockRes();
  await session(mockReq({ url: "/api/session", headers: { cookie: `${SESSION_COOKIE}=${"a".repeat(43)}` } }), res);
  assert.equal(res.statusCode, 401);

  const cookie = await signIn();
  res = mockRes();
  await session(mockReq({ url: "/api/session", headers: { cookie: `other=1; ${cookie}` } }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { authenticated: true, username: "vlasnik" });
});

test("changing the password or username ends existing sessions", async () => {
  const cookie = await signIn();
  process.env.ADMIN_PASSWORD_HASH = await hash("another long password", {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
  });
  let res = mockRes();
  await session(mockReq({ url: "/api/session", headers: { cookie } }), res);
  assert.equal(res.statusCode, 401);

  process.env.ADMIN_PASSWORD_HASH = ENV.ADMIN_PASSWORD_HASH;
  const cookie2 = await signIn();
  process.env.ADMIN_USERNAME = "novi";
  res = mockRes();
  await session(mockReq({ url: "/api/session", headers: { cookie: cookie2 } }), res);
  assert.equal(res.statusCode, 401);
});

test("logout deletes the server-side session and clears the cookie", async () => {
  const cookie = await signIn();
  let res = mockRes();
  await logout(mockReq({ method: "POST", url: "/api/logout", headers: { cookie, origin: "https://evil.example" } }), res);
  assert.equal(res.statusCode, 403);

  res = mockRes();
  await logout(mockReq({ method: "POST", url: "/api/logout", headers: { cookie, origin: ORIGIN } }), res);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["set-cookie"], /Max-Age=0; HttpOnly; Secure; SameSite=Strict/);

  // the old cookie no longer works, even if the browser kept it
  res = mockRes();
  await session(mockReq({ url: "/api/session", headers: { cookie } }), res);
  assert.equal(res.statusCode, 401);
});

// ---------- GitHub App ----------

test("the app JWT is RS256-signed with the app id as issuer", () => {
  const gh = githubConfig();
  const jwt = appJwt(gh, 1_700_000_000);
  const [h, p, s] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "RS256", typ: "JWT" });
  assert.deepEqual(JSON.parse(Buffer.from(p, "base64url")), { iat: 1_699_999_940, exp: 1_700_000_540, iss: "123456" });
  assert.ok(verifySig("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey(privateKey), Buffer.from(s, "base64url")));
});

test("the private key is accepted as PEM, with literal \\n, or base64", () => {
  for (const v of [PEM, PEM.replace(/\n/g, "\\n"), Buffer.from(PEM).toString("base64")]) {
    process.env.GITHUB_APP_PRIVATE_KEY = v;
    assert.ok(githubConfig(), v.slice(0, 30));
  }
});

// ---------- proxy ----------

function mockGithub(handler) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    url = String(url);
    calls.push({ url, opts });
    if (url === "https://api.github.com/app/installations/987/access_tokens") {
      return Response.json({ token: "ghs_installation", expires_at: new Date(Date.now() + 3600e3).toISOString() }, { status: 201 });
    }
    return handler(url, opts);
  };
  return calls;
}

test("resolveRoute only allows GraphQL, /user and this repository", () => {
  const gh = githubConfig();
  const ok = {
    "/api/github/graphql": "https://api.github.com/graphql",
    "/api/github/api/v3/repos/JohanLiebert363/profarb": "https://api.github.com/repos/JohanLiebert363/profarb",
    "/api/github/api/v3/repos/JohanLiebert363/profarb/git/blobs/abc?x=1":
      "https://api.github.com/repos/JohanLiebert363/profarb/git/blobs/abc?x=1",
    // the form the vercel.json rewrite produces
    "/api/github?path=api/v3/repos/JohanLiebert363/profarb/git/trees/main&recursive=1":
      "https://api.github.com/repos/JohanLiebert363/profarb/git/trees/main?recursive=1",
    "/api/github?path=graphql": "https://api.github.com/graphql",
  };
  for (const [url, target] of Object.entries(ok)) assert.equal(resolveRoute(url, gh)?.target, target, url);
  assert.equal(resolveRoute("/api/github/api/v3/user", gh).kind, "user");
  assert.equal(resolveRoute("/api/github/api/v3/repos/JohanLiebert363/profarb", gh).kind, "repo");

  for (const bad of [
    "/api/github/",
    "/api/github/api/v3/repos/JohanLiebert363/other",
    "/api/github/api/v3/repos/JohanLiebert363/profarb-fork/contents",
    "/api/github/api/v3/repos/JohanLiebert363/profarb/../other",
    "/api/github/api/v3/repos/JohanLiebert363/profarb/%2e%2e/other",
    "/api/github/api/v3/repos/JohanLiebert363/profarb%2f..%2fother",
    "/api/github/api/v3/user/repos",
    "/api/github/api/v3/user/repository_invitations",
    "/api/github/api/v3/app/installations",
    "/api/github/api/v3/orgs/x",
    "/api/github/repos/JohanLiebert363/profarb",
    "/api/github?path=api/v3/repos/JohanLiebert363/profarb/../../user/repos",
    "/api/github?path=api/v3/user/repos",
  ]) {
    assert.equal(resolveRoute(bad, gh), null, bad);
  }
});

test("the proxy requires a session", async () => {
  const calls = mockGithub(() => Response.json({}));
  const res = mockRes();
  await github(mockReq({ url: "/api/github/api/v3/repos/JohanLiebert363/profarb", headers: { authorization: "token session" } }), res);
  assert.equal(res.statusCode, 401);
  assert.equal(calls.length, 0);
});

test("the proxy answers /user with the admin, without asking GitHub", async () => {
  const cookie = await signIn();
  const calls = mockGithub(() => Response.json({}));
  const res = mockRes();
  await github(mockReq({ url: "/api/github/api/v3/user", headers: { cookie } }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().login, "vlasnik");
  assert.equal(calls.length, 0);
});

test("the proxy forwards with the installation token and never passes cookies or the client token", async () => {
  const cookie = await signIn();
  const calls = mockGithub((url) =>
    Response.json({ full_name: REPO, private: false }, { headers: { "x-ratelimit-remaining": "4999", "set-cookie": "gh=1" } }),
  );
  const res = mockRes();
  await github(
    mockReq({
      url: "/api/github/api/v3/repos/JohanLiebert363/profarb",
      headers: { cookie, authorization: "token session", accept: "application/json" },
    }),
    res,
  );
  assert.equal(res.statusCode, 200);
  // the CMS needs push permission to allow editing
  assert.deepEqual(res.json().permissions, { admin: false, maintain: false, push: true, triage: true, pull: true });
  assert.equal(res.headers["x-ratelimit-remaining"], "4999");
  assert.equal(res.headers["set-cookie"], undefined);
  assert.equal(res.headers["cache-control"], "no-store");

  const tokenCall = calls[0];
  assert.match(tokenCall.opts.headers.Authorization, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  assert.deepEqual(JSON.parse(tokenCall.opts.body), {
    repositories: ["profarb"],
    permissions: { contents: "write", metadata: "read" },
  });
  const apiCall = calls[1];
  assert.equal(apiCall.url, "https://api.github.com/repos/JohanLiebert363/profarb");
  assert.equal(apiCall.opts.headers.Authorization, "Bearer ghs_installation");
  assert.equal(apiCall.opts.headers.Cookie, undefined);
  assert.equal(apiCall.opts.headers.cookie, undefined);
});

test("the installation token is cached between requests", async () => {
  const cookie = await signIn();
  const calls = mockGithub(() => Response.json({ data: {} }));
  for (let i = 0; i < 3; i++) {
    const res = mockRes();
    await github(
      mockReq({ method: "POST", url: "/api/github/graphql", headers: { cookie, origin: ORIGIN, "content-type": "application/json" }, body: { query: "{}" } }),
      res,
    );
    assert.equal(res.statusCode, 200);
  }
  assert.equal(calls.filter((c) => c.url.includes("access_tokens")).length, 1);
  assert.equal(calls.filter((c) => c.url === "https://api.github.com/graphql").length, 3);
  assert.equal(calls.at(-1).opts.body.toString(), '{"query":"{}"}');
});

test("the installation id is looked up when not configured", async () => {
  delete process.env.GITHUB_APP_INSTALLATION_ID;
  const cookie = await signIn();
  const calls = mockGithub((url) => {
    if (url === "https://api.github.com/repos/JohanLiebert363/profarb/installation") return Response.json({ id: 987 });
    return Response.json({ data: {} });
  });
  const res = mockRes();
  await github(
    mockReq({ method: "POST", url: "/api/github/graphql", headers: { cookie, origin: ORIGIN, "content-type": "application/json" }, body: "{}" }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.map((c) => c.url), [
    "https://api.github.com/repos/JohanLiebert363/profarb/installation",
    "https://api.github.com/app/installations/987/access_tokens",
    "https://api.github.com/graphql",
  ]);
});

test("the proxy refuses cross-site writes, other repositories and wrong methods", async () => {
  const cookie = await signIn();
  const calls = mockGithub(() => Response.json({}));
  const cases = [
    [{ method: "POST", url: "/api/github/graphql", headers: { cookie, origin: "https://evil.example" }, body: "{}" }, 403],
    [{ method: "POST", url: "/api/github/graphql", headers: { cookie }, body: "{}" }, 403],
    [{ method: "GET", url: "/api/github/graphql", headers: { cookie } }, 405],
    [{ method: "POST", url: "/api/github/api/v3/user", headers: { cookie, origin: ORIGIN }, body: "{}" }, 405],
    [{ method: "GET", url: "/api/github/api/v3/repos/someone/else", headers: { cookie } }, 404],
    [{ method: "OPTIONS", url: "/api/github/graphql", headers: { cookie } }, 405],
  ];
  for (const [r, status] of cases) {
    const res = mockRes();
    await github(mockReq(r), res);
    assert.equal(res.statusCode, status, `${r.method} ${r.url}`);
  }
  assert.equal(calls.length, 0);
});

test("the proxy refuses bodies over the Vercel limit with 413, so the CMS splits the commit", async () => {
  const cookie = await signIn();
  const calls = mockGithub(() => Response.json({}));
  const res = mockRes();
  await github(
    mockReq({ method: "POST", url: "/api/github/graphql", headers: { cookie, origin: ORIGIN }, body: "x".repeat(4_600_000) }),
    res,
  );
  assert.equal(res.statusCode, 413);
  assert.equal(calls.length, 0);
});

test("a GitHub outage is reported without details", async () => {
  const cookie = await signIn();
  mockGithub(() => {
    throw new TypeError("fetch failed");
  });
  const res = mockRes();
  await github(mockReq({ url: "/api/github/api/v3/repos/JohanLiebert363/profarb/git/blobs/a", headers: { cookie } }), res);
  assert.equal(res.statusCode, 502);
});

test("sessions go to Upstash Redis over its REST pipeline, keyed by a hash of the cookie", async () => {
  delete process.env.ADMIN_DEV_MEMORY_STORE;
  process.env.KV_REST_API_URL = "https://redis.example/";
  process.env.KV_REST_API_TOKEN = "kv-token";
  const db = new Map();
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts });
    const results = JSON.parse(opts.body).map(([cmd, key, value]) => {
      if (cmd === "SET") return db.has(key) && opts.body.includes('"NX"') ? null : (db.set(key, value), "OK");
      if (cmd === "INCR") return db.set(key, String(Number(db.get(key) || 0) + 1)), Number(db.get(key));
      if (cmd === "TTL") return 60;
      if (cmd === "GET") return db.get(key) ?? null;
      if (cmd === "DEL") return Number(db.delete(key));
      if (cmd === "EXPIRE") return 1;
      return null;
    });
    return Response.json(results.map((result) => ({ result })));
  };
  try {
    const cookie = await signIn();
    const token = cookie.split("=")[1];
    assert.ok(calls.every((c) => c.url === "https://redis.example/pipeline"));
    assert.ok(calls.every((c) => c.opts.headers.Authorization === "Bearer kv-token"));
    const keys = [...db.keys()];
    assert.ok(keys.some((k) => /^profarb:admin:session:[0-9a-f]{64}$/.test(k)));
    assert.ok(!JSON.stringify([...db]).includes(token), "the raw session id is never stored");

    const res = mockRes();
    await session(mockReq({ url: "/api/session", headers: { cookie } }), res);
    assert.equal(res.statusCode, 200);

    // the store being down means no access, not open access
    globalThis.fetch = async () => new Response("down", { status: 500 });
    const res2 = mockRes();
    await session(mockReq({ url: "/api/session", headers: { cookie } }), res2);
    assert.equal(res2.statusCode, 503);
  } finally {
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  }
});

test("a non-https store URL is refused", async () => {
  delete process.env.ADMIN_DEV_MEMORY_STORE;
  process.env.KV_REST_API_URL = "http://redis.example";
  process.env.KV_REST_API_TOKEN = "kv-token";
  try {
    const res = mockRes();
    await session(mockReq({ url: "/api/session" }), res);
    assert.equal(res.statusCode, 503);
  } finally {
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  }
});

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import auth from "../api/auth.js";
import callback from "../api/callback.js";
import { scriptJson } from "../api/_oauth.js";

const ENV = {
  GITHUB_CLIENT_ID: "Iv1.test",
  GITHUB_CLIENT_SECRET: "secret",
  ALLOWED_GITHUB_USERS: "Owner, helper",
  SITE_URL: "https://site.example",
};
const realFetch = globalThis.fetch;

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: "" };
  res.setHeader = (k, v) => (res.headers[k.toLowerCase()] = v);
  res.end = (b = "") => (res.body = b);
  return res;
}
const req = (url, cookie, method = "GET") => ({ method, url, headers: cookie ? { cookie } : {} });

function mockGithub({ token = "gho_tok", login = "owner" } = {}) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    if (String(url).startsWith("https://github.com/login/oauth/access_token")) {
      return new Response(JSON.stringify(token ? { access_token: token } : { error: "bad_verification_code" }));
    }
    if (String(url) === "https://api.github.com/user") return new Response(JSON.stringify({ login }));
    if (String(url).includes("/applications/")) return new Response(null, { status: 204 });
    throw new Error("unexpected " + url);
  };
  return calls;
}

beforeEach(() => Object.assign(process.env, ENV));
afterEach(() => {
  for (const k of Object.keys(ENV)) delete process.env[k];
  globalThis.fetch = realFetch;
});

test("auth fails closed without configuration", () => {
  delete process.env.ALLOWED_GITHUB_USERS;
  const res = mockRes();
  auth(req("/api/auth?provider=github"), res);
  assert.equal(res.statusCode, 503);
});

test("auth rejects other methods and providers", () => {
  let res = mockRes();
  auth(req("/api/auth?provider=github", null, "POST"), res);
  assert.equal(res.statusCode, 405);
  res = mockRes();
  auth(req("/api/auth?provider=gitlab"), res);
  assert.equal(res.statusCode, 400);
});

test("auth redirects to GitHub with state cookie and fixed scope", () => {
  const res = mockRes();
  auth(req("/api/auth?provider=github&scope=repo,delete_repo&site_id=x"), res);
  assert.equal(res.statusCode, 302);
  const loc = new URL(res.headers.location);
  assert.equal(loc.origin + loc.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(loc.searchParams.get("redirect_uri"), "https://site.example/api/callback");
  assert.equal(loc.searchParams.get("scope"), "public_repo");
  const state = loc.searchParams.get("state");
  assert.ok(state.length >= 40);
  assert.match(res.headers["set-cookie"], new RegExp(`^__Host-cms_oauth_state=${state}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$`));
});

test("callback rejects missing or wrong state without calling GitHub", async () => {
  const calls = mockGithub();
  for (const [url, cookie] of [
    ["/api/callback?code=abc&state=s1", null],
    ["/api/callback?code=abc&state=s1", "__Host-cms_oauth_state=s2"],
    ["/api/callback?code=abc", "__Host-cms_oauth_state="],
  ]) {
    const res = mockRes();
    await callback(req(url, cookie), res);
    assert.equal(res.statusCode, 403);
    assert.ok(!res.body.includes("gho_"));
    assert.match(res.headers["set-cookie"], /Max-Age=0/);
  }
  assert.equal(calls.length, 0);
});

test("callback hands the token only to an allowed user, posted to our origin", async () => {
  mockGithub({ login: "Owner" });
  const res = mockRes();
  await callback(req("/api/callback?code=abc&state=s1", "x=1; __Host-cms_oauth_state=s1"), res);
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.includes("gho_tok"));
  assert.ok(res.body.includes('var origin = "https://site.example"'));
  assert.ok(!res.body.includes('"*"'));
  assert.equal(res.headers["cache-control"], "no-store");
  assert.match(res.headers["content-security-policy"], /script-src 'nonce-/);
});

test("callback refuses and revokes the token of a user not on the list", async () => {
  const calls = mockGithub({ login: "stranger" });
  const res = mockRes();
  await callback(req("/api/callback?code=abc&state=s1", "__Host-cms_oauth_state=s1"), res);
  assert.equal(res.statusCode, 403);
  assert.ok(!res.body.includes("gho_tok"));
  assert.ok(calls.some((c) => c.url.includes("/applications/") && c.opts.method === "DELETE"));
});

test("callback handles a rejected code", async () => {
  mockGithub({ token: null });
  const res = mockRes();
  await callback(req("/api/callback?code=abc&state=s1", "__Host-cms_oauth_state=s1"), res);
  assert.equal(res.statusCode, 403);
});

test("callback rejects malformed codes", async () => {
  const calls = mockGithub();
  const res = mockRes();
  await callback(req("/api/callback?code=%3Cscript%3E&state=s1", "__Host-cms_oauth_state=s1"), res);
  assert.equal(res.statusCode, 403);
  assert.equal(calls.length, 0);
});

test("scriptJson cannot break out of a script tag", () => {
  const s = scriptJson("</script><script>alert(1)</script>\u2028&");
  assert.ok(!s.includes("<") && !s.includes(">") && !s.includes("&") && !s.includes("\u2028"));
  assert.equal(JSON.parse(s), "</script><script>alert(1)</script>\u2028&");
});

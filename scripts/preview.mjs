// Local preview of dist/ with the same headers, redirects and API routes as vercel.json.
// Usage: npm run preview  → http://localhost:5600
// The admin sign-in needs its environment variables; put them in .env.local (never committed),
// see ADMIN.md → "Local development". Without them /admin/ says sign-in is not configured.
// Set CSP_REPORT=1 to log Content-Security-Policy violations to the terminal.

import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const PORT = Number(process.env.PORT || 5600);
if (existsSync(path.join(ROOT, ".env.local"))) process.loadEnvFile(path.join(ROOT, ".env.local"));
process.env.SITE_URL ||= `http://localhost:${PORT}`;
const API = ["login", "logout", "session", "github"];
const vercel = JSON.parse(await readFile(path.join(ROOT, "vercel.json"), "utf8"));

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".yml": "text/yaml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
};

// the vercel.json sources used here are plain regular expressions
const rules = vercel.headers.map((h) => ({ re: new RegExp(`^${h.source}$`), headers: h.headers }));

function applyHeaders(res, pathname) {
  for (const r of rules) {
    if (!r.re.test(pathname)) continue;
    for (const { key, value } of r.headers) {
      let v = value;
      if (key === "Content-Security-Policy") {
        v = v.replace("; upgrade-insecure-requests", "");
        if (process.env.CSP_REPORT) v += "; report-uri /__csp";
      }
      res.setHeader(key, v);
    }
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === "/__csp" && req.method === "POST") {
    let body = "";
    for await (const c of req) body += c;
    try {
      const r = JSON.parse(body)["csp-report"];
      console.log(`CSP violation on ${r["document-uri"]}: ${r["violated-directive"]} blocked ${r["blocked-uri"]}`);
    } catch {
      console.log("CSP report:", body);
    }
    return res.end();
  }

  if (pathname.startsWith("/api/")) {
    // /api/github/<path> goes to api/github.js, like the rewrite in vercel.json
    const name = pathname.startsWith("/api/github/") ? "github" : pathname.slice(5);
    if (!API.includes(name)) return res.writeHead(404).end("Not found");
    const mod = await import(pathToFileURL(path.join(ROOT, "api", `${name}.js`)).href);
    try {
      return await mod.default(req, res);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.writeHead(500);
      return res.end();
    }
  }

  for (const r of vercel.redirects || []) {
    if (r.source === pathname) return res.writeHead(r.permanent ? 308 : 307, { Location: r.destination }).end();
  }

  let file = path.join(DIST, pathname);
  if (!file.startsWith(DIST)) return res.writeHead(400).end();
  try {
    if ((await stat(file)).isDirectory()) file = path.join(file, "index.html");
    const data = await readFile(file);
    applyHeaders(res, pathname);
    res.setHeader("Content-Type", TYPES[path.extname(file)] || "application/octet-stream");
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
  }
}).listen(PORT, () => console.log(`Preview: http://localhost:${PORT}  (admin: http://localhost:${PORT}/admin/)`));

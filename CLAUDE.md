# Notes for Claude

Read `ADMIN.md` before changing anything about photos, the admin panel, the build or `vercel.json`.

- The site's photos come from `content/galerija.json` and `content/pocetna.json`, which are edited through the admin panel at `/admin/` (Sveltia CMS).
  `scripts/build.mjs` renders them into `index.html` and `galerija.html` between the `<!-- cms:… -->` markers.
  Don't hand-edit the HTML between those markers, because the build overwrites it. Change the JSON instead, and keep the markers.
- Vercel publishes only `dist/`. If you add a new public file or folder, add it to the allowlist in `scripts/build.mjs`.
- The CSP in `vercel.json` is strict. If you add or change an inline `<script>`, update its `sha256-` hash; the build fails and prints the hash to use. A new external service needs a CSP entry too.
- Admin sign-in is the site's own login (`admin/login/`, `api/login.js`, `api/logout.js`, `api/session.js`, shared code in `api/_admin.js`): one account from `ADMIN_USERNAME` + an Argon2id `ADMIN_PASSWORD_HASH`, server-side sessions and rate limits in Supabase Postgres (schema in `supabase/admin-auth.sql`, reached only through its `service_role`-only functions with `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`), HttpOnly `__Host-` cookie, rate limiting. There is no GitHub login.
  The CMS reaches GitHub only through `api/github.js`, which checks the session and adds a GitHub App installation token (`api/_github.js`). Never send a GitHub token, the password or its hash to the browser.
  Everything fails closed when an environment variable is missing. Keep the session check on every admin endpoint, the Origin check on writes, the repository allowlist in the proxy and the login rate limit.
- Content is untrusted. Keep escaping text with `esc()` and checking image paths with `imagePath()`.
- After any change, run `npm test` and `npm run build`. Run `npm run preview` to see the site with the production headers.
- Page text is in Serbian (Latin script).

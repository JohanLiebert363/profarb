# Notes for Claude

Read `ADMIN.md` before changing anything about photos, the admin panel, the build or `vercel.json`.

- The site's photos come from `content/galerija.json` and `content/pocetna.json`, which are edited through the admin panel at `/admin/` (Sveltia CMS).
  `scripts/build.mjs` renders them into `index.html` and `galerija.html` between the `<!-- cms:… -->` markers.
  Don't hand-edit the HTML between those markers, because the build overwrites it. Change the JSON instead, and keep the markers.
- Vercel publishes only `dist/`. If you add a new public file or folder, add it to the allowlist in `scripts/build.mjs`.
- The CSP in `vercel.json` is strict. If you add or change an inline `<script>`, update its `sha256-` hash; the build fails and prints the hash to use. A new external service needs a CSP entry too.
- Admin sign-in is `api/auth.js` and `api/callback.js`, with shared code in `api/_oauth.js`. They fail closed when an environment variable is missing. Keep the state check, the user allowlist and the origin-restricted `postMessage`.
- Content is untrusted. Keep escaping text with `esc()` and checking image paths with `imagePath()`.
- After any change, run `npm test` and `npm run build`. Run `npm run preview` to see the site with the production headers.
- Page text is in Serbian (Latin script).

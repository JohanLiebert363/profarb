# Admin panel (changing the photos)

The admin panel is at **`https://<your-domain>/admin/`**. You sign in there with GitHub.
You can change:

- **Galerija radova**: the categories, and the photos in each one (add, remove,
  reorder, edit the description)
- **Naslovna strana**: the large photo at the top, the 4 featured works and the
  photo in "O nama"

When you click Save, the change is committed to this GitHub repository. Vercel
then rebuilds the site, which takes about 1–2 minutes.

## How it works

```
/admin/  (Sveltia CMS, served from this site)
   │  sign in → /api/auth → GitHub → /api/callback   (Vercel functions)
   │  save    → commit to content/*.json and img/uploads/ on GitHub
   ▼
Vercel build: scripts/build.mjs
   – validates content/*.json and stops the deploy if anything is wrong
   – makes the 640/1280 px WebP sizes of new photos into img/gen/
   – writes the photo sections of index.html and galerija.html
     (between the <!-- cms:… --> markers)
   ▼
dist/  (the only folder that is published)
```

The source `index.html` and `galerija.html` still contain the current photos, so
the site still opens directly with Live Server. On Vercel, the photo sections
are regenerated from `content/` on every deploy.

## One-time setup

### 1. Create a GitHub App

Go to GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**:

| Field | Value |
| --- | --- |
| GitHub App name | e.g. `profarb-admin` |
| Homepage URL | `https://<your-domain>` |
| Callback URL | `https://<your-domain>/api/callback` |
| Expire user authorization tokens | **checked** (sign-ins last 8 hours) |
| Request user authorization during installation | unchecked |
| Webhook → Active | **unchecked** |
| Repository permissions → Contents | **Read and write** |
| Repository permissions → Metadata | Read-only (set automatically) |
| Everything else | No access |
| Where can this app be installed | Only on this account |

After you create it, click **Generate a new client secret**. Then use **Install
App** → **Only select repositories** → `profarb`.

A GitHub App is safer than a classic OAuth App here. Its sign-in token can only
change the contents of `profarb`. A classic OAuth App token with `public_repo`
scope could change every public repository the user has access to.

### 2. Set the environment variables in Vercel

Go to Project → Settings → Environment Variables. Set these for **Production only**:

| Name | Value |
| --- | --- |
| `GITHUB_CLIENT_ID` | the App's Client ID |
| `GITHUB_CLIENT_SECRET` | the client secret from step 1 |
| `ALLOWED_GITHUB_USERS` | GitHub usernames allowed in, comma-separated, e.g. `JohanLiebert363` |
| `SITE_URL` | `https://<your-domain>`. Only needed with a custom domain; otherwise the Vercel production domain is used |

Redeploy after you save them. If any variable is missing, sign-in is turned off
(fail closed).

### 3. Turn on two-factor authentication

Turn on 2FA for every GitHub account in `ALLOWED_GITHUB_USERS`. Anyone who controls
one of those accounts can change the site, so protect them like a bank login.

Optional, for more protection: in the repo's Settings → Branches, require signed
commits or block force-pushes to `main`.

## Security measures

- **No password database and no server of our own to break into.** Sign-in goes
  through GitHub (including its 2FA). Saving is a GitHub commit, so every change
  is recorded in the history and can be reverted.
- **Allowlist.** Even a valid GitHub login is refused unless the username is in
  `ALLOWED_GITHUB_USERS`. A refused user's token is revoked immediately.
- **OAuth hardening.** `/api/auth` sets a random one-time `state` in a
  `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax` cookie. `/api/callback`
  compares it in constant time and clears it. The scope is fixed on the server.
  The token is passed only to this site's origin with `postMessage`, never to `*`.
  The callback page has a nonce-based CSP, `no-store` and `no-referrer`.
- **Short-lived, narrow tokens.** GitHub App tokens expire after 8 hours and can
  only touch this one repository's contents.
- **Strict Content-Security-Policy on every page** (`vercel.json`). Scripts can
  only come from this site. The admin cannot load code from CDNs: the CMS is
  self-hosted from a version pinned in `package-lock.json`. Every page also sets
  `frame-ancestors 'none'` against clickjacking, plus HSTS, `nosniff`, a
  Referrer-Policy and a Permissions-Policy. The build fails if an inline script
  is added without updating the CSP hash.
- **Untrusted content handling.** All text from the CMS is HTML-escaped and
  length-limited. Category ids must match `[a-z0-9-]`. Image paths must point
  to a real file inside `img/` (no `..`, no symlinks out, only
  webp/jpg/png/avif, max 30 MB, max 60 megapixels). Every image is decoded and
  re-encoded, which also removes EXIF/GPS data. Invalid content fails the build,
  so the live site stays on the last good version.
- **Only an allowlist of files is published.** `dist/` contains just the pages,
  CSS, JS, fonts, images and admin. Original uploads in `img/uploads/`, the
  `.git` folder, `content/`, `package.json` and the build scripts are never served.
- `/admin` is `noindex` and cannot be framed.

No website is immune to every possible attack. This setup removes the usual
weak points, such as passwords stored on the site, a writable server, upload
folders that execute files, and third-party scripts. What remains is mainly the
security of the GitHub accounts on the allowlist, so 2FA matters most.

## Local development

```sh
npm ci
npm test          # validation and sign-in tests
npm run preview   # builds dist/ and serves it with the vercel.json headers on http://localhost:5600
```

In Chrome or Edge, `/admin/` → **Work with Local Repository** edits the files on
disk without signing in. Run `npm run preview` again to see the result.

To update the CMS, run `npm install --save-exact @sveltia/cms@<version>`, then
check `/admin/` in the preview. If a feature is blocked, the browser console
shows a CSP error.

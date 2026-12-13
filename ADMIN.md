# Admin panel (changing the photos)

The admin panel is at **`https://<your-domain>/admin/`**. You sign in on the site's own
login page, **`/admin/login/`**, with one administrator username and password. There is no
GitHub sign-in, no registration and no user management.

You can change:

- **Galerija radova**: the categories, and the photos in each one (add, remove,
  reorder, edit the description)
- **Naslovna strana**: the large photo at the top, the 4 featured works, the
  photo in "O nama" and, optionally, up to 6 **Pre i posle** pairs (the same piece
  before and after; shown with a drag slider under the featured works, left out when
  there are none — photos taken from the same angle look best)

When you click Save, the change is committed to this GitHub repository. Vercel
then rebuilds the site, which takes about 1–2 minutes.

## How it works

```
/admin/login/  ── POST /api/login ──►  checks ADMIN_USERNAME + Argon2id ADMIN_PASSWORD_HASH
                                        rate limit + session stored in Supabase (Postgres)
                ◄── HttpOnly session cookie (__Host-profarb_admin)
/admin/  (admin/gate.js: no session → back to /admin/login/)
   │  Sveltia CMS, served from this site
   │  every GitHub API call → /api/github/…   (never api.github.com directly)
   ▼
/api/github  (Vercel function)
   – checks the session cookie (and the Origin on writes)
   – allows only this repository's endpoints + GraphQL
   – adds a GitHub App installation token (1 hour, this repo only, Contents read/write)
   ▼
GitHub: commit to content/*.json and img/uploads/
   ▼
Vercel build: scripts/build.mjs
   – validates content/*.json and stops the deploy if anything is wrong
   – makes the 640/1280 px WebP sizes of new photos into img/gen/
   – writes the photo sections of index.html and galerija.html
     (between the <!-- cms:… --> markers)
   ▼
dist/  (the only folder that is published)
```

GitHub is used only as storage behind the server. The browser never receives a
GitHub token, the password or the password hash. Sveltia CMS is given the
placeholder token `session`, which the proxy ignores.

Commits made from the admin panel are authored by the GitHub App
(e.g. `profarb-admin[bot]`) instead of your GitHub account.

The source `index.html` and `galerija.html` still contain the current photos, so
the site still opens directly with Live Server. On Vercel, the photo sections
are regenerated from `content/` on every deploy.

## One-time setup

You need four things: a password hash, a Supabase database for sessions, the
GitHub App's private key, and the environment variables in Vercel. Never paste the
password, the private key or any token into a chat, an issue or a file in Git.

### 1. Make the password hash

On your computer, in the project folder, in **PowerShell, Command Prompt or
Windows Terminal** (in Git Bash use `winpty npm run hash-password`):

```sh
npm ci
npm run hash-password
```

Type the new admin password twice. It is not shown on screen and not saved
anywhere. Use at least 12 characters; a passphrase of 4–5 random words is best.
The script prints one line starting with `$argon2id$v=19$m=65536,t=3,p=1$…`.
That line is `ADMIN_PASSWORD_HASH`. Copy all of it.

To change the password later, run the script again, replace the variable in
Vercel and redeploy. All existing sessions end automatically.

### 2. Create the session database (Supabase)

Sessions and login attempts are stored server-side in Supabase Postgres, because
Vercel functions keep no memory between requests. The free plan is enough.

1. Create a project at [supabase.com](https://supabase.com) (or use an existing
   one), or add it from Vercel → your project → **Storage** → **Supabase**.
2. In the Supabase dashboard open **SQL Editor** → **New query**, paste the whole
   contents of [`supabase/admin-auth.sql`](supabase/admin-auth.sql) from this
   repository and click **Run**. It is safe to run again later. It creates:
   - the private schema `admin_auth` with the tables `sessions` and
     `login_attempts` (Row Level Security on, no access for any API role);
   - five functions `public.admin_auth_*`, which are the only way in, and which
     only `service_role` may call.
3. Check **Project Settings → Data API**: the Data API is enabled, `public` is
   among the exposed schemas, and **`admin_auth` is not** (leave it out; it is
   not exposed unless you add it).
4. Note two values (Project Settings → **Data API** / **API Keys**):
   - the **Project URL**, `https://<project-ref>.supabase.co` → `SUPABASE_URL`
   - a **secret key** (`sb_secret_…`) → `SUPABASE_SERVICE_ROLE_KEY`. On older
     projects the legacy **`service_role`** key (a long `eyJ…` value) also works.
     Never use the `anon` or publishable key: the site refuses it.

The secret/service-role key bypasses all database permissions, so treat it
like a password: put it only in Vercel's environment variables. It is used only
inside the Vercel functions and never reaches the browser.

If you add Supabase through Vercel's integration, it may create
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for you (plus other variables
this site does not use). Check that both exist for Production.

If you had connected a Redis/Upstash database for this before, it is no longer
used: you can disconnect it and delete `REDIS_URL`, `KV_REST_API_URL` and
`KV_REST_API_TOKEN` from the environment variables.

### 3. Give the GitHub App a private key

Use the existing GitHub App (`profarb-admin`). GitHub → Settings → Developer
settings → GitHub Apps → your app → **Edit**:

| Field | Value |
| --- | --- |
| Repository permissions → Contents | **Read and write** (as before) |
| Repository permissions → Metadata | Read-only (set automatically) |
| Everything else | No access |
| Callback URL, "Expire user authorization tokens" | no longer used, can stay as they are |

Then:

1. Note the **App ID** at the top of the app's General page.
2. Scroll to **Private keys** → **Generate a private key**. A `.pem` file downloads.
3. Check **Install App**: the app must be installed on your account with
   **Only select repositories** → `profarb`.
4. Optional: the installation id is the number at the end of the URL on
   GitHub → Settings → Applications → Installed GitHub Apps → `profarb-admin` → Configure.
   Without it, the server looks it up itself.
5. The old **client secret** is no longer needed. Delete it under "Client secrets".

The installation token the server makes is limited even further than the app:
only the `profarb` repository, only Contents and Metadata, and it expires after
1 hour.

### 4. Set the environment variables in Vercel

Vercel → Project → Settings → **Environment Variables**. Set these for **Production**
only, and mark them **Sensitive**:

| Name | Value |
| --- | --- |
| `ADMIN_USERNAME` | the admin login name, e.g. `profarb` |
| `ADMIN_PASSWORD_HASH` | the `$argon2id$…` line from step 1 |
| `SUPABASE_URL` | the Project URL from step 2, e.g. `https://abcd1234.supabase.co` (no path after it) |
| `SUPABASE_SERVICE_ROLE_KEY` | the secret key (`sb_secret_…`) or legacy `service_role` key from step 2 |
| `GITHUB_APP_ID` | the App ID from step 3 |
| `GITHUB_APP_PRIVATE_KEY` | open the `.pem` file in a text editor and paste its **whole** contents, including the `-----BEGIN…` and `-----END…` lines |
| `GITHUB_APP_INSTALLATION_ID` | optional, from step 3.4 |
| `SITE_URL` | `https://<your-domain>`. Only needed with a custom domain; otherwise the Vercel production domain is used. The admin works only on this address |

After saving the key in Vercel, delete the downloaded `.pem` file (or keep it
in a password manager). Never put it in the project folder.

Remove the variables of the old GitHub sign-in: `GITHUB_CLIENT_ID`,
`GITHUB_CLIENT_SECRET`, `ALLOWED_GITHUB_USERS`.

If any required variable is missing or malformed, the admin is turned off
(fail closed): the login page says sign-in is not configured.

### 5. Deploy

Merge/push this branch to `main` (or click **Redeploy** in Vercel after changing
variables). Then:

1. Open `https://<your-domain>/admin/` → you are sent to `/admin/login/`.
2. Sign in. The CMS opens with your content.
3. Change a photo description, Save, and check the new commit on GitHub and the
   new deployment in Vercel.

If the commit appears on GitHub but Vercel does not start a deployment, open the
project's deployment list in Vercel. Vercel can block a deployment when it does
not recognise the commit author (here the GitHub App). Its message there says
why and what to allow; check this once after the first save.

## SEO, crawlers and analytics

All of this is set with environment variables in Vercel (Production) and takes effect on the
next deploy. Nothing here needs code changes.

| Name | What it does |
| --- | --- |
| `SITE_URL` | The public address (also used by the admin). Canonical URLs, Open Graph, `robots.txt` and `sitemap.xml` use it. Without it: Vercel's production domain, else `https://profarb.vercel.app`. |
| `GA_MEASUREMENT_ID` | Google Analytics 4 measurement id, `G-XXXXXXXXXX` (GA → Admin → Data streams → your web stream). Empty = no analytics, no cookie notice, nothing loaded from Google. A malformed value fails the build. |
| `GOOGLE_SITE_VERIFICATION` | Search Console, "HTML tag" method: only the `content` value of the `<meta name="google-site-verification">` tag. Added to the homepage. |
| `GOOGLE_SITE_VERIFICATION_FILE` | Search Console, "HTML file" method: the file name, e.g. `google1234567890abcdef.html`. The build serves it from the root. |
| `AI_TRAINING_CRAWLERS` | `allow` lets AI *training* crawlers (GPTBot, ClaudeBot, Google-Extended, CCBot …) in. Default: blocked. Search and AI answer crawlers (Googlebot, Bingbot, OAI-SearchBot, Claude-SearchBot, PerplexityBot …) are always allowed. |

- `robots.txt` and `sitemap.xml` are **generated by the build** (`scripts/build.mjs`) and served
  from the domain root. Don't add static copies. `/admin/` and `/api/` are disallowed for every
  crawler and also send `X-Robots-Tag: noindex`.
- Five service pages live in folders: `/farbanje-kuhinjskih-frontova/`, `/farbanje-medijapana/`,
  `/restauracija-kuhinja/`, `/farbanje-namestaja/` and `/farbanje-vrata/`. Their text is in the
  HTML. Their photos come from the gallery (`SERVICE_PHOTOS` in `scripts/build.mjs`): kitchen
  fronts = first 6 of "Kuhinje", restoration = the next 6, MDF = photos in "Visoki sjaj" /
  "Kuhinje" whose description mentions a front or a board (front, ploča), furniture = up to 9
  of "Nameštaj", doors = up to 6 of "Vrata i enterijer". Removing a photo in the admin removes it there too;
  if no photo matches, the photo section is left out.
- The sitemap lists the 9 public pages from `PUBLIC_PAGES` in `scripts/build.mjs`. Add a new
  public page there (and to the copy list) and give it a `<link rel="canonical">`.
- The pages contain `https://profarb.vercel.app`; the build swaps it for the public URL.
- The share image `img/og.jpg` (1200×630) is made from the large homepage photo on every build.
- **Analytics is opt-in.** With `GA_MEASUREMENT_ID` set, `consent.js` shows a notice with equal
  "Odbijam" / "Prihvatam" buttons. Google's script loads only after "Prihvatam"; Google signals
  and ad personalisation are off. The choice is kept 12 months; the "Kolačići" button in the
  footer changes it, and withdrawing deletes the `_ga` cookies. The privacy policy section on
  cookies switches to the analytics text automatically (between the `cms:kolacici` markers).
- The public CSP in `vercel.json` allows `www.googletagmanager.com` and the Google Analytics
  endpoints, whether or not analytics is on. If analytics is never going to be used, remove
  those hosts from the CSP for the strictest policy.

Search Console: add the property as **URL prefix** `https://profarb.vercel.app/` (a `vercel.app`
address cannot be verified as a Domain property), verify with one of the two variables above,
redeploy, click Verify, then submit `https://profarb.vercel.app/sitemap.xml` under Sitemaps.

## Security measures

- **One account, no password in the code.** The username and an Argon2id hash
  (64 MiB, 3 passes) live only in Vercel's environment variables. Hashes weaker
  than the OWASP minimum, or of another type, are refused. The password check
  always runs, so a wrong username takes as long as a wrong password, and both
  get the same message.
- **Server-side sessions.** After login the browser gets a random 256-bit id in
  a `__Host-` cookie with `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`.
  The database stores only its SHA-256, and IP addresses only as hashes. A
  session ends after 2 hours without activity
  and after 8 hours at most, on logout, and when the username or password
  changes. Each login creates a new session id.
- **Login rate limiting.** At most 5 attempts per IP address per 15 minutes,
  and 50 from all addresses together per hour. Attempts are counted before the
  password is checked, so parallel requests cannot get around it.
  (Trade-off: someone hammering the login from many addresses can make you wait
  up to an hour. The password itself stays safe.)
- **Every admin endpoint is protected**, not just the page. `/api/github`
  refuses any request without a valid session. `/api/login`, `/api/logout` and
  every write through `/api/github` must come from this site's origin
  (CSRF protection on top of `SameSite=Strict`). `/api/login` accepts only JSON.
- **GitHub stays behind the server.** The proxy allows only GraphQL and this
  repository's REST endpoints, and does not forward cookies. The token is a
  1-hour installation token for this one repository with Contents access only.
  It is never sent to the browser. The admin page's CSP no longer allows
  connections to `api.github.com` at all.
- **Database locked down.** The session and rate-limit tables are in a private
  schema the Supabase API does not expose, with Row Level Security on and no
  grants. The site reaches them only through five `SECURITY DEFINER` functions
  (fixed `search_path`) that only `service_role` can execute; the `anon` and
  `authenticated` roles get "permission denied". The tests run the real SQL to
  check this.
- **Fail closed** when any variable is missing or wrong (including an anon key
  in place of the service-role key) or the database is unreachable.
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
- `/admin` is `noindex` and cannot be framed. Every change is a Git commit, so
  it is recorded and can be reverted.

No website is immune to every possible attack. What matters most now is a
strong, unique admin password and keeping the Vercel and GitHub accounts
(which can change the variables) protected with two-factor authentication.

## Limits

- One request to Vercel can carry at most 4.5 MB. Photos are converted to WebP
  (max 2560 px) in the browser before upload, which normally gives 0.3–2 MB, and
  the CMS splits large saves into several commits. A single photo that is still
  over about 3 MB after conversion cannot be saved; make it smaller first.
- The admin works on the production address (`SITE_URL`) only, not on Vercel
  preview deployments.

## Local development

```sh
npm ci
npm test          # validation, login, session, proxy and database (SQL) tests
npm run preview   # builds dist/ and serves it with the vercel.json headers on http://localhost:5600
```

To try the login locally, create `.env.local` in the project folder (it is
ignored by Git, never commit it):

```sh
ADMIN_USERNAME=test
ADMIN_PASSWORD_HASH='$argon2id$…'   # from npm run hash-password, use a test password, in single quotes
ADMIN_DEV_MEMORY_STORE=1            # sessions in memory; refused on Vercel
# or use a real (test) Supabase project instead of the memory store:
# SUPABASE_URL=https://….supabase.co
# SUPABASE_SERVICE_ROLE_KEY=sb_secret_…
# only if you want the CMS to reach GitHub locally:
# GITHUB_APP_ID=…
# GITHUB_APP_PRIVATE_KEY=…          # base64 of the .pem is easiest on one line
```

Without the GitHub App variables you can test the login page and the session,
but the CMS cannot load content (it reports that GitHub is not reachable). To
change content without the admin panel, edit `content/*.json` directly and run
`npm run preview`.

To update the CMS, run `npm install --save-exact @sveltia/cms@<version>`, then
check `/admin/` in the preview. If a feature is blocked, the browser console
shows a CSP error. The proxy depends on how Sveltia signs in (`admin/gate.js`,
the `sveltia-cms.user` storage entry) and on it reading `permissions.push` from
the repository; re-test sign-in and saving after an update.

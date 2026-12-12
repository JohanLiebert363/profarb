// Builds the deployable site into dist/.
//
// 1. Copies an explicit allowlist of public files (nothing else is ever served).
// 2. Reads content/*.json (edited in the admin panel), validates every value,
//    and renders the photo sections of index.html and galerija.html.
// 3. Makes the 640/1280 (or 800/1600) WebP sizes for new photos with sharp.
// 4. Copies the self-hosted CMS, its sign-in gate and the login page into dist/admin/.
//
// Content is treated as untrusted: text is HTML-escaped, image paths are
// confined to img/, and any invalid value fails the build so nothing broken
// or malicious is deployed.

import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "dist");
const IMG_ROOT = path.join(ROOT, "img");

const LIMITS = {
  text: 200,
  categories: 20,
  photosPerCategory: 200,
  fileBytes: 30 * 1024 * 1024,
  inputPixels: 60_000_000,
};

sharp.cache(false);

// ---------- helpers ----------

export class ContentError extends Error {}

const fail = (where, msg) => {
  throw new ContentError(`${where}: ${msg}`);
};

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

export function text(value, where, { optional = false } = {}) {
  if (value === undefined || value === null || value === "") {
    if (optional) return "";
    fail(where, "is required");
  }
  if (typeof value !== "string") fail(where, "must be text");
  // no control characters (other than ordinary whitespace)
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(where, "contains control characters");
  const v = value.replace(/\s+/g, " ").trim();
  if (!v && !optional) fail(where, "is required");
  if (v.length > LIMITS.text) fail(where, `is longer than ${LIMITS.text} characters`);
  return v;
}

export function slug(value, where) {
  const v = text(value, where);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v) || v.length > 40) {
    fail(where, "may only contain lowercase letters, digits and single hyphens");
  }
  return v;
}

/** Resolves a CMS image value like "/img/uploads/a.webp" to a real file inside img/. */
export async function imagePath(value, where, imgRoot = IMG_ROOT) {
  if (typeof value !== "string" || !value) fail(where, "image is required");
  const rel = value.replace(/^\//, "");
  if (!/^img\/(?:[A-Za-z0-9_][A-Za-z0-9._-]*\/)*[A-Za-z0-9_][A-Za-z0-9._-]*\.(?:webp|jpe?g|png|avif)$/i.test(rel)) {
    fail(where, `"${value}" is not an allowed image path (must be under /img/, .webp/.jpg/.png/.avif)`);
  }
  const base = path.dirname(imgRoot);
  const abs = path.resolve(base, rel);
  let real;
  try {
    real = await realpath(abs);
  } catch {
    fail(where, `image "${value}" does not exist`);
  }
  const realRoot = await realpath(imgRoot);
  if (!real.startsWith(realRoot + path.sep)) fail(where, `image "${value}" is outside img/`);
  const st = await stat(real);
  if (!st.isFile()) fail(where, `image "${value}" is not a file`);
  if (st.size > LIMITS.fileBytes) fail(where, `image "${value}" is larger than 30 MB`);
  return { abs: real, rel: path.relative(base, real).split(path.sep).join("/") };
}

const exists = async (p) => {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
};

// ---------- image sizes ----------

const variantCache = new Map();

/**
 * Returns [{ src, w, h }] for the requested long-edge sizes, smallest first.
 * Existing hand-made files ("name-640.webp" next to "name-1280.webp") are reused
 * as they are; anything else is decoded, re-encoded and stripped of metadata.
 */
async function variants(value, sizes, where) {
  const img = await imagePath(value, where);
  const key = img.rel + "|" + sizes.join(",");
  if (variantCache.has(key)) return variantCache.get(key);

  let result;
  const m = img.rel.match(/^(.*)-(\d+)\.webp$/);
  const siblings = m ? sizes.map((s) => `${m[1]}-${s}.webp`) : [];
  if (m && (await Promise.all(siblings.map((s) => exists(path.join(ROOT, s))))).every(Boolean)) {
    result = await Promise.all(
      siblings.map(async (s) => {
        const sib = await imagePath("/" + s, where); // same confinement checks as the source
        const meta = await sharp(sib.abs, { limitInputPixels: LIMITS.inputPixels }).metadata();
        return { src: sib.rel, w: meta.width, h: meta.height };
      }),
    );
  } else {
    const buf = await readFile(img.abs);
    let meta;
    try {
      meta = await sharp(buf, { limitInputPixels: LIMITS.inputPixels, failOn: "error" }).metadata();
    } catch (e) {
      fail(where, `"${value}" is not a readable image (${e.message})`);
    }
    if (!["webp", "jpeg", "png", "avif", "heif"].includes(meta.format)) {
      fail(where, `"${value}" has unsupported format ${meta.format}`);
    }
    const hash = createHash("sha256").update(buf).digest("hex").slice(0, 16);
    await mkdir(path.join(OUT, "img/gen"), { recursive: true });
    result = [];
    for (const size of sizes) {
      const { data, info } = await sharp(buf, { limitInputPixels: LIMITS.inputPixels, failOn: "error" })
        .rotate() // apply EXIF orientation; metadata (incl. GPS) is dropped on output
        .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer({ resolveWithObject: true });
      const src = `img/gen/${hash}-${size}.webp`;
      await writeFile(path.join(OUT, src), data);
      result.push({ src, w: info.width, h: info.height });
    }
  }
  variantCache.set(key, result);
  return result;
}

// ---------- validation ----------

export function srPhotos(n) {
  const d10 = n % 10;
  const d100 = n % 100;
  if (d10 === 1 && d100 !== 11) return `${n} fotografija`;
  if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return `${n} fotografije`;
  return `${n} fotografija`;
}

export function parseGallery(data) {
  if (!data || !Array.isArray(data.kategorije)) fail("galerija", "kategorije must be a list");
  if (!data.kategorije.length) fail("galerija", "needs at least one category");
  if (data.kategorije.length > LIMITS.categories) fail("galerija", `at most ${LIMITS.categories} categories`);
  const ids = new Set();
  return data.kategorije.map((c, i) => {
    const w = `galerija › kategorija ${i + 1}`;
    if (!c || typeof c !== "object") fail(w, "must be an object");
    const id = slug(c.id, `${w} › id`);
    if (ids.has(id)) fail(w, `duplicate id "${id}"`);
    ids.add(id);
    const photos = Array.isArray(c.fotografije) ? c.fotografije : fail(w, "fotografije must be a list");
    if (photos.length > LIMITS.photosPerCategory) fail(w, `at most ${LIMITS.photosPerCategory} photos`);
    return {
      id,
      naslov: text(c.naslov, `${w} › naslov`),
      podnaslov: text(c.podnaslov, `${w} › podnaslov`, { optional: true }),
      fotografije: photos.map((p, j) => {
        const pw = `${w} (${id}) › fotografija ${j + 1}`;
        if (!p || typeof p !== "object") fail(pw, "must be an object");
        return { slika: p.slika, opis: text(p.opis, `${pw} › opis`), where: pw };
      }),
    };
  });
}

export function parseHome(data) {
  if (!data || typeof data !== "object") fail("pocetna", "must be an object");
  const one = (p, w) => {
    if (!p || typeof p !== "object") fail(w, "is required");
    return { slika: p.slika, opis: text(p.opis, `${w} › opis`), natpis: text(p.natpis, `${w} › natpis`), where: w };
  };
  if (!Array.isArray(data.izdvojeni_radovi) || data.izdvojeni_radovi.length !== 4) {
    fail("pocetna › izdvojeni_radovi", "must have exactly 4 photos");
  }
  return {
    naslovna: one(data.naslovna, "pocetna › naslovna"),
    radovi: data.izdvojeni_radovi.map((p, i) => one(p, `pocetna › izdvojeni rad ${i + 1}`)),
    oNama: one(data.o_nama, "pocetna › o_nama"),
  };
}

// ---------- rendering ----------

function replaceBlock(html, name, inner, file) {
  const open = `<!-- cms:${name} -->`;
  const close = `<!-- /cms:${name} -->`;
  const a = html.indexOf(open);
  const b = html.indexOf(close);
  if (a < 0 || b < a || html.indexOf(open, a + 1) >= 0) {
    throw new Error(`${file}: marker ${open} … ${close} missing or duplicated`);
  }
  return html.slice(0, a + open.length) + inner + html.slice(b);
}

const srcset = (v) => v.map((x) => `${x.src} ${x.w}w`).join(", ");

function photoButton(v, alt, sizes, indent) {
  const [small, full] = [v[0], v[v.length - 1]];
  return (
    `${indent}<button type="button" class="photo-btn" data-full="${full.src}" aria-label="Uvećaj fotografiju: ${esc(alt)}">\n` +
    `${indent}  <img src="${small.src}" srcset="${srcset(v)}" sizes="${sizes}" width="${full.w}" height="${full.h}" alt="${esc(alt)}" loading="lazy" decoding="async" />\n` +
    `${indent}</button>\n`
  );
}

async function renderGallery(html, cats) {
  const index = cats
    .map((c) => `          <li><a href="#${c.id}">${esc(c.naslov)}<span>${c.fotografije.length}</span></a></li>\n`)
    .join("");

  let chapters = "";
  for (const c of cats) {
    let items = "";
    for (const p of c.fotografije) {
      const v = await variants(p.slika, [640, 1280], p.where);
      items +=
        `          <figure class="gal-item">\n` +
        photoButton(v, p.opis, "(min-width: 1000px) 30vw, 48vw", "            ") +
        `          </figure>\n`;
    }
    const sub = [c.podnaslov, srPhotos(c.fotografije.length)].filter(Boolean).join(" ");
    chapters +=
      `      <section class="gal-chapter wrap" id="${c.id}" aria-labelledby="${c.id}-h">\n` +
      `        <div class="gal-chapter__head">\n` +
      `          <h2 id="${c.id}-h">${esc(c.naslov)}</h2>\n` +
      `          <p>${esc(sub)}</p>\n` +
      `        </div>\n` +
      `        <div class="gal-grid">\n${items}        </div>\n` +
      `      </section>\n`;
  }
  html = replaceBlock(html, "galerija-indeks", "\n" + index + "          ", "galerija.html");
  return replaceBlock(html, "galerija-kategorije", "\n" + chapters + "\n      ", "galerija.html");
}

const WORK_SLOTS = [
  { cls: "work-item--tall", sizes: "(min-width: 760px) 38vw, 100vw" },
  { cls: "work-item--wide", sizes: "(min-width: 760px) 54vw, 100vw" },
  { cls: "work-item--square", sizes: "(min-width: 760px) 26vw, 50vw" },
  { cls: "work-item--square", sizes: "(min-width: 760px) 26vw, 50vw" },
];

async function renderHome(html, home, total) {
  const h = await variants(home.naslovna.slika, [800, 1600], home.naslovna.where);
  const big = h[h.length - 1];
  const hero =
    `\n        <figure class="hero__media wrap">\n` +
    `          <img\n` +
    `            src="${big.src}"\n` +
    `            srcset="${srcset(h)}"\n` +
    `            sizes="(min-width: 82rem) 78rem, 100vw"\n` +
    `            width="${big.w}"\n` +
    `            height="${big.h}"\n` +
    `            alt="${esc(home.naslovna.opis)}"\n` +
    `            fetchpriority="high"\n` +
    `          />\n` +
    `          <figcaption>\n` +
    `            <span>${esc(home.naslovna.natpis)}</span>\n` +
    `            <a href="galerija.html">Sva galerija</a>\n` +
    `          </figcaption>\n` +
    `        </figure>\n        `;

  const figs = [];
  for (const [i, p] of home.radovi.entries()) {
    const v = await variants(p.slika, [640, 1280], p.where);
    figs.push(
      `          <figure class="work-item ${WORK_SLOTS[i].cls} reveal">\n` +
        photoButton(v, p.opis, WORK_SLOTS[i].sizes, "            ") +
        `            <figcaption>${esc(p.natpis)}</figcaption>\n` +
        `          </figure>\n`,
    );
  }
  const work = `\n${figs[0]}            <div class="work-grid__side">\n${figs.slice(1).join("")}            </div>\n          `;

  const a = await variants(home.oNama.slika, [640, 1280], home.oNama.where);
  const af = a[a.length - 1];
  const about =
    `\n          <figure class="about__media reveal">\n` +
    `            <img src="${a[0].src}" srcset="${srcset(a)}" sizes="(min-width: 900px) 40vw, 100vw" width="${af.w}" height="${af.h}" alt="${esc(home.oNama.opis)}" loading="lazy" decoding="async" />\n` +
    `            <figcaption>${esc(home.oNama.natpis)}</figcaption>\n` +
    `          </figure>\n          `;

  html = replaceBlock(html, "naslovna", hero, "index.html");
  html = replaceBlock(html, "izdvojeni-radovi", work, "index.html");
  html = replaceBlock(html, "o-nama", about, "index.html");
  return replaceBlock(html, "ukupno", String(total), "index.html");
}

// ---------- CSP check ----------

/** Every inline script in the built pages must be allowed by hash in vercel.json, or the build fails. */
async function checkInlineScripts(pages) {
  const vercel = JSON.parse(await readFile(path.join(ROOT, "vercel.json"), "utf8"));
  const csp = vercel.headers
    .flatMap((h) => h.headers)
    .filter((h) => h.key === "Content-Security-Policy")
    .map((h) => h.value)
    .join(" ");
  for (const [name, html] of pages) {
    for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
      const attrs = m[1] || "";
      if (/\bsrc=/.test(attrs) || /type="application\/ld\+json"/.test(attrs)) continue;
      const hash = "sha256-" + createHash("sha256").update(m[2]).digest("base64");
      if (!csp.includes(`'${hash}'`)) {
        throw new Error(`${name}: inline script is not allowed by the CSP in vercel.json; add '${hash}'`);
      }
    }
  }
}

// ---------- main ----------

function siteUrl() {
  const raw =
    process.env.SITE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "") ||
    "http://localhost:5600";
  const u = new URL(raw);
  if (u.protocol !== "https:" && u.hostname !== "localhost") throw new Error("SITE_URL must use https");
  return u.origin;
}

async function copyCms() {
  const src = path.join(ROOT, "node_modules/@sveltia/cms/dist");
  const dest = path.join(OUT, "admin");
  await mkdir(path.join(dest, "chunks"), { recursive: true });
  await cp(path.join(src, "sveltia-cms.js"), path.join(dest, "sveltia-cms.js"));
  await cp(path.join(src, "chunks"), path.join(dest, "chunks"), {
    recursive: true,
    filter: (f) => !f.endsWith(".map"),
  });
  // admin pages: the gate in front of the CMS and the sign-in page
  for (const f of ["index.html", "gate.js", "login/index.html", "login/login.css", "login/login.js"]) {
    await mkdir(path.dirname(path.join(dest, f)), { recursive: true });
    await cp(path.join(ROOT, "admin", f), path.join(dest, f));
  }
  const config = (await readFile(path.join(ROOT, "admin/config.yml"), "utf8")).replaceAll("__SITE_URL__", siteUrl());
  if (config.includes("__SITE_URL__")) throw new Error("admin/config.yml: placeholder left over");
  await writeFile(path.join(dest, "config.yml"), config);
}

async function main() {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });

  // public files: explicit allowlist
  for (const f of ["styles.css", "main.js", "robots.txt", "upit.html", "politika-privatnosti.html"]) {
    await cp(path.join(ROOT, f), path.join(OUT, f));
  }
  await cp(path.join(ROOT, "fonts"), path.join(OUT, "fonts"), { recursive: true });
  await cp(IMG_ROOT, path.join(OUT, "img"), {
    recursive: true,
    // originals uploaded through the CMS are not served; only their resized copies are
    filter: (f) => !path.relative(IMG_ROOT, f).split(path.sep).includes("uploads"),
  });

  const readJson = async (f) => {
    try {
      return JSON.parse(await readFile(path.join(ROOT, f), "utf8"));
    } catch (e) {
      throw new ContentError(`${f}: ${e.message}`);
    }
  };
  const cats = parseGallery(await readJson("content/galerija.json"));
  const home = parseHome(await readJson("content/pocetna.json"));
  const total = cats.reduce((n, c) => n + c.fotografije.length, 0);

  const gal = await renderGallery(await readFile(path.join(ROOT, "galerija.html"), "utf8"), cats);
  const idx = await renderHome(await readFile(path.join(ROOT, "index.html"), "utf8"), home, total);
  await writeFile(path.join(OUT, "galerija.html"), gal);
  await writeFile(path.join(OUT, "index.html"), idx);

  const pages = [["galerija.html", gal], ["index.html", idx]];
  for (const f of ["upit.html", "politika-privatnosti.html"]) pages.push([f, await readFile(path.join(OUT, f), "utf8")]);
  await checkInlineScripts(pages);

  await copyCms();
  await checkInlineScripts([
    ["admin/index.html", await readFile(path.join(OUT, "admin/index.html"), "utf8")],
    ["admin/login/index.html", await readFile(path.join(OUT, "admin/login/index.html"), "utf8")],
  ]);

  const gen = await readdir(path.join(OUT, "img/gen")).catch(() => []);
  console.log(`Built dist/: ${cats.length} categories, ${total} gallery photos, ${gen.length} generated image files.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof ContentError ? `Content error — ${e.message}` : e);
    process.exit(1);
  });
}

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

import { execFileSync } from "node:child_process";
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
  beforeAfter: 6,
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

/** Makes a link id from a category name, e.g. "Vrata i enterijer" → "vrata-i-enterijer". */
export function slugFromTitle(title) {
  const map = { č: "c", ć: "c", š: "s", ž: "z", đ: "dj" };
  const v = String(title)
    .toLowerCase()
    .replace(/[čćšžđ]/g, (c) => map[c])
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 34)
    .replace(/-+$/, "");
  return v || "kategorija";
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
    // The admin panel hides the id: a new category has none, so it is made from the name.
    let id;
    if (c.id === undefined || c.id === null || c.id === "") {
      const base = slugFromTitle(text(c.naslov, `${w} › naslov`));
      id = base;
      for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
    } else {
      id = slug(c.id, `${w} › id`);
      if (ids.has(id)) fail(w, `duplicate id "${id}"`);
    }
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
  // optional pairs of the same piece before and after, shown with a slider under "Radovi"
  const pairs = data.pre_i_posle ?? [];
  if (!Array.isArray(pairs)) fail("pocetna › pre_i_posle", "must be a list");
  if (pairs.length > LIMITS.beforeAfter) fail("pocetna › pre_i_posle", `at most ${LIMITS.beforeAfter} pairs`);
  return {
    naslovna: one(data.naslovna, "pocetna › naslovna"),
    radovi: data.izdvojeni_radovi.map((p, i) => one(p, `pocetna › izdvojeni rad ${i + 1}`)),
    oNama: one(data.o_nama, "pocetna › o_nama"),
    preIPosle: pairs.map((p, i) => {
      const w = `pocetna › pre i posle ${i + 1}`;
      if (!p || typeof p !== "object") fail(w, "must be an object");
      if (!p.pre || !p.posle) fail(w, "needs both photos (pre and posle)");
      return { pre: p.pre, posle: p.posle, opis: text(p.opis, `${w} › opis`), where: w };
    }),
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

function photoButton(v, alt, sizes, indent, prefix = "") {
  const [small, full] = [v[0], v[v.length - 1]];
  const set = v.map((x) => `${prefix}${x.src} ${x.w}w`).join(", ");
  return (
    `${indent}<button type="button" class="photo-btn" data-full="${prefix}${full.src}" aria-label="Uvećaj fotografiju: ${esc(alt)}">\n` +
    `${indent}  <img src="${prefix}${small.src}" srcset="${set}" sizes="${sizes}" width="${full.w}" height="${full.h}" alt="${esc(alt)}" loading="lazy" decoding="async" />\n` +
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

/**
 * Photos on the service pages come from the gallery (admin panel), so a photo removed there
 * disappears here too. Each page takes photos from the named categories (by id), optionally only
 * those whose description matches, skipping the first `skip`. With no matching photo the whole
 * section is left out.
 */
export const SERVICE_PHOTOS = {
  "farbanje-kuhinjskih-frontova/index.html": { title: "Kuhinje sa farbanim frontovima", from: ["kuhinje"], max: 6 },
  "farbanje-medijapana/index.html": { title: "Frontovi i ploče u visokom sjaju", from: ["visoki-sjaj", "kuhinje"], match: /front|ploč/i, max: 6 },
  "restauracija-kuhinja/index.html": { title: "Obnovljene kuhinje i elementi", from: ["kuhinje"], skip: 6, max: 6 },
  "farbanje-namestaja/index.html": { title: "Farban i obnovljen nameštaj", from: ["namestaj"], max: 9 },
  "farbanje-vrata/index.html": { title: "Vrata i drugi elementi prostora", from: ["vrata-enterijer"], max: 6 },
};

export function pickServicePhotos(cats, cfg) {
  const all = cfg.from.flatMap((id) => cats.find((c) => c.id === id)?.fotografije || []);
  const seen = new Set();
  return all
    .filter((p) => (cfg.match ? cfg.match.test(p.opis) : true))
    .filter((p) => !seen.has(p.slika) && seen.add(p.slika))
    .slice(cfg.skip || 0, (cfg.skip || 0) + cfg.max);
}

async function renderServicePage(html, file, cats) {
  const cfg = SERVICE_PHOTOS[file];
  if (!cfg) return html;
  const photos = pickServicePhotos(cats, cfg);
  let inner = "";
  if (photos.length) {
    let items = "";
    for (const p of photos) {
      const v = await variants(p.slika, [640, 1280], p.where);
      items += `          <figure class="gal-item">\n` + photoButton(v, p.opis, "(min-width: 1000px) 30vw, 48vw", "            ", "/") + `          </figure>\n`;
    }
    inner =
      `\n      <section class="gal-chapter wrap" aria-labelledby="foto-h">\n` +
      `        <div class="gal-chapter__head">\n` +
      `          <h2 id="foto-h">${esc(cfg.title)}</h2>\n` +
      `          <p><a href="/galerija.html">Sva galerija radova</a></p>\n` +
      `        </div>\n` +
      `        <div class="gal-grid">\n${items}        </div>\n` +
      `      </section>\n      `;
  }
  return replaceBlock(html, "usluga-fotografije", inner, file);
}

async function renderHome(html, home, total) {
  // full-width background of the hero: up to 2048 px wide so it stays sharp on large screens
  const h = await variants(home.naslovna.slika, [800, 1600, 2048], home.naslovna.where);
  const big = h[h.length - 1];
  const hero =
    `\n        <figure class="hero__media">\n` +
    `          <img\n` +
    `            src="${big.src}"\n` +
    `            srcset="${srcset(h)}"\n` +
    `            sizes="100vw"\n` +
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

  // before/after sliders: the "posle" photo underneath, the "pre" photo on top, cut at the handle.
  // Without pairs the whole block is left out.
  let pairs = "";
  if (home.preIPosle.length) {
    let items = "";
    for (const p of home.preIPosle) {
      const pre = await variants(p.pre, [640, 1280], `${p.where} › pre`);
      const posle = await variants(p.posle, [640, 1280], `${p.where} › posle`);
      const img = (v, cls, alt) =>
        `                <img class="ba__img ${cls}" src="${v[0].src}" srcset="${srcset(v)}" sizes="(min-width: 760px) 46vw, 100vw" width="${v[v.length - 1].w}" height="${v[v.length - 1].h}" alt="${esc(alt)}" loading="lazy" decoding="async" />\n`;
      items +=
        `            <figure class="ba reveal">\n` +
        `              <div class="ba__frame">\n` +
        img(posle, "ba__img--posle", `Posle: ${p.opis}`) +
        img(pre, "ba__img--pre", `Pre: ${p.opis}`) +
        `                <span class="ba__tag ba__tag--pre" aria-hidden="true">Pre</span>\n` +
        `                <span class="ba__tag ba__tag--posle" aria-hidden="true">Posle</span>\n` +
        `                <span class="ba__handle" aria-hidden="true"></span>\n` +
        `                <input class="ba__range" type="range" min="0" max="100" value="50" aria-label="Pre i posle: ${esc(p.opis)}. Pomerite ulevo za fotografiju posle, udesno za fotografiju pre." />\n` +
        `              </div>\n` +
        `              <figcaption>${esc(p.opis)}</figcaption>\n` +
        `            </figure>\n`;
    }
    pairs =
      `\n          <section class="ba-section" aria-labelledby="pre-posle-h">\n` +
      `            <div class="ba-section__head reveal">\n` +
      `              <h3 id="pre-posle-h">Pre i posle</h3>\n` +
      `              <p>Prevucite preko fotografije da vidite razliku.</p>\n` +
      `            </div>\n` +
      `            <div class="ba-list">\n${items}            </div>\n` +
      `          </section>\n          `;
  }

  html = replaceBlock(html, "naslovna", hero, "index.html");
  html = replaceBlock(html, "pre-i-posle", pairs, "index.html");
  html = replaceBlock(html, "izdvojeni-radovi", work, "index.html");
  html = replaceBlock(html, "o-nama", about, "index.html");
  return replaceBlock(html, "ukupno", String(total), "index.html");
}

// ---------- SEO, crawlers, analytics ----------

/** The address written in the source pages; the build swaps it for the real public URL. */
export const SOURCE_URL = "https://profarb.vercel.app";

/** Public, indexable pages: these get a canonical URL and go into sitemap.xml. */
export const PUBLIC_PAGES = [
  { file: "index.html", loc: "/", deps: ["content/pocetna.json"] },
  { file: "farbanje-kuhinjskih-frontova/index.html", loc: "/farbanje-kuhinjskih-frontova/", deps: ["content/galerija.json"] },
  { file: "farbanje-medijapana/index.html", loc: "/farbanje-medijapana/", deps: ["content/galerija.json"] },
  { file: "restauracija-kuhinja/index.html", loc: "/restauracija-kuhinja/", deps: ["content/galerija.json"] },
  { file: "farbanje-namestaja/index.html", loc: "/farbanje-namestaja/", deps: ["content/galerija.json"] },
  { file: "farbanje-vrata/index.html", loc: "/farbanje-vrata/", deps: ["content/galerija.json"] },
  { file: "galerija.html", loc: "/galerija.html", deps: ["content/galerija.json"] },
  { file: "upit.html", loc: "/upit.html", deps: [] },
  { file: "politika-privatnosti.html", loc: "/politika-privatnosti.html", deps: [] },
];

/**
 * The public origin used in canonical URLs, Open Graph, robots.txt and the sitemap:
 * SITE_URL if it is an https address (a custom domain), else Vercel's production domain,
 * else profarb.vercel.app. Never a preview or localhost address.
 */
export function publicUrl(env = process.env) {
  for (const raw of [env.SITE_URL, env.VERCEL_PROJECT_PRODUCTION_URL && `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`]) {
    if (!raw) continue;
    let u;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    if (u.protocol === "https:") return u.origin;
  }
  return SOURCE_URL;
}

/** GA4 measurement id from GA_MEASUREMENT_ID: "" when unset (analytics off); a malformed value fails the build. */
export function gaMeasurementId(env = process.env) {
  const v = (env.GA_MEASUREMENT_ID || "").trim();
  if (!v) return "";
  if (!/^G-[A-Z0-9]{4,15}$/.test(v)) throw new Error(`GA_MEASUREMENT_ID "${v}" is not a GA4 measurement id (G-XXXXXXXXXX)`);
  return v;
}

/** Google Search Console verification, from GOOGLE_SITE_VERIFICATION (meta tag) and/or GOOGLE_SITE_VERIFICATION_FILE. */
export function searchConsole(env = process.env) {
  const meta = (env.GOOGLE_SITE_VERIFICATION || "").trim();
  const file = (env.GOOGLE_SITE_VERIFICATION_FILE || "").trim();
  if (meta && !/^[A-Za-z0-9_-]{10,100}$/.test(meta)) throw new Error("GOOGLE_SITE_VERIFICATION must be only the content value of the meta tag");
  if (file && !/^google[a-z0-9]{8,32}\.html$/.test(file)) throw new Error("GOOGLE_SITE_VERIFICATION_FILE must look like google1234567890abcdef.html");
  return { meta, file };
}

/** Whether AI *training* crawlers may fetch the site (AI_TRAINING_CRAWLERS=allow). Search crawlers are always allowed. */
export const allowAiTraining = (env = process.env) => (env.AI_TRAINING_CRAWLERS || "").trim().toLowerCase() === "allow";

// Crawlers that fetch pages to show them in search or AI answers, with a link back.
const SEARCH_BOTS = [
  "Googlebot", "Bingbot", "DuckDuckBot", "Applebot",
  "OAI-SearchBot", "ChatGPT-User",
  "Claude-SearchBot", "Claude-User",
  "PerplexityBot", "Perplexity-User",
];
// Crawlers (or robots.txt tokens) that collect content to train AI models. Blocking them
// does not affect Google Search, Bing, ChatGPT search, Claude search or Perplexity.
const TRAINING_BOTS = ["GPTBot", "ClaudeBot", "Google-Extended", "Applebot-Extended", "CCBot", "meta-externalagent", "Bytespider"];
const PRIVATE_PATHS = ["/admin/", "/api/"];

export function robotsTxt(base, { aiTraining = false } = {}) {
  const block = (agents, allow) =>
    agents.map((a) => `User-agent: ${a}`).join("\n") +
    "\n" +
    (allow ? ["Allow: /", ...PRIVATE_PATHS.map((p) => `Disallow: ${p}`)] : ["Disallow: /"]).join("\n") +
    "\n";
  return [
    "# robots.txt — generated by scripts/build.mjs, do not edit in dist/.",
    "# Every group repeats the private paths: a crawler follows only the most specific group naming it.",
    "",
    "# Search engines and AI search / answer crawlers",
    block(SEARCH_BOTS, true),
    `# AI training crawlers: ${aiTraining ? "allowed (AI_TRAINING_CRAWLERS=allow)" : "blocked (set AI_TRAINING_CRAWLERS=allow to allow)"}`,
    block(TRAINING_BOTS, aiTraining),
    "# Everyone else",
    block(["*"], true),
    `Sitemap: ${base}/sitemap.xml`,
    "",
  ].join("\n");
}

/** Last commit date of any of the files, or "" when git history is not available in full (e.g. a shallow clone). */
function lastModified(files) {
  try {
    const opts = { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] };
    if (execFileSync("git", ["rev-parse", "--is-shallow-repository"], opts).trim() !== "false") return "";
    if (execFileSync("git", ["status", "--porcelain", "--", ...files], opts).trim()) return ""; // uncommitted edits
    return execFileSync("git", ["log", "-1", "--format=%cI", "--", ...files], opts).trim();
  } catch {
    return "";
  }
}

export function sitemapXml(base, pages) {
  const urls = pages
    .map((p) => `  <url>\n    <loc>${esc(base + p.loc)}</loc>\n` + (p.lastmod ? `    <lastmod>${esc(p.lastmod)}</lastmod>\n` : "") + "  </url>\n")
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}</urlset>\n`;
}

// Section 8 of the privacy policy when GA_MEASUREMENT_ID is set: the same text plus the concrete details.
const ANALYTICS_PRIVACY_TEXT = `
          <h2>8. Kolačići i analitika</h2>
          <p>Sajt može koristiti kolačiće i slične tehnologije.</p>
          <p>Neophodne tehničke tehnologije mogu se koristiti radi pravilnog funkcionisanja i bezbednosti sajta.</p>
          <p>Ukoliko je Google Analytics aktiviran, koristi se za razumevanje načina na koji posetioci koriste sajt i za poboljšanje njegovog sadržaja i funkcionalnosti.</p>
          <p>Google Analytics se ne aktivira pre nego što posetilac da saglasnost putem obaveštenja o kolačićima, kada je takva saglasnost potrebna.</p>
          <p>Posetilac može odbiti analitičke kolačiće ili kasnije povući datu saglasnost putem opcije „Kolačići“ na sajtu.</p>
          <p>Više informacija: <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">policies.google.com/privacy</a></p>
          <p><strong>Google Analytics je aktiviran na ovom sajtu.</strong> Pre vaše saglasnosti ne učitava se nijedna Google skripta i ne postavlja se nijedan analitički kolačić. Ako prihvatite, Google (Google Ireland Limited, odnosno Google LLC) postavlja kolačiće <code>_ga</code> i <code>_ga_*</code>, sa rokom trajanja do 2 godine, i beleži posećene stranice, vreme posete, vrstu uređaja i pregledača i približnu lokaciju (grad ili državu). Google signali i personalizacija oglasa su isključeni. Vaš izbor pamti se u pregledaču 12 meseci; kada povučete saglasnost, analitički kolačići se brišu.</p>
          `;

/** Rewrites the public URL, and adds Search Console + the analytics loader where configured. */
export function applySeo(html, file, { base, ga, gscMeta }) {
  let out = html.replaceAll(SOURCE_URL, base);
  if (file === "index.html" && gscMeta) {
    out = out.replace("</title>", `</title>\n    <meta name="google-site-verification" content="${esc(gscMeta)}" />`);
  }
  if (ga) {
    out = out.replace("</head>", `  <script src="/consent.js" data-ga-id="${esc(ga)}" defer></script>\n  </head>`);
    if (file === "politika-privatnosti.html") {
      out = replaceBlock(out, "kolacici", ANALYTICS_PRIVACY_TEXT, file);
    }
  }
  return out;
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
  for (const f of ["styles.css", "main.js", "consent.js"]) {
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

  const base = publicUrl();
  const ga = gaMeasurementId();
  const gsc = searchConsole();
  const seo = { base, ga, gscMeta: gsc.meta };

  const rendered = {};
  for (const { file } of PUBLIC_PAGES) {
    let html = await readFile(path.join(ROOT, file), "utf8");
    if (file === "index.html") html = await renderHome(html, home, total);
    else if (file === "galerija.html") html = await renderGallery(html, cats);
    else html = await renderServicePage(html, file, cats);
    rendered[file] = html;
  }
  const pages = [];
  for (const [f, html] of Object.entries(rendered)) {
    const out = applySeo(html, f, seo);
    await mkdir(path.dirname(path.join(OUT, f)), { recursive: true });
    await writeFile(path.join(OUT, f), out);
    pages.push([f, out]);
  }
  await checkInlineScripts(pages);

  // Open Graph image: 1200×630 JPEG of the large homepage photo (shared links on Facebook, WhatsApp, Viber)
  const hero = await imagePath(home.naslovna.slika, "pocetna › naslovna");
  await sharp(hero.abs, { limitInputPixels: LIMITS.inputPixels })
    .rotate()
    .resize(1200, 630, { fit: "cover", position: "attention" })
    .jpeg({ quality: 82, mozjpeg: true })
    .toFile(path.join(OUT, "img/og.jpg"));

  // crawler files, served from the domain root
  await writeFile(path.join(OUT, "robots.txt"), robotsTxt(base, { aiTraining: allowAiTraining() }));
  await writeFile(
    path.join(OUT, "sitemap.xml"),
    sitemapXml(base, PUBLIC_PAGES.map((p) => ({ ...p, lastmod: lastModified([p.file, ...p.deps]) }))),
  );
  if (gsc.file) await writeFile(path.join(OUT, gsc.file), `google-site-verification: ${gsc.file}`);

  await copyCms();
  await checkInlineScripts([
    ["admin/index.html", await readFile(path.join(OUT, "admin/index.html"), "utf8")],
    ["admin/login/index.html", await readFile(path.join(OUT, "admin/login/index.html"), "utf8")],
  ]);

  const gen = await readdir(path.join(OUT, "img/gen")).catch(() => []);
  console.log(`Built dist/: ${cats.length} categories, ${total} gallery photos, ${gen.length} generated image files.`);
  console.log(
    `SEO: ${base} · analytics ${ga ? `on (${ga}, after consent)` : "off (GA_MEASUREMENT_ID not set)"}` +
      ` · Search Console ${gsc.meta || gsc.file ? "verification added" : "not set"}` +
      ` · AI training crawlers ${allowAiTraining() ? "allowed" : "blocked"}`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e instanceof ContentError ? `Content error — ${e.message}` : e);
    process.exit(1);
  });
}

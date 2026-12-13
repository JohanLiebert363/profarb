import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ContentError, esc, imagePath, parseGallery, parseHome, slug, slugFromTitle, srPhotos, text,
  PUBLIC_PAGES, SERVICE_PHOTOS, pickServicePhotos, SOURCE_URL, applySeo, gaMeasurementId, publicUrl, robotsTxt, searchConsole, sitemapXml } from "../scripts/build.mjs";

test("esc neutralises HTML", () => {
  assert.equal(esc(`"><script>alert('x')</script>&`), "&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;");
});

test("text: required, trimmed, length and control chars", () => {
  assert.equal(text("  a \n b ", "t"), "a b");
  assert.throws(() => text("", "t"), ContentError);
  assert.throws(() => text(42, "t"), ContentError);
  assert.throws(() => text("x".repeat(201), "t"), ContentError);
  assert.throws(() => text("a\u0000b", "t"), ContentError);
  assert.equal(text(undefined, "t", { optional: true }), "");
});

test("slug only allows safe ids", () => {
  assert.equal(slug("vrata-enterijer", "s"), "vrata-enterijer");
  for (const bad of ['x" onmouseover="a', "Kuhinje", "a--b", "-a", "a b", "š", "../x"]) {
    assert.throws(() => slug(bad, "s"), ContentError, bad);
  }
});

test("Serbian plural for photo counts", () => {
  const cases = { 1: "1 fotografija", 2: "2 fotografije", 4: "4 fotografije", 5: "5 fotografija", 11: "11 fotografija", 13: "13 fotografija", 21: "21 fotografija", 22: "22 fotografije", 112: "112 fotografija" };
  for (const [n, s] of Object.entries(cases)) assert.equal(srPhotos(Number(n)), s);
});

test("imagePath confines images to img/", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "profarb-"));
  const img = path.join(dir, "img");
  await mkdir(path.join(img, "uploads"), { recursive: true });
  await writeFile(path.join(img, "uploads", "ok.webp"), "x");
  await writeFile(path.join(dir, "secret.webp"), "x");
  await symlink(path.join(dir, "secret.webp"), path.join(img, "uploads", "link.webp"));

  assert.equal((await imagePath("/img/uploads/ok.webp", "w", img)).rel, "img/uploads/ok.webp");
  for (const bad of [
    "/img/../secret.webp",
    "/img/uploads/../../secret.webp",
    "/secret.webp",
    "https://evil.example/a.webp",
    "/img/uploads/ok.svg",
    "/img/uploads/ok.html",
    "/img//uploads/ok.webp",
    "/img/uploads/missing.webp",
    "/img/uploads/link.webp",
    "/img/uploads/ok.webp\" onerror=\"x",
    "",
    null,
  ]) {
    await assert.rejects(imagePath(bad, "w", img), ContentError, String(bad));
  }
});

test("parseGallery rejects bad structure", () => {
  const photo = { slika: "/img/a.webp", opis: "Opis" };
  const ok = { kategorije: [{ id: "a", naslov: "A", fotografije: [photo] }] };
  assert.equal(parseGallery(ok)[0].id, "a");
  assert.throws(() => parseGallery({}), ContentError);
  assert.throws(() => parseGallery({ kategorije: [] }), ContentError);
  assert.throws(() => parseGallery({ kategorije: [ok.kategorije[0], ok.kategorije[0]] }), /duplicate/);
  assert.throws(() => parseGallery({ kategorije: [{ id: "a", naslov: "A", fotografije: [{ slika: "/img/a.webp" }] }] }), ContentError);
  assert.throws(() => parseGallery({ kategorije: [{ id: "a", naslov: "A", fotografije: "x" }] }), ContentError);
});

test("parseHome needs exactly 4 featured works", () => {
  const p = { slika: "/img/a.webp", opis: "Opis", natpis: "Natpis" };
  assert.ok(parseHome({ naslovna: p, izdvojeni_radovi: [p, p, p, p], o_nama: p }));
  assert.throws(() => parseHome({ naslovna: p, izdvojeni_radovi: [p, p, p], o_nama: p }), ContentError);
  assert.throws(() => parseHome({ izdvojeni_radovi: [p, p, p, p], o_nama: p }), ContentError);
});

test("parseHome: before/after pairs are optional, complete and limited", () => {
  const p = { slika: "/img/a.webp", opis: "Opis", natpis: "Natpis" };
  const base = { naslovna: p, izdvojeni_radovi: [p, p, p, p], o_nama: p };
  assert.deepEqual(parseHome(base).preIPosle, []);
  const pair = { pre: "/img/a.webp", posle: "/img/b.webp", opis: "  Komoda   pre i posle " };
  const out = parseHome({ ...base, pre_i_posle: [pair] }).preIPosle;
  assert.equal(out.length, 1);
  assert.equal(out[0].opis, "Komoda pre i posle");
  assert.throws(() => parseHome({ ...base, pre_i_posle: "x" }), ContentError);
  assert.throws(() => parseHome({ ...base, pre_i_posle: [{ ...pair, posle: "" }] }), /both photos/);
  assert.throws(() => parseHome({ ...base, pre_i_posle: [{ ...pair, opis: "" }] }), ContentError);
  assert.throws(() => parseHome({ ...base, pre_i_posle: Array(7).fill(pair) }), /at most 6/);
});

test("a category without an id gets one from its name", () => {
  assert.equal(slugFromTitle("Vrata i enterijer"), "vrata-i-enterijer");
  assert.equal(slugFromTitle("Šank, đubrovnik & Žuto"), "sank-djubrovnik-zuto");
  assert.equal(slugFromTitle("!!!"), "kategorija");
  const photo = { slika: "/img/a.webp", opis: "Opis" };
  const out = parseGallery({
    kategorije: [
      { id: "kuhinje", naslov: "Kuhinje", fotografije: [photo] },
      { naslov: "Kuhinje", fotografije: [photo] },
      { id: "", naslov: "Nova kategorija", fotografije: [photo] },
    ],
  });
  assert.deepEqual(out.map((c) => c.id), ["kuhinje", "kuhinje-2", "nova-kategorija"]);
});

// ---------- SEO, crawlers, analytics ----------

const src = (f) => readFile(new URL(`../${f}`, import.meta.url), "utf8");

test("publicUrl: https SITE_URL, else the Vercel production domain, else profarb.vercel.app", () => {
  assert.equal(publicUrl({ SITE_URL: "https://farbanje.rs/" }), "https://farbanje.rs");
  assert.equal(publicUrl({ SITE_URL: "http://localhost:5600" }), SOURCE_URL);
  assert.equal(publicUrl({ VERCEL_PROJECT_PRODUCTION_URL: "profarb.example.app" }), "https://profarb.example.app");
  assert.equal(publicUrl({}), SOURCE_URL);
});

test("GA4 id and Search Console values are validated, never invented", () => {
  assert.equal(gaMeasurementId({}), "");
  assert.equal(gaMeasurementId({ GA_MEASUREMENT_ID: " G-AB12CD34EF " }), "G-AB12CD34EF");
  for (const bad of ["UA-1234-1", "G-", "G-ab12", 'G-1234"><script>']) {
    assert.throws(() => gaMeasurementId({ GA_MEASUREMENT_ID: bad }), Error, bad);
  }
  assert.deepEqual(searchConsole({}), { meta: "", file: "" });
  assert.equal(searchConsole({ GOOGLE_SITE_VERIFICATION: "aBc_123-xyzXYZ0987" }).meta, "aBc_123-xyzXYZ0987");
  assert.throws(() => searchConsole({ GOOGLE_SITE_VERIFICATION: '<meta name="x">' }));
  assert.throws(() => searchConsole({ GOOGLE_SITE_VERIFICATION_FILE: "../index.html" }));
});

/** Parses robots.txt into groups of { agents, rules }. */
function robotsGroups(txt) {
  const groups = [];
  let cur = null;
  for (const line of txt.split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean)) {
    const [k, ...rest] = line.split(":");
    const v = rest.join(":").trim();
    if (/^user-agent$/i.test(k)) {
      if (!cur || cur.rules.length) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(v);
    } else if (/^(allow|disallow)$/i.test(k)) cur.rules.push(`${k.toLowerCase()} ${v}`);
  }
  return groups;
}
const rulesFor = (txt, agent) => robotsGroups(txt).find((g) => g.agents.includes(agent))?.rules;

test("robots.txt: search crawlers allowed, private paths blocked in every group, training separate", () => {
  const txt = robotsTxt("https://x.rs");
  assert.match(txt, /^Sitemap: https:\/\/x\.rs\/sitemap\.xml$/m);
  for (const bot of ["*", "Googlebot", "OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"]) {
    assert.deepEqual(rulesFor(txt, bot), ["allow /", "disallow /admin/", "disallow /api/"], bot);
  }
  for (const bot of ["GPTBot", "ClaudeBot", "Google-Extended", "CCBot"]) assert.deepEqual(rulesFor(txt, bot), ["disallow /"], bot);
  const open = robotsTxt("https://x.rs", { aiTraining: true });
  assert.deepEqual(rulesFor(open, "GPTBot"), ["allow /", "disallow /admin/", "disallow /api/"]);
});

test("sitemap lists exactly the public pages, absolute, escaped, no admin", () => {
  const xml = sitemapXml("https://x.rs", PUBLIC_PAGES.map((p, i) => ({ ...p, lastmod: i ? "" : "2026-12-12T22:46:21+01:00" })));
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, [
    "https://x.rs/",
    "https://x.rs/farbanje-kuhinjskih-frontova/",
    "https://x.rs/farbanje-medijapana/",
    "https://x.rs/restauracija-kuhinja/",
    "https://x.rs/farbanje-namestaja/",
    "https://x.rs/farbanje-vrata/",
    "https://x.rs/galerija.html",
    "https://x.rs/upit.html",
    "https://x.rs/politika-privatnosti.html",
  ]);
  assert.equal((xml.match(/<lastmod>/g) || []).length, 1);
  assert.doesNotMatch(xml, /admin|api/);
});

test("every public page has its canonical URL, description, Open Graph and no noindex", async () => {
  for (const p of PUBLIC_PAGES) {
    const html = await src(p.file);
    assert.ok(html.includes(`<link rel="canonical" href="${SOURCE_URL}${p.loc}" />`), p.file);
    assert.ok(html.includes(`<meta property="og:url" content="${SOURCE_URL}${p.loc}" />`), p.file);
    assert.match(html, /<meta name="description" content="[^"]{50,160}" \/>/, p.file);
    assert.match(html, /<meta property="og:image" content="https:\/\/[^"]+" \/>/, p.file);
    assert.doesNotMatch(html, /noindex/, p.file);
  }
  const ld = (await src("index.html")).match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1];
  const graph = JSON.parse(ld)["@graph"];
  assert.equal(graph.find((n) => n["@type"] === "LocalBusiness").url, `${SOURCE_URL}/`);
});

test("applySeo swaps the URL and adds analytics / verification only when configured", async () => {
  const home = await src("index.html");
  const off = applySeo(home, "index.html", { base: "https://x.rs", ga: "", gscMeta: "" });
  assert.ok(!off.includes(SOURCE_URL));
  assert.ok(off.includes('<link rel="canonical" href="https://x.rs/" />'));
  assert.doesNotMatch(off, /consent\.js|googletagmanager|google-site-verification/);

  const on = applySeo(home, "index.html", { base: SOURCE_URL, ga: "G-AB12CD34EF", gscMeta: "tok_en1234567" });
  assert.match(on, /<script src="\/consent\.js" data-ga-id="G-AB12CD34EF" defer><\/script>\n  <\/head>/);
  assert.match(on, /<meta name="google-site-verification" content="tok_en1234567" \/>/);
  assert.doesNotMatch(on, /googletagmanager/); // Google's script loads only from consent.js, after consent

  const privacy = await src("politika-privatnosti.html");
  const pOff = applySeo(privacy, "politika-privatnosti.html", { base: SOURCE_URL, ga: "", gscMeta: "" });
  const pOn = applySeo(privacy, "politika-privatnosti.html", { base: SOURCE_URL, ga: "G-AB12CD34EF", gscMeta: "" });
  assert.match(pOff, /8\. Kolačići i analitika/);
  assert.doesNotMatch(pOff, /Google Analytics je aktiviran/);
  assert.match(pOn, /8\. Kolačići i analitika[\s\S]*Google Analytics je aktiviran[\s\S]*9\. Pravni osnov/);
});

test("public pages: unique titles and descriptions, one h1, valid JSON-LD, brand and area consistent", async () => {
  const titles = new Set();
  const descs = new Set();
  for (const p of PUBLIC_PAGES) {
    const html = await src(p.file);
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    const desc = html.match(/<meta name="description" content="([^"]+)"/)[1];
    assert.ok(!titles.has(title), `duplicate title: ${title}`);
    assert.ok(!descs.has(desc), `duplicate description on ${p.file}`);
    titles.add(title);
    descs.add(desc);
    assert.ok(title.length <= 70, `${p.file}: title is ${title.length} characters`);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${p.file}: exactly one h1`);
    assert.match(html, /<html lang="sr-Latn">/);
    for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      const ld = JSON.parse(m[1]); // throws on invalid JSON
      const nodes = ld["@graph"] || [ld];
      for (const n of nodes) {
        assert.ok(!("aggregateRating" in n) && !("review" in n) && !("openingHours" in n) && !("priceRange" in n) && !("geo" in n), `${p.file}: unverified schema field`);
        if (n["@type"] === "LocalBusiness") {
          assert.equal(n.name, "Profarb");
          assert.ok(!n.address || !n.address.streetAddress, "no street address");
        }
        if (n.areaServed) assert.equal(n.areaServed.name, "Beograd");
      }
    }
    assert.doesNotMatch(html, /Profesionalno<br \/>farbanje/, `${p.file}: old wordmark`);
  }
});

test("FAQ structured data matches the visible questions", async () => {
  const html = await src("farbanje-kuhinjskih-frontova/index.html");
  const visible = [...html.matchAll(/<summary>([^<]+)<\/summary>/g)].map((m) => m[1]);
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const faq = ld["@graph"].find((n) => n["@type"] === "FAQPage");
  assert.deepEqual(faq.mainEntity.map((q) => q.name), visible);
  assert.ok(visible.length >= 6);
});

test("internal links and #anchors on public pages point to files and ids that exist", async () => {
  const { stat } = await import("node:fs/promises");
  const root = new URL("../", import.meta.url);
  const pages = new Map();
  for (const p of PUBLIC_PAGES) pages.set(p.file, await src(p.file));
  const fileFor = (urlPath) => (urlPath.endsWith("/") ? urlPath.slice(1) + "index.html" : urlPath.slice(1)) || "index.html";
  for (const [file, html] of pages) {
    const base = new URL("https://site/" + file);
    for (const m of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      const raw = m[1];
      if (/^(https?:|mailto:|tel:|data:)/.test(raw) || raw.startsWith("/admin/")) continue;
      const u = new URL(raw, base);
      if (u.origin !== "https://site") continue;
      const target = fileFor(u.pathname);
      if (target === "consent.js" || target.startsWith("img/og") || target.startsWith("img/gen/")) continue; // made by the build
      const st = await stat(new URL(target, root)).catch(() => null);
      assert.ok(st && st.isFile(), `${file}: broken link ${raw}`);
      if (u.hash && pages.has(target)) {
        const id = decodeURIComponent(u.hash.slice(1));
        assert.ok(pages.get(target).includes(`id="${id}"`), `${file}: missing anchor ${raw}`);
      }
    }
  }
});

test("service pages pick photos from the gallery content", () => {
  const ph = (opis, i) => ({ slika: `/img/radovi/x${i}-1280.webp`, opis });
  const cats = [
    { id: "kuhinje", fotografije: Array.from({ length: 8 }, (_, i) => ph(`Kuhinja ${i}`, i)) },
    { id: "visoki-sjaj", fotografije: [ph("Roze front u visokom sjaju", 20), ph("Detalj drveta", 21)] },
  ];
  assert.equal(pickServicePhotos(cats, SERVICE_PHOTOS["farbanje-kuhinjskih-frontova/index.html"]).length, 6);
  assert.deepEqual(pickServicePhotos(cats, SERVICE_PHOTOS["restauracija-kuhinja/index.html"]).map((p) => p.opis), ["Kuhinja 6", "Kuhinja 7"]);
  assert.deepEqual(pickServicePhotos(cats, SERVICE_PHOTOS["farbanje-medijapana/index.html"]).map((p) => p.opis), ["Roze front u visokom sjaju"]);
  assert.deepEqual(pickServicePhotos([], SERVICE_PHOTOS["farbanje-medijapana/index.html"]), []);
});

test("service-page links preselect a choice that exists in the enquiry form", async () => {
  const form = await src("upit.html");
  for (const p of PUBLIC_PAGES) {
    for (const m of (await src(p.file)).matchAll(/upit\.html\?usluga=([a-z]+)/g)) {
      assert.ok(form.includes(`data-usluga="${m[1]}"`), `${p.file}: ?usluga=${m[1]}`);
    }
  }
});

test("business facts: PVC foil fronts are not accepted, no unverified eco/health claims, family team", async () => {
  for (const f of ["farbanje-kuhinjskih-frontova/index.html", "farbanje-medijapana/index.html", "restauracija-kuhinja/index.html"]) {
    assert.match(await src(f), /PVC folijom ne primamo za farbanje/, f);
  }
  for (const p of PUBLIC_PAGES) {
    const html = await src(p.file);
    assert.doesNotMatch(html, /ekološ|štetnih mirisa|netoksi|zdrav/i, p.file);
    assert.doesNotMatch(html, /(skid|uklan)\w* (PVC )?folij|folij\w* (se )?(može|mogu) (da se )?(skinu|ukloni|obnovi)/i, p.file);
  }
  assert.match(await src("index.html"), /porodični tim/);
  assert.match(await src("politika-privatnosti.html"), /porodični tim/);
});

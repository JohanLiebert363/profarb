import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ContentError, esc, imagePath, parseGallery, parseHome, slug, srPhotos, text } from "../scripts/build.mjs";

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

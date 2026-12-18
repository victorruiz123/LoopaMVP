// ─── Steg A med den allmänna produktsideläsningen (2026-12-17) ────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// Hela steget för en butik utan särskild panelläsare: sidan hämtas, identiteten prövas, bilderna kommer ur sidans egen produkt, och när de inte räcker läser webbläsaren den ritade sidan och galleriet.
// Fallen är de som mättes på riktiga butiker (Chilli: kategori i stället för produkt; Bolia och Furniturebox: miljöbild först i JSON-LD, packshot i galleriet). Inga nätanrop och inga betalda anrop:
// sidhämtningen, webbläsaren och bildvalet byts ut, och bildnedladdningen serveras av en låtsas-fetch som ger en vit produktbild för adresser med "pack" och en beige miljöbild för "miljo".

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

process.env.LOOPA_KANDIDATBILDER_DIR = mkdtempSync(path.join(tmpdir(), "loopa-produktsida-kb-"));
process.on("exit", () => rmSync(process.env.LOOPA_KANDIDATBILDER_DIR!, { recursive: true, force: true }));

const R = await import("../server/src/referensbild.js");
const L = await import("../server/src/lankbilder.js");
const S = await import("../server/src/sidlasare.js");
const { settReferensKontroll, glomBildtypsavgoranden } = await import("../server/src/candidateType.js");
settReferensKontroll((async (_b: Buffer, fam: string) => ({ typ: true, katalog: true, undertyp: null, motiv: fam })) as never);
const sharp = createRequire(new URL("../server/src/kandidatbild.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");

type Dom = import("../server/src/produktsida.js").DomBild;

const PACKSHOT = await sharp({ create: { width: 600, height: 450, channels: 3, background: { r: 255, g: 255, b: 255 } } })
  .composite([{ input: await sharp({ create: { width: 360, height: 170, channels: 3, background: { r: 190, g: 175, b: 155 } } }).png().toBuffer(), left: 120, top: 140 }])
  .jpeg()
  .toBuffer();
const MILJO = await sharp({ create: { width: 600, height: 450, channels: 3, background: { r: 205, g: 190, b: 165 } } })
  .composite([{ input: await sharp({ create: { width: 300, height: 140, channels: 3, background: { r: 120, g: 100, b: 85 } } }).png().toBuffer(), left: 150, top: 200 }])
  .jpeg()
  .toBuffer();

async function medFetch(fn: (hamtade: string[]) => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  const hamtade: string[] = [];
  globalThis.fetch = (async (u: unknown) => {
    hamtade.push(String(u));
    return new Response(/miljo/.test(String(u)) ? MILJO : PACKSHOT, { status: 200, headers: { "content-type": "image/jpeg" } });
  }) as unknown as typeof fetch;
  try {
    await fn(hamtade);
  } finally {
    globalThis.fetch = real;
  }
}

const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const kort = (model: string, extra: Partial<import("../server/src/referensbild.js").RefKandidat> = {}): import("../server/src/referensbild.js").RefKandidat => ({ brand: "Chilli", model, productType: "soffa", undertyp: null, sourceUrl: null, ...extra });
const produktsida = (url: string, namn: string, bilder: string[], extra = "") =>
  R.lasSida(`<html><head><title>${namn} | Chilli</title>${ld({ "@type": "Product", name: namn, brand: { "@type": "Brand", name: "Chilli" }, image: bilder })}${extra}</head><body><h1>${namn}</h1></body></html>`, url);

const bild = (o: Partial<Dom> & { src: string }): Dom => ({ alt: "", w: 626, h: 414, y: 380, nw: 560, href: null, forf: ["button.kf", "li.", "ul.m.n"], val: false, ...o });

beforeEach(() => {
  settReferensKontroll((async (_b: Buffer, fam: string) => ({ typ: true, katalog: true, undertyp: null, motiv: fam })) as never);
  glomBildtypsavgoranden();
  L.glomLankcache();
  R.settSidhamtare(null);
  R.settBildvaljare(async () => 0);
  S.settWebblasareForTest(null);
});

test("steg A: en kategorisida med modellens namn i adressen lämnar INGA bilder på andra modeller (Chillis Helsinki)", async () => {
  const url = "https://chilli.test/soffor/3-sits-soffa/helsinki-soffa-3-sits";
  const kategori = `<html><head><title>Helsinki 3-sits soffa - Köp billigt | Chilli</title>
    <meta property="og:image" content="https://cdn.test/pack-kategoribanner.jpg">
    ${ld({ "@type": "ItemList", itemListElement: ["Rossita", "Havana", "Valencia", "Elise"].map((n, i) => ({ "@type": "ListItem", position: i, name: `${n} 3-sits soffa`, image: { "@type": "ImageObject", url: `https://cdn.test/pack-${n}.jpg` } })) })}
    </head><body><h1>3 sits soffa</h1></body></html>`;
  R.settSidhamtare(async (u) => R.lasSida(kategori, u));
  await medFetch(async (hamtade) => {
    const t = await L.losFranLankar(kort("Helsinki"), [url], "j1");
    assert.equal(t, null, "en kategori är ingen produktsida");
    assert.deepEqual(hamtade, [], "inte en enda bild laddades ner — varken listans eller bannern");
  });
});

test("steg A: sidan säger rätt modell i titeln men rubriken är en kategori — ingen bild (omdirigering till '2-sits soffor')", async () => {
  const url = "https://soffadirekt.test/sv/artiklar/djursholm-3-sits-vitgra.html";
  R.settSidhamtare(async (u) => R.lasSida(`<html><head><title>DJURSHOLM 3-sits - Handla hos Chilli</title><meta property="og:image" content="https://cdn.test/pack-kategori.jpg"></head><body><h1>2-sits soffor</h1></body></html>`, u));
  await medFetch(async (hamtade) => {
    assert.equal(await L.losFranLankar(kort("Djursholm"), [url], "j2"), null);
    assert.deepEqual(hamtade, []);
  });
});

test("steg A: en sida vars JSON-LD bara har en miljöbild läses i webbläsaren, och galleriets packshot blir bilden — relaterade produkter och bilder utan bevis hämtas aldrig", async () => {
  const url = "https://chilli.test/soffor/3-sits-soffa/bryn-soffa-3-sits-beige";
  R.settSidhamtare(async (u) => produktsida(u, "Bryn Soffa 3-sits Beige", ["https://cdn.test/miljo-bryn-1.jpg"]));
  const dom: Dom[] = [
    bild({ src: "https://cdn.test/miljo-bryn-1.jpg", alt: "Bryn Soffa 3-sits - Beige" }),
    bild({ src: "https://cdn.test/pack-bryn-2.jpg", alt: "Bryn Soffa 3-sits - Beige" }),
    bild({ src: "https://cdn.test/pack-annan-torpo.jpg", alt: "Torpo 3-sits Stor Djup Soffa i Tyg", w: 286, h: 424, y: 2168, forf: ["div.r6", "article.vr"] }),
    bild({ src: "https://cdn.test/pack-gommen.jpg", alt: "Soffa i vardagsrum", w: 300, h: 300, y: 900, forf: ["div.nagot-helt-annat"] }),
  ];
  S.settWebblasareForTest(async (u) => ({ ...produktsida(u, "Bryn Soffa 3-sits Beige", ["https://cdn.test/miljo-bryn-1.jpg"]), dom }));
  await medFetch(async (hamtade) => {
    const t = await L.losFranLankar(kort("Bryn"), [url], "j3");
    assert.ok(t, "kortet ska få galleriets packshot");
    assert.equal(t.steg, "A");
    assert.equal(t.source, url);
    assert.ok(hamtade.some((h) => h.includes("pack-bryn-2")), "galleribilden hämtades");
    assert.ok(!hamtade.some((h) => h.includes("annan-torpo") || h.includes("gommen")), "en annan produkts bild och en bild utan bevis hämtades aldrig");
    assert.equal(hamtade.filter((h) => h.includes("miljo-bryn-1")).length, 1, "miljöbilden prövades en gång, inte om i andra omgången");
  });
});

test("steg A: utan webbläsare ger samma sida ingen bild (miljöbilden duger inte, och inget gissas)", async () => {
  const url = "https://chilli.test/soffor/3-sits-soffa/bryn-soffa-3-sits-beige";
  R.settSidhamtare(async (u) => produktsida(u, "Bryn Soffa 3-sits Beige", ["https://cdn.test/miljo-bryn-1.jpg"]));
  await medFetch(async () => {
    assert.equal(await L.losFranLankar(kort("Bryn"), [url], "j4"), null);
  });
});

test("steg A: bara bilder med en annan produkts namn i galleriet — ingen bild, även om webbläsaren ritar dem överst på sidan", async () => {
  const url = "https://chilli.test/soffor/3-sits-soffa/bryn-soffa-3-sits-beige";
  R.settSidhamtare(async (u) => produktsida(u, "Bryn Soffa 3-sits Beige", ["https://cdn.test/miljo-bryn-1.jpg"]));
  S.settWebblasareForTest(async (u) => ({ ...produktsida(u, "Bryn Soffa 3-sits Beige", ["https://cdn.test/miljo-bryn-1.jpg"]), dom: [bild({ src: "https://cdn.test/pack-torpo.jpg", alt: "Torpo 3-sits soffa" })] }));
  await medFetch(async (hamtade) => {
    assert.equal(await L.losFranLankar(kort("Bryn"), [url], "j5"), null);
    assert.ok(!hamtade.some((h) => h.includes("torpo")));
  });
});

test("steg A: galleribildens egen bildtext prövas mot kortets utförande — '3-sits soffa med divan' blir aldrig bilden åt en vanlig 3-sits", async () => {
  const url = "https://mio.test/p/dakota-3-sits-soffa/494715";
  R.settSidhamtare(async (u) => produktsida(u, "Dakota 3-sits soffa", ["https://cdn.test/miljo-dakota.jpg"]));
  S.settWebblasareForTest(async (u) => ({
    ...produktsida(u, "Dakota 3-sits soffa", ["https://cdn.test/miljo-dakota.jpg"]),
    dom: [bild({ src: "https://cdn.test/pack-dakota-divan.jpg", alt: "Dakota, 3-sits soffa med divan vänster" }), bild({ src: "https://cdn.test/pack-dakota-rak.jpg", alt: "Dakota - 3-sits soffa - Grå" })],
  }));
  await medFetch(async (hamtade) => {
    const t = await L.losFranLankar(kort("Dakota", { brand: "Mio", utforande: "3-sits" }), [url], "j6");
    assert.ok(t);
    assert.ok(!hamtade.some((h) => h.includes("divan")), "bilden vars bildtext säger divan hämtades aldrig");
    assert.ok(hamtade.some((h) => h.includes("pack-dakota-rak")));
  });
});

// --- Bilden: vit bakgrund, utklipp och trimning (kandidatbild.lokalVitProduktbild) -------------------------------------------------------------------------------------------------------

const { vitBakgrund } = await import("../server/src/vitBakgrund.js");
const KB = await import("../server/src/kandidatbild.js");

async function medBytes<T>(bytes: Buffer, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(bytes, { status: 200, headers: { "content-type": "image/png" } })) as unknown as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}
const grafil = (url: string) => path.join(process.env.LOOPA_KANDIDATBILDER_DIR!, path.basename(url));

test("vitBakgrund: ett genomskinligt utklipp där soffan fyller hela bredden (Bolias galleri) räknas som vitt — en beige miljöbild och en ogenomskinlig PNG gör det inte", async () => {
  const soffa = await sharp({ create: { width: 1024, height: 300, channels: 4, background: { r: 120, g: 110, b: 100, alpha: 1 } } }).png().toBuffer();
  const utklipp = await sharp({ create: { width: 1024, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: soffa, left: 0, top: 150 }]).png().toBuffer();
  assert.equal((await vitBakgrund(utklipp)).vit, true, "soffan nuddar bildens kanter, men bakgrunden är genomskinlig");
  const miljo = await sharp({ create: { width: 1024, height: 600, channels: 4, background: { r: 205, g: 190, b: 165, alpha: 1 } } }).composite([{ input: soffa, left: 0, top: 150 }]).png().toBuffer();
  assert.equal((await vitBakgrund(miljo)).vit, false, "ogenomskinlig beige vägg är ingen vit bakgrund");
});

test("vitBakgrund: en tätt beskuren soffa med bara två tomma hörn (Bolia Sepia) är ett utklipp — ett hål mitt i en ogenomskinlig bild är det inte", async () => {
  // Rundad soffa som fyller bildens bredd och nedre kant: de två övre hörnen är genomskinliga, de nedre är soffa.
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="322"><path d="M0 322 L0 60 L150 60 L150 0 L874 0 L874 60 L1024 60 L1024 322 Z" fill="#786e64"/></svg>');
  const tatt = await sharp(svg).png().toBuffer();
  assert.equal((await vitBakgrund(tatt)).vit, true, "genomskinliga övre hörn bevisar att bakgrunden saknas");
  // Foto med ett genomskinligt hål mitt i (till exempel ett fönster): hörnen är ogenomskinliga beige vägg.
  const hal = await sharp({ create: { width: 200, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const foto = await sharp({ create: { width: 1024, height: 600, channels: 4, background: { r: 205, g: 190, b: 165, alpha: 1 } } }).composite([{ input: hal, left: 400, top: 280, blend: "dest-out" }]).png().toBuffer();
  assert.equal((await vitBakgrund(foto)).vit, false, "ett hål mitt i bilden gör inte bakgrunden genomskinlig");
});

test("lokalVitProduktbild: en bred packshot på vitt trimmas och fyller kortets 4:3 — för en soffa, inte för en stol", async () => {
  const bred = await sharp({ create: { width: 1200, height: 461, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([{ input: await sharp({ create: { width: 1000, height: 300, channels: 3, background: { r: 120, g: 120, b: 125 } } }).png().toBuffer(), left: 100, top: 80 }])
    .png()
    .toBuffer();
  await medBytes(bred, async () => {
    const u = await KB.lokalVitProduktbild("https://cdn.test/bred-vit.png", "https://shop.test/p", true);
    assert.ok(u, "soffa: 3,3:1 efter trimningen ryms");
    const m = await sharp(grafil(u!)).metadata();
    assert.equal(m.width! / m.height!, 640 / 480, "kortets 4:3");
    assert.equal((await vitBakgrund(grafil(u!))).vit, true, "miniatyren klarar samma vitkontroll som originalet");
    assert.equal(await KB.lokalVitProduktbild("https://cdn.test/bred-vit-stol.png", "https://shop.test/p", false), null, "en stol är inte 3,3:1: bannerspärren gäller möbeln efter trimningen");
  });
});

test("lokalVitProduktbild: en bild som inte står mot vitt godkänns aldrig, hur lik en produktbild den är — och en jättestor vit bild förminskas innan den kontrolleras", async () => {
  const vagg = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 205, g: 190, b: 165 } } }).composite([{ input: await sharp({ create: { width: 300, height: 140, channels: 3, background: { r: 120, g: 100, b: 85 } } }).png().toBuffer(), left: 250, top: 250 }]).png().toBuffer();
  await medBytes(vagg, async () => assert.equal(await KB.lokalVitProduktbild("https://cdn.test/vagg.png", null, true), null));
  const stor = await sharp({ create: { width: 2656, height: 4000, channels: 3, background: { r: 255, g: 255, b: 255 } } }).composite([{ input: await sharp({ create: { width: 1800, height: 700, channels: 3, background: { r: 150, g: 120, b: 80 } } }).png().toBuffer(), left: 400, top: 1700 }]).jpeg().toBuffer();
  await medBytes(stor, async () => {
    const u = await KB.lokalVitProduktbild("https://cdn.test/stor.jpg", null, true);
    assert.ok(u);
    const m = await sharp(grafil(u!)).metadata();
    assert.deepEqual([m.width, m.height], [640, 480]);
    // Soffan (1800×700) fyller kortet efter trimningen: bredden av mittraden är till största delen möbel.
    const { data, info } = await sharp(grafil(u!)).greyscale().raw().toBuffer({ resolveWithObject: true });
    const rad = Math.floor(info.height / 2);
    let mork = 0;
    for (let x = 0; x < info.width; x++) if (data[rad * info.width + x] < 235) mork++;
    assert.ok(mork / info.width > 0.8, `soffan fyller bredden (${mork}/${info.width})`);
  });
});

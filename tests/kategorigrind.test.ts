// ─── Kategorigrinden: rätt SORTS möbel på modellkortet (2026-12-09) ──────────────────────────────────────────────────────────────────────────────────────────────────────
//
// Fältprov: kortet för Soffadirekt Stockholm (en soffa) visade en fåtölj. Märket och modellnamnet stämde — Soffadirekt säljer en Stockholm i flera kategorier, och sidans titel, adress och bildnamn
// nämner modellen oavsett vilken kategori bilden visar. Proven nedan bygger på just det läget: SAMMA märke och modell i två kategorier, där bara bildens innehåll skiljer dem åt.
//
// Inga nätanrop och inga betalda anrop: sidhämtning, jämförande val och bildomdöme byts ut (settSidhamtare, settBildvaljare, settReferensKontroll); nedladdningen serveras av en låtsas-fetch.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

process.env.LOOPA_KANDIDATBILDER_DIR = mkdtempSync(path.join(tmpdir(), "loopa-kategori-kb-"));
delete process.env.GEMINI_API_KEY;
process.on("exit", () => rmSync(process.env.LOOPA_KANDIDATBILDER_DIR!, { recursive: true, force: true }));

const R = await import("../server/src/referensbild.js");
const L = await import("../server/src/lankbilder.js");
const K = await import("../server/src/kategorigrind.js");
const CT = await import("../server/src/candidateType.js");
const KB = await import("../server/src/kandidatbild.js");
const { forberedGoogleBilder, valjGoogleBilder } = await import("../server/src/serpapi/bildrader.js");
const sharp = createRequire(new URL("../server/src/kandidatbild.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");

// Produktbild mot vit bakgrund (en beige "soffa" på vitt): bara sådana bilder får bli kortets bild (server/src/vitBakgrund.ts).
const JPEG = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } } })
  .composite([{ input: await sharp({ create: { width: 200, height: 150, channels: 3, background: { r: 190, g: 175, b: 155 } } }).png().toBuffer(), left: 100, top: 125 }])
  .jpeg()
  .toBuffer();
const lokal = (url: string) => `/api/kandidatbild/${createHash("sha1").update(url).digest("hex")}.jpg`;
/** Breda möbler (soffa, bord, säng) går originalvägen, som sparar under ett eget namn. */
const lokalBred = (url: string) => lokal(`original:${url}`);
/** Bilder ur butikssidor (steg A): originalet prövas mot vitt och trimmas till 4:3 (kandidatbild.lokalVitProduktbild). */
const lokalVit = (url: string) => lokal(`vit:${url}`);

/** Låtsasnätet: varje adress ger samma bild, och varje hämtning räknas. */
async function medFetch<T>(fn: (hamtade: string[]) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const hamtade: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    hamtade.push(String(input instanceof Request ? input.url : input));
    return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
  }) as unknown as typeof fetch;
  try {
    return await fn(hamtade);
  } finally {
    globalThis.fetch = real;
  }
}

type Omdome = { typ: boolean | null; katalog: boolean | null; undertyp: boolean | null; motiv?: string | null };
/** Bildomdömet per lokal adress: vad som SYNS på bilden, oberoende av vad titeln säger. Räknar anropen. */
function visar(per: Record<string, Omdome | string>, standard: Omdome | string = "soffa") {
  const anrop: string[] = [];
  CT.settReferensKontroll((async (_b: Buffer, fam: string, undertyp: string | null, adress: string): Promise<Omdome> => {
    anrop.push(adress);
    const v = per[adress] ?? standard;
    if (typeof v !== "string") return v;
    return { typ: v === fam, katalog: v === fam, undertyp: undertyp ? true : null, motiv: v };
  }) as never);
  return anrop;
}

const soffa = (brand: string, model: string, sourceUrl: string | null = null) => ({ brand, model, productType: "soffa", undertyp: null, sourceUrl });
const fatolj = (brand: string, model: string, sourceUrl: string | null = null) => ({ brand, model, productType: "fåtölj", undertyp: null, sourceUrl });

beforeEach(() => {
  CT.settReferensKontroll(null);
  CT.glomBildtypsavgoranden();
  L.glomLankcache();
  R.settSidhamtare(null);
  R.settBildvaljare(null);
  KB.slappKandidatbildsregister();
});

// ── Texten ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test("textDom: en text som entydigt säger en ANNAN kategori är fel; en som säger just den är rätt; flera eller inga kategorier säger ingenting", () => {
  const krav = K.kravFran({ brand: "Soffadirekt", model: "Stockholm", productType: "soffa" });
  assert.deepEqual(krav, { fam: "soffa", undertyp: null, bort: ["Soffadirekt", "Stockholm"] });
  assert.equal(K.textDom(krav, ["stockholm-fatolj-front"]), "fel", "filnamnet säger fåtölj");
  assert.equal(K.textDom(krav, ["Stockholm Armchair | Soffadirekt"]), "fel");
  assert.equal(K.textDom(krav, ["Stockholm 3-sits soffa | Soffadirekt"]), "ratt");
  assert.equal(K.textDom(krav, ["Soffor, fåtöljer och bord"]), "okant", "flera kategorier: ingen ledtråd");
  assert.equal(K.textDom(krav, ["Stockholm | Soffadirekt"]), "okant", "modellen nämns, kategorin inte");
  assert.equal(K.textDom(krav, [null, undefined, ""]), "okant");
  // En barstol är inte en matstol, och kategorin okänd ger ingenting att jämföra med.
  assert.equal(K.textDom({ fam: "stol", undertyp: "barstol" }, ["NORDVIKEN matstol"]), "fel");
  assert.equal(K.textDom({ fam: null, undertyp: null }, ["Stockholm fåtölj"]), "okant");
  // Undertypen bär sin egen familj.
  assert.deepEqual(K.kravFran({ productType: null, undertyp: "barstol" }), { fam: "stol", undertyp: "barstol", bort: [] });
});

test("märket och modellen är inget bevis om kategori: 'Soffadirekt' innehåller 'soffa' och 'Bordeaux' innehåller 'bord' — det var därför fåtöljen med butiksnamnet i titeln aldrig motsade en soffa", () => {
  const krav = K.kravFran({ brand: "Soffadirekt", model: "Stockholm", productType: "soffa" });
  // FÄLTPROVETS FALL: titeln bär butiksnamnet, som förut lästes som "soffa" och dolde fåtöljen.
  assert.deepEqual([...CT.familjerI("Stockholm fåtölj | Soffadirekt")].sort(), ["fatolj", "soffa"], "så såg det ut förut: båda kategorierna");
  assert.equal(K.textDom(krav, ["Stockholm fåtölj | Soffadirekt"]), "fel");
  assert.equal(K.textDom(krav, ["Stockholm | Soffadirekt"]), "okant", "butiksnamnet bekräftar ingen soffa längre");
  assert.equal(K.textDom(krav, ["Stockholm 3-sits soffa | Soffadirekt"]), "ratt");
  // Sajten som texten kommer från räknas inte heller (en annan butik med kategorin i namnet).
  assert.equal(K.textDom(K.kravFran({ brand: "Sits", model: "Impulse", productType: "fåtölj" }), ["Impulse | Sofabutiken"], ["https://www.sofabutiken.se/p/impulse"]), "okant");
  // Modellnamn med ett kategoriord i sig.
  const bordeaux = K.kravFran({ brand: "X", model: "Bordeaux", productType: "soffa" });
  assert.equal(K.textDom(bordeaux, ["bordeaux"]), "okant");
  assert.equal(R.arProduktsida("https://butik.se/produkter/bordeaux", soffa("X", "Bordeaux")), true, "förut: 'bord' i modellnamnet gjorde sidan till ett bord och avvisade den");
  assert.equal(R.arProduktsida("https://butik.se/produkter/bordeaux-fatolj", soffa("X", "Bordeaux")), false, "men en fåtölj med samma namn är fortfarande fel kategori");
  assert.equal(K.utanNamn("Stockholm fåtölj | Soffadirekt", ["Soffadirekt", "https://www.soffadirekt.se/x"]).trim(), "stockholm fatolj");
});

test("pickReferenceRows (steg C): en rad 'Stockholm fåtölj | Soffadirekt' avvisas åt en soffa trots butiksnamnet, och tas åt en fåtölj", async () => {
  const { pickReferenceRows } = await import("../server/src/externalImages.js");
  const rader = [
    { src: "https://t.test/1.jpg", alt: "Stockholm fåtölj | Soffadirekt", source: "Soffadirekt", page: "https://www.soffadirekt.se/produkt/stockholm" },
    { src: "https://t.test/2.jpg", alt: "Stockholm 3-sits soffa | Soffadirekt", source: "Soffadirekt", page: "https://www.soffadirekt.se/produkt/stockholm-3-sits-soffa" },
  ];
  assert.deepEqual(pickReferenceRows(rader, "Stockholm", "Soffadirekt", "soffa").map((r) => r.src), ["https://t.test/2.jpg"]);
  assert.deepEqual(pickReferenceRows(rader, "Stockholm", "Soffadirekt", "fåtölj").map((r) => r.src), ["https://t.test/1.jpg"]);
});

test("filnamnUr: filnamnet utan ändelse, avkodat; trasiga adresser ger tomt", () => {
  assert.equal(K.filnamnUr("https://cdn.test/media/Stockholm-F%C3%A5t%C3%B6lj-front.jpg?w=800"), "Stockholm-Fåtölj-front");
  assert.equal(K.filnamnUr("https://cdn.test/a/"), "a");
  assert.equal(K.filnamnUr("inte en adress"), "");
});

// ── Bildomdömet och grinden ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test("grindBild: bildens eget omdöme avgör, och osäkert betyder ingen bild — om inte texten säger rätt kategori", async () => {
  const krav = K.kravFran({ brand: "Soffadirekt", model: "Stockholm", productType: "soffa" });
  // Bildomdömet läser miniatyren från disk: riktiga filer att peka på.
  const fil = async (namn: string) => (await medFetch(() => KB.lokalKandidatbild(`https://cdn.test/gb/${namn}.jpg`)))!;
  // Rätt kategori på bilden.
  visar({}, "soffa");
  assert.equal((await K.grindBild(await fil("a"), krav)).ok, true);
  // En fåtölj på en soffas kort: fel, även när texten påstår soffa.
  visar({}, "fatolj");
  const fel = await K.grindBild(await fil("b"), krav, ["Stockholm 3-sits soffa"]);
  assert.equal(fel.ok, false);
  assert.match(fel.skal, /fatolj/);
  // Något annat än en möbel (logotyp, tygprov).
  visar({}, "annat");
  assert.equal((await K.grindBild(await fil("c"), krav)).ok, false);
  // Bilden gick inte att bedöma: bara en text som säger EN kategori, den rätta, räddar den.
  visar({}, { typ: null, katalog: null, undertyp: null });
  assert.equal((await K.grindBild(await fil("d"), krav, ["Stockholm 3-sits soffa"])).ok, true);
  assert.equal((await K.grindBild(await fil("e"), krav, ["Stockholm | Soffadirekt"])).ok, false, "texten nämner modellen men inte kategorin");
  assert.equal((await K.grindBild(await fil("f"), krav, ["Soffor, fåtöljer och bord"])).ok, false, "flera kategorier bekräftar ingen");
  assert.equal((await K.grindBild(await fil("g"), krav, ["Stockholm fåtölj"])).ok, false);
  // Kategorin okänd: inget att kontrollera mot.
  assert.equal((await K.grindBild(await fil("h"), { fam: null, undertyp: null })).ok, true);
  // Undertypen: en matstol på en barstols kort.
  visar({}, { typ: true, katalog: true, undertyp: false, motiv: "stol" });
  assert.equal((await K.grindBild(await fil("i"), { fam: "stol", undertyp: "barstol" })).ok, false);
});

// ── Det jämförande valet: Soffadirekt Stockholm ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const STOCKHOLM = [
  { src: "https://cdn.test/sd/a.jpg", titel: "Stockholm | Soffadirekt" }, // en FÅTÖLJ ur samma serie
  { src: "https://cdn.test/sd/b.jpg", titel: "Stockholm | Soffadirekt" }, // soffan
  { src: "https://cdn.test/sd/c.jpg", titel: "Stockholm | Soffadirekt" }, // soffan, annan vinkel
];

test("valjBland: väljer valet en FÅTÖLJ åt en soffa (samma namn, samma butik, titeln stämmer) avvisas den och valet görs om bland resten", async () => {
  const anrop = visar({ [lokal(STOCKHOLM[0].src)]: "fatolj" }, "soffa");
  const omgangar: number[] = [];
  R.settBildvaljare(async (_ctx, kand) => {
    omgangar.push(kand.length);
    return 0; // valet vill alltid ha den första i listan
  });
  const v = await medFetch(() => R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), STOCKHOLM));
  assert.equal(v?.index, 1, "soffan: den första bilden efter fåtöljen");
  assert.equal(v?.lokal, lokal(STOCKHOLM[1].src));
  assert.deepEqual(omgangar, [3, 2], "andra varvet väljer bland de två som är kvar");
  assert.deepEqual(anrop, [lokal(STOCKHOLM[0].src), lokal(STOCKHOLM[1].src)], "bara valets vinnare granskas, inte alla bilder");
});

test("valjBland: visar ALLA bilder fel kategori blir svaret ingen bild — aldrig en fåtölj åt en soffa", async () => {
  visar({}, "fatolj");
  let varv = 0;
  R.settBildvaljare(async () => (varv++, 0));
  const v = await medFetch(() => R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), STOCKHOLM));
  assert.equal(v, null);
  assert.equal(varv, 3, "högst tre varv");
});

test("valjBland: samma bild är rätt åt en fåtölj — grinden är en jämförelse mot kandidatens kategori, inte ett förbud mot fåtöljer", async () => {
  visar({}, "fatolj");
  R.settBildvaljare(async () => 0);
  const v = await medFetch(() => R.valjBland(R.valjCtx(fatolj("Soffadirekt", "Stockholm")), STOCKHOLM));
  assert.equal(v?.index, 0);
});

test("valjBland: säger valet 'ingen duger' är det slutgiltigt, och inget bildomdöme behövs; okänd kategori ger ingen kontroll (som förut)", async () => {
  const anrop = visar({}, "fatolj");
  R.settBildvaljare(async () => null);
  assert.equal(await medFetch(() => R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), STOCKHOLM)), null);
  assert.equal(anrop.length, 0);
  R.settBildvaljare(async () => 2);
  const okand = await medFetch(() => R.valjBland(R.valjCtx({ brand: "Soffadirekt", model: "Stockholm", productType: null, undertyp: null }), STOCKHOLM));
  assert.equal(okand?.index, 2, "ingen känd kategori: valets bild tas");
  assert.equal(anrop.length, 0);
});

test("valjBland: ett filnamn som entydigt säger en annan kategori sorteras bort INNAN bilden hämtas och når aldrig valet", async () => {
  visar({}, "soffa");
  let sett: string[] = [];
  R.settBildvaljare(async (_ctx, kand) => {
    sett = kand.map((k) => k.lokal);
    return 0;
  });
  const kallor = [
    { src: "https://cdn.test/sd/stockholm-fatolj-front.jpg", titel: "Stockholm | Soffadirekt" },
    { src: "https://cdn.test/sd/stockholm-3-sits-soffa.jpg", titel: "Stockholm | Soffadirekt" },
  ];
  const { v, hamtade } = await medFetch(async (hamtade) => ({ v: await R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), kallor), hamtade }));
  assert.deepEqual(sett, [lokal(kallor[1].src)]);
  assert.equal(v?.index, 1, "index pekar in i listan anroparen skickade, också när en bild före den föll bort");
  assert.ok(!hamtade.some((u) => u.includes("fatolj")), "fåtöljbilden hämtades inte ens");
});

test("valjBland: bilden går inte att bedöma (tidsgräns, belastning) — då räcker bara en text som säger kategorin, annars ingen bild", async () => {
  visar({}, { typ: null, katalog: null, undertyp: null });
  R.settBildvaljare(async () => 0);
  const utanText = await medFetch(() => R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), STOCKHOLM));
  assert.equal(utanText, null);
  const medText = await medFetch(() => R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), [{ src: "https://cdn.test/sd/z.jpg", titel: "Stockholm 3-sits soffa | Soffadirekt" }]));
  assert.equal(medText?.index, 0);
});

test("valjBland: i marknadsläget räknas annonsens titel inte som bevis (kategorirader), men bildomdömet gäller lika", async () => {
  visar({ [lokal("https://cdn.test/m/a.jpg")]: "fatolj" }, "soffa");
  R.settBildvaljare(async () => 0);
  const kallor = [
    { src: "https://cdn.test/m/a.jpg", titel: "Möbler - Soffor | Auctionet" },
    { src: "https://cdn.test/m/b.jpg", titel: "Möbler - Soffor | Auctionet" },
  ];
  const v = await medFetch(() => R.valjBland(R.valjCtx(soffa("Hjort Knudsen", "BERNBY"), { marknad: true }), kallor));
  assert.equal(v?.index, 1);
});

// ── Instruktionen ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test("valjSystemPrompt: kategorin står först, förbudslistan är de ANDRA kategorierna (aldrig den egna), och undertypen förklaras", () => {
  const p = R.valjSystemPrompt(R.valjCtx(soffa("Soffadirekt", "Stockholm")));
  assert.match(p, /KATEGORIN ÄR DET VIKTIGASTE/);
  assert.match(p, /en soffa \(inte en fåtölj, en stol, ett bord, en säng, ett tillbehör/);
  assert.doesNotMatch(p, /en soffa \(inte en soffa/, "förut: 'en soffa (inte en soffa, ett bord …)'");
  assert.match(p, /Visar en bild en fåtölj, en stol, ett bord eller en säng som huvudmotiv är den FEL/);
  assert.match(p, /Soffadirekt Stockholm, en soffa/);
  const f = R.valjSystemPrompt(R.valjCtx(fatolj("Sits", "Impulse")));
  assert.match(f, /en fåtölj \(inte en soffa, en stol, ett bord, en säng/);
  assert.doesNotMatch(f, /en fåtölj \(inte en fåtölj/);
  const b = R.valjSystemPrompt(R.valjCtx({ brand: "IKEA", model: "NORDVIKEN", productType: "stol", undertyp: "barstol", sourceUrl: null }));
  assert.match(b, /en barstol \(inte en fåtölj, en soffa, ett bord, en säng/);
  assert.match(b, /BARSTOL \(bänkhöjdsstol\)/, "undertypens förklaring: en matstol är inte en barstol");
  // Okänd kategori: som förut.
  const o = R.valjSystemPrompt(R.valjCtx({ brand: "X", model: "Y", productType: null, undertyp: null, sourceUrl: null }));
  assert.doesNotMatch(o, /KATEGORIN ÄR DET VIKTIGASTE/);
  assert.match(o, /\(inte en soffa, ett bord, ett tillbehör/);
});

// ── Sidan ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test("sidanArFelKategori: titel, adress och brödsmula som entydigt säger en annan kategori avvisar sidan; nämns flera, eller ingen, avgör bilden", () => {
  const c = soffa("Soffadirekt", "Stockholm");
  const sida = (titel: string, extra = "") => R.lasSida(`<html><head><title>${titel}</title>${extra}</head></html>`, "https://www.soffadirekt.se/produkt/stockholm");
  assert.equal(R.sidanArFelKategori(c, sida("Stockholm fåtölj | Soffadirekt")), true);
  assert.equal(R.sidanArFelKategori(c, sida("Stockholm 3-sits soffa | Soffadirekt")), false);
  assert.equal(R.sidanArFelKategori(c, sida("Stockholm | Soffadirekt")), false, "ingen kategori i titeln");
  assert.equal(R.sidanArFelKategori(c, sida("Soffor, fåtöljer och bord | Soffadirekt")), false);
  // Brödsmulan i sidans strukturerade data: "Hem > Fåtöljer > Stockholm".
  const brod = (nivaer: string[]) =>
    sida("Stockholm | Soffadirekt", `<script type="application/ld+json">${JSON.stringify({ "@type": "BreadcrumbList", itemListElement: nivaer.map((name, i) => ({ "@type": "ListItem", position: i + 1, name })) })}</script>`);
  assert.equal(R.sidanArFelKategori(c, brod(["Hem", "Fåtöljer", "Stockholm"])), true);
  assert.equal(R.sidanArFelKategori(c, brod(["Hem", "Soffor", "Stockholm"])), false);
  // Produktens eget namn och kategori i JSON-LD.
  const prod = sida("Stockholm | Soffadirekt", `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: "Stockholm Armchair", category: "Armchairs" })}</script>`);
  assert.equal(R.sidanArFelKategori(c, prod), true);
  // Annonssidor: titeln räknas inte, sökvägen gör det.
  const annons = R.lasSida(`<html><head><title>Möbler - Fåtölj | Auctionet</title></head></html>`, "https://auctionet.com/sv/1/soffa-hjort-knudsen");
  assert.equal(R.sidanArFelKategori(c, annons, false), false);
  assert.equal(R.sidanArFelKategori(soffa("Hjort Knudsen", "X"), R.lasSida("<html></html>", "https://auctionet.com/sv/1/fatolj-hjort-knudsen"), false), true);
});

test("lasSida: bilder ur produkter som sidan bara PEKAR PÅ (relaterade, liknande) räknas inte som sidans egna", () => {
  const ld = {
    "@type": "Product",
    name: "Stockholm 3-sits soffa",
    image: ["https://cdn.test/soffa.jpg"],
    isRelatedTo: { "@type": "Product", name: "Stockholm fåtölj", image: "https://cdn.test/fatolj.jpg" },
    isSimilarTo: [{ "@type": "Product", name: "Annan", image: "https://cdn.test/annan.jpg" }],
  };
  const s = R.lasSida(`<html><head><title>x</title><script type="application/ld+json">${JSON.stringify(ld)}</script></head></html>`, "https://www.soffadirekt.se/produkt/stockholm");
  assert.deepEqual(s.bilder, ["https://cdn.test/soffa.jpg"]);
  assert.deepEqual(s.jsonldTyp, ["Stockholm 3-sits soffa"]);
});

// ── Steg L: länkarna AI-läget gav ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test("steg L: produktsidan har både fåtöljens och soffans bild — den som visar en fåtölj väljs aldrig åt soffan, även när valet vill ha den", async () => {
  const lank = "https://www.soffadirekt.se/produkt/stockholm";
  const fotolj = "https://cdn.test/sd/stockholm-1.jpg";
  const soffbild = "https://cdn.test/sd/stockholm-2.jpg";
  R.settSidhamtare(async (url) => R.lasSida(`<html><head><title>Stockholm | Soffadirekt</title><meta property="og:image" content="${fotolj}"><meta name="twitter:image" content="${soffbild}"></head></html>`, url));
  visar({ [lokalVit(fotolj)]: "fatolj", [lokalVit(soffbild)]: "soffa" });
  R.settBildvaljare(async () => 0);
  const t = await medFetch(() => L.losFranLankar(soffa("Soffadirekt", "Stockholm", lank), [lank], "job-k1"));
  assert.equal(t?.steg, "A");
  assert.equal(t?.url, lokalVit(soffbild), "soffan, inte fåtöljen");
});

test("steg L: en produktsida som i titeln eller brödsmulan gäller modellens ANDRA kategori avvisas — soffan får ingen bild härifrån", async () => {
  const lank = "https://www.soffadirekt.se/produkt/stockholm";
  R.settSidhamtare(async (url) => R.lasSida(`<html><head><title>Stockholm fåtölj | Soffadirekt</title><meta property="og:image" content="https://cdn.test/sd/f.jpg"></head></html>`, url));
  visar({}, "soffa"); // bilden SER ut som en soffa, men sidan säger fåtölj: sidan avvisas före bilden
  R.settBildvaljare(async () => 0);
  assert.equal(await medFetch(() => L.losFranLankar(soffa("Soffadirekt", "Stockholm", lank), [lank], "job-k2")), null);
  // Samma sida är rätt åt fåtöljen.
  R.settBildvaljare(async () => 0);
  visar({}, "fatolj");
  const f = await medFetch(() => L.losFranLankar(fatolj("Soffadirekt", "Stockholm", lank), [lank], "job-k3"));
  assert.equal(f?.steg, "A");
});

test("steg L: en annons (M) vars bilder visar fel kategori ger ingen bild åt modellen", async () => {
  const lank = "https://www.tradera.com/item/340751/1/bernby-hjort-knudsen";
  R.settSidhamtare(async (url) => R.lasSida(`<html><head><title>BERNBY Hjort Knudsen</title><meta property="og:image" content="https://cdn.test/t/1.jpg"></head></html>`, url));
  visar({}, "fatolj");
  R.settBildvaljare(async () => 0);
  assert.equal(await medFetch(() => L.losFranLankar(soffa("Hjort Knudsen", "BERNBY"), [lank], "job-k4")), null);
});

// ── Bildtestets Googlerader ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const tagg = (id: string, alt: string, original: string, kalla: string) =>
  `<img id="${id}" alt="${alt}"><script>var d=["https://encrypted-tbn0.gstatic.com/images?q\\u003dtbn:${id}",120,120,"${original}",800,600,"${kalla}"];</script>` +
  `<script>sn._setImageSrc('${id}','data:image/jpeg;base64,${Buffer.from(id).toString("base64")}');</script>`;

test("bildtestet: Googles rad för 'Stockholm | Soffadirekt' kan vara fåtöljen — den granskas, och nästa rad med soffan tas", async () => {
  const o1 = "https://cdn.test/g/stockholm-a.jpg";
  const o2 = "https://cdn.test/g/stockholm-b.jpg";
  const html =
    `<html><body><h2>Soffadirekt Stockholm</h2>` +
    tagg("g1", "Stockholm | Soffadirekt", o1, "https://www.soffadirekt.se/produkt/stockholm-a") +
    tagg("g2", "Stockholm | Soffadirekt", o2, "https://www.soffadirekt.se/produkt/stockholm-b") +
    `</body></html>`;
  const answer = "1. Soffadirekt Stockholm (soffa) — hög säkerhet";
  await forberedGoogleBilder(answer, "https://raw.test/kat1", (async () => new Response(html, { status: 200 })) as unknown as typeof fetch);
  visar({ [lokalBred(o1)]: "fatolj", [lokalBred(o2)]: "soffa", [lokal(o1)]: "fatolj", [lokal(o2)]: "soffa" });
  const valda = await medFetch(() => valjGoogleBilder("prov-kat1", answer, [{ brand: "Soffadirekt", model: "Stockholm", productType: "soffa" }]));
  assert.equal(valda.get("Stockholm")?.source, "https://www.soffadirekt.se/produkt/stockholm-b");
});

test("bildtestet: visar ingen av raderna rätt kategori får modellen ingen bild", async () => {
  const o1 = "https://cdn.test/g2/stockholm-a.jpg";
  const html = `<html><body><h2>Soffadirekt Stockholm</h2>${tagg("h1", "Stockholm | Soffadirekt", o1, "https://www.soffadirekt.se/produkt/stockholm-a")}</body></html>`;
  const answer = "1. Soffadirekt Stockholm (soffa) — hög säkerhet; andra raden";
  await forberedGoogleBilder(answer, "https://raw.test/kat2", (async () => new Response(html, { status: 200 })) as unknown as typeof fetch);
  visar({}, "fatolj");
  const valda = await medFetch(() => valjGoogleBilder("prov-kat2", answer, [{ brand: "Soffadirekt", model: "Stockholm", productType: "soffa" }]));
  assert.equal(valda.size, 0);
});

// ── Registret ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

test("registret: poster från före kategorigrinden (register.v5.json) gäller inte längre; nya skrivs till register.v8.json", async () => {
  const dir = process.env.LOOPA_KANDIDATBILDER_DIR!;
  mkdirSync(dir, { recursive: true });
  const url = await medFetch(() => KB.lokalKandidatbild("https://cdn.test/reg/a.jpg"));
  assert.ok(url, "en riktig miniatyr att peka på");
  writeFileSync(path.join(dir, "register.v5.json"), JSON.stringify({ "soffadirekt|stockholm|g:soffa": url }));
  KB.slappKandidatbildsregister();
  assert.equal(await KB.registreradKandidatbild("Soffadirekt", "Stockholm", "g:soffa"), null, "den gamla posten är glömd");
  await KB.registreraKandidatbilder([{ brand: "Soffadirekt", model: "Stockholm", typ: "g:soffa", url: url! }]);
  KB.slappKandidatbildsregister();
  assert.equal(await KB.registreradKandidatbild("Soffadirekt", "Stockholm", "g:soffa"), url);
  assert.equal(await KB.registreradKandidatbild("Soffadirekt", "Stockholm", "g:fatolj"), null, "soffans bild är inte fåtöljens: kategorin är med i nyckeln");
});

test("nödbromsen: LOOPA_KATEGORIGRIND=0 stänger av grinden (bilden som valet tog släpps igenom), och på igen ger den fulla kontrollen", async () => {
  visar({}, "fatolj");
  R.settBildvaljare(async () => 0);
  process.env.LOOPA_KATEGORIGRIND = "0";
  try {
    const av = await medFetch(() => R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), STOCKHOLM));
    assert.equal(av?.index, 0, "avstängd: valets första bild, som före grinden");
  } finally {
    delete process.env.LOOPA_KATEGORIGRIND;
  }
  assert.equal(await medFetch(() => R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), STOCKHOLM)), null, "påslagen: fåtöljerna avvisas");
});

test("fotpall och pall räknas som en annan möbel än soffa, men en fåtölj med fotpall är en fåtölj", () => {
  assert.equal(CT.typfamilj("fotpall"), "stol");
  assert.equal(CT.typfamilj("Fåtölj med fotpall"), "fatolj");
});

test("sidor om en annan möbeltyp eller en annan modell blir inte ett korts sida (fältfallet Djursholm 2026-12-11)", () => {
  const bas = "https://www.soffadirekt.se/sv/artiklar/";
  const lankar = ["djursholm-fatolj-beige", "portofino-3-sitssoffa-beige", "sandhamn-fotpall-ljusgra", "vaxholm-3-sits-sammet-ljusgra"].map((n) => `${bas}${n}.html`);
  const modeller = ["Djursholm", "Portofino", "Sandhamn", "Vaxholm"];
  const kat = L.lankarIKategorin(lankar, "soffa", ["SoffaDirekt", ...modeller]);
  assert.deepEqual(kat, [lankar[1], lankar[3]]);
  assert.deepEqual(L.lankarForKort(kat, "Djursholm", modeller), []);
  assert.deepEqual(L.lankarForKort(kat, "Portofino", modeller), [lankar[1]]);
});

// ── Vit bakgrund (vitBakgrund.ts) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const VB = await import("../server/src/vitBakgrund.js");

test("vitBakgrund: produktbild mot vitt (och genomskinlig png) är vit; miljöbild, beige vägg och svart bakgrund är det inte", async () => {
  const sofa = await sharp({ create: { width: 220, height: 120, channels: 3, background: { r: 190, g: 175, b: 155 } } }).png().toBuffer();
  const pa = (bg: { r: number; g: number; b: number }) =>
    sharp({ create: { width: 400, height: 400, channels: 3, background: bg } }).composite([{ input: sofa, left: 90, top: 140 }]).jpeg().toBuffer();
  assert.equal((await VB.vitBakgrund(await pa({ r: 255, g: 255, b: 255 }))).vit, true, "vit bakgrund");
  assert.equal((await VB.vitBakgrund(await pa({ r: 247, g: 247, b: 247 }))).vit, true, "nästan vit (skuggfri studio) duger");
  assert.equal((await VB.vitBakgrund(await pa({ r: 205, g: 188, b: 172 }))).vit, false, "beige vägg");
  assert.equal((await VB.vitBakgrund(await pa({ r: 0, g: 0, b: 0 }))).vit, false, "svart bakgrund");
  assert.equal((await VB.vitBakgrund(await pa({ r: 220, g: 220, b: 220 }))).vit, false, "grå vägg");
  const genomskinlig = await sharp({ create: { width: 400, height: 400, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: sofa, left: 90, top: 140 }]).png().toBuffer();
  assert.equal((await VB.vitBakgrund(genomskinlig)).vit, true, "genomskinlig bakgrund visas mot vitt");
  // Miljöbild: möbeln fyller hela bilden, ramen är mörk/färgad.
  const miljo = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 80, g: 110, b: 70 } } }).composite([{ input: sofa, left: 90, top: 140 }]).jpeg().toBuffer();
  assert.equal((await VB.vitBakgrund(miljo)).vit, false, "miljöbild");
  assert.equal((await VB.vitBakgrund(Buffer.from("inte en bild"))).vit, false, "går inte att läsa: hellre ingen bild");
  // Fältprov 2026-12-16: en vit soffa på svart bakgrund, i en kvadrat med vit kant (en miniatyr av ett genomskinligt original). Ramen är vit, men bilden har en bakgrund.
  const vitSofa = await sharp({ create: { width: 160, height: 90, channels: 3, background: { r: 235, g: 232, b: 226 } } }).png().toBuffer();
  const svartRuta = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([{ input: await sharp({ create: { width: 230, height: 330, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer(), left: 85, top: 35 }, { input: vitSofa, left: 120, top: 160 }])
    .jpeg()
    .toBuffer();
  assert.equal((await VB.vitBakgrund(svartRuta)).vit, false, "vit ram runt en svart bakgrundsruta");
  // En svart soffa som fyller sin rektangel på vit bakgrund är en produktbild och ska inte falla.
  const svartSofa = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([{ input: await sharp({ create: { width: 300, height: 130, channels: 3, background: { r: 25, g: 25, b: 25 } } }).png().toBuffer(), left: 50, top: 130 }])
    .jpeg()
    .toBuffer();
  assert.equal((await VB.vitBakgrund(svartSofa)).vit, true, "svart soffa på vitt duger");
});

test("valjBland: en bild med bakgrund (miljöbild, beige vägg) kommer aldrig förbi; vit bakgrund gör det; nödbromsen LOOPA_VIT_BAKGRUND=0 släpper igenom", async () => {
  visar({});
  R.settBildvaljare(async () => 0);
  const kallor = [{ src: "https://cdn.test/vit/a.jpg", titel: "Stockholm soffa | Soffadirekt" }];
  const beige = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 205, g: 188, b: 172 } } })
    .composite([{ input: await sharp({ create: { width: 220, height: 120, channels: 3, background: { r: 190, g: 175, b: 155 } } }).png().toBuffer(), left: 90, top: 140 }])
    .jpeg()
    .toBuffer();
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(beige, { status: 200, headers: { "content-type": "image/jpeg" } })) as unknown as typeof fetch;
  try {
    assert.equal(await R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), kallor), null, "beige bakgrund avvisas");
    process.env.LOOPA_VIT_BAKGRUND = "0";
    assert.ok(await R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), kallor), "nödbromsen: släpps igenom");
  } finally {
    delete process.env.LOOPA_VIT_BAKGRUND;
    globalThis.fetch = real;
  }
  assert.ok(await medFetch(() => R.valjBland(R.valjCtx(soffa("Soffadirekt", "Stockholm")), [{ src: "https://cdn.test/vit/b.jpg", titel: "Stockholm soffa | Soffadirekt" }])), "vit bakgrund duger");
});

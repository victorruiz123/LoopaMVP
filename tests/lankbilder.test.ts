// ─── Steg L: kortbilder ur länkarna AI-läget gav (2026-12-09) ───────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// Inga nätanrop och inga betalda anrop: sidhämtningen och det jämförande valet byts ut (settSidhamtare, settBildvaljare) och bildnedladdningen serveras av en låtsas-fetch.
// Länkarna och namnen i proven är de riktiga ur de sparade svaren (server/data/serpapi-log, 2026-11-25): Mio, Hjort Knudsen och IKEA.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

process.env.LOOPA_KANDIDATBILDER_DIR = mkdtempSync(path.join(tmpdir(), "loopa-lankbild-kb-"));
delete process.env.LOOPA_AIMODE_MARKNADSLANK;
process.on("exit", () => rmSync(process.env.LOOPA_KANDIDATBILDER_DIR!, { recursive: true, force: true }));

const R = await import("../server/src/referensbild.js");
const L = await import("../server/src/lankbilder.js");
const { settReferensKontroll, glomBildtypsavgoranden } = await import("../server/src/candidateType.js");
/** Bildomdömet (kategorigrinden, kategorigrind.ts): som standard visar varje bild precis den kategori som efterfrågas. Proven längre ned sätter egna svar där kategorin är själva poängen. */
const RATT_KATEGORI = async (_b: Buffer, fam: string) => ({ typ: true, katalog: true, undertyp: null, motiv: fam });
settReferensKontroll(RATT_KATEGORI as never);

const { medMarknadslank, MARKNADSLANK_TILLAGG } = await import("../server/src/serpapi/lankfraga.js");
const { PROMPT } = await import("../server/src/serpapi/prompts.js");
const { pickModelPage } = await import("../server/src/externalIdentify.js");
const sharp = createRequire(new URL("../server/src/kandidatbild.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");

// Produktbild mot vit bakgrund (en beige "möbel" på vitt, 4:3 — en stol är inte bredare, se kandidatbild.lokalVitProduktbild): bara sådana bilder får bli kortets bild (server/src/vitBakgrund.ts).
const JPEG = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } } })
  .composite([{ input: await sharp({ create: { width: 200, height: 150, channels: 3, background: { r: 190, g: 175, b: 155 } } }).png().toBuffer(), left: 100, top: 125 }])
  .jpeg()
  .toBuffer();
const lokal = (url: string) => `/api/kandidatbild/${createHash("sha1").update(url).digest("hex")}.jpg`;
/** Breda möbler (soffa, bord, säng) går originalvägen, som sparar under ett eget namn. */
const lokalBred = (url: string) => lokal(`original:${url}`);
/** Bilder ur butikssidor (steg A) går vit-produktbildsvägen: originalet kontrolleras mot vit bakgrund och trimmas till kortets 4:3 (kandidatbild.lokalVitProduktbild). `Bred`: soffa, bord, säng. */
const lokalVit = (url: string) => lokal(`vit:${url}`);
const lokalVitSmal = (url: string) => lokal(`vits:${url}`);
async function medFetch(fn: () => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } })) as unknown as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
}
const soffa = (brand: string, model: string, sourceUrl: string | null = null): import("../server/src/referensbild.js").RefKandidat => ({ brand, model, productType: "soffa", undertyp: null, sourceUrl });
const fatolj = (brand: string, model: string, sourceUrl: string | null = null): import("../server/src/referensbild.js").RefKandidat => ({ brand, model, productType: "fåtölj", undertyp: null, sourceUrl });
const stol = (brand: string, model: string, sourceUrl: string | null = null): import("../server/src/referensbild.js").RefKandidat => ({ brand, model, productType: "stol", undertyp: null, sourceUrl });

/** En sida som den läses ur HTML: titel och bilder (og:image). */
const sida = (titel: string, ...bilder: string[]) => (url: string) => R.lasSida(`<html><head><title>${titel}</title>${bilder.map((b) => `<meta property="og:image" content="${b}">`).join("")}</head></html>`, url);

beforeEach(() => {
  settReferensKontroll(RATT_KATEGORI as never);
  glomBildtypsavgoranden();
  L.glomLankcache();
  R.settSidhamtare(null);
  R.settBildvaljare(null);
});

// De riktiga länkarna ur svar 5, 4 och 2 (markdownens "/-" i skiljetecknen och procentkodade åäö ingår).
const MIO = [
  "https://www.mio.se/p/skaft%C3%B6-b%C3%A4ddsoffa-3-sits-med-flyttbar-sch%C3%A4slong/32641?id=M1820327",
  "https://www.mio.se/soffor-och-fatoljer/baddsoffor",
  "https://www.mio.se/p/%C3%B6land-b%C3%A4ddsoffa-med-sch%C3%A4slong-h%C3%B6ger/885636?ck_x=1",
  "https://www.mio.se/p/sando-baddsoffa-3-sits-med-flyttbar-schaslong/32716?id=M1802439",
  "https://www.mio.se/p/skaft%C3%B6/-b%C3%A4ddsoffa/-3/-sits/-med/-flyttbar/-sch%C3%A4slong/32641?id=M1820327",
  "https://www.mio.se/dokument/13240.pdf",
  "https://www.blocket.se/recommerce/forsale/item/28500987",
];

test("rensaLankar: markdownens '/-' repareras till samma adress som den rätta, dubbletter, filer och icke-adresser bort", () => {
  const ut = L.rensaLankar(MIO);
  assert.ok(ut.includes("https://www.mio.se/p/skaft%C3%B6-b%C3%A4ddsoffa-3-sits-med-flyttbar-sch%C3%A4slong/32641?id=M1820327"));
  assert.equal(ut.filter((u) => u.includes("32641")).length, 1, "den trasiga varianten blev samma adress som den rätta och slogs ihop med den");
  assert.ok(!ut.some((u) => u.endsWith(".pdf")));
  assert.deepEqual(L.rensaLankar(["ftp://x.test/a", "inte en adress", "https://x.test/a.jpg", "https://x.test/p/a", "https://x.test/p/a"]), ["https://x.test/p/a"]);
});

test("lankarUrSvaret: adresser i svarets egen text (bildtestets 'Bildkälla'), utan skiljetecken i slutet", () => {
  const svar = "Exempelbild:\nBildkälla: https://www.mio.se/p/rio-baddsoffa/502726?id=M2241301.\nSe (https://auctionet.com/sv/879803-stolar-4-st-bernby-ikea), tack";
  assert.deepEqual(L.lankarUrSvaret(svar), ["https://www.mio.se/p/rio-baddsoffa/502726?id=M2241301", "https://auctionet.com/sv/879803-stolar-4-st-bernby-ikea"]);
});

test("procentkodade åäö: Skaftö, Öland och Sandö i en adress räknas som modellens namn (arProduktsida och pickModelPage avvisade dem förut)", () => {
  assert.ok(R.arProduktsida(MIO[0], soffa("Mio", "Skaftö")), "skaft%C3%B6 är Skaftö");
  assert.ok(R.arProduktsida(MIO[2], soffa("Mio", "Öland")), "%C3%B6land är Öland");
  assert.ok(R.arProduktsida(MIO[3], soffa("Mio", "Sandö")), "okodad adress fungerar som förut");
  assert.ok(!R.arProduktsida(MIO[0], soffa("Mio", "Öland")), "en annan modells sida är ingen produktsida för Öland");
  assert.equal(pickModelPage(L.rensaLankar(MIO).filter((u) => !u.includes("mio.se/p/sando") && !u.includes("baddsoffor")), "Öland", "Mio"), MIO[2]);
});

test("lankarForModell: produktsidor för modellen först (egen länk, märkets sajt, resten), annonssidor i en egen lista, och aldrig en annan modells sida", () => {
  const lankar = [
    "https://tumbomobler.se/sortiment/vardagsrum/fatoljer/clapton-fatolj-med-fotpall-tyg-beige",
    "https://bonusmobler.se/produkter/fatoljer-fotpallar/genova-fatolj",
    "https://hjortknudsen.dk/produkter/genova-fatolj",
    "https://mobelnytt.com/produkt/genova-fatolj-i-tyg/",
    "https://stegbo.se/produkt/senator/",
    "https://auctionet.com/sv/1370574-soffa-samt-fatolj-hjort-knudsen-1900-tal",
    "https://www.tradera.com/item/340751/700000000/fatolj-genova-hjort-knudsen",
  ];
  const genova = L.lankarForModell(fatolj("Hjort Knudsen", "Genova", "https://mobelnytt.com/produkt/genova-fatolj-i-tyg/"), lankar);
  assert.deepEqual(genova.produkt, [
    "https://mobelnytt.com/produkt/genova-fatolj-i-tyg/", // kandidatens egen länk först
    "https://hjortknudsen.dk/produkter/genova-fatolj", // märkets egen sajt före en återförsäljare
    "https://bonusmobler.se/produkter/fatoljer-fotpallar/genova-fatolj",
  ]);
  assert.deepEqual(genova.marknad, ["https://www.tradera.com/item/340751/700000000/fatolj-genova-hjort-knudsen", "https://auctionet.com/sv/1370574-soffa-samt-fatolj-hjort-knudsen-1900-tal"], "modellens namn i adressen går först; auktionen utan namnet prövas ändå, sist");
  const senator = L.lankarForModell(fatolj("Hjort Knudsen", "Senator"), lankar);
  assert.deepEqual(senator.produkt, ["https://stegbo.se/produkt/senator/"]);
  assert.deepEqual(L.lankarForModell(fatolj("Hjort Knudsen", "Lundeborg"), lankar).produkt, [], "ingen produktsida för Lundeborg: ingen annan modells sida lånas");
  // En soffa i sökvägen är ingen annons om en fåtölj.
  assert.deepEqual(L.lankarForModell(fatolj("Hjort Knudsen", "Genova"), ["https://www.blocket.se/annons/soffa-3-sits-hjort-knudsen"]).marknad, []);
  // Högst tre produktsidor och två annonser.
  const manga = Array.from({ length: 6 }, (_, i) => `https://butik${i}.se/p/genova-fatolj`);
  assert.equal(L.lankarForModell(fatolj("Hjort Knudsen", "Genova"), manga).produkt.length, 3);
  assert.equal(L.lankarForModell(fatolj("Hjort Knudsen", "Genova"), Array.from({ length: 5 }, (_, i) => `https://www.tradera.com/item/${i}/genova`)).marknad.length, 2);
});

test("lankarForModell: en sida vars adress bär kortets mått går före märkets nummersidor — taket på tre sidor klipper aldrig bort kortets egen sida (Bolia Zyl Ø50, 2026-12-18)", () => {
  const nummer = ["02-023-40_00405", "02-023-40_00246", "02-023-35_00119", "02-023-40_00350"].map((n) => `https://www.bolia.com/sv-se/produkter/${n}/`);
  const egen = "https://tibergsmobler.se/produkter/zyl-puff-o50";
  const kort = (model: string) => ({ brand: "Bolia", model, productType: "puff", undertyp: null, sourceUrl: null, citerade: [...nummer, egen], utforande: null }) as never;
  const o50 = L.lankarForModell(kort("Zyl Ø50 cm"), []).produkt;
  assert.equal(o50[0], egen, "Ø50:s egen sida först, före märkets nummersidor");
  assert.equal(o50.length, 3, "taket är oförändrat");
  // ett kort med ett annat mått får ingen företräde åt Ø50-sidan, och ett kort utan mått ändras inte
  assert.equal(L.lankarForModell(kort("Zyl Ø70 cm"), []).produkt[0], nummer[0]);
  assert.equal(L.lankarForModell(kort("Zyl"), []).produkt[0], nummer[0]);
});

test("steg L: produktsidan ger bilden efter ett jämförande val, och källan är sidan den vinnande bilden kom från", async () => {
  const hamtade: string[] = [];
  R.settSidhamtare(async (url) => {
    hamtade.push(url);
    if (url.includes("32641")) return sida("Skaftö Bäddsoffa 3-sits | Mio", "https://cdn.test/s1.jpg", "https://cdn.test/s2.jpg")(url);
    return null;
  });
  let valdaAv: unknown = null;
  R.settBildvaljare(async (ctx, kand) => {
    valdaAv = { ctx, antal: kand.length };
    return 1;
  });
  await medFetch(async () => {
    const t = await L.losFranLankar(soffa("Mio", "Skaftö"), MIO, "job-l1");
    assert.equal(t?.steg, "A");
    assert.equal(t?.url, lokalVit("https://cdn.test/s2.jpg"), "valet pekade på bild nummer 2 av två");
    assert.equal(t?.source, MIO[0]);
    assert.deepEqual(valdaAv, { ctx: { brand: "Mio", model: "Skaftö", ord: "soffa", fam: "soffa", undertyp: null }, antal: 2 });
    assert.deepEqual(hamtade, [MIO[0]], "bara modellens egen produktsida hämtas — inte kategorisidan, pdf:en eller de andra modellernas");
  });
});

test("steg L: blockerar eller saknar den första produktlänken bilder används nästa produktlänk för samma modell (förut: bara EN länk prövades)", async () => {
  const lankar = ["https://stegbo.se/produkt/genova-fatolj/", "https://bonusmobler.se/produkter/fatoljer-fotpallar/genova-fatolj", "https://mobelnytt.com/produkt/genova-fatolj-i-tyg/"];
  R.settSidhamtare(async (url) => {
    if (url.includes("stegbo")) return null; // Cloudflare-prov
    if (url.includes("bonus")) return sida("Genova - Hjort Knudsen - Bonus Möbler")(url); // rätt sida, inga bilder i og:image/JSON-LD
    return sida("Genova fåtölj i tyg | Möbelnytt | Hjort Knudsen", "https://cdn.test/g.jpg")(url);
  });
  R.settBildvaljare(async () => 0);
  await medFetch(async () => {
    const t = await L.losFranLankar(fatolj("Hjort Knudsen", "Genova", lankar[0]), lankar, "job-l2");
    assert.equal(t?.steg, "A");
    assert.equal(t?.source, lankar[2]);
    assert.equal(t?.url, lokalVitSmal("https://cdn.test/g.jpg"));
  });
});

test("steg M: en utgången modell utan produktsida får bilden ur en auktion — om märket OCH modellen står i adressen eller titeln, och med ett val som tillåter ett vanligt foto", async () => {
  const lankar = ["https://auctionet.com/sv/879803-stolar-4-st-bernby-ikea", "https://auctionet.com/sv/1370574-soffa-samt-fatolj-hjort-knudsen-1900-tal"];
  const valdaAv: Array<{ marknad?: boolean }> = [];
  R.settSidhamtare(async (url) => {
    if (url.includes("879803")) return sida("STOLAR, 4 st, Bernby , Ikea. Möbler - Fåtölj", "https://images.auctionet.com/thumbs/large_item_879803.JPG")(url);
    return sida("SOFFA samt FÅTÖLJ, Hjort Knudsen,1900-tal. Möbler", "https://images.auctionet.com/thumbs/large_item_1370574.jpg")(url);
  });
  R.settBildvaljare(async (ctx) => {
    valdaAv.push(ctx);
    return 0;
  });
  await medFetch(async () => {
    const bernby = await L.losFranLankar(stol("IKEA", "BERNBY"), lankar, "job-l3");
    assert.equal(bernby?.steg, "M");
    assert.equal(bernby?.source, lankar[0]);
    assert.equal(bernby?.url, lokal("https://images.auctionet.com/thumbs/large_item_879803.JPG"));
    assert.equal(valdaAv.at(-1)?.marknad, true, "annonsbilder bedöms med marknadsplatsvalet");
    // Auktionen om en annan möbel hos samma märke: titeln säger inte Lundeborg, så den används inte.
    const antal = valdaAv.length;
    assert.equal(await L.losFranLankar(fatolj("Hjort Knudsen", "Lundeborg"), lankar, "job-l3"), null);
    assert.equal(valdaAv.length, antal, "ingen bild att välja bland: valet anropas inte ens");
  });
});

test("steg M tas först när produktsidan inte gav en bild som dög, och produktsidan går alltid före annonsen", async () => {
  const lankar = ["https://www.mio.se/p/rio-baddsoffa-3-sits-med-flyttbar-schaslong/502726?id=M1", "https://www.tradera.com/item/340751/700000000/mio-rio-baddsoffa"];
  const hamtade: string[] = [];
  R.settSidhamtare(async (url) => {
    hamtade.push(url);
    return url.includes("tradera") ? sida("Mio Rio bäddsoffa | Tradera", "https://cdn.test/annons.jpg")(url) : sida("Rio Bäddsoffa | Mio", "https://cdn.test/katalog.jpg")(url);
  });
  let svar: number | null = 0;
  R.settBildvaljare(async () => svar);
  await medFetch(async () => {
    const forst = await L.losFranLankar(soffa("Mio", "Rio"), lankar, "job-l4a");
    assert.equal(forst?.steg, "A");
    assert.equal(forst?.url, lokalVit("https://cdn.test/katalog.jpg"));
    assert.ok(!hamtade.some((u) => u.includes("tradera")), "annonsen hämtas inte ens när produktsidan räckte");
    // Valet avvisar produktsidans bilder men tar annonsens.
    L.glomLankcache();
    let anrop = 0;
    R.settBildvaljare(async () => (anrop++ === 0 ? null : 0));
    const sedan = await L.losFranLankar(soffa("Mio", "Rio"), lankar, "job-l4b");
    assert.equal(sedan?.steg, "M");
    assert.equal(sedan?.url, lokalBred("https://cdn.test/annons.jpg"));
  });
});

test("ingen länk, eller länkar som inte duger: null, så att kedjan går vidare till Googles bildsök (C) och Gemini med webbsök (B)", async () => {
  R.settSidhamtare(async () => null);
  let valjt = 0;
  R.settBildvaljare(async () => (valjt++, 0));
  await medFetch(async () => {
    assert.equal(await L.losFranLankar(soffa("Mio", "Nevada"), [], "job-l5"), null);
    assert.equal(await L.losFranLankar(soffa("Mio", "Nevada"), ["https://mio.se", "https://www.mio.se/soffor-och-fatoljer/baddsoffor"], "job-l5"), null, "startsida och kategori är inga produktsidor");
    assert.equal(await L.losFranLankar(soffa("Mio", "Rio"), MIO, "job-l5"), null, "sidorna gick inte att hämta");
  });
  assert.equal(valjt, 0);
});

test("cachen: samma sida hämtas EN gång för alla modeller och anrop, och förvärmningen och det riktiga steget delar ett och samma arbete", async () => {
  const hamtade: string[] = [];
  R.settSidhamtare(async (url) => {
    hamtade.push(url);
    await new Promise((r) => setTimeout(r, 30));
    return sida("Rio Bäddsoffa | Mio", "https://cdn.test/r.jpg")(url);
  });
  let val = 0;
  R.settBildvaljare(async () => (val++, 0));
  await medFetch(async () => {
    const kand = [soffa("Mio", "Rio"), soffa("Mio", "Rio")]; // samma modell två gånger: den andra raden ger samma arbete
    const startade = L.forvarmLankbilder("job-l6", kand, MIO.concat("https://www.mio.se/p/rio-baddsoffa-3-sits-med-flyttbar-schaslong/502726?id=M1"));
    assert.equal(startade, 2);
    const klart = await L.losLankbilder("job-l6", [soffa("Mio", "Rio")], MIO.concat("https://www.mio.se/p/rio-baddsoffa-3-sits-med-flyttbar-schaslong/502726?id=M1"));
    assert.equal(klart.get("Rio")?.steg, "A");
    assert.equal(hamtade.length, 1, "en sida, en hämtning");
    assert.equal(val, 1, "ett jämförande val, inte ett per anrop");
    // Ett annat jobb är ett annat arbete (nytt val), men sidan är redan hämtad.
    await L.losFranLankar(soffa("Mio", "Rio"), MIO.concat("https://www.mio.se/p/rio-baddsoffa-3-sits-med-flyttbar-schaslong/502726?id=M1"), "job-l6b");
    assert.equal(hamtade.length, 1, "sidan hämtas inte igen för ett annat jobb");
    assert.equal(val, 2, "men valet görs om: bilden hör till jobbet");
  });
});

test("förvärmningen hoppar över namn utan länk och kastar aldrig", () => {
  R.settSidhamtare(async () => {
    throw new Error("nätet föll");
  });
  assert.equal(L.forvarmLankbilder("job-l7", [soffa("Mio", "Nevada"), soffa("Mio", "Everyday")], ["https://mio.se"]), 0);
  assert.equal(L.forvarmLankbilder("job-l7", [], MIO), 0);
});

test("losLankbilder: ett tak för hela steget — den som inte hinner är inte klar och går vidare, och de andra påverkas inte", async () => {
  R.settSidhamtare(async (url) => {
    if (url.includes("langsam")) await new Promise((r) => setTimeout(r, 1500));
    return sida("Impulse Fåtölj | Sits", `https://cdn.test/${url.includes("langsam") ? "l" : "s"}.jpg`)(url);
  });
  R.settBildvaljare(async () => 0);
  await medFetch(async () => {
    const ut = await L.losLankbilder("job-l8", [fatolj("Sits", "Impulse", "https://snabb.se/produkter/impulse-fatolj"), fatolj("Sits", "Impulse", "https://langsam.se/produkter/impulse-fatolj")], ["https://snabb.se/produkter/impulse-fatolj"], 700);
    assert.equal(ut.get("Impulse")?.url, lokalVitSmal("https://cdn.test/s.jpg"));
    const bara = await L.losLankbilder("job-l8b", [fatolj("Sits", "Impulse", "https://langsam.se/produkter/impulse-fatolj")], ["https://langsam.se/produkter/impulse-fatolj"], 300);
    assert.equal(bara.size, 0, "den långsamma hann inte inom taket");
  });
});

test("frågetillägget om annonslänkar är AV som förval (frågorna är mätta) och lägger till en mening när det slås på", () => {
  const fraga = PROMPT("Mio", "soffa");
  assert.equal(medMarknadslank(fraga), fraga);
  process.env.LOOPA_AIMODE_MARKNADSLANK = "1";
  try {
    assert.equal(medMarknadslank(fraga), `${fraga} ${MARKNADSLANK_TILLAGG}`);
    assert.match(MARKNADSLANK_TILLAGG, /Tradera, Blocket eller Auctionet/);
  } finally {
    delete process.env.LOOPA_AIMODE_MARKNADSLANK;
  }
});

test("det jämförande valet: marknadsläget tillåter ett vanligt foto men kräver fortfarande rätt möbeltyp och en möbel som syns tydligt; katalogläget är ordagrant som förut", () => {
  const ctx = { brand: "IKEA", model: "BERNBY", ord: "stol" };
  const katalog = R.valjSystemPrompt(ctx);
  const marknad = R.valjSystemPrompt({ ...ctx, marknad: true });
  // Katalogläget (steg A, C, B): oförändrat, inklusive förbudet mot begagnatannonser.
  assert.match(katalog, /inte en närbild, en miljöbild där möbeln är liten, en ritning, en begagnatannons eller en bild med flera olika möbler/);
  assert.doesNotMatch(katalog, /marknadsplats/);
  // Marknadsläget: ett vanligt foto duger, men inte vilket som helst.
  assert.match(marknad, /ett vanligt foto i ett hem eller på en neutral bakgrund duger/);
  assert.match(marknad, /möbeln fyller bilden och syns tydligt i sin helhet/);
  assert.match(marknad, /Svara 0 om ingen bild duger/);
  // Samma krav på märke, modell och typ i båda lägena.
  for (const t of [katalog, marknad]) {
    assert.match(t, /IKEA BERNBY, en stol/);
    assert.match(t, /\(1\) en stol \(inte en soffa, ett bord/);
    assert.match(t, /ett annat märkes namn i titeln betyder fel bild/);
  }
  assert.doesNotMatch(marknad, /en begagnatannons/, "förbudet mot annonser gäller inte när bilderna just kommer ur annonser");
});

test("rensaLankar: bakåtstrecket sist i AI-lägets trasiga adresser (…?id=M1799558\) bort, så att varianten blir den rätta adressen och inte en 404", () => {
  const ratt = "https://www.mio.se/p/skaft%C3%B6-b%C3%A4ddsoffa-3-sits-med-flyttbar-sch%C3%A4slong/32641?id=M1799558";
  const trasig = "https://www.mio.se/p/skaft%C3%B6/-b%C3%A4ddsoffa/-3/-sits/-med/-flyttbar/-sch%C3%A4slong/32641?id=M1799558\\";
  assert.deepEqual(L.rensaLankar([ratt, trasig]), [ratt]);
  assert.deepEqual(L.rensaLankar([trasig]), [ratt]);
});

test("breda möbler: en soffbild på 1200×647 (Mio) godkänns som original, men en lika bred bild för en fåtölj fälls fortfarande av bannerspärren", async () => {
  // Vit bakgrund med en grå soffa (vitBakgrund.ts kräver vitt), men samma mått som förut: 1200×647.
  const bred = await sharp({ create: { width: 1200, height: 647, channels: 3, background: { r: 255, g: 255, b: 255 } } })
    .composite([{ input: await sharp({ create: { width: 800, height: 300, channels: 3, background: { r: 120, g: 120, b: 125 } } }).png().toBuffer(), left: 200, top: 170 }])
    .jpeg()
    .toBuffer();
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(bred, { status: 200, headers: { "content-type": "image/jpeg" } })) as unknown as typeof fetch;
  try {
    R.settSidhamtare(async (url) => sida("Impulse | Sits", "https://cdn.test/bred.jpg")(url));
    R.settBildvaljare(null); // det riktiga valet: utan nyckel svarar det null, så hämtningen är det som prövas
    // Direkt mot hämtningen som valet gör: bred soffa -> original, fåtölj -> bannerspärren.
    const { lokalKandidatbild, lokalOriginalbild } = await import("../server/src/kandidatbild.js");
    assert.ok(await lokalOriginalbild("https://cdn.test/bred-soffa.jpg", "https://www.mio.se/p/x"), "originalvägen släpper igenom 1,85:1");
    assert.equal(await lokalKandidatbild("https://cdn.test/bred-fatolj.jpg", null), null, "bannerspärren (1,75) fäller samma bild i katalogvägen, som förut");
    // Och steget väljer vägen efter möbeltypen: soffa -> originalvägen.
    R.settBildvaljare(async () => 0);
    const soffan = await L.losFranLankar(soffa("Sits", "Impulse"), ["https://sits.test/p/impulse-soffa"], "job-bred");
    assert.equal(soffan?.steg, "A", "en bred soffbild når valet");
    const fatoljen = await L.losFranLankar(fatolj("Sits", "Impulse"), ["https://sits.test/p/impulse-fatolj"], "job-bred");
    assert.equal(fatoljen, null, "en lika bred bild för en fåtölj fälls av bannerspärren, som förut");
  } finally {
    globalThis.fetch = real;
  }
});

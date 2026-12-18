// ─── Produktsidor lästa i webbläsare + variantpanelens bild (2026-12-16) ──────────────────────────────────────────────────────────────────────────────────────────────────
//
// Fältprov: AI-läget gav rätt produktsida (sweef.se/p/soffor/valen), men kortet fick ändå ingen bild: servern får 429 av Sweef, och bilderna ritas med JavaScript. Webbläsaren läser sidans "Välj variant"-panel,
// där varje variant har en egen 3D-bild ("Soffa XL", B 285). Radernas namn och mått nedan är de riktiga ur sweef.se/p/soffor/valen och /elefanten (läst med Playwright 2026-12-16).
// Inga nätanrop: webbläsaren byts ut (settWebblasareForTest), sidhämtningen och bildvalet likaså, och bildnedladdningen serveras av en låtsas-fetch.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

process.env.LOOPA_KANDIDATBILDER_DIR = mkdtempSync(path.join(tmpdir(), "loopa-sidlasare-kb-"));
process.on("exit", () => rmSync(process.env.LOOPA_KANDIDATBILDER_DIR!, { recursive: true, force: true }));

const R = await import("../server/src/referensbild.js");
const L = await import("../server/src/lankbilder.js");
const S = await import("../server/src/sidlasare.js");
const { vitBakgrund } = await import("../server/src/vitBakgrund.js");
const { settReferensKontroll, glomBildtypsavgoranden } = await import("../server/src/candidateType.js");
settReferensKontroll((async (_b: Buffer, fam: string) => ({ typ: true, katalog: true, undertyp: null, motiv: fam })) as never);
const sharp = createRequire(new URL("../server/src/kandidatbild.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");

type Rad = import("../server/src/referensbild.js").Variantrad;
const rad = (titel: string, bredd: number | null, alt = `Produktbild i 3D på ${titel}`, slug = titel.toLowerCase().replace(/[^a-z0-9]+/g, "-")): Rad => ({ titel, alt, text: `${titel} B ${bredd ?? ""}`, bredd, bild: `https://media.crystallize.com/sweef/26/10/25/x/@1366/${slug}-3d.png` });

// Valen: raderna i den ordning sidan visar dem.
const VALEN: Rad[] = [
  rad("Soffa 200", 200, "Produktbild i 3D på Valen 200"),
  rad("Soffa 224", 224, "Produktbild i 3D på Valen 224"),
  rad("Soffa 250", 250, "Produktbild i 3D på Valen 250"),
  rad("Soffa XL", 285, "Produktbild i 3D på Valen XL"),
  rad("Soffa 330", 330, "Produktbild i 3D på Valen 330"),
  rad("Divansoffa - Vänster", 250, "Produktbild i 3D på Valen Divansoffa - Vänster"),
  rad("Divansoffa - Höger", 250, "Produktbild i 3D på Valen Divansoffa - Höger"),
  rad("Soffa Cozy Corner - Vänster", 260, "Produktbild i 3D på Valen Soffa Cozy Corner - Vänster"),
  rad("Hörnsoffa", 313, "Produktbild i 3D på Valen Hörnsoffa"),
  rad("Fåtölj", 80, "Produktbild i 3D på Valen Fåtölj"),
  rad("Fotpall", null, "Produktbild i 3D på Valen Fotpall"),
];
const ELEFANTEN: Rad[] = [
  rad("Soffa rak - Chill", 260, "Produktbild i 3D på Elefanten Soffa rak - Chill"),
  rad("Soffa rak - Casual", 260, "Produktbild i 3D på Elefanten Soffa rak - Casual"),
  rad("Divansoffa - Casual - Höger", 340, "Produktbild i 3D på Elefanten Divansoffa - Casual - Höger"),
];
const namn = (r: Rad | null) => (r ? S.variantNamn(r) : null);

test("valjVariantrad: kortet får exakt sin variants rad — storleken i cm är radens bredd, inte en variantskillnad", () => {
  assert.equal(namn(S.valjVariantrad("Valen (285 cm) Xl", "Sweef", VALEN)), "Valen XL");
  assert.equal(namn(S.valjVariantrad("Valen XL", "Sweef", VALEN)), "Valen XL");
  assert.equal(namn(S.valjVariantrad("Valen 250 (250 cm)", "Sweef", VALEN)), "Valen 250");
  assert.equal(namn(S.valjVariantrad("Valen 224", "Sweef", VALEN)), "Valen 224");
  assert.equal(namn(S.valjVariantrad("Valen Divansoffa Vänster", "Sweef", VALEN)), "Valen Divansoffa - Vänster");
  assert.equal(namn(S.valjVariantrad("Elefanten rak - Casual (260 cm)", "Sweef", ELEFANTEN)), "Elefanten Soffa rak - Casual");
  assert.equal(namn(S.valjVariantrad("Elefanten rak - Chill", "Sweef", ELEFANTEN)), "Elefanten Soffa rak - Chill");
});

test("valjVariantrad: ingen rad för en storlek som inte finns, aldrig en annan storleks rad", () => {
  // AI-läget gav "Valen 300" — Sweef har 200, 224, 250, XL (285) och 330.
  assert.equal(S.valjVariantrad("Valen 300 (300 cm)", "Sweef", VALEN), null);
  assert.equal(S.valjVariantrad("Valen 285", "Sweef", VALEN), null, "285 är XL:s bredd men står inte i radens namn: ett tal i kortet utan motsvarande ord ger ingen rad när raden bär ord");
  assert.equal(S.valjVariantrad("Valen", "Sweef", VALEN), null, "ett kort utan storlek kan vara vilken rad som helst");
  assert.equal(S.valjVariantrad("Valen 250 XL", "Sweef", VALEN), null, "två varianter i ett namn");
});

test("valjVariantrad: en annan modell (Elefanten) får aldrig en Valen-rad, och tygord i kortet räknas inte som variant", () => {
  assert.equal(S.valjVariantrad("Elefanten rak - Casual", "Sweef", VALEN), null);
  assert.equal(S.valjVariantrad("Valen rak - Casual", "Sweef", ELEFANTEN), null);
  assert.equal(namn(S.valjVariantrad("Valen Loose Linne Edition (XL)", "Sweef", VALEN)), "Valen XL");
});

test("valjVariantrad: två rader som båda stämmer ger ingen rad (ingen gissning)", () => {
  const dubbel = [...VALEN, rad("Soffa XL", 285, "Produktbild i 3D på Valen XL", "xl-annan")];
  assert.equal(S.valjVariantrad("Valen XL", "Sweef", dubbel), null);
});

test("harVariantpanel: bara kända sajter", () => {
  assert.equal(S.harVariantpanel("https://sweef.se/p/soffor/valen"), true);
  assert.equal(S.harVariantpanel("https://www.sweef.se/p/soffor/valen?v=VAL-35"), true);
  assert.equal(S.harVariantpanel("https://www.ikea.com/se/sv/p/x"), false);
});

test("lankarForModell: familjesidan med variantpanel duger åt varje kort i familjen och läses en gång (inte per ?v=)", () => {
  const lankar = ["https://sweef.se/p/soffor/valen?v=VAL-35", "https://sweef.se/p/soffor/valen", "https://sweef.se/p/soffor/valen?v=VAL-4", "https://sweef.se/p/soffor/elefanten"];
  for (const modell of ["Valen 250", "Valen (285 cm) Xl", "Valen 300 (300 cm)"]) {
    const { produkt } = L.lankarForModell({ brand: "Sweef", model: modell, productType: "soffa", undertyp: null, sourceUrl: null }, lankar);
    assert.deepEqual(produkt, ["https://sweef.se/p/soffor/valen"], modell);
  }
  const ele = L.lankarForModell({ brand: "Sweef", model: "Elefanten rak - Casual (260 cm)", productType: "soffa", undertyp: null, sourceUrl: null }, lankar);
  assert.deepEqual(ele.produkt, ["https://sweef.se/p/soffor/elefanten"]);
});

// --- Hela steget: sidan läst i "webbläsaren", raden vald, bilden hämtad och lagd på vitt ---------------------------------------------------------------------------------------

/** En 3D-bild som på Sweef: genomskinlig bakgrund och en blek soffa mitt i en hög bild. */
const PNG3D = await sharp({ create: { width: 800, height: 1000, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: await sharp({ create: { width: 640, height: 200, channels: 4, background: { r: 225, g: 222, b: 218, alpha: 1 } } }).png().toBuffer(), left: 80, top: 380 }])
  .png()
  .toBuffer();
const FOTO = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 70, g: 90, b: 60 } } }).jpeg().toBuffer();

async function medFetch(fn: (hamtade: string[]) => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  const hamtade: string[] = [];
  globalThis.fetch = (async (u: unknown) => {
    hamtade.push(String(u));
    return new Response(/3d\.png/.test(String(u)) ? PNG3D : FOTO, { status: 200, headers: { "content-type": /3d\.png/.test(String(u)) ? "image/png" : "image/jpeg" } });
  }) as unknown as typeof fetch;
  try {
    await fn(hamtade);
  } finally {
    globalThis.fetch = real;
  }
}
const soffa = (model: string): import("../server/src/referensbild.js").RefKandidat => ({ brand: "Sweef", model, productType: "soffa", undertyp: null, sourceUrl: null });
const SWEEF = (slutUrl = "https://sweef.se/p/soffor/valen", namn = "Valen") => ({ ...R.lasSida(`<html><head><title>Soffa &amp; fåtölj - djup och skön | ${namn.toUpperCase()} | SWEEF</title><meta property="og:image" content="https://media.crystallize.com/sweef/hero-liv.jpeg"></head><h1>${namn}</h1></html>`, slutUrl), varianter: VALEN });

beforeEach(() => {
  settReferensKontroll((async (_b: Buffer, fam: string) => ({ typ: true, katalog: true, undertyp: null, motiv: fam })) as never);
  glomBildtypsavgoranden();
  L.glomLankcache();
  R.settSidhamtare(null);
  R.settBildvaljare(async () => 0);
  S.settWebblasareForTest(null);
});

test("steg A: Valen (285 cm) Xl får variantraden Soffa XL — 3D-bilden trimmad och lagd på vitt, källan är familjesidan", async () => {
  S.settWebblasareForTest(async (url, medVarianter) => (medVarianter && /sweef\.se/.test(url) ? SWEEF() : null));
  R.settSidhamtare(async () => null); // sweef.se svarar 429 på vanliga hämtningar
  await medFetch(async (hamtade) => {
    const t = await L.losFranLankar(soffa("Valen (285 cm) Xl"), ["https://sweef.se/p/soffor/valen?v=VAL-35", "https://sweef.se/p/soffor/valen"], "j1");
    assert.ok(t, "kortet ska få en bild");
    assert.equal(t.steg, "A");
    assert.equal(t.source, "https://sweef.se/p/soffor/valen");
    assert.deepEqual(hamtade, ["https://media.crystallize.com/sweef/26/10/25/x/@1366/soffa-xl-3d.png"], "bara XL-radens bild hämtas, aldrig hero-bilden eller en annan rad");
    const fil = path.join(process.env.LOOPA_KANDIDATBILDER_DIR!, path.basename(t.url));
    const v = await vitBakgrund(fil);
    assert.equal(v.vit, true, `vit bakgrund (${v.andel})`);
    const m = await sharp(fil).metadata();
    assert.equal(m.width! / m.height!, 640 / 480, "kortets 4:3");
    // Soffan (640×200 av 800×1000) ska fylla kortet efter trimningen, inte en liten rand: mitten är mörkare än vitt över större delen av bredden.
    const { data, info } = await sharp(fil).greyscale().raw().toBuffer({ resolveWithObject: true });
    const rad = Math.floor(info.height / 2);
    let icke = 0;
    for (let x = 0; x < info.width; x++) if (data[rad * info.width + x] < 245) icke++;
    assert.ok(icke / info.width > 0.85, `soffan fyller bredden (${icke}/${info.width})`);
  });
});

test("steg A: Valen 250 får rad 250 och Elefanten sin egen sida — utan 'valen 250' i adressen", async () => {
  S.settWebblasareForTest(async (url) => (/valen/.test(url) ? SWEEF() : { ...SWEEF("https://sweef.se/p/soffor/elefanten", "Elefanten"), varianter: ELEFANTEN }));
  R.settSidhamtare(async () => null);
  await medFetch(async (hamtade) => {
    const a = await L.losFranLankar(soffa("Valen 250 (250 cm)"), ["https://sweef.se/p/soffor/valen"], "j2");
    assert.ok(a);
    assert.match(hamtade[0], /soffa-250-3d\.png$/);
    const e = await L.losFranLankar(soffa("Elefanten rak - Casual (260 cm)"), ["https://sweef.se/p/soffor/elefanten"], "j2");
    assert.ok(e);
    assert.match(hamtade[1], /soffa-rak-casual-3d\.png$/);
  });
});

test("steg A: finns ingen rad för kortets storlek (Valen 300) får kortet ingen bild, inte ens sidans övriga bilder — och inget hämtas", async () => {
  S.settWebblasareForTest(async () => SWEEF());
  R.settSidhamtare(async () => null);
  await medFetch(async (hamtade) => {
    const t = await L.losFranLankar(soffa("Valen 300 (300 cm)"), ["https://sweef.se/p/soffor/valen"], "j3");
    assert.equal(t, null);
    assert.deepEqual(hamtade, [], "varken hero-bilden eller någon annan storleks bild laddas ner");
  });
});

test("sidor som HTTP-hämtningen inte får (403/429) läses i webbläsaren som reserv, och bilden går genom de vanliga kontrollerna", async () => {
  const lasta: string[] = [];
  S.settWebblasareForTest(async (url, medVarianter) => {
    lasta.push(`${url}|${medVarianter}`);
    return R.lasSida(`<html><head><title>Stockholm 3-sits soffa | Soffadirekt</title><meta property="og:image" content="https://cdn.soffadirekt.se/stockholm-3d.png"></head></html>`, url);
  });
  R.settSidhamtare(async () => null);
  await medFetch(async () => {
    const t = await L.losFranLankar({ brand: "Soffadirekt", model: "Stockholm", productType: "soffa", undertyp: null, sourceUrl: null }, ["https://www.soffadirekt.se/soffor/stockholm-3-sits-soffa"], "j4");
    assert.deepEqual(lasta, ["https://www.soffadirekt.se/soffor/stockholm-3-sits-soffa|false"], "reservläsningen frågar inte efter variantpanel");
    // Bilden är en genomskinlig 3D-bild: hämtad på det vanliga sättet (inte trimmad) men ändå mot vitt.
    assert.ok(t);
    assert.equal(t.steg, "A");
  });
});

test("annonssajter läses aldrig i webbläsaren och en webbläsare som är avstängd ger bara null", async () => {
  let anrop = 0;
  S.settWebblasareForTest(async () => {
    anrop++;
    return null;
  });
  R.settSidhamtare(async () => null);
  await medFetch(async () => {
    const t = await L.losFranLankar(soffa("Skaftö"), ["https://www.tradera.com/item/1/skafto-soffa"], "j5");
    assert.equal(t, null);
    assert.equal(anrop, 0);
  });
});

// ─── 2026-12-17: Pre-made-sidan, butikens egna "3,5-sits" och registrets omprövning ─────────────────────────────────────────────────────────────────────────────────────────
//
// Fältprov: Valen Pre-made (XL) visade en divansoffa på svart bakgrund (en gammal registerpost, skriven innan vitkontrollen stoppade mörka rutor), och Valen 3,5-sits fick ingen bild. Sweef kallar själv
// XL för "3,5-sits" (bildtexten "Valen XL 3,5-sits soffa", filen valen-soffa-xl-val-35-3d.png). Raderna nedan är de riktiga ur sweef.se/p/soffor/valen-pre-made (Playwright 2026-12-17).

const PREMADE: Rad[] = [
  rad("Soffa 224", 224, "Soffa 224 - Sand 402 (Husets tyg)", "premade-224"),
  rad("Soffa XL", 285, "Soffa XL - Sand 402 (Husets tyg)", "premade-xl"),
  rad("Fotpall", null, "Fotpall - Sand 402 (Husets tyg)", "premade-fotpall"),
  rad("Armskyddspar", null, "Armskyddspar - Sand 402 (Husets tyg)", "premade-armskydd"),
];
const PREMADE_URL = "https://sweef.se/p/soffor/valen-pre-made";
// Bildtexter och beskrivningar ur sidans ritade HTML, som de står där (även JSON-escapade i sidans data).
const SIDTEXT = `<img alt="Valen 224 3-sitssoffa i gul sammet."><img alt="Valen 224 3-sits soffa i gul/orange tyg.">
  {\\"alt\\":\\"Valen XL 3,5-sits soffa i beige linne, mittemot två fåtöljer.\\",\\"width\\":2000}  {\\"alt\\":\\"Valen 330 4-sits soffa i beige linnetyg.\\"}
  <span>Mammuten Pre-made 1.5-sits - Sand 402</span><span>Soffa | Dun | Stor | Djup | 4-sits | Beige</span><p>Valen finns som divansoffa, hörnsoffa, 3-sits och fåtölj</p>`;
const ALIAS = S.sitsalias(SIDTEXT);

test("sitsalias: butikens egna uttalanden om sitsar per storlek ur bildtexterna, och inget annat", () => {
  const nyckel = ALIAS.map((a) => `${a.familj} ${a.storlek} ${a.sits}`).sort();
  assert.deepEqual(nyckel, ["valen 224 3", "valen 330 4", "valen xl 3.5"], "Mammuten 1.5-sits (ingen storlek) och attributraden (ingen modell + storlek) räknas inte");
});

test("valjVariantrad: 'Valen 3,5-sits' är Sweefs XL när sidan själv säger det — annars ingen rad", () => {
  const ctx = { sidaUrl: "https://sweef.se/p/soffor/valen", alias: ALIAS };
  assert.equal(namn(S.valjVariantrad("Valen 3,5-sits", "Sweef", VALEN, ctx)), "Valen XL");
  assert.equal(namn(S.valjVariantrad("Valen 3,5-sits (285 cm)", "Sweef", VALEN, ctx)), "Valen XL");
  assert.equal(namn(S.valjVariantrad("Valen 3-sits", "Sweef", VALEN, ctx)), "Valen 224");
  assert.equal(namn(S.valjVariantrad("Valen 4-sits", "Sweef", VALEN, ctx)), "Valen 330");
  assert.equal(S.valjVariantrad("Valen 3,5-sits", "Sweef", VALEN, { sidaUrl: ctx.sidaUrl }), null, "sidan har inte sagt något: 3,5-sits är en gissning");
  assert.equal(S.valjVariantrad("Valen 3,5-sits", "Sweef", VALEN), null);
  assert.equal(S.valjVariantrad("Valen 2-sits", "Sweef", VALEN, ctx), null, "ingen storlek för 2-sits");
  assert.equal(S.valjVariantrad("Valen 250 3,5-sits", "Sweef", VALEN, ctx), null, "250 och XL i samma namn: ingen rad");
  // Två olika storlekar för samma antal sitsar: butiken är otydlig, då gissar vi inte.
  const otydlig = [...ALIAS, { familj: "valen", storlek: "250", sits: "3.5" }];
  assert.equal(S.valjVariantrad("Valen 3,5-sits", "Sweef", VALEN, { sidaUrl: ctx.sidaUrl, alias: otydlig }), null);
  // En annan modells uttalanden gäller inte kortet.
  assert.equal(S.valjVariantrad("Elefanten 3,5-sits", "Sweef", ELEFANTEN, ctx), null);
});

test("valjVariantrad: Pre-made-kort tar Pre-made-sidans rad (storleken före tyget) — och aldrig en vanlig rad, aldrig tvärtom", () => {
  const ctx = { sidaUrl: PREMADE_URL };
  assert.equal(namn(S.valjVariantrad("Valen Pre-made (XL)", "Sweef", PREMADE, ctx)), "Soffa XL - Sand 402 (Husets tyg)");
  assert.equal(namn(S.valjVariantrad("Valen Pre-made (285 cm) Xl", "Sweef", PREMADE, ctx)), "Soffa XL - Sand 402 (Husets tyg)");
  assert.equal(namn(S.valjVariantrad("Valen Pre-made 224", "Sweef", PREMADE, ctx)), "Soffa 224 - Sand 402 (Husets tyg)");
  assert.equal(namn(S.valjVariantrad("Valen Pre-made fotpall", "Sweef", PREMADE, ctx)), "Fotpall - Sand 402 (Husets tyg)");
  assert.equal(S.valjVariantrad("Valen Pre-made 250", "Sweef", PREMADE, ctx), null, "Pre-made finns i 224 och XL, inte 250");
  assert.equal(S.valjVariantrad("Valen Pre-made", "Sweef", PREMADE, ctx), null, "utan storlek kan det vara vilken rad som helst");
  assert.equal(S.valjVariantrad("Valen (XL)", "Sweef", PREMADE, ctx), null, "ett vanligt kort tar inte Pre-made-sidans rad");
  assert.equal(S.valjVariantrad("Valen XL", "Sweef", PREMADE, ctx), null);
  assert.equal(S.valjVariantrad("Valen Pre-made (XL)", "Sweef", VALEN, { sidaUrl: "https://sweef.se/p/soffor/valen" }), null, "ett Pre-made-kort tar inte den vanliga sidans XL-rad");
  assert.equal(S.valjVariantrad("Valen Pre-made (XL)", "Sweef", VALEN), null);
  assert.equal(S.arPremadeSida(PREMADE_URL), true);
  assert.equal(S.arPremadeSida("https://sweef.se/p/soffor/valen"), false);
});

const sidaMed = (slutUrl: string, varianter: Rad[], alias: typeof ALIAS = []) => ({ ...R.lasSida(`<html><head><title>Valen | SWEEF</title><meta property="og:image" content="https://media.crystallize.com/sweef/hero-liv.jpeg"></head><h1>Valen</h1></html>`, slutUrl), varianter, ...(alias.length ? { sitsalias: alias } : {}) });

test("steg A: Valen Pre-made (XL) får Pre-made-sidans XL-bild och aldrig den vanliga sidans", async () => {
  S.settWebblasareForTest(async (url) => (/pre-made/.test(url) ? sidaMed(PREMADE_URL, PREMADE) : sidaMed("https://sweef.se/p/soffor/valen", VALEN, ALIAS)));
  R.settSidhamtare(async () => null);
  await medFetch(async (hamtade) => {
    const t = await L.losFranLankar(soffa("Valen Pre-made (XL)"), [PREMADE_URL, "https://sweef.se/p/soffor/valen"], "j6");
    assert.ok(t, "kortet ska få en bild");
    assert.equal(t.steg, "A");
    assert.equal(t.source, PREMADE_URL);
    assert.deepEqual(hamtade, ["https://media.crystallize.com/sweef/26/10/25/x/@1366/premade-xl-3d.png"], "bara Pre-made-XL-radens bild hämtas");
    const v = await vitBakgrund(path.join(process.env.LOOPA_KANDIDATBILDER_DIR!, path.basename(t.url)));
    assert.equal(v.vit, true);
  });
});

test("steg A: Valen 3,5-sits får XL-bilden eftersom Sweef själva kallar XL så — och Valen 3-sits får 224-bilden", async () => {
  S.settWebblasareForTest(async (url) => (/pre-made/.test(url) ? sidaMed(PREMADE_URL, PREMADE) : sidaMed("https://sweef.se/p/soffor/valen", VALEN, ALIAS)));
  R.settSidhamtare(async () => null);
  // Bildfilen heter efter sin källadress, så kortets bild går att jämföra även när en tidigare körning redan hämtat den.
  const { createHash } = await import("node:crypto");
  const fil = (u: string) => `/api/kandidatbild/${createHash("sha1").update(`produkt:${u}`).digest("hex")}.jpg`;
  await medFetch(async (hamtade) => {
    const t = await L.losFranLankar(soffa("Valen 3,5-sits"), ["https://sweef.se/p/soffor/valen?v=VAL-35", PREMADE_URL], "j7");
    assert.ok(t, "kortet ska få en bild");
    assert.equal(t.source, "https://sweef.se/p/soffor/valen");
    assert.equal(t.url, fil("https://media.crystallize.com/sweef/26/10/25/x/@1366/soffa-xl-3d.png"), "XL-radens bild, inte Pre-made-radens");
    const u = await L.losFranLankar(soffa("Valen 3-sits"), ["https://sweef.se/p/soffor/valen"], "j7");
    assert.ok(u);
    assert.equal(u.url, fil("https://media.crystallize.com/sweef/26/10/25/x/@1366/soffa-224-3d.png"));
    assert.ok(!hamtade.some((h) => /premade/.test(h)), "Pre-made-radernas bilder rörs aldrig");
  });
});

test("steg A: sidan säger inget om 3,5-sits (inget alias) — då blir det ingen bild, och inget hämtas", async () => {
  S.settWebblasareForTest(async () => sidaMed("https://sweef.se/p/soffor/valen", VALEN));
  R.settSidhamtare(async () => null);
  await medFetch(async (hamtade) => {
    assert.equal(await L.losFranLankar(soffa("Valen 3,5-sits"), ["https://sweef.se/p/soffor/valen"], "j8"), null);
    assert.deepEqual(hamtade, []);
  });
});

test("steg A: ett kort som AI:n märkt '3-sits' får ändå sin egen rad (Valen XL) — butikens rad är modellen — men ett divan-krav fäller fortfarande en rad som inte är en divan", async () => {
  S.settWebblasareForTest(async () => sidaMed("https://sweef.se/p/soffor/valen", VALEN, ALIAS));
  R.settSidhamtare(async () => null);
  const { createHash } = await import("node:crypto");
  const fil = (u: string) => `/api/kandidatbild/${createHash("sha1").update(`produkt:${u}`).digest("hex")}.jpg`;
  await medFetch(async () => {
    const xl = await L.losFranLankar({ ...soffa("Valen (XL)"), utforande: "3-sits" }, ["https://sweef.se/p/soffor/valen"], "j9");
    assert.ok(xl, "Sweefs XL kallas 3,5-sits av butiken, men kortets namn pekar ut raden: ingen veto från antalet sitsar");
    assert.equal(xl.url, fil("https://media.crystallize.com/sweef/26/10/25/x/@1366/soffa-xl-3d.png"));
    const d224 = await L.losFranLankar({ ...soffa("Valen 224"), utforande: "3-sits" }, ["https://sweef.se/p/soffor/valen"], "j9");
    assert.ok(d224);
    assert.equal(d224.url, fil("https://media.crystallize.com/sweef/26/10/25/x/@1366/soffa-224-3d.png"));
    assert.equal(await L.losFranLankar({ ...soffa("Valen 250"), utforande: "3-sits divan" }, ["https://sweef.se/p/soffor/valen"], "j9"), null, "kortet ska vara en divansoffa; raden Valen 250 är inte det");
  });
});

test("lankarForModell: kategorisidan på en sajt med variantpanel öppnas aldrig i webbläsaren (den upptog en av två platser i 13 s)", () => {
  const lankar = ["https://sweef.se/c/mobler/soffor", "https://sweef.se/p/soffor/valen-pre-made", "https://sweef.se/p/soffor/valen?v=VAL-35", "https://sweef.se/nyheter"];
  const { produkt } = L.lankarForModell({ ...soffa("Valen 3,5-sits"), citerade: lankar }, lankar);
  assert.deepEqual([...produkt].sort(), ["https://sweef.se/p/soffor/valen", "https://sweef.se/p/soffor/valen-pre-made"]);
});

test("registret: en sparad bild som inte klarar vitkontrollen idag visas aldrig — den glöms och modellen letas upp på nytt", async () => {
  const KB = await import("../server/src/kandidatbild.js");
  const dir = process.env.LOOPA_KANDIDATBILDER_DIR!;
  const { writeFile } = await import("node:fs/promises");
  const vitt = { r: 255, g: 255, b: 255 };
  // Som den gamla posten: en soffa på svart ruta med vit kant (genomskinligt original som ritats svart).
  const svart = await sharp({ create: { width: 400, height: 400, channels: 3, background: vitt } })
    .composite([
      { input: await sharp({ create: { width: 300, height: 300, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer(), left: 50, top: 50 },
      { input: await sharp({ create: { width: 200, height: 80, channels: 3, background: { r: 225, g: 222, b: 218 } } }).png().toBuffer(), left: 100, top: 180 },
    ])
    .jpeg()
    .toBuffer();
  const bra = await sharp({ create: { width: 640, height: 480, channels: 3, background: vitt } })
    .composite([{ input: await sharp({ create: { width: 400, height: 130, channels: 3, background: { r: 225, g: 222, b: 218 } } }).png().toBuffer(), left: 120, top: 175 }])
    .jpeg()
    .toBuffer();
  await writeFile(path.join(dir, "svart-ruta.jpg"), svart);
  await writeFile(path.join(dir, "vit-bakgrund.jpg"), bra);
  await KB.registreraKandidatbilder([
    { brand: "Sweef", model: "Valen Pre-made (XL)", typ: "g:soffa", url: "/api/kandidatbild/svart-ruta.jpg" },
    { brand: "Sweef", model: "Valen 250", typ: "g:soffa", url: "/api/kandidatbild/vit-bakgrund.jpg" },
  ]);
  KB.slappKandidatbildsregister();
  assert.equal(await KB.registreradKandidatbild("Sweef", "Valen Pre-made (XL)", "g:soffa"), null, "svart ruta: aldrig ur registret");
  assert.equal(await KB.registreradKandidatbild("Sweef", "Valen 250", "g:soffa"), "/api/kandidatbild/vit-bakgrund.jpg", "en bild på vitt visas som förut");
});

test("registret: bilden bär sidan den hämtades från, och en bild som bytts ut tappar den gamla sidan (Bolia Zyl, 2026-12-18)", async () => {
  const KB = await import("../server/src/kandidatbild.js");
  const dir = process.env.LOOPA_KANDIDATBILDER_DIR!;
  const { writeFile } = await import("node:fs/promises");
  const vitt = { r: 255, g: 255, b: 255 };
  const bild = async (nr: number) =>
    sharp({ create: { width: 640, height: 480, channels: 3, background: vitt } })
      .composite([{ input: await sharp({ create: { width: 200 + nr * 20, height: 150, channels: 3, background: { r: 225, g: 222, b: 218 } } }).png().toBuffer(), left: 160, top: 160 }])
      .jpeg()
      .toBuffer();
  await writeFile(path.join(dir, "zyl-a.jpg"), await bild(1));
  await writeFile(path.join(dir, "zyl-b.jpg"), await bild(2));
  const sida = "https://www.bolia.com/sv-se/mobler/pufar/zyl-puff/02-023-40_00246/";
  await KB.registreraKandidatbilder([{ brand: "Bolia", model: "Zyl Puff Ø50 cm", typ: "g:puff", url: "/api/kandidatbild/zyl-a.jpg", kalla: sida }]);
  KB.slappKandidatbildsregister(); // läses om från disk: länken överlever en omstart
  assert.equal(await KB.registreradKandidatbild("Bolia", "Zyl Puff Ø50 cm", "g:puff"), "/api/kandidatbild/zyl-a.jpg");
  assert.equal(await KB.registreradKallank("Bolia", "Zyl Puff Ø50 cm", "g:puff"), sida);
  assert.equal(await KB.registreradKallank("Bolia", "Zyl Puff Ø70 cm", "g:puff"), null, "en annan storlek ärver aldrig länken");
  // samma bild utan ny länk ändrar inget; en NY bild utan länk (bildsökningen) tar bort den gamla länken — den hör till bilden som byttes ut
  await KB.registreraKandidatbilder([{ brand: "Bolia", model: "Zyl Puff Ø50 cm", typ: "g:puff", url: "/api/kandidatbild/zyl-a.jpg" }]);
  assert.equal(await KB.registreradKallank("Bolia", "Zyl Puff Ø50 cm", "g:puff"), sida);
  await KB.registreraKandidatbilder([{ brand: "Bolia", model: "Zyl Puff Ø50 cm", typ: "g:puff", url: "/api/kandidatbild/zyl-b.jpg" }]);
  assert.equal(await KB.registreradKandidatbild("Bolia", "Zyl Puff Ø50 cm", "g:puff"), "/api/kandidatbild/zyl-b.jpg");
  assert.equal(await KB.registreradKallank("Bolia", "Zyl Puff Ø50 cm", "g:puff"), null, "ny bild utan egen sida: ingen gammal länk");
  KB.slappKandidatbildsregister();
  assert.equal(await KB.registreradKallank("Bolia", "Zyl Puff Ø50 cm", "g:puff"), null, "och det gäller efter en omläsning också");
});

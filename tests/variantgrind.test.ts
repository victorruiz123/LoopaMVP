// ─── Variantgrinden: rätt UTFÖRANDE på modellkortet (2026-12-11) ─────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// Fältprov: säljarens Djursholm är en 3-sits, och kortet visade en 4-sits ur en Blocket-annons med rubriken "4-sits soffa från SoffaDirekt – DJURSHOLM". Kategorin (soffa) stämde, så inget stoppade den.
//
// Inga nätanrop och inga betalda anrop: sidhämtning, jämförande val och bildomdöme byts ut; nedladdningen serveras av en låtsas-fetch.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

process.env.LOOPA_KANDIDATBILDER_DIR = mkdtempSync(path.join(tmpdir(), "loopa-variant-kb-"));
delete process.env.GEMINI_API_KEY;
process.on("exit", () => rmSync(process.env.LOOPA_KANDIDATBILDER_DIR!, { recursive: true, force: true }));

const V = await import("../server/src/variantgrind.js");
const R = await import("../server/src/referensbild.js");
const L = await import("../server/src/lankbilder.js");
const X = await import("../server/src/externalImages.js");
const CT = await import("../server/src/candidateType.js");
const sharp = createRequire(new URL("../server/src/kandidatbild.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");

// Produktbild mot vit bakgrund (en beige "soffa" på vitt): bara sådana bilder får bli kortets bild (server/src/vitBakgrund.ts).
const JPEG = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } } })
  .composite([{ input: await sharp({ create: { width: 220, height: 120, channels: 3, background: { r: 190, g: 175, b: 155 } } }).png().toBuffer(), left: 90, top: 140 }])
  .jpeg()
  .toBuffer();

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

beforeEach(() => {
  delete process.env.LOOPA_VARIANTGRIND;
  L.glomLankcache();
  R.settSidhamtare(null);
  R.settBildvaljare(async () => 0);
  CT.settReferensKontroll((async () => ({ typ: true, katalog: true, undertyp: null, motiv: "soffa" })) as never);
});

const djursholm = (utforande: string | null = "3-sits") => ({ brand: "SoffaDirekt", model: "Djursholm", productType: "soffa", undertyp: null, utforande, sourceUrl: null });
const sida = (titel: string, bild: string) => async (url: string) => R.lasSida(`<html><head><title>${titel}</title><meta property="og:image" content="${bild}"></head></html>`, url);
const ANNONS = "https://www.blocket.se/recommerce/forsale/item/28788437";

test("lasUtforande: antalet sitsar i de former butiker, annonser och adresser skriver det", () => {
  const sitsar = (t: string) => V.lasUtforande(t).sitsar;
  for (const t of ["Djursholm 3-sitssoffa", "3 sits soffa", "tresitssoffa djursholm", "3-seater sofa", "3-sitsig", "https://x.se/p/djursholm-3-sits-beige/"]) assert.deepEqual(sitsar(t), ["3"], t);
  for (const t of ["2,5-sits", "2.5-sits", "2½-sits", "https://x.se/p/rio-2-5-sits", "https://x.se/p/rio-25-sits"]) assert.deepEqual(sitsar(t), ["2.5"], t);
  for (const t of ["2- och 3-sits", "3+2-sits", "https://x.se/soffor/2-3-sits"]) assert.deepEqual(sitsar(t), ["2", "3"], t);
  for (const t of ["två dynor och 2 sitsdynor", "sitthöjd 45 cm", "2 seat cushions", "Djursholm soffa", "https://x.se/item/28788437"]) assert.deepEqual(sitsar(t), [], t);
  assert.deepEqual(V.lasUtforande("Sits Impulse 3 sits", ["Sits", "Impulse"]).sitsar, ["3"], "märket Sits får inte ta bort ordet");
});

test("lasUtforande: hörnsoffa, divan och bäddsoffa är egna utföranden", () => {
  assert.deepEqual(V.lasUtforande("Hörnsoffa 5-sits").former, ["horn"]);
  assert.deepEqual(V.lasUtforande("3-sits soffa med schäslong").former, ["divan"]);
  assert.deepEqual(V.lasUtforande("https://x.se/p/rio-baddsoffa-3-sits").former, ["badd"]);
  assert.deepEqual(V.lasUtforande("Rak 3-sits soffa").former, []);
});

test("utforandeDom: annat utförande är fel, tystnad räcker inte, bekräftelse är rätt", () => {
  assert.equal(V.utforandeDom("3-sits", ["4-sits soffa från SoffaDirekt – DJURSHOLM | Blocket"]).dom, "fel");
  assert.equal(V.utforandeDom("3-sits", ["Djursholm soffa | SoffaDirekt", "DJ1SSA97"]).dom, "okant");
  assert.equal(V.utforandeDom("3-sits", ["Djursholm 2- och 3-sits"]).dom, "okant", "en serie bekräftar inte vilken storlek bilden visar");
  assert.equal(V.utforandeDom("3-sits", ["Djursholm 3-sits beige"]).dom, "ratt");
  assert.equal(V.utforandeDom("3-sits", ["Djursholm 3-sits", "djursholm-4-sits"]).dom, "fel", "en motsägelse räcker");
  assert.equal(V.utforandeDom("3-sits", ["Djursholm 3-sits med divan"]).dom, "fel");
  assert.equal(V.utforandeDom("3-sits divan", ["Djursholm 3-sits"]).dom, "okant");
  assert.equal(V.utforandeDom(null, ["Djursholm 4-sits"]).dom, "ratt", "utan känt antal finns inget att jämföra");
  assert.equal(V.utforandeDom(null, ["Rio bäddsoffa med schäslong"]).dom, "ratt", "inget känt: ingenting döms");
});

test("utforandeForKandidat: varje förslag får utförandet ur sin egen rubrik, annars ur det de andra är ense om", () => {
  const svar = ["1. Djursholm 3-sitssoffa (Mest sannolik)", "Motivering: den lägre ryggen.", "2. Sandhamn 3-sitssoffa", "3. Vaxholm", "4. Ancona 3-sits"].join("\n");
  const namn = ["Djursholm", "Sandhamn", "Vaxholm", "Ancona"];
  for (const m of namn) assert.equal(V.utforandeForKandidat(svar, m, namn), "3-sits", m);
  const blandat = ["1. Rio 3-sits med divan", "2. Nevada 2-sits", "3. Oslo"].join("\n");
  assert.equal(V.utforandeForKandidat(blandat, "Rio", ["Rio", "Nevada", "Oslo"]), "3-sits divan");
  assert.equal(V.utforandeForKandidat(blandat, "Oslo", ["Rio", "Nevada", "Oslo"]), null, "oense: inget att kräva");
  assert.equal(V.utforandeForKandidat("1. Djursholm 3-sits (finns även som hörnsoffa)", "Djursholm", ["Djursholm"]), "3-sits");
});

test("fältfallet: en 4-sits-annons blir aldrig bild åt en 3-sits, och hämtas inte ens", async () => {
  R.settSidhamtare(sida("4-sits soffa från SoffaDirekt – DJURSHOLM | Blocket", "https://img.test/4sits.jpg"));
  const { t, hamtade } = await medFetch(async (hamtade) => ({ t: await L.losFranLankar(djursholm(), [ANNONS], "job-v1"), hamtade }));
  assert.equal(t, null);
  assert.deepEqual(hamtade, []);
});

test("en annons som säger rätt antal sitsar duger; en som inte säger något duger inte", async () => {
  R.settSidhamtare(sida("3-sits soffa SoffaDirekt Djursholm", "https://img.test/3sits.jpg"));
  assert.equal((await medFetch(() => L.losFranLankar(djursholm(), [ANNONS], "job-v2")))?.steg, "M");
  L.glomLankcache();
  R.settSidhamtare(sida("Soffa SoffaDirekt Djursholm", "https://img.test/okand.jpg"));
  assert.equal(await medFetch(() => L.losFranLankar(djursholm(), [ANNONS], "job-v3")), null);
});

test("lankarForModell: en adress som säger ett annat utförande är inte kortets sida", () => {
  const fyra = "https://www.soffadirekt.se/sv/artiklar/djursholm-4-sits-beige.html";
  const tre = "https://www.soffadirekt.se/sv/artiklar/djursholm-3-sits-beige.html";
  assert.deepEqual(L.lankarForModell(djursholm(), [fyra, tre]).produkt, [tre]);
});

test("pickReferenceRows (steg C): titeln eller sidans adress måste bekräfta antalet sitsar", () => {
  const rad = (n: number, alt: string, page: string) => ({ src: `https://t.test/${n}.jpg`, alt, w: 800, h: 600, source: "SoffaDirekt", page });
  const rader = [
    rad(1, "SoffaDirekt Djursholm soffa", "https://www.soffadirekt.se/p/djursholm"),
    rad(2, "SoffaDirekt Djursholm 4-sits soffa", "https://www.soffadirekt.se/p/djursholm-b"),
    rad(3, "SoffaDirekt Djursholm 3-sits soffa", "https://www.soffadirekt.se/p/djursholm-c"),
    rad(4, "SoffaDirekt Djursholm soffa beige", "https://www.nicehome.se/soffadirekt-djursholm-3-sits-beige/"),
  ];
  const val = X.pickReferenceRows(rader, "Djursholm", "SoffaDirekt", "soffa", null, "3-sits").map((r) => r.src);
  assert.deepEqual(val.sort(), ["https://t.test/3.jpg", "https://t.test/4.jpg"]);
});

test("registrets nyckel skiljer utförandena, och nödbromsen stänger av grinden", async () => {
  assert.notEqual(V.registerTyp(djursholm("3-sits")), V.registerTyp(djursholm("4-sits")));
  assert.equal(V.registerTyp({ productType: "fåtölj", model: "Impulse" }), "fatolj");
  process.env.LOOPA_VARIANTGRIND = "0";
  R.settSidhamtare(sida("4-sits soffa SoffaDirekt Djursholm", "https://img.test/4b.jpg"));
  assert.equal((await medFetch(() => L.losFranLankar(djursholm(), [ANNONS], "job-v4")))?.steg, "M");
});

// SoffaDirekt DJURSHOLM, 2026-12-12: säljaren valde 3-sitssoffan och fick
//   - ingen bredd under "Måtten" (djup, höjd och sitthöjd hittades, bredden inte — och typiska mått fylldes bara på när INGET mått fanns),
//   - armstödshöjd under "Specifikationer",
//   - "källa" på varje mått och material som pekade på DJURSHOLM-FÅTÖLJENS sida,
//   - bredden 112 cm och sittdjupet 58 cm — fåtöljens — inskrivna som soffans mått,
//   - ett nypris som inte syntes alls.
// Testerna nedan håller var och en av dem. Adresserna och AI-svaret är de riktiga.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

process.env.LOOPA_KANDIDATBILDER_DIR = mkdtempSync(nodePath.join(tmpdir(), "loopa-kalla-"));
const sharpLib = createRequire(new URL("../server/src/kandidatbild.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");
const BILDBYTES = await sharpLib({ create: { width: 600, height: 450, channels: 3, background: { r: 255, g: 255, b: 255 } } })
  .composite([{ input: await sharpLib({ create: { width: 330, height: 180, channels: 3, background: { r: 190, g: 175, b: 155 } } }).png().toBuffer(), left: 135, top: 135 }])
  .jpeg()
  .toBuffer(); // vit bakgrund (vitBakgrund.ts)
const lokalBild = (url: string) => `/api/kandidatbild/${createHash("sha1").update(url).digest("hex")}.jpg`;

import { verifyClaims } from "../server/src/research/verify.js";
import { normalizeDimension, normalizeMaterial } from "../server/src/research/normalize.js";
import { attributeSources, pickModelPage, singleVariantSpec, uppskattadeMattUrSvar } from "../server/src/externalIdentify.js";
import { fyllGrundmatt } from "../server/src/grundmatt.js";
import { rensaKallor } from "../server/src/kallkontroll.js";
import type { ListingAttribute } from "../server/src/types.js";

const FATOLJ = "https://www.soffadirekt.se/sv/artiklar/djursholm-fatolj-beige.html";
const SOFFA = "https://garderobsform.se/p/djursholm-3-sits-beige/";
const PRODUKT = { productType: "soffa", utforande: "3-sits", brand: "SoffaDirekt", model: "DJURSHOLM" };

const dim = (type: string, value: number, sourceUrl: string) =>
  normalizeDimension({ type, label: type, value, valueMax: null, unit: "cm", appliesTo: null, sourceUrl, quote: null })!;
const mat = (component: string, material: string, sourceUrl: string) =>
  normalizeMaterial({ component, material, detail: null, appliesTo: null, sourceUrl, quote: null })!;

// ─── 1. Källor: hellre ingen länk än fel länk ────────────────────────────────────────────────────

test("verifieringen tar bort en länk till fåtöljen men behåller uppgiften, obekräftad", async () => {
  const out = await verifyClaims({
    brand: "SoffaDirekt",
    model: "DJURSHOLM",
    produkt: PRODUKT,
    // Verktyget BESÖKTE fåtöljens sida — och det ändrar inget: att ha läst en sida gör den inte till soffans.
    knownUrls: new Set([FATOLJ, SOFFA]),
    dimensions: [dim("overall_depth", 95, FATOLJ), dim("overall_height", 84, SOFFA)],
    materials: [mat("Ben", "Mörkbrunt bokträ", FATOLJ)],
    facts: [],
    fetchPage: async () => "DJURSHOLM 3-sits soffa Höjd: 84 cm",
  });
  const djup = out.dimensions.find((d) => d.type === "overall_depth")!;
  assert.equal(djup.sourceUrl, null, "ingen länk till fel möbel");
  assert.equal(djup.verification, "unverified");
  assert.equal(djup.verified, false);
  assert.equal(out.materials[0].sourceUrl, null);
  assert.ok(out.unlinkable.includes(FATOLJ));
  assert.equal(out.dimensions.find((d) => d.type === "overall_height")!.sourceUrl, SOFFA, "soffans egen sida behåller sin länk");
  assert.equal(out.rejected.length, 0, "uppgifterna står kvar — bara länken försvinner");
});

test("utan känd produkt görs ingen typkontroll (som förut)", async () => {
  const out = await verifyClaims({
    brand: "SoffaDirekt",
    model: "DJURSHOLM",
    knownUrls: new Set([FATOLJ]),
    dimensions: [dim("overall_depth", 95, FATOLJ)],
    materials: [],
    facts: [],
    fetchPage: async () => "DJURSHOLM Djup: 95 cm",
  });
  assert.equal(out.dimensions[0].sourceUrl, FATOLJ);
});

test("pickModelPage väljer aldrig fåtöljen åt soffan — då hellre ingen sida", () => {
  assert.equal(pickModelPage([FATOLJ, SOFFA], "DJURSHOLM", "SoffaDirekt", PRODUKT), SOFFA);
  assert.equal(pickModelPage([FATOLJ], "DJURSHOLM", "SoffaDirekt", PRODUKT), null, "ingen sida är bättre än fel sida");
  assert.equal(pickModelPage([FATOLJ], "DJURSHOLM", "SoffaDirekt"), FATOLJ, "utan produkt som förut");
});

test("attributeSources ger inte fåtöljens sida åt uppgifter som saknar länk", () => {
  const spec = { dimensions: [{ type: "overall_depth", value: 95, sourceUrl: null, quote: "djup 95" }], materials: [], sourcesUsed: [] };
  const ut = attributeSources(spec, "DJURSHOLM", "SoffaDirekt", [FATOLJ], PRODUKT) as typeof spec;
  assert.equal(ut.dimensions[0].sourceUrl, null);
  assert.equal(ut.sourcesUsed.length, 0, "fåtöljen tas inte heller upp som använd källa");
});

test("nyprisets källa är aldrig en sida om fel möbel", () => {
  const spec = { dimensions: [], materials: [], retailPriceSek: 9995, retailPriceSourceUrl: FATOLJ };
  const fel = singleVariantSpec(spec, "DJURSHOLM", "SoffaDirekt", [FATOLJ], PRODUKT) as { retailPriceSourceUrl: string | null };
  assert.equal(fel.retailPriceSourceUrl, null, "bara fåtöljen att välja på: ingen länk alls");
  const ratt = singleVariantSpec(spec, "DJURSHOLM", "SoffaDirekt", [FATOLJ, SOFFA], PRODUKT) as { retailPriceSourceUrl: string | null };
  assert.equal(ratt.retailPriceSourceUrl, SOFFA);
});

test("rensaKallor tar länken men inte värdet från en rad som pekar på fel möbel", () => {
  const rader = [
    { key: "djup", label: "Djup", value: "95 cm", sourceUrl: FATOLJ, verified: true, verification: "page_confirmed" },
    { key: "hojd", label: "Höjd", value: "84 cm", sourceUrl: SOFFA, verified: true, verification: "page_confirmed" },
  ];
  const { rader: ut, rensade } = rensaKallor(rader, PRODUKT);
  assert.equal(rensade, 1);
  assert.deepEqual(ut[0], { key: "djup", label: "Djup", value: "95 cm", sourceUrl: null, verified: false, verification: "unverified" });
  assert.equal(ut[1].sourceUrl, SOFFA);
});

test("sidskörden: fåtöljens sida ger varken bild eller mått åt soffan, och soffans sida gör det", async () => {
  const { resolveProductPage } = await import("../server/src/candidateImages.js");
  const sida = (titel: string, bild: string, matt: string) =>
    `<html><head><title>${titel}</title><meta property="og:image" content="${bild}"></head><body><table>${matt}</table></body></html>`;
  const FATOLJ_HTML = sida("DJURSHOLM Fåtölj Beige", "https://x.se/fatolj.jpg", "<tr><th>Bredd</th><td>112 cm</td></tr><tr><th>Sittdjup</th><td>58 cm</td></tr>");
  const SOFFA_HTML = sida("DJURSHOLM 3-sits Beige", "https://x.se/soffa.jpg", "<tr><th>Bredd</th><td>202 cm</td></tr>");
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const u = String(input);
    if (u.endsWith(".jpg")) return new Response(BILDBYTES, { headers: { "content-type": "image/jpeg" } });
    if (u === FATOLJ) return new Response(FATOLJ_HTML, { headers: { "content-type": "text/html" } });
    if (u === SOFFA) return new Response(SOFFA_HTML, { headers: { "content-type": "text/html" } });
    return new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  try {
    const kalla = [
      { title: "SoffaDirekt", url: FATOLJ, qualityTier: 1 as const },
      { title: "Garderobsform", url: SOFFA, qualityTier: 2 as const },
    ];
    const bara = await resolveProductPage({ brand: "SoffaDirekt", model: "DJURSHOLM", ...PRODUKT }, [kalla[0]]);
    assert.equal(bara.image, null, "bara fåtöljens sida: ingen bild är bättre än fåtöljens");
    assert.deepEqual(bara.specs, [], "och inga mått — bredden 112 var fåtöljens");

    const bada = await resolveProductPage({ brand: "SoffaDirekt", model: "DJURSHOLM", ...PRODUKT }, kalla);
    assert.equal(bada.image?.sourceUrl, SOFFA);
    assert.equal(bada.image?.url, lokalBild("https://x.se/soffa.jpg"));
    assert.deepEqual(bada.specs.map((s) => `${s.label}=${s.value}`), ["Bredd=202 cm"]);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(process.env.LOOPA_KANDIDATBILDER_DIR!, { recursive: true, force: true });
  }
});

// ─── 2. Bredden: AI-lägets egen uppskattning följer med ──────────────────────────────────────────

const SVARET = `Variant: DJURSHOLM 3-sitssoffa, slätt polyestertyg med svag struktur i beige (mörkbruna träben)
Mått i cm: Bredd 202 (uppskattat), djup 95, höjd 84, sitthöjd 43, armstödshöjd 27
Material: Stomme av furuträ, träfiberskiva och plywood`;

test("'Bredd 202 (uppskattat)' i AI-lägets svar tas med som uppskattat mått — resten är inte uppskattat", () => {
  assert.deepEqual(uppskattadeMattUrSvar(SVARET), [{ type: "overall_width", value: 202 }]);
});

test("uppskattade mått: bara grundmått, bara märkta, rimliga tal", () => {
  assert.deepEqual(uppskattadeMattUrSvar("Djup 95, höjd 84 (uppskattat), armstödshöjd 27 (uppskattat)"), [{ type: "overall_height", value: 84 }]);
  assert.deepEqual(uppskattadeMattUrSvar("Bredd: ca 202 cm (uppskattat)"), [{ type: "overall_width", value: 202 }]);
  assert.deepEqual(uppskattadeMattUrSvar("Bredd 20000 (uppskattat)"), []);
  assert.deepEqual(uppskattadeMattUrSvar("Bredd okänd"), []);
  assert.deepEqual(uppskattadeMattUrSvar("sitthöjd 43 (uppskattat) och sitthöjd 50 (uppskattat)"), [{ type: "seat_height", value: 43 }], "första gäller");
});

// ─── 3. Grundmåtten: saknas ett, står det under Måtten som uppskattat med ca ─────────────────────

const rad = (key: string, label: string, value: string, extra: Partial<ListingAttribute> = {}): ListingAttribute => ({ key, label, value, sourceUrl: null, ...extra });

/** Kortet som det såg ut: djup, höjd, sitthöjd, armstödshöjd — och ingen bredd. */
const DJURSHOLM_KORT = [
  rad("djup", "Djup", "95 cm", { kind: "dimension" }),
  rad("hojd", "Höjd", "84 cm", { kind: "dimension" }),
  rad("sitthojd", "Sitthöjd", "43 cm", { kind: "dimension" }),
  rad("armstodshojd", "Armstödshöjd", "27 cm", { kind: "dimension" }),
  rad("material_stomme", "Stomme", "Furuträ, träfiberskiva och plywood", { kind: "material" }),
];
const KONTEXT = ["soffa", "3-sits", "Stilren 3-sitssoffa Djursholm från SoffaDirekt"];

test("saknad bredd fylls på som uppskattad — med AI-lägets egen siffra när den finns", async () => {
  const g = await fyllGrundmatt(DJURSHOLM_KORT, KONTEXT, [], [{ type: "overall_width", value: 202 }]);
  assert.deepEqual(g.added, ["Bredd"]);
  const bredd = g.attributes.find((a) => a.key === "bredd")!;
  assert.equal(bredd.value, "ca 202 cm");
  assert.equal(bredd.estimated, true);
  assert.equal(bredd.sourceUrl, null, "en uppskattning har aldrig en källa");
  assert.equal(g.allEstimated, false);
  assert.match(g.note ?? "", /^Bredd gick inte att belägga mot någon källa\. Det visas med "ca"/);
  // Det som fanns rörs inte, och inget annat läggs till.
  assert.deepEqual(g.attributes.slice(0, DJURSHOLM_KORT.length), DJURSHOLM_KORT);
  assert.equal(g.attributes.length, DJURSHOLM_KORT.length + 1);
});

test("utan AI-uppskattning används typiska mått för en 3-sitssoffa (ca 210)", async () => {
  const g = await fyllGrundmatt(DJURSHOLM_KORT, KONTEXT);
  assert.equal(g.attributes.find((a) => a.key === "bredd")?.value, "ca 210 cm");
  assert.match(g.basis ?? "", /3-sitssoffa/);
});

test("en rad som redan finns uppskattas inte, och en AI-uppskattning ersätter aldrig ett belagt mått", async () => {
  const kort = [...DJURSHOLM_KORT, rad("bredd", "Bredd", "198 cm", { sourceUrl: SOFFA })];
  const g = await fyllGrundmatt(kort, KONTEXT, [], [{ type: "overall_width", value: 202 }]);
  assert.deepEqual(g.added, []);
  assert.equal(g.attributes, kort, "oförändrad — samma lista tillbaka");
});

test("'Total bredd' är bredden, inte en saknad rad", async () => {
  const kort = [...DJURSHOLM_KORT, rad("total_bredd", "Total bredd", "200 cm", { kind: "dimension" })];
  assert.deepEqual((await fyllGrundmatt(kort, KONTEXT)).added, []);
});

test("en rund möbel har en diameter och ingen bredd att fylla på", async () => {
  const kort = [rad("diameter", "Diameter", "120 cm"), rad("hojd", "Höjd", "74 cm")];
  const g = await fyllGrundmatt(kort, ["matbord", "runt matbord"]);
  assert.deepEqual(g.added, []);
});

test("en rad forskningen hållit tillbaka (skiljer sig mellan utförandena) gissas inte", async () => {
  const utanBredd = DJURSHOLM_KORT;
  const g = await fyllGrundmatt(utanBredd, KONTEXT, ["overall_width"]);
  assert.deepEqual(g.added, [], "säljaren ska välja utförande, inte få en gissning som ser ut som svaret");
});

test("bord mäts längd × bredd: saknas bara långsidan fylls den på", async () => {
  const kort = [rad("djup", "Djup", "90 cm"), rad("hojd", "Höjd", "75 cm")];
  const g = await fyllGrundmatt(kort, ["matbord"]);
  assert.deepEqual(g.added, ["Längd"]);
  assert.equal(g.attributes.find((a) => a.key === "langd")?.value, "ca 160 cm");
});

test("armstödshöjd och andra delmått gissas aldrig", async () => {
  const kort = [rad("bredd", "Bredd", "200 cm"), rad("djup", "Djup", "95 cm"), rad("hojd", "Höjd", "84 cm"), rad("sitthojd", "Sitthöjd", "43 cm")];
  const g = await fyllGrundmatt(kort, KONTEXT);
  assert.deepEqual(g.added, []);
});

test("generatorns ensureDimensions: hittas inga mått alls är allt uppskattat och noten den gamla", async () => {
  const g = await fyllGrundmatt([], ["IKEA NORDVIKEN barstol"]);
  assert.deepEqual(g.added, ["Bredd", "Djup", "Höjd", "Sitthöjd"]);
  assert.equal(g.allEstimated, true);
  assert.match(g.note ?? "", /Måtten kunde inte beläggas mot någon källa.*barstol/);
});

test("generatorns modul laddas från landningssidans mapp (kontraktet fyllGrundmatt bygger på)", async () => {
  const specs = (await import(
    pathToFileURL(nodePath.resolve("loopa-landing-page-main/functions/api/_shared/seller-specs.ts")).href
  )) as { ensureDimensions: unknown };
  assert.equal(typeof specs.ensureDimensions, "function");
});

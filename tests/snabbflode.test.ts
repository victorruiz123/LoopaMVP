// ─── Det snabbare SerpApi-flödet (2026-12-14) ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// Källsidorna per förslag, sidans storlek mot kortets, delad modellbild mellan storlekar, omsändningen av korttolkningen. Inga nätanrop och inga betalda anrop.
// Namnen och adresserna är de riktiga ur körningen som tog 89 sekunder (Bolia Zyl i fyra storlekar, tre utan bild och tre med fel källa).

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

process.env.LOOPA_KANDIDATBILDER_DIR = mkdtempSync(path.join(tmpdir(), "loopa-snabbflode-kb-"));
delete process.env.LOOPA_AIMODE_MARKNADSLANK;
process.on("exit", () => rmSync(process.env.LOOPA_KANDIDATBILDER_DIR!, { recursive: true, force: true }));

const F = await import("../server/src/forslagskallor.js");
const R = await import("../server/src/referensbild.js");
const L = await import("../server/src/lankbilder.js");
const T = await import("../server/src/candidateType.js");
const { medOmsandning, tagForberedd, forberedOversattning } = await import("../server/src/externalIdentify.js");
const { delaSyskonbilder } = await import("../server/src/pipeline/identify.js");
const sharp = createRequire(new URL("../server/src/kandidatbild.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");

/** Bolias produktbilder är breda (1100×530). */
const BRED = await sharp({ create: { width: 1100, height: 530, channels: 3, background: { r: 255, g: 255, b: 255 } } })
  .composite([{ input: await sharp({ create: { width: 700, height: 250, channels: 3, background: { r: 190, g: 175, b: 155 } } }).png().toBuffer(), left: 200, top: 140 }])
  .jpeg()
  .toBuffer(); // vit bakgrund (vitBakgrund.ts)
async function medFetch(fn: () => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(BRED, { status: 200, headers: { "content-type": "image/jpeg" } })) as unknown as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
}

beforeEach(() => {
  T.settReferensKontroll((async (_b: Buffer, fam: string) => ({ typ: true, katalog: true, undertyp: null, motiv: fam })) as never);
  T.glomBildtypsavgoranden();
  L.glomLankcache();
  R.settSidhamtare(null);
  R.settBildvaljare(null);
});

const SIDA50 = "https://www.bolia.com/sv-se/mobler/puffar/02-023-35_00119/";
const SIDA70 = "https://www.bolia.com/sv-se/mobler/puffar/02-023-37_00119/";

test("forslagskallor: rubrik följd av fältlista — den utpekade produktsidan först, google-länkar bort", () => {
  const ut = F.forslagskallor({
    references: [
      { index: 0, link: "https://www.blocket.se/annons/1" },
      { index: 1, link: SIDA70 },
      { index: 2, link: "https://www.google.com/search?q=x" },
    ],
    text_blocks: [
      { type: "heading", snippet: "1. Zyl Puff Ø70 cm" },
      { type: "list", list: [{ snippet: "Säkerhet: hög", reference_indexes: [0, 2] }, { snippet: "Produktsida: Zyl Puff Ø70 cm på BOLIA", reference_indexes: [1] }] },
    ],
  });
  assert.deepEqual(ut, [{ rubrik: "1. Zyl Puff Ø70 cm", lankar: [SIDA70, "https://www.blocket.se/annons/1"] }]);
});

test("forslagskallor: en lista där varje punkt är ett förslag med fälten under sig", () => {
  const ut = F.forslagskallor({
    text_blocks: [
      {
        type: "list",
        list: [
          { snippet: "**Zyl Puff Ø50 cm**", list: [{ snippet: "Länk: Bolia", snippet_links: [{ link: SIDA50 }] }] },
          { snippet: "Zyl Puff Ø70 cm", list: [{ snippet: "Länk: Bolia", snippet_links: [{ link: SIDA70 }] }] },
        ],
      },
    ],
  });
  assert.deepEqual(ut.map((x) => [x.rubrik, x.lankar]), [["Zyl Puff Ø50 cm", [SIDA50]], ["Zyl Puff Ø70 cm", [SIDA70]]]);
  assert.deepEqual(F.forslagskallor(null), []);
});

test("lankarPerKort: samma storlek, och det längsta modellnamnet vinner", () => {
  const ut = F.lankarPerKort(
    ["Zyl Puff Ø50 cm", "Zyl Puff Ø70 cm", "Stockholm 3-sits", "Stockholm Premium 3-sits"],
    [
      { rubrik: "2. Zyl Puff Ø70 cm", lankar: [SIDA70] },
      { rubrik: "Zyl Puff Ø50 cm", lankar: [SIDA50] },
      { rubrik: "Stockholm Premium 3-sits soffa", lankar: ["https://x.test/premium"] },
    ],
  );
  assert.deepEqual(ut.get("Zyl Puff Ø70 cm"), [SIDA70]);
  assert.deepEqual(ut.get("Zyl Puff Ø50 cm"), [SIDA50]);
  assert.deepEqual(ut.get("Stockholm Premium 3-sits"), ["https://x.test/premium"]);
  assert.equal(ut.has("Stockholm 3-sits"), false);
});

test("puff ur förslagets rubrik, fast kortnamnet tappat ordet — en fåtölj med pall till är ingen puff", () => {
  const k = (rubrik: string) => ({ rubrik, lankar: [SIDA50] });
  assert.deepEqual(
    [...F.puffarPerKort(["Zyl Ø50 cm", "Zyl Ø70 cm", "Strandmon", "Kivik"], [k("Zyl Puff Ø50 cm"), k("2. Zyl Ø70 cm"), k("Strandmon fåtölj med pall"), k("Kivik fotpall")])],
    ["Zyl Ø50 cm", "Kivik"],
  );
});

test("sidans storlek mot kortets: samma, annan, okänd", () => {
  assert.deepEqual(F.cmTal("Zyl Puff Ø70, matta 140x200 cm, 3-sits").sort((a, b) => a - b), [70, 140, 200]);
  assert.equal(F.storlekPaSidan("Zyl Puff Ø70 cm", ["Zyl Puff 70 cm | BOLIA"]), "samma");
  assert.equal(F.storlekPaSidan("Zyl Puff Ø70 cm", ["Zyl Puff 50 cm | BOLIA"]), "annan");
  assert.equal(F.storlekPaSidan("Zyl Puff Ø70 cm", ["Zyl puff | BOLIA"]), "okand");
  assert.equal(F.storlekPaSidan("Zyl", ["Zyl Puff 50 cm"]), "okand");
});

test("sidans storlek: måttet utan enhet i titeln och måttet i adressen räknas (Front of Sweden, 2026-12-17)", () => {
  const fos = ["Zyl Puff Rund | 90 | BOLIA | Front of Sweden", "Zyl Puff Rund | 90"];
  const o90 = "https://frontofsweden.com/mobler-inredning/zyl-puff-o90";
  // Ø90-sidan är inte Ø70:s eller Ø130:s sida (den fick tidigare gälla för alla tre)
  assert.equal(F.storlekPaSidan("Zyl Puff Ø70 cm", fos, o90), "annan");
  assert.equal(F.storlekPaSidan("Zyl Puff Ø130 cm", fos, o90), "annan");
  assert.equal(F.storlekPaSidan("Zyl Puff Ø90 cm", fos, o90), "samma");
  // bara titeln med ett naket tal räcker också, och bara adressen likaså
  assert.equal(F.storlekPaSidan("Zyl Puff Ø70 cm", fos), "annan");
  assert.equal(F.storlekPaSidan("Zyl Puff Ø90 cm", fos), "samma");
  assert.equal(F.storlekPaSidan("Zyl Puff Ø70 cm", ["Zyl Puff Rund | BOLIA"], o90), "annan");
  assert.equal(F.storlekPaSidan("Zyl Puff Ø90 cm", ["Zyl Puff Rund | BOLIA"], o90), "samma");
  // en sida utan något mått alls är fortfarande okänd, och kortet utan mått likaså
  assert.equal(F.storlekPaSidan("Zyl Puff Ø70 cm", ["Zyl Puff Rund | BOLIA"], "https://frontofsweden.com/mobler-inredning/zyl-puff"), "okand");
  assert.equal(F.storlekPaSidan("Zyl", fos, o90), "okand");
  // adresser: O/Ø direkt efter skiljetecken, cm-tal, kodad Ø; produktkoder och frågedel räknas inte
  assert.deepEqual(F.cmTalIAdress("https://x.se/zyl-puff-o70"), [70]);
  assert.deepEqual(F.cmTalIAdress("https://x.se/zyl-puff-%C3%B850"), [50]);
  assert.deepEqual(F.cmTalIAdress("https://x.se/bord-120cm-ek"), [120]);
  assert.deepEqual(F.cmTalIAdress("https://www.bolia.com/sv-se/mobler/pufar/zyl-puff/02-023-40_00246/"), []);
  assert.deepEqual(F.cmTalIAdress("https://x.se/soffa-olivia?variant=o90"), []);
  assert.deepEqual(F.cmTalIAdress("https://x.se/ottoman-70"), []);
  assert.deepEqual(F.nakenaTal("Zyl Puff Rund | 90 | BOLIA | Front of Sweden"), [90]);
  assert.deepEqual(F.nakenaTal("Zyl Puff 2024 | BOLIA"), []);
});

test("puff: läses ur modellens namn, inte ur löptext om tillbehör", () => {
  assert.ok(T.puffINamnet("Zyl Puff Ø70 cm"));
  assert.ok(T.puffINamnet("Kivik fotpall"));
  assert.ok(!T.puffINamnet("Ektorp fåtölj"));
  assert.equal(T.undertypI("fåtöljen finns med pall"), null);
});

test("en angiven sida med nummer i adressen duger som möjlig sida, men inte som produktsida på namnet", () => {
  const puff = { model: "Zyl Puff Ø70 cm", productType: "stol", undertyp: "puff" as const };
  assert.ok(R.arMojligSida(SIDA70, puff));
  assert.ok(!R.arProduktsida(SIDA70, puff));
  assert.ok(!R.arMojligSida("https://www.blocket.se/annons/1", puff));
});

test("fyra storlekar: varje kort får bilden och källan från SIN angivna sida, trots nummeradresser och breda bilder", async () => {
  const storlekar = [50, 70, 90, 130];
  const adress = (cm: number) => `https://www.bolia.com/sv-se/mobler/puffar/02-023-${cm}_00119/`;
  R.settSidhamtare(async (url) => {
    const cm = storlekar.find((s) => url === adress(s));
    return cm ? R.lasSida(`<html><head><title>Zyl Puff ${cm} cm | BOLIA</title><meta property="og:image" content="https://cdn.test/zyl${cm}.jpg"></head></html>`, url) : null;
  });
  R.settBildvaljare(async () => 0);
  await medFetch(async () => {
    for (const cm of storlekar) {
      const t = await L.losFranLankar({ brand: "Bolia", model: `Zyl Puff Ø${cm} cm`, productType: "stol", undertyp: "puff", sourceUrl: null, citerade: [adress(cm)] }, [], "job-s1");
      assert.equal(t?.source, adress(cm), `${cm} cm`);
      assert.equal(t?.delad, undefined);
    }
  });
});

test("en sida för en annan storlek lånar bara ut bilden (delad): den blir aldrig kortets källa", async () => {
  R.settSidhamtare(async (url) => R.lasSida(`<html><head><title>Zyl Puff 50 cm | BOLIA</title><meta property="og:image" content="https://cdn.test/zyl50.jpg"></head></html>`, url));
  R.settBildvaljare(async () => 0);
  await medFetch(async () => {
    const t = await L.losFranLankar({ brand: "Bolia", model: "Zyl Puff Ø90 cm", productType: "stol", undertyp: "puff", sourceUrl: null, citerade: [SIDA50] }, [], "job-s2");
    assert.equal(t?.delad, true);
  });
});

test("delad modellbild: ett kort utan bild får syskonets bild utan källa — aldrig över modell, utförande eller möbeltyp", () => {
  const kort = (model: string, extra: Record<string, unknown> = {}) => ({ brand: "Bolia", model, productType: "stol", undertyp: "puff", imageUrl: null, imageSource: null, ...extra }) as never as Parameters<typeof delaSyskonbilder>[0][number];
  const med = kort("Zyl Puff Ø50 cm", { imageUrl: "/api/kandidatbild/a.jpg", imageSource: SIDA50 });
  const utan = kort("Zyl Puff Ø70 cm");
  const annan = kort("Cosima Ø70 cm");
  const annanTyp = kort("Zyl Puff Ø90 cm", { productType: "bord" });
  assert.deepEqual(delaSyskonbilder([med, utan, annan, annanTyp]), ["Zyl Puff Ø70 cm"]);
  assert.equal(utan.imageUrl, "/api/kandidatbild/a.jpg");
  assert.equal(utan.imageSource, null);
  assert.equal(annan.imageUrl, null);
  assert.equal(annanTyp.imageUrl, null);
});

test("omsändning: ett snabbt svar ger ett enda anrop, ett långsamt skickas en gång till och det första som lyckas gäller", async () => {
  const paus = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let n = 0;
  assert.equal(await medOmsandning(async () => ++n, 50), 1);
  assert.equal(n, 1);
  n = 0;
  assert.equal(
    await medOmsandning(async () => {
      const nr = ++n;
      await paus(nr === 1 ? 200 : 5);
      return nr;
    }, 20),
    2,
  );
  // Faller det ena gäller det andra; faller båda kastas felet.
  n = 0;
  assert.equal(
    await medOmsandning(async () => {
      if (++n === 2) throw new Error("nej");
      await paus(60);
      return "första";
    }, 20),
    "första",
  );
  await assert.rejects(
    medOmsandning(async () => {
      await paus(40);
      throw new Error("båda föll");
    }, 10),
    /båda föll/,
  );
  // Ett snabbt fel skickas inte om.
  n = 0;
  await assert.rejects(medOmsandning(async () => Promise.reject(new Error(`fel ${++n}`)), 50), /fel 1/);
  assert.equal(n, 1);
});

test("översättning i förväg: ett för kort svar förbereds inte", () => {
  forberedOversattning("kort", [], "Bolia");
  assert.equal(tagForberedd("kort", [], "Bolia"), null);
});

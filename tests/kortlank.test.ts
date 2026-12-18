// ─── Länken under modellkortet (2026-12-16) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// Fältprov: korten "Valen 250" och "Valen 330" länkade till Sweefs Elefanten-sida. Länken får bara peka på sidan för kortets egen modell.
// Inga nätanrop: ren funktion mot länklistan från den riktiga körningen (jobb 0bbfa9ff).

import { test } from "node:test";
import assert from "node:assert/strict";

const { kortLank, familjeord, familjeIAdress, renFamiljesida } = await import("../server/src/kortlank.js");

const LANKAR = [
  "https://sweef.se/p/soffor/valen?v=VAL-35",
  "https://sweef.se/p/soffor/valen",
  "https://sweef.se/p/soffor/valen?v=VAL-4",
  "https://sweef.se/p/soffor/elefanten",
  "https://sweef.se/p/soffor/valen?extras=LC&frame=SOL-99&v=VAL-35",
  "https://sweef.se/c/mobler/soffor",
  "https://sweef.se/c-soffor",
  "https://sweef.se/p/soffor/elefanten?v=ELE-35CAS",
];

test("familjeord: modellens eget namn är första ordet utan storlek", () => {
  assert.equal(familjeord("Valen 250 (250 cm)"), "valen");
  assert.equal(familjeord("Elefanten rak - Casual"), "elefanten");
  assert.equal(familjeord("Valen (XL)"), "valen");
  assert.equal(familjeord("Zyl Puff Ø70 cm"), "zyl");
});

test("familjeIAdress: sökvägen ska bära namnet som helt ord, värdnamnet och kategorisidor räknas inte", () => {
  assert.equal(familjeIAdress("https://sweef.se/p/soffor/valen", "Valen 250"), true);
  assert.equal(familjeIAdress("https://sweef.se/p/soffor/elefanten", "Valen 250"), false, "annan modells sida");
  assert.equal(familjeIAdress("https://sweef.se/c/mobler/soffor", "Valen 250"), false, "kategorisida");
  assert.equal(familjeIAdress("https://valen.example.com/p/soffa", "Valen"), false, "namnet i värdnamnet säger inget om sidan");
  assert.equal(familjeIAdress("https://shop.se/p/valencia-soffa", "Valen"), false, "ett ord som bara börjar likadant");
});

test("kortLank: Valen 250 och Valen 330 får Valens grundsida, aldrig Elefanten och aldrig en annan variants sida", () => {
  assert.equal(kortLank(LANKAR, "Valen 250 (250 cm)", "Sweef"), "https://sweef.se/p/soffor/valen");
  assert.equal(kortLank(LANKAR, "Valen 330", "Sweef"), "https://sweef.se/p/soffor/valen");
});

test("kortLank: AI-lägets egen koppling (VAL-35 till Valen XL) väger tyngre än grundsidan; utan den blir det grundsidan", () => {
  assert.equal(kortLank(LANKAR, "Valen (XL)", "Sweef", "https://sweef.se/p/soffor/valen?v=VAL-35"), "https://sweef.se/p/soffor/valen?v=VAL-35");
  assert.equal(kortLank(LANKAR, "Valen (XL)", "Sweef"), "https://sweef.se/p/soffor/valen");
});

test("kortLank: kortets egna tillägg väljer variantsidan (rak - Casual → ?v=ELE-35CAS)", () => {
  assert.equal(kortLank(LANKAR, "Elefanten rak - Casual", "Sweef"), "https://sweef.se/p/soffor/elefanten?v=ELE-35CAS");
});

test("kortLank: ingen sida med modellens namn, annonssajter och bildfiler ger ingen länk", () => {
  assert.equal(kortLank(LANKAR, "Mammuten", "Sweef"), null);
  assert.equal(kortLank(["https://www.tradera.com/item/1/valen-soffa", "https://sweef.se/img/valen.jpg"], "Valen", "Sweef"), null);
  assert.equal(kortLank([], "Valen", "Sweef"), null);
});

test("kortLank: ett mått i namnet (Zyl Puff Ø70) väljer inte Ø50-sidan när måttet filtreras bort före valet, och grundsidan duger", () => {
  const l = ["https://shop.se/p/zyl-puff-o50-cm", "https://shop.se/p/zyl-puff"];
  assert.equal(kortLank(l.filter((u) => !/o50/.test(u)), "Zyl Puff Ø70 cm", "Zyl"), "https://shop.se/p/zyl-puff");
});

test("renFamiljesida: bara modellens rena grundsida, aldrig en variant-, storleks- eller undermodellsida", () => {
  assert.equal(renFamiljesida("https://sweef.se/p/soffor/valen", "Valen (285 cm) Xl"), true);
  assert.equal(renFamiljesida("https://sweef.se/p/soffor/valen/", "Valen 250"), true);
  assert.equal(renFamiljesida("https://shop.se/p/valen-3-sits-soffa", "Valen"), false); // siffra i adressen: kan vara en storlek
  assert.equal(renFamiljesida("https://sweef.se/p/soffor/valen?v=VAL-250", "Valen 250"), false);
  assert.equal(renFamiljesida("https://sweef.se/p/soffor/valen-pre-made", "Valen (285 cm) Xl"), false);
  assert.equal(renFamiljesida("https://sweef.se/p/soffor/valen-pre-made", "Valen Pre-made (XL)"), true);
  assert.equal(renFamiljesida("https://sweef.se/p/soffor/elefanten", "Valen (285 cm) Xl"), false);
});

test("kortLank: kort med mått i namnet (Valen (285 cm) Xl) får grundsidan, inte pre-made- eller VAL-250-sidan, när bara de rena sidorna släpps in", () => {
  const pool = [
    "https://sweef.se/p/soffor/valen-pre-made",
    "https://sweef.se/p/soffor/valen?v=VAL-250",
    "https://sweef.se/p/soffor/valen",
  ];
  const tillat = pool.filter((u) => renFamiljesida(u, "Valen (285 cm) Xl"));
  assert.deepEqual(tillat, ["https://sweef.se/p/soffor/valen"]);
  assert.equal(kortLank(tillat, "Valen (285 cm) Xl", "Sweef"), "https://sweef.se/p/soffor/valen");
});

test("kortLank: av två lika bra sidor går den rena grundsidan före pre-made-sidan för kortet Valen", () => {
  assert.equal(kortLank(["https://sweef.se/p/soffor/valen-pre-made", "https://sweef.se/p/soffor/valen"], "Valen", "Sweef"), "https://sweef.se/p/soffor/valen");
});

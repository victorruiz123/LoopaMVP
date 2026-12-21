import { test } from "node:test";
import assert from "node:assert/strict";
import { annonsensBeskrivning, annonsensMatt, lugnSkadebeskrivning } from "../server/src/annonsSkick.js";
import type { ListingAttribute } from "../server/src/types.js";

const attr = (key: string, label: string, value: string): ListingAttribute => ({ key, label, value, sourceUrl: null });

test("beskrivningen tappar slitageomdömen men behåller resten (Mio)", () => {
  const ut = annonsensBeskrivning(
    "Skön och robust fåtölj i brunt läder från Mio. Fåtöljen är använd men i ett fint bruksskick med normalt slitage som ger den en skön karaktär. Passar perfekt i läshörnan.",
    5,
  );
  assert.equal(ut, "Skön och robust fåtölj i brunt läder från Mio. Passar perfekt i läshörnan.");
});

test("'utan synliga skador' faller bara när besiktningen hittat skador (Skaupa, Oxford)", () => {
  const text = "Säljer en resårbotten från Jysk. Sängen är i fint, använt skick utan synliga skador eller fläckar.";
  assert.equal(annonsensBeskrivning(text, 1), "Säljer en resårbotten från Jysk.");
  assert.equal(annonsensBeskrivning(text, 0), text);
});

test("beskrivningens egna mått faller — måtten har ett eget stycke (Oxford)", () => {
  assert.equal(annonsensBeskrivning("Klassisk design med svarvade ben. Bredd 220 cm, djup 100 cm, höjd 85 cm.", 0), "Klassisk design med svarvade ben.");
});

test("skadebeskrivningen förlorar förstärkningsorden", () => {
  assert.equal(
    lugnSkadebeskrivning("Tydliga veck och nedsuttenhet i lädret på sittytans mitt från användning."),
    "Veck och nedsuttenhet i lädret på sittytans mitt.",
  );
});

test("enheter läggs till och rättas", () => {
  const ut = annonsensMatt([attr("width", "Bredd", "185cm"), attr("depth", "Djup", "115"), attr("weight", "Vikt", "65")], "soffor");
  assert.deepEqual(ut.map((a) => a.value), ["185 cm", "115 cm", "65 kg"]);
});

test("sittdjup större än hela djupet stryks (Nevada)", () => {
  const ut = annonsensMatt([attr("depth", "Djup", "84 cm"), attr("seat_depth", "Sittdjup", "118 cm")], "soffor");
  assert.deepEqual(ut.map((a) => a.label), ["Djup"]);
});

test("bordsmått på en stol stryks (Rosentorp, Nordviken)", () => {
  const ut = annonsensMatt(
    [
      attr("width", "Bredd", "87 cm (för rektangulära utdragbara borde"),
      attr("depth", "Djup", "155 cm (eller 215 cm utdragbart)"),
      attr("height", "Höjd", "92 cm"),
    ],
    "stolar",
  );
  assert.deepEqual(ut.map((a) => `${a.label}: ${a.value}`), ["Höjd: 92 cm"]);
  const nordviken = annonsensMatt([attr("width", "Bredd", "105 cm"), attr("depth", "Djup", "210 cm"), attr("height", "Höjd", "102 cm")], "stolar");
  assert.deepEqual(nordviken.map((a) => a.label), ["Höjd"]);
});

test("ett värde som bara är en punkt står inte (Mio 'Modell: .')", () => {
  assert.deepEqual(annonsensMatt([attr("model", "Modell", "."), attr("brand", "Märke", "Mio")], "fatoljer").map((a) => a.label), ["Märke"]);
});

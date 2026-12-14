// Källkontrollen: en adress som gäller en ANNAN möbel får aldrig stå som källa — hellre ingen länk än fel länk.
//
// Fallet är SoffaDirekt DJURSHOLM, 2026-12-12: säljaren valde 3-sitssoffan, men varje mått, varje material och omslagsbilden
// länkade till fåtöljen i samma serie, för att alla ställen som väljer en sida gjorde det på modellnamnet ensamt.

import { test } from "node:test";
import assert from "node:assert/strict";
import { gallandeLankar, kallaFel } from "../server/src/kallkontroll.ts";

const SOFFA = { productType: "soffa", utforande: "3-sits", brand: "SoffaDirekt", model: "DJURSHOLM" };

const FATOLJ = "https://www.soffadirekt.se/sv/artiklar/djursholm-fatolj-beige.html";
const SOFFA_3 = "https://garderobsform.se/p/djursholm-3-sits-beige/";

test("fåtöljens sida är ingen källa för 3-sitssoffan", () => {
  assert.match(kallaFel(FATOLJ, SOFFA) ?? "", /annan möbeltyp/);
});

test("soffans egen sida duger", () => {
  assert.equal(kallaFel(SOFFA_3, SOFFA), null);
  assert.equal(kallaFel("https://www.soffadirekt.se/sv/artiklar/djursholm-3-sits-soffa-beige.html", SOFFA), null);
});

test("en 2-sitssida är fel utförande för en 3-sits", () => {
  assert.match(kallaFel("https://www.soffadirekt.se/sv/artiklar/djursholm-2-sits-soffa-beige.html", SOFFA) ?? "", /annat utförande/);
});

test("märkets namn i värdnamnet ('soffadirekt') säger inget om typen", () => {
  // Hade värdnamnet räknats hade varje adress hos SoffaDirekt sett ut som en soffa, och en fåtölj hos dem hade passerat som 'rätt'.
  assert.equal(kallaFel("https://www.soffadirekt.se/Djursholm", SOFFA), null);
  assert.match(kallaFel(FATOLJ, SOFFA) ?? "", /annan möbeltyp/);
});

test("tystnad är inget bevis mot sidan: en adress utan typord behåller sin länk", () => {
  assert.equal(kallaFel("https://example.se/p/djursholm/", SOFFA), null);
});

test("okänd möbeltyp: ingen typkontroll", () => {
  assert.equal(kallaFel(FATOLJ, { productType: null }), null);
  assert.equal(kallaFel(FATOLJ, null), null);
  assert.equal(kallaFel(null, SOFFA), null);
});

test("fåtöljen är sin egen källa när kortet ÄR fåtöljen", () => {
  assert.equal(kallaFel(FATOLJ, { productType: "fåtölj", brand: "SoffaDirekt", model: "DJURSHOLM" }), null);
  assert.match(kallaFel(SOFFA_3, { productType: "fåtölj" }) ?? "", /annan möbeltyp/);
});

test("gallandeLankar behåller ordningen och släpper bara de rätta", () => {
  assert.deepEqual(gallandeLankar([FATOLJ, SOFFA_3], SOFFA), [SOFFA_3]);
});

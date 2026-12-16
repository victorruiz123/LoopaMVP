// ─── SoffaDirekt DJURSHOLM 3-sits (jobb 42cd1859, 2026-12-12) ─────────────────────────────────────────
//
// Säljaren fick: fåtöljens sida som "källa" på soffans mått, ingen bredd, och Armstödshöjd bland specifikationerna.
// Raderna nedan är de som jobbet faktiskt sparade (värden och adresser oförändrade). Testet kör dem genom de steg som nu ligger
// efter forskningen — källkontrollen, grundmåttsfyllningen och uppdelningen under "Måtten" — och låser det säljaren ska se.

import { test } from "node:test";
import assert from "node:assert/strict";

const { rensaKallor, kallaFel } = await import("../server/src/kallkontroll.js");
const { fyllGrundmatt } = await import("../server/src/grundmatt.js");
const { uppskattadeMattUrSvar } = await import("../server/src/externalIdentify.js");
const { withKinds } = await import("../server/src/research/attributeKinds.js");
const { delaUpp, visaMatt } = await import("../web/src/lib/matt.js");

const FATOLJ = "https://www.soffadirekt.se/sv/artiklar/djursholm-fatolj-beige.html";
const produkt = { productType: "soffa", utforande: "3-sits", brand: "SoffaDirekt", model: "DJURSHOLM" };
const SVAR = "Mått i cm: Bredd 202 (uppskattat), djup 95, höjd 84, sitthöjd 43, armstödshöjd 27";

const sparade = [
  ["Djup", "95 cm", "overall_depth"],
  ["Höjd", "84 cm", "overall_height"],
  ["Sitthöjd", "43 cm", "seat_height"],
  ["Armstödshöjd", "27 cm", "armrest_height"],
].map(([label, value, type]) => ({ key: type!, label: label!, value: value!, type, sourceUrl: FATOLJ, verification: "cited" as const, verified: true }));

test("fåtöljens sida godkänns inte som källa åt soffan, men soffans egen gör det", () => {
  assert.ok(kallaFel(FATOLJ, produkt), "…djursholm-fatolj-beige.html gäller en fåtölj");
  assert.equal(kallaFel("https://garderobsform.se/p/djursholm-3-sits-beige/", produkt), null, "nypriskällan är soffan");
});

test("alla fyra mått tappar fåtöljlänken — hellre ingen länk än fel länk — men behåller värdet", () => {
  const { rader, rensade } = rensaKallor(withKinds(sparade), produkt);
  assert.equal(rensade, 4);
  for (const r of rader) {
    assert.equal(r.sourceUrl, null, `${r.label} ska inte länka till fåtöljen`);
    assert.notEqual(r.verification, "cited", `${r.label} är inte längre belagd av den länken`);
  }
  assert.deepEqual(rader.map((r) => r.value), ["95 cm", "84 cm", "43 cm", "27 cm"]);
});

test("bredden saknades — nu står den under Måtten som 'ca 202 cm' (AI-lägets egen uppskattning), och armstödshöjden står där också", async () => {
  const hints = uppskattadeMattUrSvar(SVAR);
  assert.deepEqual(hints, [{ type: "overall_width", value: 202 }]);
  const { rader } = rensaKallor(withKinds(sparade), produkt);
  const g = await fyllGrundmatt(rader, ["soffa", "3-sits", "SoffaDirekt DJURSHOLM"], [], hints);
  const { matt, ovrigt } = delaUpp(withKinds(g.attributes));
  assert.deepEqual(
    matt.map((m) => `${m.label}: ${visaMatt(m.attr)}`),
    ["Bredd: ca 202 cm", "Djup: 95 cm", "Höjd: 84 cm", "Sitthöjd: 43 cm", "Armstödshöjd: 27 cm"],
  );
  assert.equal(matt[0]!.attr.estimated, true);
  assert.deepEqual(ovrigt, [], "inget mått bland specifikationerna");
  assert.ok(matt.every((m) => !m.attr.sourceUrl), "ingen länk alls, ingen fel länk");
  assert.match(g.note ?? "", /Bredd gick inte att belägga/);
});

test("utan AI-uppskattning fylls bredden på från typiska mått för en 3-sitssoffa, fortfarande med 'ca'", async () => {
  const { rader } = rensaKallor(withKinds(sparade), produkt);
  const g = await fyllGrundmatt(rader, ["soffa", "3-sits", "SoffaDirekt DJURSHOLM"], [], []);
  const bredd = delaUpp(withKinds(g.attributes)).matt.find((m) => m.label === "Bredd");
  assert.ok(bredd, "bredd ska alltid finnas");
  assert.match(visaMatt(bredd.attr), /^ca \d{3} cm$/);
});

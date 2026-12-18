import assert from "node:assert/strict";
import test from "node:test";

// 2026-12-18, Bolia Zyl: fotots typ var en fast lista (fåtölj, soffa, stol, bord, säng) och en puff blev "stol". Nu är typen ett fritt svenskt ord ur fotot.

test("renaTyp: ett rent typord, vilket möbelord som helst, aldrig ett 'vet inte'", async () => {
  const T = await import("../server/src/candidateType.js");
  assert.equal(T.renaTyp("Puff."), "puff");
  assert.equal(T.renaTyp("BARSTOL"), "barstol");
  assert.equal(T.renaTyp(" pall "), "pall");
  assert.equal(T.renaTyp("hörnsoffa"), "hörnsoffa");
  assert.equal(T.renaTyp("hylla"), "hylla");
  assert.equal(T.renaTyp("okänd"), null);
  assert.equal(T.renaTyp("annat"), null);
  assert.equal(T.renaTyp(""), null);
  assert.equal(T.renaTyp(42), null);
  assert.equal(T.renaTyp("en väldigt lång beskrivning av möbeln på bilden"), null);
});

test("undertypFranTyp: puff och pall ger puff, barstol ger barstol, andra typer ger ingen undertyp", async () => {
  const T = await import("../server/src/candidateType.js");
  assert.equal(T.undertypFranTyp("puff"), "puff");
  assert.equal(T.undertypFranTyp("pall"), "puff");
  assert.equal(T.undertypFranTyp("sittpuff"), "puff");
  assert.equal(T.undertypFranTyp("barstol"), "barstol");
  assert.equal(T.undertypFranTyp("matstol"), null);
  assert.equal(T.undertypFranTyp("hylla"), null);
  assert.equal(T.undertypFranTyp(null), null);
  // En puff är en stol-familj för kategorikontrollen; en typ koden inte känner ger ingen familj (ingen kontroll, inget i registret).
  assert.equal(T.typfamilj("puff"), "stol");
  assert.equal(T.typfamilj("hylla"), null);
});

test("frågan till AI-läget nämner typen även när den inte finns i den gamla listan (puff, pall, hylla)", async () => {
  const P = await import("../server/src/serpapi/prompts.js");
  assert.match(P.PROMPT("Bolia", "puff"), /Möbeln på dessa bilder är en puff från Bolia\. Ge 3 förslag på vilka Bolia-modeller \(puff\)/);
  assert.match(P.PROMPT("Bolia", "pall"), /är en pall från Bolia/);
  assert.match(P.PROMPT("Bolia", "soffa"), /Soffan på dessa bilder är från Bolia\. Ge 3 förslag/);
  assert.match(P.PROMPT("Bolia", null), /Denna möbel är av varumärket Bolia\. Ge 3 förslag/);
});

test("typOrd: säljarens eget typord går före undertypens, och en okänd typ används som den är", async () => {
  const R = await import("../server/src/referensbild.js");
  assert.equal(R.typOrd({ productType: "pall", undertyp: "puff" }), "pall");
  assert.equal(R.typOrd({ productType: "puff", undertyp: "puff" }), "puff");
  assert.equal(R.typOrd({ productType: "hylla", undertyp: null }), "hylla");
  assert.equal(R.typOrd({ productType: "matstol", undertyp: null }), "stol");
  assert.equal(R.typOrd({ productType: null, undertyp: null }), "möbel");
});

test("imageRows tar med originalbilden när den skiljer sig från miniatyren", async () => {
  const { imageRows } = await import("../server/src/serpapi/render.js");
  const rows = imageRows({ images_results: [
    { thumbnail: "https://encrypted-tbn0.gstatic.com/images?q=tbn:A", original: "https://images.bolia.com/x.png", title: "Zyl Puff Ø70 cm", source: "BOLIA", link: "https://www.bolia.com/p/1", original_width: 320, original_height: 230 },
    { thumbnail: "https://a.example/t.jpg", title: "Utan original", original_width: 300, original_height: 300 },
  ] });
  assert.equal(rows[0].original, "https://images.bolia.com/x.png");
  assert.equal(rows[1].original, undefined);
});

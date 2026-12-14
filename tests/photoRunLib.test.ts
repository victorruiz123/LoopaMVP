// ─── Logiken bakom foto-mätningen (tests/photoRunLib.ts) ─────────────────────
//
// Mätningen avgör om foton ger en lika bra besiktning som filmen, så räknefunktionerna får inte själva
// vara en felkälla: ett Jaccard-tal som räknas fel gör en jämförelse till brus som ser ut som fakta.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeFindings,
  compareSets,
  findingKey,
  isHiddenSurface,
  isSingleImage,
  jaccard,
  noise,
  scoreAgainstTruth,
  stationFromFilename,
  summariseRun,
  summariseSet,
  type RunSummary,
} from "./photoRunLib.js";
import type { ConditionResult, Damage } from "../server/src/types.js";

function fynd(type: string, part: string, location: string, over: Partial<Damage> = {}): Damage {
  return {
    id: Math.random().toString(36).slice(2),
    type,
    part,
    semanticLocation: location,
    severity: "S2",
    impact: "cosmetic",
    description: "",
    confidence: 80,
    verification: "NOT_RUN",
    verificationReason: "",
    recaptureRequested: false,
    sellerAction: null,
    sellerAdded: false,
    evidence: [{ imageId: "a", mark: { kind: "box", x: 0, y: 0, w: 0.1, h: 0.1 } }],
    ...over,
  } as unknown as Damage;
}

function resultat(damages: Damage[], grade = "B"): ConditionResult {
  return { damages, grade: { grade }, coverage: "INSPECTED_DAMAGE" } as unknown as ConditionResult;
}

function kor(run: number, keys: string[], valid = true, ms = 30_000): RunSummary {
  return { run, jobId: `j${run}`, ms, grade: "B", coverage: "INSPECTED_DAMAGE", findings: keys.length, keys, singleImage: 0, hiddenSurface: 0, valid, invalidReason: valid ? null : "503" };
}

// ─── filnamn → etikett ───

test("filnamnen får samma etiketter som fotoguiden sätter", () => {
  assert.deepEqual(stationFromFilename("01-cover.jpg"), { label: "Omslagsbild", role: "cover" });
  assert.deepEqual(stationFromFilename("02-front.jpg"), { label: "Framifrån" });
  assert.deepEqual(stationFromFilename("03-left.JPG"), { label: "Vänster sida" });
  assert.deepEqual(stationFromFilename("04-back.png"), { label: "Bakifrån" });
  assert.deepEqual(stationFromFilename("05-right.jpeg"), { label: "Höger sida" });
  assert.deepEqual(stationFromFilename("06-top.jpg"), { label: "Ovanifrån" });
  assert.deepEqual(stationFromFilename("07-closeup.jpg"), { label: "Närbild" });
  assert.deepEqual(stationFromFilename("08-extra.jpg"), { label: "Extra bild" });
});

test("svenska namn, siffror efter namnet och sökvägar fungerar", () => {
  assert.deepEqual(stationFromFilename("mat/soffa/3_vänster.jpg"), { label: "Vänster sida" });
  assert.deepEqual(stationFromFilename("C:\\foton\\07 narbild 2.jpg"), { label: "Närbild" });
  assert.deepEqual(stationFromFilename("closeup-3.jpg"), { label: "Närbild" });
  assert.equal(stationFromFilename("omslag.jpg").role, "cover");
});

test("ett okänt namn ger en bild utan etikett — som appen gör för en bild utanför stegen", () => {
  assert.deepEqual(stationFromFilename("IMG_4021.jpg"), { label: null });
  assert.equal(stationFromFilename("01-cover.jpg").role, "cover");
  assert.equal(stationFromFilename("02-front.jpg").role, undefined);
});

// ─── fynd ───

test("fyndets nyckel är oberoende av versaler och av slumpade id:n", () => {
  assert.equal(findingKey(fynd("Scratch", "Framben", "Nedre")), findingKey(fynd("scratch", "framben", "nedre")));
  assert.notEqual(findingKey(fynd("scratch", "framben", "nedre")), findingKey(fynd("scratch", "bakben", "nedre")));
});

test("avvisade fynd räknas inte — varken av säljaren eller av granskningen", () => {
  const r = resultat([
    fynd("scratch", "ben", "a"),
    fynd("stain", "sits", "b", { sellerAction: "rejected" } as never),
    fynd("tear", "rygg", "c", { verification: "REJECTED" } as never),
  ]);
  assert.equal(activeFindings(r).length, 1);
  assert.equal(activeFindings(null).length, 0);
});

test("enbildsfynd och dolda ytor känns igen", () => {
  assert.equal(isSingleImage(fynd("scratch", "ben", "a")), true);
  const tva = fynd("scratch", "ben", "a", {
    evidence: [
      { imageId: "a", mark: { kind: "box", x: 0, y: 0 } },
      { imageId: "b", mark: { kind: "box", x: 0, y: 0 } },
    ],
  } as never);
  assert.equal(isSingleImage(tva), false);
  assert.equal(isHiddenSurface(fynd("stain", "ryggstöd", "baksidan")), true);
  assert.equal(isHiddenSurface(fynd("stain", "sits", "framkant")), false);
});

// ─── Jaccard och brus ───

test("Jaccard: identiska är 1, osammanhängande är 0, hälften gemensamt är 1/3", () => {
  assert.equal(jaccard(["a", "b"], ["b", "a"]), 1);
  assert.equal(jaccard(["a"], ["b"]), 0);
  assert.equal(jaccard(["a", "b"], ["b", "c"]), 1 / 3);
});

test("två tomma fyndlistor är identiska — en ren möbel som båda gångerna ger noll fynd är inget brus", () => {
  assert.equal(jaccard([], []), 1);
  assert.equal(jaccard([], ["a"]), 0);
});

test("bruset är medelvärdet över alla par av giltiga körningar", () => {
  const n = noise([kor(1, ["a", "b"]), kor(2, ["a", "b"]), kor(3, ["a", "c"])]);
  // par: (1,2)=1, (1,3)=1/3, (2,3)=1/3 → (1 + 1/3 + 1/3) / 3
  assert.ok(Math.abs(n! - (1 + 1 / 3 + 1 / 3) / 3) < 1e-9);
});

test("en körning som föll (503, timeout) räknas aldrig med i bruset", () => {
  assert.equal(noise([kor(1, ["a"]), kor(2, ["z"], false)]), null, "en enda giltig körning ger inget brus att mäta");
  assert.equal(noise([kor(1, ["a"]), kor(2, ["a"]), kor(3, ["zzz"], false)]), 1);
});

// ─── En körning ───

test("summariseRun: nycklarna är unika och sorterade, och en falld körning är ogiltig", () => {
  const r = resultat([fynd("scratch", "ben", "b"), fynd("scratch", "ben", "b"), fynd("stain", "sits", "a")]);
  const s = summariseRun(1, "j", 12_000, r, null);
  assert.equal(s.valid, true);
  assert.equal(s.findings, 3);
  assert.deepEqual(s.keys, ["scratch|ben|b", "stain|sits|a"]);
  assert.equal(s.grade, "B");

  const falld = summariseRun(2, "j2", 5_000, null, "Gemini 503 — modellen svarade aldrig");
  assert.equal(falld.valid, false);
  assert.equal(falld.grade, null);
});

// ─── En uppsättning och jämförelse ───

test("konsensus: fynd som fanns i minst hälften av de giltiga körningarna", () => {
  const s = summariseSet([kor(1, ["a", "b"]), kor(2, ["a", "c"]), kor(3, ["a", "b"]), kor(4, ["z"], false)]);
  assert.equal(s.validRuns, 3);
  assert.deepEqual(s.consensusKeys, ["a", "b"]);
  assert.equal(s.medianMs, 30_000);
});

test("compareSets: vad som bara finns i den ena sidan, och om skillnaden är större än bruset", () => {
  const film = [kor(1, ["a", "b", "c"]), kor(2, ["a", "b", "c"]), kor(3, ["a", "b"])];
  const foton = [kor(1, ["a", "b"]), kor(2, ["a", "b"]), kor(3, ["a", "b"])];
  const c = compareSets(film, foton);
  assert.deepEqual(c.onlyInA, ["c"]);
  assert.deepEqual(c.onlyInB, []);
  assert.ok(c.findingsDelta! < 0);
  // Filmens egen spridning är 1 (2–3 fynd) och skillnaden i medel är ≈0,67 → inom bruset.
  assert.equal(c.beyondNoise, false);
});

test("compareSets: en stor skillnad är mer än bruset", () => {
  const film = [kor(1, ["a", "b", "c", "d", "e"]), kor(2, ["a", "b", "c", "d", "e"])];
  const foton = [kor(1, ["a"]), kor(2, ["a"])];
  assert.equal(compareSets(film, foton).beyondNoise, true);
});

test("compareSets: med en enda giltig körning på någon sida går bruset inte att bedöma", () => {
  assert.equal(compareSets([kor(1, ["a"])], [kor(1, ["a"]), kor(2, ["a"])]).beyondNoise, null);
});

// ─── Facit ───

test("facit: recall, missade skador och fynd utan motsvarighet", () => {
  const findings = [fynd("scratch", "Framben", "vänster"), fynd("stain", "Sits", "mitten"), fynd("tear", "Armstöd", "höger")];
  const score = scoreAgainstTruth(findings, [{ part: "framben" }, { part: "sits", type: "stain" }, { part: "baksida" }]);
  assert.equal(score.truthCount, 3);
  assert.equal(score.matched, 2);
  assert.ok(Math.abs(score.recall! - 2 / 3) < 1e-9);
  assert.deepEqual(score.missed, [{ part: "baksida" }]);
  assert.equal(score.unmatchedFindings, 1, "armstödet finns inte i facit");
});

test("facit: fel typ på rätt plats är inte en träff", () => {
  const score = scoreAgainstTruth([fynd("scratch", "Sits", "mitten")], [{ part: "sits", type: "stain" }]);
  assert.equal(score.matched, 0);
  assert.equal(score.unmatchedFindings, 1);
});

test("facit: ett tomt facit ger ingen recall att räkna", () => {
  assert.equal(scoreAgainstTruth([fynd("scratch", "ben", "a")], []).recall, null);
});

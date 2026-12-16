// ─── Köpsökningens vägar: indatakontroll, tak och vad som får lämna servern ───────────────────────────

import { test } from "node:test";
import assert from "node:assert/strict";

const { parseInput, rateLimit, resetHittaLimits, toPublic } = await import("../server/src/hitta/routes.js");
const { HittaInputError } = await import("../server/src/hitta/search.js");
import type { HittaResult } from "../server/src/hitta/search.js";

test("parseInput: text trimmas och kapas, priser och orter rensas", () => {
  const i = parseInput({ text: "  soffa  ", minPriceSek: 100.4, maxPriceSek: "dyr", regions: [" Stockholm ", 5, "", "x".repeat(100)] });
  assert.equal(i.text, "soffa");
  assert.equal(i.minPriceSek, 100);
  assert.equal(i.maxPriceSek, null, "ett pris som inte är ett tal ignoreras");
  assert.deepEqual(i.regions, ["Stockholm", "x".repeat(40)]);
  assert.equal(parseInput({ text: "a".repeat(5000) }).text.length, 1500);
  assert.deepEqual(parseInput(null).images, []);
});

test("parseInput: bilder prövas på typ, innehåll, storlek och antal", () => {
  const ok = { mimeType: "image/jpeg", base64: "data:image/jpeg;base64,AAAA" };
  assert.equal(parseInput({ images: [ok] }).images![0].base64, "AAAA", "data-URL:ns prefix tas bort");
  assert.throws(() => parseInput({ images: [{ mimeType: "image/svg+xml", base64: "AAAA" }] }), HittaInputError);
  assert.throws(() => parseInput({ images: [{ mimeType: "application/pdf", base64: "AAAA" }] }), HittaInputError);
  assert.throws(() => parseInput({ images: [{ mimeType: "image/png", base64: "inte base64!" }] }), HittaInputError);
  assert.throws(() => parseInput({ images: [{ mimeType: "image/png", base64: "" }] }), HittaInputError);
  assert.throws(() => parseInput({ images: [{ mimeType: "image/png", base64: "A".repeat(3_000_000) }] }), /för stor/);
  assert.throws(() => parseInput({ images: Array(5).fill(ok) }), /Högst 4/);
  assert.throws(() => parseInput({ images: "bild" }), HittaInputError);
});

test("rateLimit: tre per minut och tjugo per timme, per besökare", () => {
  resetHittaLimits();
  const t0 = 1_000_000_000;
  assert.equal(rateLimit("a", t0), null);
  assert.equal(rateLimit("a", t0 + 1000), null);
  assert.equal(rateLimit("a", t0 + 2000), null);
  assert.match(rateLimit("a", t0 + 3000)!, /minut/);
  assert.equal(rateLimit("b", t0 + 3000), null, "en annan besökare påverkas inte");
  assert.equal(rateLimit("a", t0 + 61_000), null, "efter en minut går det igen");

  resetHittaLimits();
  for (let i = 0; i < 20; i++) assert.equal(rateLimit("c", t0 + i * 61_000), null);
  assert.match(rateLimit("c", t0 + 20 * 61_000)!, /timmen/);
  assert.equal(rateLimit("c", t0 + 3_700_000 + 1), null, "tim-fönstret rullar");
});

test("toPublic: inga kostnader, inga interna felmeddelanden, inga rå källfel", () => {
  const result = {
    spec: {}, wanted: "w", clarification: null, stats: null, totalListings: 3, reviewed: 1, picks: [], nothingGoodYet: false, summary: "s",
    sources: [
      { id: "blocket", label: "Blocket", status: "fel", count: 0, note: "TypeError: x at https://intern/stack", ms: 5 },
      { id: "ebay", label: "eBay", status: "ej_ansluten", count: 0, note: "eBay blockerar LoopaBot.", ms: 0 },
      { id: "vinted", label: "Vinted", status: "ok", count: 4, note: "hemligt", ms: 5 },
    ],
    steps: [
      { id: "profil", ok: false, ms: 5, note: "GEMINI_API_KEY is not set", costSek: 0 },
      { id: "kallor", ok: true, ms: 5, note: "2 av 3 svarade", costSek: 0.1 },
    ],
    degraded: ["Din beskrivning tolkades inte av AI (429 RESOURCE_EXHAUSTED projects/123), så sökningen använder dina egna ord."],
    costSek: 0.42,
    ms: 10,
  } as unknown as HittaResult;

  const pub = toPublic(result, false) as Record<string, any>;
  assert.equal("costSek" in pub, false);
  assert.ok(pub.steps.every((s: any) => !("costSek" in s)));
  assert.equal(pub.steps[0].note, null, "felnoten från ett misslyckat steg lämnar inte servern");
  assert.equal(pub.steps[1].note, "2 av 3 svarade");
  assert.equal(pub.sources[0].note, "Svarade inte just nu.");
  assert.equal(pub.sources[1].note, "Inte ansluten än.", "våra anteckningar om en källa är till oss, inte till köparen");
  assert.ok(!JSON.stringify(pub).includes("LoopaBot"));
  assert.equal(pub.sources[2].note, null);
  assert.ok(!JSON.stringify(pub).includes("RESOURCE_EXHAUSTED"));
  assert.equal(pub.degraded[0], "Din beskrivning tolkades inte av AI, så sökningen använder dina egna ord.");

  assert.equal((toPublic(result, true) as HittaResult).costSek, 0.42, "debug släpper igenom allt");
});

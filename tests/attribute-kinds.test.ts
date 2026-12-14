// ─── Mått under Måtten, resten under Specifikationer ──────────────────────────────────────────────
//
// Säljaren såg Armstödshöjd under Specifikationer och Bredd saknades (2026-12-12). Skärmen delade efter en fast lista på fem etiketter;
// nu avgör classifyAttribute (samma regler på server och webb) vad som är ett mått. Testerna låser:
//  - att webbens kopia av reglerna är BYTE-FÖR-BYTE lika servernas (de ska aldrig glida isär),
//  - att alla längdmått, oavsett namn, hamnar under Måtten och att vikt/material aldrig gör det,
//  - att en uppskattning visas med "ca", under Måtten, och att en belagd rad slår en uppskattad av samma slag.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const läs = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

const { classifyAttribute } = await import("../server/src/research/attributeKinds.js");
const { delaUpp, visaMatt } = await import("../web/src/lib/matt.js");

type Rad = { key: string; label: string; value: string; sourceUrl: string | null; estimated?: boolean };
const rad = (label: string, value: string, extra: Partial<Rad> = {}): Rad => ({ key: label.toLowerCase(), label, value, sourceUrl: null, ...extra });

test("webbens kopia av måttreglerna är identisk med servernas", () => {
  assert.equal(
    läs("../web/src/lib/attributeKinds.ts").replace(/\r\n/g, "\n"),
    läs("../server/src/research/attributeKinds.ts").replace(/\r\n/g, "\n"),
    "ändra reglerna på ETT ställe och kopiera filen till det andra",
  );
});

test("armstödshöjd är ett mått, vikt och material är det inte", () => {
  assert.equal(classifyAttribute(rad("Armstödshöjd", "27 cm")).kind, "dimension");
  assert.equal(classifyAttribute(rad("Armstödshöjd", "27 cm")).type, "armrest_height");
  assert.equal(classifyAttribute(rad("Sittdjup", "58 cm")).kind, "dimension");
  assert.equal(classifyAttribute(rad("Rygghöjd", "45 cm")).kind, "dimension");
  assert.notEqual(classifyAttribute(rad("Vikt", "32 kg")).kind, "dimension");
  assert.notEqual(classifyAttribute(rad("Färg", "Beige")).kind, "dimension");
});

test("alla mått hamnar under Måtten, i den ordning en möbel mäts, och inget mått står bland specifikationerna", () => {
  const { matt, ovrigt } = delaUpp([
    rad("Färg", "Beige"),
    rad("Armstödshöjd", "27 cm"),
    rad("Vikt", "42 kg"),
    rad("Sitthöjd", "43 cm"),
    rad("Höjd", "84 cm"),
    rad("Djup", "95 cm"),
    rad("Bredd", "202 cm", { estimated: true }),
    rad("Stomme", "Furu"),
  ]);
  assert.deepEqual(
    matt.map((m) => m.label),
    ["Bredd", "Djup", "Höjd", "Sitthöjd", "Armstödshöjd"],
    "övergripande mått först, sedan sittmått, sedan delmått",
  );
  assert.deepEqual(ovrigt.map((o) => o.label).sort(), ["Färg", "Stomme", "Vikt"]);
});

test("en uppskattning visas med 'ca' och står kvar under Måtten", () => {
  assert.equal(visaMatt(rad("Bredd", "202 cm", { estimated: true })), "ca 202 cm");
  assert.equal(visaMatt(rad("Bredd", "ca 202 cm", { estimated: true })), "ca 202 cm", "inget dubbelt ca");
  assert.equal(visaMatt(rad("Bredd", "202 cm")), "202 cm", "ett belagt mått får inget ca");
  const { matt } = delaUpp([rad("Bredd", "ca 202 cm", { estimated: true })]);
  assert.equal(matt.length, 1);
});

test("ett belagt mått slår en uppskattning av samma slag, och bredden står bara en gång", () => {
  const { matt } = delaUpp([rad("Bredd", "ca 200 cm", { estimated: true }), rad("Bredd", "202 cm")]);
  assert.equal(matt.length, 1);
  assert.equal(matt[0]!.attr.value, "202 cm");
});

// ─── 3D-bilden ska säga samma sak som listan ─────────────────────────────────────────────────────────

test("3D-modellen märker ett uppskattat mått som antaget ('ca'), och låter ett belagt mått gå före en uppskattning", async () => {
  const { parseDimensions } = await import("../web/src/lib/furnitureModel.js");
  const d = parseDimensions(
    [rad("Bredd", "ca 202 cm", { estimated: true }), rad("Djup", "95 cm"), rad("Höjd", "84 cm")] as never,
    "sofa",
  );
  assert.ok(d);
  assert.equal(d.width, 202);
  assert.deepEqual(d.assumed, ["width"], "bara bredden är uppskattad");

  const belagdFore = parseDimensions([rad("Bredd", "ca 200 cm", { estimated: true }), rad("Bredd", "202 cm"), rad("Djup", "95 cm"), rad("Höjd", "84 cm")] as never, "sofa");
  assert.equal(belagdFore!.width, 202, "den belagda raden vinner även när den står efter");
  assert.deepEqual(belagdFore!.assumed, []);
});

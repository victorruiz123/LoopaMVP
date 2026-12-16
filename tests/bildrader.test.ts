// ─── Googles bildrader: förvärmning och val (2026-12-08) ─────────────────────────────────────────────────────────────────────────────────
//
// Kortbildernas original hämtades först när svaret översatts till kort (10–20 s senare), och de två försöken per modell gick efter varandra (6 s tidsgräns var). Här prövas att
// förvärmningen hämtar exakt de original valet sedan provar, och att valet blir detsamma som förut när försöken går samtidigt: det första i rangordningen som gick att hämta vinner.

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

process.env.LOOPA_KANDIDATBILDER_DIR = mkdtempSync(path.join(tmpdir(), "loopa-bildrader-kb-"));
process.on("exit", () => rmSync(process.env.LOOPA_KANDIDATBILDER_DIR!, { recursive: true, force: true }));

const { forberedGoogleBilder, forvarmGoogleBilder, valjGoogleBilder, bildKandidater, lasGoogleBilder, aliasUrSvaret } = await import("../server/src/serpapi/bildrader.js");
const { settReferensKontroll } = await import("../server/src/candidateType.js");
// Kategorigrinden (kategorigrind.ts): som standard visar varje bild precis den kategori som efterfrågas. Provet av grinden själv ligger i kategorigrind.test.ts.
settReferensKontroll((async (_b: Buffer, fam: string) => ({ typ: true, katalog: true, undertyp: null, motiv: fam })) as never);
const sharp = createRequire(new URL("../server/src/kandidatbild.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** En bild i Googles bildrad som den står i den råa sidan: taggen, bilddatan efter den (original och källsida) och skriptet som lägger in rutan. */
const tagg = (id: string, alt: string, original: string, kalla: string) =>
  `<img id="${id}" alt="${alt}"><script>var d=["https://encrypted-tbn0.gstatic.com/images?q\\u003dtbn:${id}",120,120,"${original}",800,600,"${kalla}"];</script>` +
  // Varje ruta har egen bilddata: urvalet tar bort dubbletter på den.
  `<script>sn._setImageSrc('${id}','data:image/jpeg;base64,${Buffer.from(id).toString("base64")}');</script>`;

/** En sida och ett svar per prov: förberedelsen nycklar på svarstexten. */
function sida(prov: string) {
  const o = (n: string) => `https://cdn.test/${prov}/${n}.jpg`;
  const html =
    `<html><body><h2>IKEA NORDVIKEN</h2>` +
    tagg("n1", "NORDVIKEN Barstol, svart | IKEA", o("n1"), "https://www.ikea.com/se/sv/p/nordviken-1") +
    tagg("n2", "NORDVIKEN barstol - IKEA", o("n2"), "https://www.ikea.com/se/sv/p/nordviken-2") +
    tagg("n3", "NORDVIKEN | IKEA", o("n3"), "https://www.ikea.com/se/sv/p/nordviken-3") +
    `<h2>IKEA INGOLF</h2>` +
    tagg("i1", "Begagnad INGOLF barstol | Blocket", o("i1"), "https://www.blocket.se/annons/1") +
    tagg("i2", "INGOLF Barstol | IKEA", o("i2"), "https://www.ikea.com/se/sv/p/ingolf-1") +
    `</body></html>`;
  const answer = `1. IKEA NORDVIKEN barstol (${prov}) — hög säkerhet\n2. IKEA INGOLF barstol — medel`;
  return { html, answer, o };
}

const hamtaSida = (html: string) => (async () => new Response(html, { status: 200 })) as unknown as typeof fetch;
const NAMN = ["NORDVIKEN", "INGOLF"];

/** En riktig, godkänd produktbild (sharp avkodar den i sparaOriginal). */
const jpeg = await sharp({ create: { width: 600, height: 450, channels: 3, background: { r: 180, g: 120, b: 60 } } }).jpeg().toBuffer();
const vanta = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Låtsasnätet för originalen: per adress en fördröjning och om den svarar med en bild. Räknar varje hämtning. */
function nat(svar: Record<string, { ms: number; ok: boolean }>) {
  const hamtningar: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    hamtningar.push(url);
    const s = svar[url] ?? { ms: 0, ok: false };
    await vanta(s.ms);
    return s.ok ? new Response(jpeg, { status: 200, headers: { "content-type": "image/jpeg" } }) : new Response("nej", { status: 404 });
  }) as typeof fetch;
  return hamtningar;
}

test("förvärmningen hämtar exakt de original valet provar först: de två första med original per modell, i valets ordning, och aldrig en andrahandsbild", async () => {
  const { html, answer, o } = sida("forvarm");
  assert.ok((await forberedGoogleBilder(answer, "https://raw.test/forvarm", hamtaSida(html))) > 0);
  const begarda: string[] = [];
  const antal = forvarmGoogleBilder(answer, "IKEA", "stol", NAMN, async (u) => void begarda.push(u));
  await vanta(10);
  // Samma urval som valjGoogleBilder gör (bildKandidater med samma namn), två första med original per modell.
  const bilder = lasGoogleBilder(html);
  const vantat = NAMN.flatMap((model) =>
    bildKandidater(bilder, html, { brand: "IKEA", model, productType: "stol" }, aliasUrSvaret(answer, model), NAMN)
      .filter((b) => b.original)
      .slice(0, 2)
      .map((b) => b.original!),
  );
  assert.deepEqual([...begarda].sort(), [...new Set(vantat)].sort());
  assert.equal(antal, begarda.length);
  assert.deepEqual([...begarda].sort(), [o("i2"), o("n1"), o("n2")].sort(), "NORDVIKEN: n1 och n2 (n3 är tredje); INGOLF: bara i2, Blocket-bilden är andrahand");
});

test("förvärmningen gör ingenting utan sparad sida eller utan namn, och kastar aldrig när hämtningen faller", async () => {
  let anrop = 0;
  assert.equal(forvarmGoogleBilder("ett svar som aldrig förbereddes", "IKEA", "stol", NAMN, async () => void anrop++), 0);
  const { html, answer } = sida("tom");
  await forberedGoogleBilder(answer, "https://raw.test/tom", hamtaSida(html));
  assert.equal(forvarmGoogleBilder(answer, "IKEA", "stol", [], async () => void anrop++), 0);
  assert.equal(anrop, 0);
  assert.ok(forvarmGoogleBilder(answer, "IKEA", "stol", NAMN, async () => { throw new Error("nätet föll"); }) > 0);
  await vanta(10);
});

test("valet är detsamma som förut: faller det första originalet tas det andra — men utan att vänta ut det förstas tid innan det andra börjar", async () => {
  const { html, answer, o } = sida("andra");
  await forberedGoogleBilder(answer, "https://raw.test/andra", hamtaSida(html));
  nat({ [o("n1")]: { ms: 300, ok: false }, [o("n2")]: { ms: 300, ok: true } });
  const t0 = Date.now();
  const valda = await valjGoogleBilder("prov-andra", answer, [{ brand: "IKEA", model: "NORDVIKEN", productType: "stol" }]);
  const ms = Date.now() - t0;
  assert.equal(valda.get("NORDVIKEN")?.source, "https://www.ikea.com/se/sv/p/nordviken-2", "det andra originalet, när det första inte gick att hämta");
  assert.ok(ms < 550, `båda hämtades samtidigt (${ms} ms; efter varandra hade det tagit minst 600 ms)`);
});

test("ordningen gäller även när det andra originalet är snabbare: det första i rangordningen vinner om det går att hämta, som förut", async () => {
  const { html, answer, o } = sida("forsta");
  await forberedGoogleBilder(answer, "https://raw.test/forsta", hamtaSida(html));
  nat({ [o("n1")]: { ms: 250, ok: true }, [o("n2")]: { ms: 0, ok: true } });
  const valda = await valjGoogleBilder("prov-forsta", answer, [{ brand: "IKEA", model: "NORDVIKEN", productType: "stol" }]);
  assert.equal(valda.get("NORDVIKEN")?.source, "https://www.ikea.com/se/sv/p/nordviken-1");
});

test("förvärmt och sedan valt: varje original hämtas EN gång, och valet väntar in en hämtning som redan pågår i stället för att starta en till", async () => {
  const { html, answer, o } = sida("en-gang");
  await forberedGoogleBilder(answer, "https://raw.test/en-gang", hamtaSida(html));
  const hamtningar = nat({ [o("n1")]: { ms: 200, ok: true }, [o("n2")]: { ms: 200, ok: true }, [o("i2")]: { ms: 200, ok: true } });
  forvarmGoogleBilder(answer, "IKEA", "stol", NAMN);
  // Valet startar medan förvärmningen fortfarande hämtar (översättningen hann före), och en gång till efteråt (bilderna ligger då på disk).
  const forst = await valjGoogleBilder("prov-en-gang", answer, NAMN.map((model) => ({ brand: "IKEA", model, productType: "stol" })));
  const igen = await valjGoogleBilder("prov-en-gang", answer, NAMN.map((model) => ({ brand: "IKEA", model, productType: "stol" })));
  assert.equal(forst.get("NORDVIKEN")?.source, "https://www.ikea.com/se/sv/p/nordviken-1");
  assert.equal(forst.get("INGOLF")?.source, "https://www.ikea.com/se/sv/p/ingolf-1");
  assert.deepEqual(igen.get("NORDVIKEN"), forst.get("NORDVIKEN"));
  for (const u of [o("n1"), o("n2"), o("i2")]) assert.equal(hamtningar.filter((h) => h === u).length, 1, `${u} hämtades en gång`);
});

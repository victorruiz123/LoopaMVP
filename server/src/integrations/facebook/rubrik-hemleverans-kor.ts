/**
 * Engångskörning: ", hemleverans finns" i rubriken på det som redan ligger uppe på Facebook.
 *
 *   npx tsx --env-file=.env src/integrations/facebook/rubrik-hemleverans-kor.ts [--skarpt] [--max N] [--bara kort|text]
 *
 * Säljinlägg (Marketplace och grupper): BARA rubriken ändras, och bara när beskrivningen bär raden
 * "Hemleverans i Stockholm:" — beviset både att inlägget är vårt och att leveransen faktiskt erbjuds.
 * Textinlägg i grupper: bara första raden ändras ("… säljes – N kr, hemleverans finns").
 *
 * Skriver ingenting i publiceringsposterna (servern äger dem); igenkänningen klarar båda rubrikerna.
 * Kör mot en KOPIA av webbläsarprofilen (FACEBOOK_PROFILE_DIR), aldrig serverns egen.
 */
import type { Page } from "playwright";
import { FacebookInterrupt } from "./checkpoint.js";
import { AKTIV, idForKort, lasGruppinlagg, lasSaljsidan, tolkaSaljkort } from "./avstamning.js";
import { fillField } from "./forms.js";
import { facebookListingFor, medHemleverans, RUBRIK_TILLAGG } from "./mapping.js";
import { ANNONS_BORTA, redigeraTextinlagg, syns, UPPDATERA } from "./redigera.js";
import { FB } from "./selectors.js";
import { fbUrl, goto, withFacebookBrowser } from "./session.js";
import { allGroupPublications } from "./store.js";
import { listJobs } from "../../jobStore.js";
import { annonsenLever } from "../../priceLadder.js";

const skarp = process.argv.includes("--skarpt");
const arg = (namn: string) => { const i = process.argv.indexOf(namn); return i > 0 ? process.argv[i + 1] : undefined; };
const max = Number(arg("--max") ?? Infinity);
const bara = arg("--bara");
const antal: Record<string, number> = {};
const rad = (utfall: string, text: string) => { antal[utfall] = (antal[utfall] ?? 0) + 1; console.log(`${utfall.padEnd(10)} ${text}`); };

async function rubrikPaKort(page: Page, id: string): Promise<[string, string]> {
  const url = fbUrl(`/marketplace/edit/?listing_id=${encodeURIComponent(id)}`);
  await goto(page, url, "redigeringen");
  await page.waitForTimeout(2000);
  const titel = page.getByLabel(/^(Titel|Title)$/i).or(page.locator(FB.marketplace.title)).first();
  if (!(await syns(titel, 10_000))) {
    const body = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
    return ["fel", ANNONS_BORTA.test(body) ? "annonsen finns inte längre" : "formuläret visades inte"];
  }
  const gammal = (await titel.inputValue()).trim();
  if (/hemleverans/i.test(gammal)) return ["redan", gammal];
  const mer = page.getByRole("button", { name: FB.marketplace.moreInfo }).first();
  if ((await mer.count()) > 0 && (await mer.getAttribute("aria-expanded")) === "false") {
    await mer.click({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(800);
  }
  const texter = await page.locator("textarea").evaluateAll((ts) => ts.map((t) => (t as HTMLTextAreaElement).value));
  if (!texter.some((t) => /Hemleverans i Stockholm:/i.test(t))) return ["hoppad", "beskrivningen erbjuder ingen hemleverans"];
  const ny = medHemleverans(gammal);
  if (!(await fillField(page, [/^Titel$/i, /^Title$/i], FB.marketplace.title, ny)) || (await titel.inputValue()).trim() !== ny) return ["fel", "rubriken gick inte att fylla i, inget sparat"];
  if (!skarp) return ["provkord", `→ "${ny}"`];
  const knapp = page.locator(UPPDATERA).or(page.getByRole("button", { name: /^(Spara|Uppdatera|Save|Update)$/i })).last();
  if (!(await syns(knapp, 6000))) return ["fel", "Uppdatera-knappen hittades inte, inget sparat"];
  await knapp.click();
  await page.waitForTimeout(4000);
  // Klicket är inte beviset: öppna igen och läs vad Facebook sparade.
  await goto(page, url, "kontrollen");
  await syns(titel, 10_000);
  await page.waitForTimeout(1000);
  const sparad = (await titel.inputValue().catch(() => "")).trim();
  return sparad === ny ? ["andrad", `→ "${ny}"`] : ["fel", `Facebook visar "${sparad}" efter Uppdatera`];
}

async function korten(page: Page) {
  const etiketter = await lasSaljsidan(page);
  if (etiketter.length === 0) throw new Error("Inga kort på Dina inlägg — sidan laddade inte.");
  console.log(`${etiketter.length} kort på Dina inlägg.`);
  const raknare = new Map<string, number>();
  const attGora = new Map<string, string>();
  for (const e of etiketter) {
    const nr = raknare.get(e) ?? 0;
    raknare.set(e, nr + 1);
    const kort = tolkaSaljkort(e);
    if (!kort) { rad("otolkad", e.slice(0, 120)); continue; }
    if (!AKTIV.test(kort.status)) { rad("ej_aktiv", `"${kort.rubrik}" (${kort.status})`); continue; }
    const vad = `"${kort.rubrik}" ${kort.grupp ? `i ${kort.grupp}` : "på Marketplace"}`;
    if (/hemleverans/i.test(kort.rubrik)) { rad("redan", vad); continue; }
    if (attGora.size >= max) continue;
    const id = await idForKort(page, e, nr).catch(() => null);
    if (!id) { rad("fel", `${vad}: id gick inte att läsa ur menyn`); continue; }
    if (!attGora.has(id)) attGora.set(id, vad);
  }
  for (const [id, vad] of attGora) {
    try {
      const [utfall, detalj] = await rubrikPaKort(page, id);
      rad(utfall, `${vad} [${id}] ${detalj}`);
    } catch (err) {
      if (err instanceof FacebookInterrupt) throw err;
      rad("fel", `${vad} [${id}] ${err instanceof Error ? err.message : err}`);
    }
  }
}

/**
 * Textinläggen letas upp på varje grupps "Ditt innehåll": de flesta poster saknar inläggets adress. Texten som
 * skrivs är den som publicerades (loggens), och bara när dess första rad är den som Facebook visar.
 */
async function textinlaggen(page: Page) {
  const jobb = new Map((await listJobs()).map((j) => [j.id, j]));
  const slat = (t: string) => t.replace(/\s+/g, " ").trim();
  const forstaRad = (t: string) => slat(t.split("\n").find((r) => / säljes – /.test(r)) ?? "");
  const poster = (await allGroupPublications()).filter((p) => p.status === "PUBLISHED" && (p.composer ?? p.contentSnapshot?.kind ?? "post") === "post");
  let n = 0;
  for (const g of new Set(poster.map((p) => p.groupId))) {
    const { inlagg, lasbar } = await lasGruppinlagg(page, g);
    if (!lasbar) { rad("fel", `grupp ${g}: Ditt innehåll gick inte att läsa`); continue; }
    for (const p of poster.filter((x) => x.groupId === g)) {
      const vad = `textinlägg ${p.listingId} → ${g}`;
      const job = jobb.get(p.jobId);
      if (!job || !(await annonsenLever(job))) { rad("ej_aktiv", vad); continue; }
      const redo = await facebookListingFor(job);
      if (!redo.ok || !redo.listing.deliveryFeeSek) { rad("hoppad", `${vad}: ingen hemleverans`); continue; }
      const text = p.contentSnapshot?.text ?? "";
      const forsta = forstaRad(text);
      if (!/ säljes – [\d ]+ kr$/.test(forsta)) { rad("hoppad", `${vad}: oväntad första rad i loggen "${forsta}"`); continue; }
      const nyRad = forsta + RUBRIK_TILLAGG;
      if (inlagg.some((i) => forstaRad(i.text) === nyRad)) { rad("redan", vad); continue; }
      const traffar = inlagg.filter((i) => forstaRad(i.text) === forsta);
      if (traffar.length === 0) {
        const rubrik = forsta.split(" säljes – ")[0];
        const annan = inlagg.map((i) => forstaRad(i.text)).find((r) => r.startsWith(`${rubrik} säljes – `));
        rad("hoppad", `${vad}: ${annan ? `Facebook visar "${annan}", loggen "${forsta}"` : "syns inte bland gruppens publicerade inlägg"}`);
        continue;
      }
      const ny = text.split("\n").map((r) => (slat(r) === forsta ? r.trimEnd() + RUBRIK_TILLAGG : r)).join("\n");
      for (const { postId } of traffar) {
        if (n >= max) break;
        n += 1;
        const url = fbUrl(`/groups/${encodeURIComponent(g)}/posts/${postId}/`);
        try {
          const svar = await redigeraTextinlagg(page, url, redo.listing.canonicalUrl, ny, skarp, vad);
          if (!skarp) { rad("provkord", svar); continue; }
          // Klicket är inte beviset: ladda om inlägget och läs raden.
          await goto(page, url, vad);
          const syns_ = await page.getByText(nyRad).first().waitFor({ state: "attached", timeout: 12_000 }).then(() => true, () => false);
          rad(syns_ ? "andrad" : "fel", syns_ ? `${vad} → "${nyRad}"` : `${vad}: den nya raden syns inte efter Spara (${url})`);
        } catch (err) {
          if (err instanceof FacebookInterrupt) throw err;
          rad("fel", err instanceof Error ? err.message : String(err));
        }
      }
    }
  }
}

try {
  await withFacebookBrowser("rubrik-hemleverans", async ({ page }) => {
    if (bara !== "text") await korten(page);
    if (bara !== "kort") await textinlaggen(page);
  });
} catch (err) {
  console.error(`STOPP: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
}
console.log(`\n${skarp ? "SKARPT" : "PROVKÖRNING"}: ${JSON.stringify(antal)}`);
process.exit();

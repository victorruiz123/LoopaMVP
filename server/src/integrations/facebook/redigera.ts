/**
 * Redigering av det som redan ligger uppe på Facebook: Marketplace-annonsen och gruppinläggen.
 *
 * När annonsen ändras — säljarens rättelse, adminens, eller en prissänkning — ska Facebook visa samma
 * sak. Det finns ingen väg att ta ner en annons automatiskt, så den ÄNDRAS PÅ PLATS, med samma texter
 * som publiceringen bygger (mapping.ts).
 *
 * TRE SLAGS INLÄGG, TVÅ VÄGAR:
 *   Marketplace-annonsen       → redigeringssidan /marketplace/edit/?listing_id=<id>: Titel, Pris,
 *                                Beskrivning (under "Mer information"). Samma fält och etiketter som
 *                                publiceringsformuläret (selectors.ts, VERIFIERAT 2026-09-25).
 *   Säljinlägg i en grupp      → ÄR en Marketplace-annons ("Sälj något" skapar en), och redigeras på
 *                                samma sida. Id:t står på posten, eller i dess /commerce/listing/-länk.
 *                                Delar inlägget id med Marketplace-annonsen ändras den bara en gång.
 *   Textinlägg i en grupp      → inläggets meny → "Redigera inlägg" → hela texten byts.
 *
 * SAMMA REGLER SOM PUBLICERINGEN:
 *  1. TORRKÖRNING ÄR FÖRVALET. Allt fylls i, en skärmbild tas, och Spara trycks inte — tills
 *     FACEBOOK_REDIGERA=1 är satt.
 *  2. VERIFIERA, ANTA INTE. Ingenting skrivs förrän sidan bevisat att den visar VÅR annons: formulärets
 *     rubrik ska vara den som publicerades (contentSnapshot) eller den nya, och textinlägget ska
 *     innehålla annonsens Loopa-länk.
 *  3. ÄNDRA BARA DET SOM ÄNDRATS. Publiceringen sparade vad som gick ut (contentSnapshot). Står det
 *     redan så rörs inlägget inte — en prissänkning ska inte skriva om gruppinlägg som redan är rätt.
 *     Efter en lyckad redigering skrivs den nya ögonblicksbilden.
 *  4. EN WEBBLÄSARE I TAGET. Körningen går genom withFacebookBrowser, samma kö som publiceringen, så
 *     de aldrig slåss om profilen.
 *
 * ANTAGET tills en torrkörning mot den riktiga ytan bekräftat det: redigeringssidans adress och
 * knappen "Uppdatera", samt inläggsmenyn ("Åtgärder för det här inlägget" → "Redigera inlägg").
 * Fälten själva är publiceringsformulärets, som är uppmätta.
 */

import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "playwright";
import { FacebookInterrupt } from "./checkpoint.js";
import { facebookEnabled, facebookScreenshotDir } from "./config.js";
import { fillField, NON_SEK, priceShown } from "./forms.js";
import { FB } from "./selectors.js";
import { fbUrl, goto, recordInterrupt, withFacebookBrowser } from "./session.js";
import {
  facebookListingFor,
  groupListingCopy,
  groupListingSnapshot,
  groupPostCopy,
  groupSnapshot,
  marketplaceCopy,
  marketplaceSnapshot,
  type FacebookListing,
} from "./mapping.js";
import { allGroupPublications, allMarketplace, updateGroupPublication, updateMarketplace } from "./store.js";
import type { KanalUtfall, Visning } from "../annonsUppdatering.js";
import type { ConditionJob } from "../../types.js";

/** Får roboten SPARA en redigering? Annars torrkörning. */
export function facebookRedigeringSkarp(): boolean {
  return process.env.FACEBOOK_REDIGERA?.trim() === "1";
}

const MARKA_ALLT = process.platform === "darwin" ? "Meta+A" : "Control+A";
export const UPPDATERA =
  '[role="button"][aria-label="Uppdatera"], [role="button"][aria-label="Spara"], [role="button"][aria-label="Update"], [role="button"][aria-label="Save"]';
const SPARA_TEXT = /^(Spara|Uppdatera|Save|Update)$/i;

/**
 * Syns det inom `ms`? Playwrights `isVisible({ timeout })` VÄNTAR INTE — tidsgränsen ignoreras och svaret
 * kommer direkt. En meny eller dialog som öppnas en halv sekund efter klicket såg därför aldrig ut att
 * finnas (uppmätt 2026-11-22).
 */
export function syns(l: Locator, ms: number): Promise<boolean> {
  return l.waitFor({ state: "visible", timeout: ms }).then(() => true, () => false);
}

function norm(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Samma annons? Rubriken jämförs på början — Facebook kan kapa en lång rubrik. */
export function rubrikenArVar(iFormularet: string, kandidater: Array<string | null | undefined>): boolean {
  const f = norm(iFormularet);
  if (!f) return false;
  return kandidater.some((k) => {
    const v = norm(k ?? "");
    if (!v) return false;
    // En kort rubrik (t.ex. "Mio ." från september) godkänns bara om den är exakt densamma.
    if (f === v) return true;
    const n = Math.min(25, f.length, v.length);
    return n >= 8 && f.slice(0, n) === v.slice(0, n);
  });
}

/** Marketplace-annonsens id ur en Facebook-adress: /marketplace/item/<id>/ eller /commerce/listing/<id>/. */
export function annonsIdUrAdress(url: string | null | undefined): string | null {
  const m = (url ?? "").match(/\/(?:marketplace\/item|commerce\/listing)\/(\d+)/);
  return m ? m[1] : null;
}

async function skarmbild(page: Page, namn: string): Promise<string | null> {
  try {
    const fil = path.join(facebookScreenshotDir(), `${namn}-${Date.now()}.png`);
    mkdirSync(path.dirname(fil), { recursive: true });
    await page.screenshot({ path: fil, fullPage: false });
    return fil;
  } catch {
    return null;
  }
}

/**
 * Beskrivningen på redigeringssidan. Facebook lägger textrutan INUTI sin <label> utan aria-label, så
 * fältets namn blir "Beskrivning" följt av hela den nuvarande texten (uppmätt 2026-11-16) — den exakta
 * etiketten träffar då aldrig. Rubrik och pris klarar sig: ett inputs värde ingår inte i namnet.
 * Exakt först (publiceringsformuläret, tom ruta), sedan namnet som börjar med ordet.
 */
export const BESKRIVNING_ETIKETTER = [/^Beskrivning$/i, /^Description$/i, /^Beskrivning/i, /^Description/i];

/** Vad Facebook visar på redigeringsadressen för en annons som inte längre finns. */
export const ANNONS_BORTA = /Välj typ av säljinlägg|Skapa ett nytt säljinlägg|Choose listing type|Create new listing|inte tillgängligt just nu|content isn't available/i;

/** En annons som inte finns kvar: posten markeras borta (avstamning.ts markeraBorta), inget att försöka igen. */
export class AnnonsBorta extends Error {}

export interface AnnonsInnehall {
  title: string;
  price: number;
  description: string;
}

/**
 * En Marketplace-annons (eller ett säljinlägg, som är en sådan) på redigeringssidan.
 * Rubrikvakt, sedan Titel, Pris och Beskrivning. Kastar med ett eget fel per steg.
 */
export async function redigeraAnnons(
  page: Page,
  fbId: string,
  nytt: AnnonsInnehall,
  publiceradRubrik: string | null,
  skarp: boolean,
  vad: string,
  visning?: Visning,
): Promise<string> {
  const editUrl = fbUrl(`/marketplace/edit/?listing_id=${encodeURIComponent(fbId)}`);
  await goto(page, editUrl, `${vad}: redigeringen`);
  await page.waitForTimeout(2000);

  const rubrikfalt = page.getByLabel(/^(Titel|Title)$/i).or(page.locator(FB.marketplace.title)).first();
  if (!(await syns(rubrikfalt, 10_000))) {
    // En annons som tagits bort (av oss, gruppens admin eller Facebook) ger inget fel på redigeringsadressen:
    // Facebook visar "Skapa ett nytt säljinlägg" i stället (uppmätt 2026-11-16). Det är inget att försöka igen.
    const text = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
    if (ANNONS_BORTA.test(text)) throw new AnnonsBorta(`${vad}: annonsen finns inte längre på Facebook (${page.url()})`);
    throw new Error(`${vad}: redigeringsformuläret visades inte (inget Titel-fält på ${page.url()}). Ingenting ändrades.`);
  }
  const iFormularet = (await rubrikfalt.inputValue().catch(() => "")) ?? "";
  if (!rubrikenArVar(iFormularet, [publiceradRubrik, nytt.title])) {
    throw new Error(`${vad}: formuläret visar en annan annons ("${iFormularet}") än vår ("${publiceradRubrik ?? nytt.title}"). Ingenting ändrades.`);
  }
  await visning?.paus(`${vad}: redigeringen för "${iFormularet}" är öppen och rubrikvakten godkände den. Nästa: rubrik, pris och beskrivning.`, page);

  if (norm(iFormularet) !== norm(nytt.title)) {
    if (!(await fillField(page, [/^Titel$/i, /^Title$/i], FB.marketplace.title, nytt.title))) {
      throw new Error(`${vad}: rubriken gick inte att fylla i. Ingenting sparades.`);
    }
  }
  await fyllPris(page, nytt.price, vad);

  // Beskrivningen ligger under den hopfällda "Mer information" (VERIFIERAT i publiceringsformuläret).
  const mer = page.getByRole("button", { name: FB.marketplace.moreInfo }).first();
  if ((await mer.count()) > 0 && (await mer.getAttribute("aria-expanded")) === "false") {
    await mer.click({ timeout: 5000 }).catch(() => undefined);
    await page.waitForTimeout(800);
  }
  if (!(await fillField(page, BESKRIVNING_ETIKETTER, FB.marketplace.description, nytt.description))) {
    throw new Error(`${vad}: beskrivningsfältet hittades inte. Ingenting sparades.`);
  }

  await visning?.paus(`${vad}: rubrik, pris (${nytt.price} kr) och beskrivning är ifyllda. Här hade roboten tryckt Uppdatera — det gör den inte nu.`, page);
  const bild = await skarmbild(page, "redigera-annons");
  if (!skarp) return `${vad}: ifyllt men inte sparat (torrkörning)${bild ? `, skärmbild ${bild}` : ""}.`;

  const knapp = page.locator(UPPDATERA).or(page.getByRole("button", { name: SPARA_TEXT })).last();
  if (!(await syns(knapp, 6000))) throw new Error(`${vad}: Uppdatera-knappen hittades inte. Ingenting sparades.`);
  await knapp.click();
  await page.waitForTimeout(4000);
  // Kvar på formuläret med ett fältfel = inte sparat.
  const fel = await page.locator(FB.marketplace.fieldError).first().innerText({ timeout: 1000 }).catch(() => "");
  if (fel && /\/marketplace\/edit/.test(page.url())) throw new Error(`${vad}: Facebook sparade inte: "${fel.slice(0, 160)}".`);

  /**
   * KLICKET ÄR INTE BEVISET. Förut räknades varje klick på Uppdatera som sparat, ögonblicksbilden
   * skrevs, och nästa varv såg "redan aktuell" — en prissänkning som inte tog stod då fast för gott.
   * Nu öppnas redigeringen på nytt och priset läses ur det Facebook faktiskt har sparat.
   */
  await goto(page, editUrl, `${vad}: kontrollen`);
  const kontroll = page.getByLabel(/^(Pris|Price)$/i).or(page.locator(FB.marketplace.price)).first();
  await kontroll.waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(1000);
  const sparat = (await priceShown(page, FB.marketplace.price)) ?? "";
  if (prisetIFaltet(sparat) !== nytt.price) {
    throw new Error(`${vad}: Facebook visar "${sparat || "inget pris"}" efter Uppdatera, inte ${nytt.price} kr — ändringen sparades inte.`);
  }
  return `${vad}: uppdaterad (Facebook visar nu ${sparat}).`;
}

/**
 * Kronorna i prisfältets visade värde: "1 000 kr" → 1000, "900" → 900, "1 000,00 kr" → 1000.
 * Ören (",00" eller ".00" sist) räknas bort; tusentalsavgränsare (mellanslag, punkt) tas bort.
 */
export function prisetIFaltet(visat: string | null | undefined): number | null {
  const utanOren = (visat ?? "").replace(/[.,]\d{1,2}(?=\D*$)/, "");
  const siffror = utanOren.replace(/\D/g, "");
  return siffror ? Number(siffror) : null;
}

/**
 * Pris i fältet, och BEVISAT där. Facebooks formaterade fält ("1 000 kr") släpper ibland fill():
 * värdet ser ut att skrivas men det gamla står kvar. Därför läses fältet tillbaka; stämmer det inte
 * markeras allt och priset skrivs som en människa. Stämmer det ändå inte sparas ingenting.
 */
async function fyllPris(page: Page, pris: number, vad: string): Promise<void> {
  if (!(await fillField(page, [/^Pris$/i, /^Price$/i], FB.marketplace.price, String(pris)))) {
    throw new Error(`${vad}: prisfältet hittades inte. Ingenting sparades.`);
  }
  let visat = (await priceShown(page, FB.marketplace.price)) ?? "";
  if (!NON_SEK.test(visat) && prisetIFaltet(visat) !== pris) {
    const falt = page.getByLabel(/^(Pris|Price)$/i).or(page.locator(FB.marketplace.price)).first();
    await falt.click({ timeout: 3000 }).catch(() => undefined);
    await page.keyboard.press(MARKA_ALLT);
    await page.keyboard.press("Backspace");
    await page.keyboard.type(String(pris), { delay: 40 });
    await page.waitForTimeout(500);
    visat = (await priceShown(page, FB.marketplace.price)) ?? "";
  }
  if (NON_SEK.test(visat)) throw new Error(`${vad}: prisfältet visar fel valuta ("${visat}"). Ingenting sparades.`);
  if (prisetIFaltet(visat) !== pris) {
    throw new Error(`${vad}: prisfältet visar "${visat}" efter ifyllningen, inte ${pris} kr. Ingenting sparades.`);
  }
}

/** Ett textinlägg i en grupp: menyn → Redigera inlägg, med kontroll att texten är vår. */
export async function redigeraTextinlagg(
  page: Page,
  postUrl: string,
  loopaLank: string,
  text: string,
  skarp: boolean,
  vad: string,
  visning?: Visning,
): Promise<string> {
  await goto(page, postUrl, `${vad}: inlägget`);
  await page.waitForTimeout(2000);

  // Menyn heter "Åtgärder för det här inlägget från <namn>" (uppmätt 2026-11-22), och inläggssidan kan
  // visa andras inlägg ovanför vårt. Bara egna inlägg har "Redigera inlägg" — den första menyn som har
  // det valet öppnas. Loopa-länken i texten avgör sedan att det är rätt inlägg.
  const menyer = page.getByRole("button", { name: /^(Åtgärder för det här inlägget|Actions for this post)( (från|from) .+)?$/i });
  if (!(await syns(menyer.first(), 8000))) throw new Error(`${vad}: inläggets meny hittades inte. Ingenting ändrades.`);
  let oppnad = false;
  const antal = Math.min(await menyer.count(), 6);
  for (let i = 0; i < antal && !oppnad; i++) {
    const meny = menyer.nth(i);
    if (!(await meny.isVisible().catch(() => false))) continue;
    // Knappen syns innan sidan svarar på klick (uppmätt 2026-11-22: efter 2 s öppnades ingenting, efter
    // 8 s gick det). Öppnas ingen meny alls klickas det igen en stund senare.
    let menyOppen = false;
    for (let forsok = 0; forsok < 4 && !menyOppen; forsok++) {
      await meny.click();
      menyOppen = await syns(page.getByRole("menuitem").first(), 2500);
      if (!menyOppen) await page.waitForTimeout(2000);
    }
    if (!menyOppen) continue;
    const redigera = page.getByRole("menuitem", { name: /^(Redigera inlägg|Edit post)$/i }).first();
    if (await syns(redigera, 1500)) {
      await redigera.click();
      oppnad = true;
    } else {
      await page.keyboard.press("Escape").catch(() => undefined);
      await page.waitForTimeout(400);
    }
  }
  if (!oppnad) throw new Error(`${vad}: "Redigera inlägg" fanns inte i någon av inläggets menyer. Ingenting ändrades.`);

  // Inläggssidan är själv en dialog med ett kommentarsfält, som också är en textruta (uppmätt
  // 2026-11-22: "Kommentera som Victor" kom först). Redigeringsrutan öppnas sist.
  const editor = page.locator(`${FB.composerEditor}:not([aria-label^="Kommentera"]):not([aria-label^="Write a comment"]):not([aria-label^="Comment as"])`).last();
  if (!(await syns(editor, 8000))) throw new Error(`${vad}: redigeringsrutan öppnades inte. Ingenting ändrades.`);
  const nuvarande = (await editor.innerText().catch(() => "")) ?? "";
  if (!nuvarande.includes(loopaLank)) {
    throw new Error(`${vad}: inläggets text innehåller inte annonsens Loopa-länk — det är inte vårt inlägg. Ingenting ändrades.`);
  }
  await visning?.paus(`${vad}: inlägget är öppet för redigering och innehåller annonsens Loopa-länk. Nästa: byta texten.`, page);

  await editor.click();
  await page.keyboard.press(MARKA_ALLT);
  await page.keyboard.insertText(text);

  await visning?.paus(`${vad}: den nya texten står i rutan. Här hade roboten tryckt Spara — nu stängs rutan med Escape.`, page);
  const bild = await skarmbild(page, "redigera-grupp");
  if (!skarp) {
    await page.keyboard.press("Escape").catch(() => undefined);
    return `${vad}: ifyllt men inte sparat (torrkörning)${bild ? `, skärmbild ${bild}` : ""}.`;
  }
  const knapp = page.locator(FB.dialog).getByRole("button", { name: SPARA_TEXT }).last();
  if (!(await syns(knapp, 6000))) throw new Error(`${vad}: Spara-knappen hittades inte. Ingenting sparades.`);
  await knapp.click();
  await page.waitForTimeout(3500);
  return `${vad}: uppdaterat.`;
}

function sammaInnehall(a: AnnonsInnehall, b: { title?: string | null; price?: number | null; description?: string; text?: string } | null): boolean {
  if (!b) return false;
  return norm(a.title) === norm(b.title ?? "") && a.price === b.price && norm(a.description) === norm(b.description ?? b.text ?? "");
}

/** `opts.skarp`: se redigeraBlocketAnnons — adminens provkörning av en enda annons. */
export async function redigeraFacebook(job: ConditionJob, visning?: Visning, opts: { skarp?: boolean } = {}): Promise<KanalUtfall> {
  if (!facebookEnabled()) return { status: "ej_uppe", detalj: "Facebook är avstängt på servern." };
  const redo = await facebookListingFor(job);
  if (!redo.ok) return { status: "manuell", detalj: `Annonsen går inte att bygga för Facebook: ${redo.reason}` };
  const listing: FacebookListing = redo.listing;

  const mp = (await allMarketplace()).filter((p) => p.listingId === listing.loopaId && p.status === "PUBLISHED");
  const grupper = (await allGroupPublications()).filter((p) => p.listingId === listing.loopaId && p.status === "PUBLISHED");
  if (mp.length === 0 && grupper.length === 0) return { status: "ej_uppe", detalj: "Ligger inte uppe på Facebook." };

  const skarp = !visning && (opts.skarp ?? facebookRedigeringSkarp());
  const tillagg = visning?.tillagg ? `\n\n${visning.tillagg}` : "";
  const mpCopy = marketplaceCopy(listing);
  const mpNytt: AnnonsInnehall = { title: mpCopy.title, price: listing.price, description: mpCopy.description + tillagg };
  const glCopy = groupListingCopy(listing);
  const glNytt: AnnonsInnehall = { title: glCopy.title, price: listing.price, description: glCopy.description + tillagg };
  const textNytt = groupPostCopy(listing) + tillagg;

  // Vad som ska göras, och vad som redan stämmer. Inget öppnas i onödan.
  type Uppgift = { kor: (page: Page) => Promise<string>; klar: () => Promise<unknown>; borta?: () => Promise<unknown> };
  const uppgifter: Uppgift[] = [];
  const rader: string[] = [];
  let manuella = 0;
  /** Id eller adress saknas i posten: avstämningen (avstamning.ts) letar upp det på Facebook. */
  let saknas = 0;
  const redigeradeId = new Set<string>();
  const { begarAvstamning, markeraBorta } = await import("./avstamning.js");

  for (const p of mp) {
    if (!visning && sammaInnehall(mpNytt, p.contentSnapshot)) {
      rader.push("Marketplace: redan aktuell.");
      continue;
    }
    const id = p.facebookListingId ?? annonsIdUrAdress(p.facebookUrl);
    if (!id) {
      saknas += 1;
      rader.push("Marketplace: annonsens Facebook-id saknas — avstämningen letar upp den på Dina inlägg.");
      continue;
    }
    redigeradeId.add(id);
    uppgifter.push({
      kor: (page) => redigeraAnnons(page, id, mpNytt, p.contentSnapshot?.title ?? null, skarp, "Marketplace", visning),
      klar: () => updateMarketplace(p.listingId, (c) => ({ ...c, contentSnapshot: marketplaceSnapshot(listing, c.contentSnapshot?.category ?? "") })),
      borta: () => markeraBorta(p.listingId, null, "redigeringssidan säger att annonsen inte finns"),
    });
  }

  for (const g of grupper) {
    const vad = `Grupp ${g.groupId}`;
    const arSaljinlagg = g.contentSnapshot?.kind === "listing" || g.composer === "listing";
    if (arSaljinlagg) {
      if (!visning && sammaInnehall(glNytt, g.contentSnapshot)) {
        rader.push(`${vad}: redan aktuellt.`);
        continue;
      }
      const id = g.facebookListingId ?? annonsIdUrAdress(g.facebookPostUrl);
      if (!id) {
        saknas += 1;
        rader.push(`${vad}: säljinläggets annons-id saknas — avstämningen letar upp det på Dina inlägg.`);
        continue;
      }
      const sparaBild = () => updateGroupPublication(g.listingId, g.groupId, (c) => ({ ...c, contentSnapshot: groupListingSnapshot(listing) }));
      if (redigeradeId.has(id)) {
        // Samma annons som en rad ovan: den ändringen gäller inlägget också.
        uppgifter.push({ kor: async () => `${vad}: samma annons som ovan, ändras där.`, klar: sparaBild });
        continue;
      }
      redigeradeId.add(id);
      uppgifter.push({
        kor: (page) => redigeraAnnons(page, id, glNytt, g.contentSnapshot?.title ?? null, skarp, vad, visning),
        klar: sparaBild,
        borta: () => markeraBorta(g.listingId, g.groupId, "redigeringssidan säger att säljinlägget inte finns"),
      });
    } else {
      if (!visning && g.contentSnapshot && norm(g.contentSnapshot.text) === norm(textNytt)) {
        rader.push(`${vad}: redan aktuellt.`);
        continue;
      }
      if (!g.facebookPostUrl) {
        saknas += 1;
        rader.push(`${vad}: inläggets adress saknas — avstämningen letar upp det bland gruppens inlägg.`);
        continue;
      }
      const url = g.facebookPostUrl;
      uppgifter.push({
        kor: (page) => redigeraTextinlagg(page, url, listing.canonicalUrl, textNytt, skarp, vad, visning),
        klar: () => updateGroupPublication(g.listingId, g.groupId, (c) => ({ ...c, contentSnapshot: groupSnapshot(listing) })),
      });
    }
  }

  // Torrkörning och adminens visning rör inte posterna.
  if (saknas > 0 && skarp) begarAvstamning();

  if (uppgifter.length === 0) {
    const detalj = rader.join(" ");
    if (saknas > 0) return { status: "fel", detalj };
    return manuella > 0 ? { status: "manuell", detalj } : { status: "oforandrad", detalj: detalj || "Redan aktuell på Facebook." };
  }

  let fel = 0;
  try {
    await withFacebookBrowser(
      "redigera",
      async ({ page }) => {
        for (const u of uppgifter) {
          try {
            rader.push(await u.kor(page));
            if (skarp) await u.klar();
          } catch (err) {
            if (err instanceof FacebookInterrupt) throw err;
            if (err instanceof AnnonsBorta) {
              // Borta är borta: posten slutar räknas som uppe, så nästa sänkning inte frågar igen.
              if (skarp) await u.borta?.().catch(() => undefined);
              rader.push(`${err.message} — räknas inte längre som uppe.`);
              continue;
            }
            fel += 1;
            rader.push(err instanceof Error ? err.message : String(err));
          }
        }
      },
      visning ? { headful: true } : {},
    );
  } catch (err) {
    if (err instanceof FacebookInterrupt) {
      // Utloggad, kontrollpunkt, spärr: syns i panelen som manuell åtgärd.
      await recordInterrupt(err, { worker: "redigera", listingId: listing.loopaId }, null).catch(() => undefined);
      return { status: "fel", detalj: `Facebook stoppade redigeringen: ${err.message}` };
    }
    // Fel konto, ingen webbläsare: ingenting kördes.
    return { status: "fel", detalj: err instanceof Error ? err.message : String(err) };
  }

  const detalj = rader.join(" ");
  if (fel > 0 || saknas > 0) return { status: "fel", detalj };
  if (!skarp) return { status: "torrkord", detalj };
  if (manuella > 0) return { status: "manuell", detalj };
  return { status: "klar", detalj };
}

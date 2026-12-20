/**
 * Loopa-annonsen -> en riktig annons på Blocket Torget.
 *
 * Samma form som tradera/publish.ts — `plan…`, `mark…Publishing`, `run…` och samma fire-and-forget —
 * men vägen dit är en helt annan. Tradera har ett API som svarar vad som hände. Blocket har inget, så
 * det här är en robot som klickar i någon annans formulär, och varje antagande om den sidan är ett
 * antagande som kan sluta gälla utan förvarning.
 *
 * DÄRFÖR TVÅ REGLER SOM INTE FÅR TAS BORT:
 *
 *  1. TORRKÖRNING ÄR FÖRVALET. Utan `BLOCKET_PUBLICERA=1` fylls allt i men sista knappen trycks
 *     aldrig. En Blocket-annons går inte att ta ner automatiskt — det som inte går att ångra ska
 *     inte vara förvalt.
 *  2. VERIFIERA, ANTA INTE. Frakt, transaktionstyp och kategori läses tillbaka efter att de valts.
 *     Flera av de sju buggarna i railway-proxy v40 var tysta felval: rätt klick, fel resultat, och
 *     ingenting i loggen som sa det.
 *
 * FILEN ÄR DELAD I TVÅ. `driveBlocketForm` kan allt om Blockets formulär och tar en färdig plan;
 * `runBlocketPublish` kan allt om jobbet och statusen. Snittet finns för att det första ska gå att
 * PROVA: formulärkörningen är den del som gått sönder sju gånger, och den kan köras mot attrappen i
 * tests/blocketAttrapp.ts utan ett jobb på disk, utan en session och utan Blocket.
 */

import { mkdirSync } from "node:fs";
import path from "node:path";
import type { BrowserContext, Page } from "playwright";
import { adImages, adTitle, composeAd, renderAdPlain, resolveAdPrice } from "../../adContent.js";
import { annonsensFrakt } from "../../hemleverans.js";
import { armPriceLadder, nyttKanalPris } from "../../priceLadder.js";
import { kategoriMedRattelse, medRattelser } from "../../butik/overrides.js";
import { jobToProduct } from "../../butik/normalize.js";
import { store } from "../../butik/store.js";
import { getJob, jobDir, persist } from "../../jobStore.js";
import { loopaIdFor } from "../../loopaId.js";
import { resolveCoverImageId } from "../../pipeline/cover.js";
import type { BlocketInnehall, BlocketPublication, BlocketStep, ConditionJob } from "../../types.js";
import {
  blocketConfigured,
  blocketDataDir,
  blocketLivePublishing,
  lasHalsa,
  missingBlocketEnv,
  sessionFileExists,
  skrivHalsa,
} from "./blocket.js";
import { ensureSession, goAndSettle, handleBankID, openTorgetForm, reopenTorgetForm, saveSessionIfReal, startBrowser, ON_FORM } from "./browser.js";
import { MAX_STEPS, nyttSteg, type Logga } from "./diag.js";
import { saljarensOrt, saljarensPostnummer } from "./saljare.js";
import { markeraUpptagen } from "./vakt.js";
import {
  chooseRadio,
  clickFirstVisible,
  currentTitleValue,
  fillByLabel,
  fillBySelector,
  fillDescription,
  setSelectByOptionText,
} from "./form.js";
import {
  BLOCKET_CONDITION,
  blocketCategoryFor,
  blocketRubrik,
  conditionOptions,
  MAX_BLOCKET_IMAGES,
  measurementsFrom,
  type BlocketCategory,
  type BlocketMeasurements,
} from "./mapping.js";
import { handlePackagePage, handleShippingPage } from "./shipping.js";

/** Vad som kommer att publiceras, så säljaren kan se det INNAN de trycker. */
export interface BlocketPublishPlan {
  /** Kapad till Blockets 50 tecken, helst vid ett ordslut. */
  title: string;
  loopaId: string;
  category: BlocketCategory;
  /**
   * Priset som ska STÅ I ANNONSEN: möbeln, utan frakt (sedan 2026-12-20), samma tal som Tradera-annonsen
   * bär. Frakten står i texten: "Hämtas i … eller fraktas för 600 kr" (hemleverans.ts `blocketFraktIPris`).
   */
  price: number;
  /** Möbeln utan frakt. Prisstegen räknar i de här kronorna — se hemleverans.ts. */
  itemPrice: number;
  /** Fraktens belopp, som texten skriver ut. Ingår inte i `price`. */
  shippingSek: number;
  /** Orten möbeln hämtas i (saljare.ts `saljarensOrt`). Null = texten säger "Hämtas" utan plats. */
  hamtOrt: string | null;
  priceSource: "seller" | "condition" | "listing";
  /** Loopas skicksträng. Översätts till Blockets etiketter först i formuläret. */
  condition: string | null;
  /** Bara UPPMÄTTA mått. Schabloner skrivs inte ut — se measurementsFrom(). */
  measurements: BlocketMeasurements;
  brand: string | null;
  postalCode: string;
  imageCount: number;
  /** Sant = körningen stannar före sista knappen. Förval, tills BLOCKET_PUBLICERA=1 är satt. */
  dryRun: boolean;
}

export type BlocketReadiness = { ok: true; plan: BlocketPublishPlan } | { ok: false; reason: string };

// ---------- Planering ----------

/**
 * Kan jobbet publiceras på Blocket, och i så fall som vad?
 *
 * Samma tre grundkrav som Tradera-vägen — annonstext, pris och minst en bild — och med SAMMA ORD, för
 * att det inte ska gå att tro att den ena kanalen kan något den andra inte kan. Ovanpå det ett krav
 * till: postnumret, som Blocket kräver. Det är SÄLJARENS, och hämtas därför ur jobbet eller kontot — se
 * saljare.ts.
 */
export async function planBlocketPublish(rajob: ConditionJob): Promise<BlocketReadiness> {
  const job = await medRattelser(rajob);
  const result = job.result;
  const card = result?.listing?.result ?? null;
  if (!result) return { ok: false, reason: "Analysen är inte klar än." };
  if (!card) return { ok: false, reason: "Annonsen kunde inte skapas, så det finns inget att publicera." };

  // EN SÅLD MÖBEL LÄGGS INTE UPP. Butiken är det enda stället som vet att möbeln gått på en annan
  // kanal — jobbet självt säger det inte. 2026-11-25 lades en soffa som sålts på Tradera i september
  // upp på Blocket, och fick tas bort igen samma kväll.
  const post = await store().get(loopaIdFor(job.id)).catch(() => null);
  if (post?.state === "sold") {
    return { ok: false, reason: `Möbeln är redan såld${post.soldChannel ? ` (${post.soldChannel}` : " ("}${post.soldAt ? `, ${post.soldAt.slice(0, 10)}` : ""}) och läggs inte upp.` };
  }

  const title = adTitle(job);
  if (!title) return { ok: false, reason: "Annonsen saknar rubrik." };

  const price = resolveAdPrice(job);
  if (!price) return { ok: false, reason: "Det finns inget pris att sätta i annonsen." };

  const images = await listingImages(job);
  if (images.length === 0) return { ok: false, reason: "Jobbet har inga bilder kvar på disk." };

  // Vaktens senaste besked (vakt.ts). En utgången session är serverns fel, inte annonsens, och den
  // står FÖRE postnumret: annars lagar admin postnumret och möts av nästa fel. Beskedet försvinner
  // av sig självt när en ny session klistras in (blocket.ts, glomHalsa).
  const halsa = lasHalsa();
  if (halsa && !halsa.ok) {
    return {
      ok: false,
      reason:
        `Blocket-sessionen har gått ut (kontrollerad ${halsa.kontrolleradAt.slice(0, 16).replace("T", " ")}). ` +
        "Logga in på nytt och byt sessionen på servern — BLOCKET-PLAN.md, fas B.",
    };
  }

  // Ur det RÅA jobbet: postnumret är ingen annonsuppgift, och rättelserna ovan har inget med det att göra.
  const postalCode = await saljarensPostnummer(rajob);
  if (!postalCode) {
    return {
      ok: false,
      reason: "Säljarens postnummer saknas. Det står inte på jobbet och gick inte att läsa från kontot.",
    };
  }

  // Butiksprojektionen är den enda vägen från ett jobb till strukturerade fält (kategori, färg,
  // material, mått). Den returnerar null för affärsjobb och annonshärledda jobb — de är inte
  // butiksvaror, och de ska inte heller läggas ut på Blocket.
  const product = jobToProduct(job, "draft");
  if (!product) {
    return { ok: false, reason: "Det här jobbet är inte en annons — en affärsskanning läggs inte ut till försäljning." };
  }

  // Frakten efter butikens kategori (soffor 700 kr), eller det belopp möbeln redan gått ut med på
  // Tradera — samma möbel ska lova samma frakt i båda kanalerna.
  const shipping = annonsensFrakt(job, await kategoriMedRattelse(job));

  return {
    ok: true,
    plan: {
      title: blocketRubrik(title),
      loopaId: loopaIdFor(job.id),
      category: blocketCategoryFor(product.categorySlug, title),
      // Bara möbeln: frakten står i texten sedan 2026-12-20 (hemleverans.ts `blocketFraktIPris`).
      price: Math.round(price.value),
      itemPrice: price.value,
      shippingSek: shipping,
      hamtOrt: await saljarensOrt(rajob),
      priceSource: price.source,
      condition: result.grade ? BLOCKET_CONDITION[result.grade.grade] : null,
      measurements: measurementsFrom(product.dimensions),
      brand: product.brand,
      postalCode,
      imageCount: images.length,
      dryRun: !blocketLivePublishing(),
    },
  };
}

/**
 * Blocket-annonsen som ett paket för en människa: allt som ska in i Blockets formulär, färdigt att
 * kopiera, och bilderna i den ordning de ska laddas upp.
 *
 * SAMMA ANNONS SOM ROBOTEN LÄGGER. Varje fält byggs av samma funktioner som `planBlocketPublish` och
 * `buildBlocketDescription` — rubriken kapas lika, priset bär samma hemleverans, beskrivningen är ord
 * för ord densamma. En annons lagd för hand ska inte gå att skilja från en lagd av roboten, och två
 * vägar till samma text börjar avvika samma dag den ena ändras.
 *
 * FÖRLÅTANDE DÄR PLANEN ÄR STRÄNG. Planen avvisar hela annonsen när ett krav fattas, för en robot
 * kan inte fylla i ett fält den inte har. En människa kan: saknas postnumret går det att fråga
 * säljaren. Det som fattas listas därför i `saknas` och resten av paketet står kvar.
 */
export interface BlocketPaket {
  /** Rubriken som den ska stå på Blocket, kapad till 50 tecken. */
  rubrik: string;
  /** Rubriken före kapningen, så att den som lägger annonsen ser vad som föll bort. */
  rubrikHel: string;
  /** Priset i annonsen: bara möbeln, frakten står i texten. Null = inget pris att sätta. */
  pris: number | null;
  prisMobel: number | null;
  frakt: number;
  kategori: BlocketCategory;
  /** Loopas skicksträng — samma ord som Blockets rullista. */
  skick: string | null;
  matt: BlocketMeasurements;
  marke: string | null;
  farg: string | null;
  material: string | null;
  postnummer: string | null;
  beskrivning: string;
  /** Bilderna, omslaget först. Alla som går att visa, även om Blocket bara tar `maxBilder`. */
  bilder: Array<{ id: string; etikett: string | null }>;
  maxBilder: number;
  saknas: string[];
}

export async function blocketPaket(rajob: ConditionJob): Promise<BlocketPaket | null> {
  const job = await medRattelser(rajob);
  if (!job.result?.listing?.result) return null;
  const product = jobToProduct(job, "draft");
  const rubrikHel = adTitle(job);
  const pris = resolveAdPrice(job);
  const bilder = await adImages(job);
  const postnummer = await saljarensPostnummer(rajob).catch(() => null);
  const grade = job.result.grade?.grade ?? null;
  const frakt = annonsensFrakt(job, await kategoriMedRattelse(job));
  const ort = await saljarensOrt(rajob);

  const saknas: string[] = [];
  if (!rubrikHel) saknas.push("rubrik");
  if (!pris) saknas.push("pris");
  if (bilder.length === 0) saknas.push("bilder");
  if (!postnummer) saknas.push("säljarens postnummer");

  return {
    rubrik: blocketRubrik(rubrikHel),
    rubrikHel,
    pris: pris ? Math.round(pris.value) : null,
    prisMobel: pris?.value ?? null,
    frakt,
    kategori: blocketCategoryFor(product?.categorySlug ?? null, rubrikHel),
    skick: grade ? BLOCKET_CONDITION[grade] : null,
    matt: measurementsFrom(product?.dimensions),
    marke: product?.brand ?? null,
    farg: product?.color ?? null,
    material: product?.material ?? null,
    postnummer,
    beskrivning: buildBlocketDescription(job, frakt, { ort }),
    bilder: bilder.map((b) => ({ id: b.id, etikett: b.viewLabel })),
    maxBilder: MAX_BLOCKET_IMAGES,
    saknas,
  };
}

/** Annonsens bilder, kapade till vad Blockets uppladdare tar. Urvalet och ordningen görs i adContent.ts. */
async function listingImages(job: ConditionJob) {
  return (await adImages(job)).slice(0, MAX_BLOCKET_IMAGES);
}

/** Bildernas sökvägar på disk. `setInputFiles` vill ha filer, och de ligger redan här. */
async function imagePaths(job: ConditionJob): Promise<string[]> {
  const dir = path.join(jobDir(job.id), "originals");
  return (await listingImages(job)).map((image) => path.join(dir, image.path));
}

// ---------- Formulärkörningen ----------

export interface BlocketRunInput {
  plan: BlocketPublishPlan;
  /** Annonstexten som ren text. Byggd av adContent.ts, aldrig här — se ad.ts. */
  description: string;
  /** Bildernas sökvägar på disk, omslaget först. */
  files: string[];
}

export interface BlocketRunResult {
  status: "published" | "dry-run";
  url: string | null;
  receiptUrl: string;
}

/**
 * Fyller i Blockets formulär och tar sig igenom frakt- och paketsidan.
 *
 * Allt som vet något om Blockets sidor ligger här eller i form.ts/shipping.ts/browser.ts. Ingenting här
 * känner till ett jobb, en jobbfil eller en publiceringsstatus — det är just det som gör att funktionen
 * kan köras mot attrappen.
 */
/** Det annonsen bär på Blocket, att jämföra en redigering mot. Se BlocketPublication.innehall. */
export function blocketInnehall(plan: BlocketPublishPlan, beskrivning: string): BlocketInnehall {
  return {
    rubrik: plan.title,
    beskrivning,
    hojd: plan.measurements.height ?? null,
    bredd: plan.measurements.width ?? null,
    djup: plan.measurements.depth ?? null,
    marke: plan.brand ?? null,
    postnummer: plan.postalCode,
  };
}

export async function driveBlocketForm(
  page: Page,
  context: BrowserContext,
  input: BlocketRunInput,
  logga: Logga,
): Promise<BlocketRunResult> {
  const { plan, description, files } = input;

  await openTorgetForm(page, logga);
  await guardAgainstForeignDraft(page, plan.title, logga);

  // ── Transaktionstyp ──────────────────────────────────────────────────────
  // Läs och verifiera. Att anta att "Sälj" är förvalt är ingen bra idé när alternativet är
  // "Bortskänkes" — en annons som skänker bort möbeln ser likadan ut i formuläret.
  const sell = await chooseRadio(page, /^sälj$/i);
  if (sell.options.length === 0) {
    await clickFirstVisible(page, ['button:has-text("Sälj")', 'label:has-text("Sälj")', '[role="tab"]:has-text("Sälj")'], 4000).catch(
      () => null,
    );
    logga("Ingen transaktionstyp att verifiera", "warning", {});
  } else if (!sell.ok) {
    logga("Kunde inte välja Sälj", "error", { alternativ: sell.options });
    throw new Error(
      `Transaktionstypen gick inte att sätta till "Sälj"${sell.wrong.length ? ` — står på "${sell.wrong.join(", ")}"` : ""}.`,
    );
  } else {
    logga(sell.alreadySet ? "Sälj var redan valt (verifierat)" : "Valde Sälj (verifierat)", "ok", {});
  }

  // ── Bilder ───────────────────────────────────────────────────────────────
  await uploadImages(page, files, logga);

  // ── Kategori ─────────────────────────────────────────────────────────────
  // Huvudkategorin är den enda som får fälla körningen. Ett misslyckat löv ger en annons som ligger en
  // nivå för högt — den syns fortfarande. En annons utan huvudkategori går inte att publicera.
  try {
    const hit = await setSelectByOptionText(page, plan.category.main);
    logga(`Huvudkategori: ${hit.picked}`, "ok", { ...hit });
  } catch (err) {
    logga("Huvudkategorin gick inte att välja", "error", { forsokte: plan.category.main, fel: felText(err) });
    throw new Error(`Kunde inte välja huvudkategori "${plan.category.main}". Blocket har troligen byggt om formuläret.`);
  }
  for (const [level, value] of [
    ["Underkategori", plan.category.sub],
    ["Produktkategori", plan.category.product],
  ] as const) {
    if (!value) continue;
    try {
      const hit = await setSelectByOptionText(page, value);
      logga(`${level}: ${hit.picked}`, "ok", { ...hit });
    } catch (err) {
      logga(`${level} gick inte att välja`, "warning", { forsokte: value, fel: felText(err) });
    }
  }

  // ── Skick ────────────────────────────────────────────────────────────────
  await pickCondition(page, plan.condition, logga);

  // ── Mått ─────────────────────────────────────────────────────────────────
  // EXAKT etikettmatchning. "Höjd" är en delsträng av "Sitthöjd", och en luddig sökning fyller
  // sitthöjden med möbelns höjd — ett fel som ser rätt ut i formuläret och syns först i annonsen.
  for (const [label, value] of [
    ["Höjd", plan.measurements.height],
    ["Bredd", plan.measurements.width],
    ["Djup", plan.measurements.depth],
  ] as const) {
    if (!value) continue;
    try {
      await fillByLabel(page, label, value, { timeout: 6000, exact: true });
      logga(`${label}: ${value} cm`, "ok", {});
    } catch {
      logga(`${label} gick inte att fylla i`, "warning", { varde: value });
    }
  }

  // ── Varumärke ────────────────────────────────────────────────────────────
  if (plan.brand) {
    try {
      await fillByLabel(page, "Varumärke", plan.brand, { timeout: 6000 });
      logga(`Varumärke: ${plan.brand}`, "ok", {});
    } catch {
      try {
        await fillBySelector(page, ['input[name="brand"]', 'input[placeholder*="varumärke" i]'], plan.brand, 3000);
        logga(`Varumärke: ${plan.brand} (reservväg)`, "ok", {});
      } catch {
        // Märkesfältet heter olika i olika kategorier hos Blocket (furniture_brand,
        // sofas_armchairs_brand, …). Märket står redan i rubriken, så det här är en detalj.
        logga("Varumärkesfältet hittades inte", "warning", { marke: plan.brand });
      }
    }
  }

  // ── Rubrik ───────────────────────────────────────────────────────────────
  try {
    await fillByLabel(page, "Annonsrubrik", plan.title, { timeout: 8000 });
    logga(`Rubrik: ${plan.title}`, "ok", {});
  } catch {
    try {
      await fillBySelector(
        page,
        ['input[name="subject"]', 'input[name="title"]', 'input[placeholder*="rubrik" i]', "#subject"],
        plan.title,
        5000,
      );
      logga(`Rubrik: ${plan.title} (reservväg)`, "ok", {});
    } catch (err) {
      logga("Rubriken gick inte att fylla i", "error", { fel: felText(err) });
      throw new Error("Rubrikfältet hittades inte — utan rubrik finns ingen annons.");
    }
  }

  // ── Beskrivning ──────────────────────────────────────────────────────────
  try {
    const how = await fillDescription(page, description);
    logga(`Fyllde beskrivningen${how === "reserv" ? " (reservväg)" : ""}`, "ok", { tecken: description.length });
  } catch (err) {
    // Blocket vägrar gå vidare utan den: "Du måste rätta till Beskrivning innan du kan fortsätta".
    logga("Beskrivningen gick inte att fylla i", "error", { fel: felText(err) });
    throw new Error("Beskrivningsfältet gick inte att fylla i — Blocket släpper inte igenom annonsen utan text.");
  }

  // ── Pris ─────────────────────────────────────────────────────────────────
  try {
    await fillByLabel(page, "Pris", plan.price, { timeout: 8000 });
    logga(`Pris: ${plan.price} kr`, "ok", {});
  } catch {
    try {
      await fillBySelector(
        page,
        ['input[name="price"]', 'input[inputmode="numeric"]', 'input[type="number"]', 'input[placeholder*="pris" i]'],
        plan.price,
        5000,
      );
      logga(`Pris: ${plan.price} kr (reservväg)`, "ok", {});
    } catch (err) {
      logga("Priset gick inte att fylla i", "error", { fel: felText(err) });
      throw new Error("Prisfältet hittades inte — en annons utan pris publiceras inte.");
    }
  }

  // ── Postnummer ───────────────────────────────────────────────────────────
  try {
    await fillByLabel(page, "Postnummer", plan.postalCode, { timeout: 6000 });
    await page.waitForTimeout(1000);
    logga(`Postnummer: ${plan.postalCode}`, "ok", {});
  } catch {
    try {
      await fillBySelector(
        page,
        ['input[name="zipcode"]', 'input[name="postalCode"]', 'input[placeholder*="postnummer" i]'],
        plan.postalCode,
        5000,
      );
      await page.waitForTimeout(1000);
      logga(`Postnummer: ${plan.postalCode} (reservväg)`, "ok", {});
    } catch {
      logga("Postnumret gick inte att fylla i", "warning", { postnummer: plan.postalCode });
    }
  }

  logga("Formuläret är ifyllt", "ok", { url: page.url() });

  // ── Vidare från formuläret ───────────────────────────────────────────────
  // OBS: det här klicket skapar ett UTKAST hos Blocket, även i torrkörning. Det är priset för att
  // frakt- och paketsidan ska bli provade — två av de sju buggarna satt där. Utkastet är vårt eget och
  // känns igen av vakten ovan nästa gång.
  const submit = await clickFirstVisible(
    page,
    ['button:has-text("Fortsätt")', 'button:has-text("Skapa annons")', 'button[type="submit"]:not([disabled])'],
    12_000,
  );
  await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => null);
  await page.waitForTimeout(2000);
  logga(`Vidare från formuläret (${submit})`, "ok", { url: page.url() });

  // Blocket kan begära BankID just här, för att skapa annonsen. Låg rutan över formuläret skickades det
  // aldrig iväg — då måste Fortsätt tryckas en gång till, men BARA på annonsformuläret. Ett blint klick
  // på Vends sida träffar fel knapp.
  await handleBankID(page, context, logga);
  if (ON_FORM.test(page.url())) {
    await clickFirstVisible(page, ['button:has-text("Fortsätt")', 'button[type="submit"]:not([disabled])'], 12_000).catch(() => null);
    await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => null);
    await page.waitForTimeout(2000);
    logga("Tryckte Fortsätt igen efter BankID", "ok", { url: page.url() });
  }

  await handleShippingPage(page, logga);
  await handlePackagePage(page, logga);

  // ── Sista knappen ────────────────────────────────────────────────────────
  if (plan.dryRun) {
    logga("TORRKÖRNING KLAR — inget publicerades", "ok", { url: page.url() });
    return { status: "dry-run", url: null, receiptUrl: page.url() };
  }

  return tryckSistaKnappen(page, logga);
}

/**
 * Publicerar en annons som förberetts till paketsidan (en torrkörning av `driveBlocketForm`): öppnar
 * paketsidan, väljer "Bas" igen och trycker sista knappen. Ingenting här känner till ett jobb.
 */
export async function publiceraForberedd(page: Page, context: BrowserContext, paketUrl: string, logga: Logga): Promise<BlocketRunResult> {
  await goAndSettle(page, paketUrl);
  await handleBankID(page, context, logga);
  await handlePackagePage(page, logga);
  return tryckSistaKnappen(page, logga);
}

/** Sista knappen på paketsidan, och kvittot efteråt. Delad av formulärkörningen och `slutforBlocketPublicering`. */
async function tryckSistaKnappen(page: Page, logga: Logga): Promise<BlocketRunResult> {
  await clickFirstVisible(
    page,
    [
      'button:has-text("Gå till betalning")',
      'a:has-text("Gå till betalning")',
      'button:has-text("Publicera annonsen")',
      'a:has-text("Publicera annonsen")',
      'button:has-text("Publicera")',
    ],
    12_000,
  );
  await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => null);
  await page.waitForTimeout(2500);

  const receiptUrl = page.url();
  const url = await resolveAdUrl(page, logga);
  logga("Klart — annonsen är publicerad", "ok", { url, kvitto: receiptUrl });
  return { status: "published", url, receiptUrl };
}

// ---------- Jobbet och statusen ----------

/** Markerar jobbet som "publicerar" innan bakgrundsarbetet startar, så knappen kan låsas direkt. */
export async function markBlocketPublishing(job: ConditionJob): Promise<BlocketPublication> {
  const publication: BlocketPublication = {
    status: "publishing",
    url: null,
    receiptUrl: null,
    dryRun: !blocketLivePublishing(),
    error: null,
    startedAt: new Date().toISOString(),
    publishedAt: null,
    steps: [],
  };
  job.blocket = publication;
  await persist(job);
  return publication;
}

async function update(jobId: string, patch: (current: BlocketPublication) => BlocketPublication): Promise<void> {
  const job = await getJob(jobId);
  if (!job) return;
  const current: BlocketPublication = job.blocket ?? {
    status: "publishing",
    url: null,
    receiptUrl: null,
    dryRun: !blocketLivePublishing(),
    error: null,
    startedAt: new Date().toISOString(),
    publishedAt: null,
    steps: [],
  };
  job.blocket = patch(current);
  await persist(job);
}

/**
 * Kör publiceringen och skriver hela tiden tillbaka var den står i jobbet.
 *
 * Anropas ALDRIG i ett HTTP-svar. En Blocket-körning tar minuter, inte sekunder — och kommer BankID upp
 * väntar den i upp till tre av dem på en människa med en telefon. Klienten pollar
 * `GET /api/jobs/:id/blocket/publicering` i stället, precis som den redan pollar Tradera.
 */
export async function runBlocketPublish(jobId: string): Promise<void> {
  const job = await getJob(jobId);
  if (!job) return;

  const steps: BlocketStep[] = [];
  let writing: Promise<void> = Promise.resolve();
  const logga: Logga = (name, status, details) => {
    steps.push(nyttSteg(name, status, details));
    if (steps.length > MAX_STEPS) steps.splice(0, steps.length - MAX_STEPS);
    console.info(`[blocket] ${jobId} ${status.toUpperCase()} ${name}`);
    // Stegen skrivs till jobbet medan körningen pågår, så att klientens pollning visar framsteg. Ett
    // misslyckat skrivförsök får aldrig fälla körningen — annonsen är viktigare än loggen.
    writing = writing.then(() => update(jobId, (current) => ({ ...current, steps: [...steps] }))).catch(() => undefined);
  };

  let session: Awaited<ReturnType<typeof startBrowser>> | null = null;
  // Vakten (vakt.ts) ska inte starta en webbläsare bredvid den här.
  markeraUpptagen(true);

  try {
    // Äldre jobb saknar omslagsvalet helt och skulle annars lägga sin första bildruta överst — den som
    // ofta är svart. Räknas fram och sparas här, en gång, innan annonsen byggs.
    await resolveCoverImageId(job);

    const readiness = await planBlocketPublish(job);
    if (!readiness.ok) throw new Error(readiness.reason);
    const { plan } = readiness;

    if (!blocketConfigured()) throw new Error(`Blocket är inte konfigurerat på servern. Saknar ${missingBlocketEnv().join(", ")}.`);
    if (!sessionFileExists()) {
      throw new Error("Sessionsfilen som BLOCKET_SESSION pekar på finns inte. Logga in på Blocket för hand och exportera om den.");
    }

    // Samma rättelse en gång till, för texten: `job` ovan skriver publiceringsläget och måste vara det
    // riktiga jobbet, medan beskrivningen ska byggas ur den rättade kopian.
    const annons = await medRattelser(job);
    // SAMMA ANNONS SOM PÅ TRADERA, ord för ord. Loopa säljer möbeln och kör hem den på båda
    // kanalerna — annonsen ligger på ett Loopa-konto, och frakten står utanför priset på båda
    // (hemleverans.ts). Två olika löften om samma möbel vore det verkliga felet: en köpare
    // som jämför de två annonserna ska se samma pris och samma leverans.
    const description = buildBlocketDescription(annons, plan.shippingSek, { ort: plan.hamtOrt });
    const files = await imagePaths(job);

    logga(plan.dryRun ? "Startar TORRKÖRNING — sista knappen trycks inte" : "Startar SKARP publicering", "running", {
      rubrik: plan.title,
      pris: plan.price,
      kategori: plan.category,
      bilder: files.length,
    });

    session = await startBrowser();
    try {
      await ensureSession(session.page, logga);
      skrivHalsa({ kontrolleradAt: new Date().toISOString(), ok: true, url: session.page.url(), fel: null });
    } catch (err) {
      // Bara inloggningssidan räknas som utgången session. En timeout eller en spärrsida är något
      // annat, och ska inte få vakten att be om en ny inloggning som inte hade hjälpt.
      if (/gått ut/i.test(felText(err))) {
        skrivHalsa({ kontrolleradAt: new Date().toISOString(), ok: false, url: session.page.url(), fel: felText(err) });
      }
      throw err;
    }
    await handleBankID(session.page, session.context, logga);

    const result = await driveBlocketForm(session.page, session.context, { plan, description, files }, logga);

    if (result.status === "published" && (await saveSessionIfReal(session.context).catch(() => false))) {
      logga("Sessionen sparades om", "ok", {});
    }

    await update(jobId, (current) => ({
      ...current,
      status: result.status,
      dryRun: result.status === "dry-run",
      url: result.url,
      receiptUrl: result.receiptUrl,
      error: null,
      publishedAt: result.status === "published" ? new Date().toISOString() : null,
      steps: [...steps],
      shippingSek: result.status === "published" ? plan.shippingSek : (current.shippingSek ?? null),
      fraktUtanfor: result.status === "published" ? true : current.fraktUtanfor,
      // Kanalens kvitto: Blocket ligger på möbelpriset annonsen gick ut med. Det är mot det stegen
      // mäter om Blocket hänger med nästa vecka (priceLadder.ts synkaKanaler, blocket/pris.ts).
      pris: result.status === "published" ? nyttKanalPris(plan.itemPrice, "publicering") : (current.pris ?? null),
      innehall: result.status === "published" ? blocketInnehall(plan, description) : (current.innehall ?? null),
    }));
    console.info(`[blocket] job ${jobId} ${result.status} — ${result.url ?? result.receiptUrl}`);

    // Klockan startar om den inte redan går — samma regel som Tradera-vägen. En annons som bara
    // ligger på Blocket ska sjunka den också; förut stod stegen stilla så länge Blocket var uppe.
    if (result.status === "published") await armPriceLadder(jobId, plan.itemPrice);
  } catch (err) {
    const message = felText(err);
    console.warn(`[blocket] job ${jobId} kunde inte publiceras — ${message}`);
    steps.push(nyttSteg("Körningen stoppades", "error", { fel: message }));

    // Skärmbilden. Stegloggen säger VAR det stannade; bilden säger hur sidan såg ut. Från en osynlig
    // webbläsare på en server är det enda vägen att skilja ett ombyggt formulär från en spärrsida
    // från en cookiebanner som la sig i vägen. Hjälp, inte krav: faller den fortsätter felskrivningen.
    if (session && !session.page.isClosed()) {
      const fil = path.join(blocketDataDir(), `fel-${jobId}.png`);
      try {
        mkdirSync(path.dirname(fil), { recursive: true, mode: 0o700 });
        await session.page.screenshot({ path: fil, fullPage: true });
        steps.push(nyttSteg("Skärmbild sparad", "warning", { fil, url: session.page.url() }));
      } catch {
        // Sidan kan vara borta. Loggen ovan står kvar.
      }
    }

    await update(jobId, (current) => ({ ...current, status: "error", error: message, steps: [...steps] })).catch(() => undefined);
  } finally {
    markeraUpptagen(false);
    await writing.catch(() => undefined);
    await session?.browser.close().catch(() => undefined);
  }
}

// ---------- Omläggningen: förbered först, ta ner sedan, publicera sist ----------

/**
 * Fyller i en NY annons för jobbet hela vägen till sista knappen — formuläret, Fortsätt (där Blocket kan
 * begära BankID), fraktsidan och paketsidan — och stannar där. Jobbets Blocket-publicering rörs inte:
 * den gamla annonsen ligger uppe. Returnerar paketsidans adress, där `slutforBlocketPublicering`
 * trycker sista knappen.
 *
 * VARFÖR. Skarpt 2026-10-20 togs den gamla annonsen ner och den nya fastnade sedan på BankID — möbeln låg
 * inte ute förrän en människa legitimerat sig. Allt som kan stoppa en publicering händer här, MEDAN den
 * gamla annonsen ligger kvar. Kastar när förberedelsen inte gick; då ska ingenting tas ner.
 */
export async function forberedBlocketPublicering(jobId: string): Promise<{ paketUrl: string; steps: BlocketStep[] }> {
  const job = await getJob(jobId);
  if (!job) throw new Error(`Jobbet ${jobId} finns inte.`);
  const steps: BlocketStep[] = [];
  const logga: Logga = (name, status, details) => {
    steps.push(nyttSteg(name, status, details));
    console.info(`[blocket-omlaggning] ${jobId} ${status.toUpperCase()} ${name}`);
  };
  const readiness = await planBlocketPublish(job);
  if (!readiness.ok) throw new Error(readiness.reason);
  const plan = { ...readiness.plan, dryRun: true };
  const description = buildBlocketDescription(await medRattelser(job), plan.shippingSek, { ort: plan.hamtOrt });
  const files = await imagePaths(job);

  let session: Awaited<ReturnType<typeof startBrowser>> | null = null;
  markeraUpptagen(true);
  try {
    logga("Förbereder den nya annonsen (den gamla ligger kvar)", "running", { pris: plan.price });
    session = await startBrowser();
    await ensureSession(session.page, logga);
    await handleBankID(session.page, session.context, logga);
    const r = await driveBlocketForm(session.page, session.context, { plan, description, files }, logga);
    if (await saveSessionIfReal(session.context).catch(() => false)) logga("Sessionen sparades om", "ok", {});
    logga("Förberedd — väntar på sista knappen", "ok", { url: r.receiptUrl });
    return { paketUrl: r.receiptUrl, steps };
  } catch (err) {
    if (session && !session.page.isClosed()) {
      const fil = path.join(blocketDataDir(), `forbered-fel-${jobId}.png`);
      mkdirSync(path.dirname(fil), { recursive: true, mode: 0o700 });
      await session.page.screenshot({ path: fil, fullPage: true }).catch(() => undefined);
    }
    throw err;
  } finally {
    markeraUpptagen(false);
    await session?.browser.close().catch(() => undefined);
  }
}

/**
 * Trycker sista knappen på en förberedd annons (`forberedBlocketPublicering`) och bokför publiceringen på
 * jobbet precis som `runBlocketPublish` gör. Kastar aldrig: ett fel står på jobbet som status "error".
 */
export async function slutforBlocketPublicering(jobId: string, paketUrl: string): Promise<void> {
  const job = await getJob(jobId);
  if (!job) return;
  const steps: BlocketStep[] = [];
  const logga: Logga = (name, status, details) => {
    steps.push(nyttSteg(name, status, details));
    console.info(`[blocket-omlaggning] ${jobId} ${status.toUpperCase()} ${name}`);
  };
  let session: Awaited<ReturnType<typeof startBrowser>> | null = null;
  markeraUpptagen(true);
  try {
    const readiness = await planBlocketPublish(job);
    if (!readiness.ok) throw new Error(readiness.reason);
    const plan = readiness.plan;
    const description = buildBlocketDescription(await medRattelser(job), plan.shippingSek, { ort: plan.hamtOrt });
    session = await startBrowser();
    await ensureSession(session.page, logga);
    const result = await publiceraForberedd(session.page, session.context, paketUrl, logga);
    if (await saveSessionIfReal(session.context).catch(() => false)) logga("Sessionen sparades om", "ok", {});
    await update(jobId, (current) => ({
      ...current,
      status: "published",
      dryRun: false,
      url: result.url,
      receiptUrl: result.receiptUrl,
      error: null,
      publishedAt: new Date().toISOString(),
      steps: [...steps],
      shippingSek: plan.shippingSek,
      fraktUtanfor: true,
      pris: nyttKanalPris(plan.itemPrice, "publicering"),
      innehall: blocketInnehall(plan, description),
    }));
    console.info(`[blocket] job ${jobId} publicerad från förberedd annons — ${result.url ?? result.receiptUrl}`);
  } catch (err) {
    const message = felText(err);
    steps.push(nyttSteg("Sista knappen gick inte", "error", { fel: message, url: paketUrl }));
    await update(jobId, (current) => ({ ...current, status: "error", error: message, steps: [...steps] })).catch(() => undefined);
  } finally {
    markeraUpptagen(false);
    await session?.browser.close().catch(() => undefined);
  }
}

// ---------- Delar av körningen ----------

/**
 * FIX 7, andra halvan: rör aldrig NÅGON ANNANS utkast.
 *
 * Blocket kan återuppta ett påbörjat utkast i stället för att skapa ett nytt. Är det vårt eget är det
 * ofarligt att skriva över — är det någon annans är det inte. Kontot hade ett eget utkast, "Bokhylla
 * Karamel från Hannah Home", som annars kunde ha fyllts med Loopa-innehåll och publicerats.
 */
async function guardAgainstForeignDraft(page: Page, title: string, logga: Logga): Promise<void> {
  const isOurs = (value: string) => value === title || value === title.slice(0, 50);

  const first = await currentTitleValue(page);
  if (!first) return;
  if (isOurs(first)) {
    logga("Återupptar vårt eget utkast med samma rubrik", "ok", { rubrik: first });
    return;
  }

  logga("Formuläret innehöll en ANNAN annons rubrik — rör den inte", "warning", { rubrik: first, url: page.url() });
  const reopened = await reopenTorgetForm(page, logga);
  // Ett tomt fält räcker inte som kvitto: står vi kvar på startsidan finns inget fält alls.
  const after = reopened ? await currentTitleValue(page) : "";
  if (!reopened || (after && !isOurs(after))) {
    logga("Kunde inte få ett tomt formulär", "error", { url: page.url(), rubrik: after });
    throw new Error("Öppnade ett befintligt utkast i stället för en ny annons — avbryter hellre än skriver över det.");
  }
}

/**
 * Förhandsbilderna uppladdaren visar just nu: adresserna till synliga bilder som är annonsens (Blockets
 * CDN under /item/, eller en lokal blob:/data:-förhandsvisning medan uppladdningen pågår). Även i skuggor.
 * INGA namngivna funktioner i kroppen — tsx lindar dem i `__name`, som inte finns i webbläsaren.
 */
export async function forhandsbilder(page: Page): Promise<string[]> {
  return page
    .evaluate(() => {
      const ut: string[] = [];
      const ko: Array<Document | ShadowRoot> = [document];
      while (ko.length) {
        const r = ko.pop()!;
        r.querySelectorAll("*").forEach((el) => {
          if (el.shadowRoot) ko.push(el.shadowRoot);
          if (el.tagName !== "IMG") return;
          const img = el as HTMLImageElement;
          const src = img.currentSrc || img.src || "";
          const rr = img.getBoundingClientRect();
          if (rr.width === 0 && rr.height === 0) return;
          if (/\/item\/\d+\/|^blob:|^data:image\//.test(src) || img.hasAttribute("data-forhandsbild")) ut.push(src.replace(/\/dynamic\/[^/]+\//, "/dynamic/*/"));
        });
      }
      return [...new Set(ut)];
    })
    .catch(() => []);
}

/**
 * En bild i taget med en paus emellan, aldrig alla på en gång.
 *
 * Blockets uppladdare tappar bilder som kommer för tätt — de försvinner tyst, och annonsen publiceras
 * med tre av sex bilder utan att något felmeddelande visas någonstans.
 *
 * Ordningen är laddad: första uppladdade bilden blir annonsens omslag, och adImages() har redan lagt
 * omslaget först.
 */
async function uploadImages(page: Page, files: string[], logga: Logga): Promise<void> {
  /**
   * RÄKNAT, INTE ANTAGET. Förut räknades en bild som uppe när filen lämnats till fältet. Skarpt
   * 2026-10-20 loggade roboten "6 av 6 bilder uppe" — och annonsen fick fem: den sista syntes aldrig i
   * uppladdaren. Nu räknas förhandsbilderna (uppmätt: Blockets CDN-adress /item/<id>/<uuid> inom 1–2 s)
   * före och efter varje fil. En som inte syns laddas upp en gång till; fattas det ändå bilder när alla
   * försökt avbryts körningen — en annons publiceras inte med bilder som tappats.
   */
  // 15 s i drift (uppmätt: förhandsbilden syns inom 1–2 s). Testerna kortar den med BLOCKET_BILD_VANTA_MS.
  const VANTA_MS = Number(process.env.BLOCKET_BILD_VANTA_MS ?? 15_000);
  const fran = (await forhandsbilder(page)).length;
  let uppe = 0;
  for (const [i, file] of files.entries()) {
    let syns = false;
    for (let forsok = 1; forsok <= 2 && !syns; forsok++) {
      try {
        const input = page.locator('input[type="file"]').first();
        if ((await input.count()) === 0) throw new Error("Sidan har inget filfält");
        const fore = (await forhandsbilder(page)).length;
        await input.setInputFiles(file, { timeout: 20_000 });
        const slut = Date.now() + VANTA_MS;
        while (Date.now() < slut) {
          await page.waitForTimeout(500);
          if ((await forhandsbilder(page)).length > fore) {
            syns = true;
            break;
          }
        }
        if (!syns) logga(`Bild ${i + 1} syntes inte i uppladdaren${forsok === 1 ? " — laddar upp den igen" : ""}`, "warning", { fil: path.basename(file) });
      } catch (err) {
        logga(`Bild ${i + 1} misslyckades`, "warning", { fil: path.basename(file), fel: felText(err), forsok });
      }
    }
    if (syns) uppe++;
    // Blockets uppladdare tappar bilder som kommer för tätt.
    await page.waitForTimeout(800);
  }
  const iFormularet = (await forhandsbilder(page)).length - fran;
  if (uppe < files.length || iFormularet < files.length) {
    logga(`Bara ${Math.min(uppe, iFormularet)} av ${files.length} bilder syns i uppladdaren`, "error", { uppe, iFormularet });
    throw new Error(
      `Bara ${Math.min(uppe, iFormularet)} av ${files.length} bilder kom upp hos Blocket — publicerar inte en annons med bilder som tappats.`,
    );
  }
  logga(`${files.length} av ${files.length} bilder uppe (räknade i uppladdaren)`, "ok", {});
}

/** Skicket, provat i fallande träffsäkerhet. Blocket har skrivit om etiketterna minst en gång. */
async function pickCondition(page: Page, condition: string | null, logga: Logga): Promise<void> {
  if (!condition) {
    logga("Inget skickbetyg — fältet lämnas tomt", "warning", {});
    return;
  }
  const options = conditionOptions(condition);
  for (const option of options) {
    try {
      const hit = await setSelectByOptionText(page, option);
      logga(`Skick: ${hit.picked}`, "ok", { loopaBetyg: condition, ...hit });
      return;
    } catch {
      // Nästa etikett.
    }
  }
  logga("Skicket gick inte att sätta", "warning", { loopaBetyg: condition, provade: options });
}

// ---------- Kvittot och annonsadressen ----------

/**
 * Sant för en adress som pekar på en färdig annons.
 *
 * Prövas på SÖKVÄGEN och inte på värdnamnet, så att flödet går att köra mot attrappen. Blocket har tre
 * former: `/annons/...`, `/recommerce/forsale/item/<id>` och det korta `/<id>`.
 */
/**
 * Annonstexten för Blocket. Motsvarigheten till `buildDescription` i tradera/publish.ts.
 *
 * SAMMA LÖFTEN SOM TRADERA, och det är själva poängen: Loopa säljer möbeln och kör hem den på båda
 * kanalerna, frakten står utanför priset på båda, och en köpare som jämför de två annonserna
 * ska hitta samma löften. Skillnaden är renderingsformen — Tradera tar HTML, Blockets
 * beskrivningsfält är en textarea.
 *
 * `infoPage: false` ÄR DEN ENDA FLAGGA SOM SKILJER. Länken till den köpfria annonssidan ligger på
 * Tradera ensam så länge den prövas: två kanaler som får den samtidigt ger inget att jämföra
 * utfallet mot. Den bär inget löfte om affären, så pariteten ovan är orörd — Loopa-ID:t och den
 * publika uppslagssidan står kvar i båda texterna. Ska den hit är det ett `true` här och en rad i
 * paritetstestet, inte en omskrivning.
 *
 * Egen funktion och inte en rad inuti körningen, så att pariteten går att PRÖVA utan att starta en
 * webbläsare (tests/traderaListing.test.ts).
 */
export function buildBlocketDescription(
  job: ConditionJob,
  shippingSek?: number,
  frakt: { ort?: string | null; iPris?: boolean } = {},
): string {
  // Inte Loopa: annonser som nämnde Loopa nekades av Blocket (se `namnaLoopa` i adContent.ts).
  // `utanLoopa` tar det som ändå slinker med — en handskriven text eller generatorns beskrivning.
  // Frakten utanför priset sedan 2026-12-20; `iPris` bara för en äldre annons som inte ställts om än.
  return utanLoopa(
    renderAdPlain(
      composeAd(job, {
        delivery: true,
        loopaSells: true,
        infoPage: false,
        namnaLoopa: false,
        shippingSek,
        fraktUtanforPris: !frakt.iPris,
        hamtOrt: frakt.ort ?? null,
      }),
    ),
  );
}

/**
 * Stryker varje mening som nämner Loopa, rad för rad. En rad som blir tom faller bort; styckena
 * (tomraderna) står kvar, men aldrig fler än en i rad.
 */
export function utanLoopa(text: string): string {
  return text
    .split("\n")
    .map((rad) => {
      if (!/loopa/i.test(rad)) return rad;
      const kvar = rad
        .split(/(?<=[.!?])\s+/)
        .filter((mening) => !/loopa/i.test(mening))
        .join(" ")
        .trim();
      return kvar || null;
    })
    .filter((rad): rad is string => rad !== null)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function isAdUrl(url: string): boolean {
  try {
    return /^\/(annons|recommerce\/forsale\/item|\d{6,})(\/|$)/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/**
 * Plockar annons-id ur en kvittoadress och bygger den publika adressen.
 *
 * Kvittosidan är inte annonsen. Blocket landar på `/order-and-payment/ad-receipt?adId=<id>`, och den
 * adressen fungerar bara för den inloggade — klistrar man in den någon annanstans får mottagaren en
 * inloggningssida.
 */
export function publicUrlFromReceipt(url: string, base = "https://www.blocket.se"): string | null {
  try {
    const parsed = new URL(url);
    const id = parsed.searchParams.get("adId") ?? parsed.pathname.match(/(?:^|\/)(\d{6,})(?:$|\/)/)?.[1];
    return id ? `${base.replace(/\/+$/, "")}/${id}` : null;
  } catch {
    const id = String(url || "").match(/(?:adId=|\/)(\d{6,})(?:[&#/?]|$)/)?.[1];
    return id ? `${base.replace(/\/+$/, "")}/${id}` : null;
  }
}

/**
 * Letar upp adressen till den färdiga annonsen.
 *
 * OVERIFIERAT OMRÅDE. Publiceringsklicket har aldrig körts skarpt mot Blocket, och allt härifrån är
 * därför skrivet efter samma regel som resten men aldrig prövat mot sajten. Den gamla koden använde
 * `page.evaluate(document.querySelectorAll('a'))` och `page.click('a:has-text(...)')` — exakt de mönster
 * som fallerade överallt annars. Här går sökningen genom locators, och när ingenting hittas normaliseras
 * kvittoadressen i stället för att gissas.
 */
async function resolveAdUrl(page: Page, logga: Logga): Promise<string | null> {
  const receipt = page.url();
  const linkText = /fortsätt till annonsen|till annonsen|visa annons/i;

  const link = page.locator("a, w-button, w-link").filter({ hasText: linkText }).first();
  if (await link.isVisible({ timeout: 5000 }).catch(() => false)) {
    const href = await link.getAttribute("href").catch(() => null);
    if (href) {
      const absolute = new URL(href, receipt).toString();
      if (isAdUrl(absolute)) {
        logga("Läste annonsadressen ur kvittot", "ok", { url: absolute });
        return absolute;
      }
    }
    // Ingen href (w-button är ingen länk) — klicka och läs adressen vi hamnar på.
    await Promise.all([page.waitForNavigation({ timeout: 10_000 }).catch(() => null), link.click({ timeout: 5000 }).catch(() => null)]);
    await page.waitForTimeout(1500);
    if (isAdUrl(page.url())) {
      logga("Hämtade annonsadressen genom att klicka", "ok", { url: page.url() });
      return page.url();
    }
  }

  const normalized = publicUrlFromReceipt(receipt, new URL(receipt).origin);
  if (normalized) {
    logga("Normaliserade kvittoadressen till den publika", "ok", { url: normalized, kvitto: receipt });
    return normalized;
  }

  logga("Kunde inte härleda annonsadressen", "warning", { kvitto: receipt });
  return null;
}

function felText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export { blocketConfigured, missingBlocketEnv };

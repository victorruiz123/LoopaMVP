import type { Sitsalias, SidaInnehall, Variantrad } from "./referensbild.js";
import { lasSida } from "./referensbild.js";
import type { DomBild } from "./produktsida.js";

/**
 * Produktsidor lästa med en riktig webbläsare (Playwright), 2026-12-16.
 *
 * Fältprov: AI-läget gav rätt produktsida (sweef.se/p/soffor/valen) men kortet fick ändå ingen bild. Steg A hämtar sidor med ett vanligt HTTP-anrop, och Sweef svarar 429 på det (och ritar dessutom sina
 * bilder med JavaScript). I en webbläsare öppnas sidan på ~4 s, och "Välj variant"-panelen visar varje variant med en ren 3D-bild mot genomskinlig bakgrund, en rubrik ("Soffa XL", "Soffa rak - Casual"),
 * måtten (B 285 x D 110 x H 85 cm) och en bildtext ("Produktbild i 3D på Valen XL"). Det är butikens egen uppgift om vilken bild som hör till vilken variant, och den enda bilden på sidan som både är en
 * produktbild och är knuten till en storlek.
 *
 * Två saker görs här:
 *   1. lasMedWebblasare: öppnar sidan, öppnar variantpanelen om den finns och läser raderna. Ger samma SidaInnehall som den vanliga hämtningen (lasSida på den ritade sidan) plus `varianter`.
 *      Används när HTTP-hämtningen faller (429, 403, tom sida) och alltid för sajter med en känd variantpanel (VARIANTSAJTER).
 *   2. valjVariantrad: kopplar ett modellkort till EN rad, eller ingen. Strikt: raden ska ha kortets egna ord och ingenting mer ("Valen 250", "Valen (285 cm) Xl" = raden "Soffa XL" med bredd 285,
 *      "Elefanten rak - Casual (260 cm)" = raden "Soffa rak - Casual"). Finns ingen rad som stämmer, eller flera, blir svaret null: hellre ingen bild än en annan storleks.
 *
 * Webbläsaren delas (en Chromium, högst två sidor åt gången), startas första gången den behövs och stängs efter en minut utan arbete. Går den inte att starta (Chromium saknas) loggas det en gång och
 * funktionen ger null i tio minuter, så att resten av kedjan går som förut. LOOPA_WEBBLASARE=0 stänger av den.
 */

const log = (...a: unknown[]) => console.log("[webblasare]", ...a);

/** Sajter vars sidor har en variantpanel som läses ur webbläsaren även när HTTP-hämtningen gick. */
const VARIANTSAJTER = new Set(["sweef.se"]);
export const harVariantpanel = (url: string): boolean => {
  try {
    return VARIANTSAJTER.has(new URL(url).hostname.replace(/^www\./, "").toLowerCase());
  } catch {
    return false;
  }
};

/** Av med LOOPA_WEBBLASARE=0, och i testkörningar (node:tests barnprocesser) om inte testet satt en egen läsare: ett test ska aldrig starta en riktig Chromium mot ett låtsas-värdnamn. */
export const webblasarePa = (): boolean => process.env.LOOPA_WEBBLASARE !== "0" && (!process.env.NODE_TEST_CONTEXT || testLasare !== null);

// --- Webbläsaren --------------------------------------------------------------------------------------------------------------------------------------------------------------------

const MAX_SAMTIDIGA = 2;
const STANG_EFTER_MS = 60_000;
const SIDA_TAK_MS = 13_000;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

interface Webblasare {
  newContext(o: Record<string, unknown>): Promise<Kontext>;
  close(): Promise<void>;
  on(ev: "disconnected", fn: () => void): void;
}
interface Kontext {
  newPage(): Promise<Sida>;
  route(m: string, fn: (r: { request(): { resourceType(): string }; abort(): Promise<void>; continue(): Promise<void> }) => unknown): Promise<void>;
  close(): Promise<void>;
}
interface Sida {
  goto(url: string, o: { waitUntil: string; timeout: number }): Promise<{ status(): number } | null>;
  url(): string;
  content(): Promise<string>;
  evaluate<T, A = undefined>(fn: (a: A) => T, arg?: A): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
}

let webblasare: Promise<Webblasare> | null = null;
let stangTimer: ReturnType<typeof setTimeout> | null = null;
let aktiva = 0;
const kon: Array<() => void> = [];
let avstangdTill = 0;

async function startaWebblasare(): Promise<Webblasare> {
  const { chromium } = await import("playwright");
  const b = (await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"] })) as unknown as Webblasare;
  b.on("disconnected", () => {
    webblasare = null;
  });
  return b;
}

async function hamtaWebblasare(): Promise<Webblasare> {
  if (!webblasare) {
    webblasare = startaWebblasare();
    webblasare.catch(() => {
      webblasare = null;
    });
  }
  return webblasare;
}

async function iKo(): Promise<void> {
  if (aktiva < MAX_SAMTIDIGA) {
    aktiva++;
    return;
  }
  await new Promise<void>((klar) => kon.push(klar));
}
function slappKo(): void {
  const nasta = kon.shift();
  if (nasta) nasta();
  else aktiva--;
  if (aktiva === 0) {
    if (stangTimer) clearTimeout(stangTimer);
    stangTimer = setTimeout(() => {
      const b = webblasare;
      webblasare = null;
      void b?.then((x) => x.close()).catch(() => undefined);
    }, STANG_EFTER_MS);
    stangTimer.unref?.();
  }
}

/** För tester: stänger webbläsaren och nollställer avstängningen. */
export async function stangWebblasare(): Promise<void> {
  const b = webblasare;
  webblasare = null;
  avstangdTill = 0;
  if (stangTimer) clearTimeout(stangTimer);
  await b?.then((x) => x.close()).catch(() => undefined);
}

// --- Läsningen ---------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Körs i sidan: variantpanelens rader. Panelen kan stå öppen vid inläsningen (Sweef öppnar den på sidor med färre varianter) eller öppnas av knappen "Variant — Välj". */
async function lasVariantpanel(sida: Sida): Promise<Variantrad[]> {
  const t0 = Date.now();
  let senastKlick = 0;
  // Knappen klickas igen om panelen inte öppnats: ett klick före att sidan fått sina händelsehanterare (hydreringen tar upp till 6 s på tyngre sidor) går förlorat.
  while (Date.now() - t0 < 8_000) {
    const klicka = Date.now() - senastKlick > 1_200;
    const lage = await sida.evaluate((forsok: boolean) => {
      const dialoger = Array.from(document.querySelectorAll("[role=dialog]")).filter((e) => /^\s*Välj variant/i.test(e.textContent ?? ""));
      if (dialoger.length > 0) return "oppen";
      const knapp = Array.from(document.querySelectorAll("button, [role=button]")).find((e) => /Variant\s*Välj/i.test((e.textContent ?? "").replace(/\s+/g, " ")));
      if (!knapp) return "ingen";
      if (forsok) (knapp as HTMLElement).click();
      return forsok ? "klickad" : "vantar";
    }, klicka);
    if (lage === "oppen") break;
    if (lage === "klickad") senastKlick = Date.now();
    await sida.waitForTimeout(200);
  }
  // Panelens bilder ritas efter att den öppnats.
  for (let i = 0; i < 24; i++) {
    const n = await sida.evaluate(() => {
      const d = Array.from(document.querySelectorAll("[role=dialog]")).find((e) => /^\s*Välj variant/i.test(e.textContent ?? ""));
      return d ? d.querySelectorAll("img").length : 0;
    });
    if (n > 0) break;
    await sida.waitForTimeout(150);
  }
  return await sida.evaluate(() => {
    const dialog = Array.from(document.querySelectorAll("[role=dialog]")).find((e) => /^\s*Välj variant/i.test(e.textContent ?? ""));
    if (!dialog) return [];
    const ut: Array<{ titel: string; alt: string; text: string; bredd: number | null; bild: string }> = [];
    for (const img of Array.from(dialog.querySelectorAll("img")).slice(0, 60) as HTMLImageElement[]) {
      // Raden: närmaste förälder med text som bara har den här bilden.
      let rad: HTMLElement | null = img.parentElement;
      while (rad && rad !== dialog && !((rad.innerText ?? "").trim().split("\n").filter(Boolean).length >= 2 && rad.querySelectorAll("img").length === 1)) rad = rad.parentElement;
      if (!rad || rad === dialog) continue;
      const rader = (rad.innerText ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
      const text = rader.join(" ");
      const bredd = /\bB\s*(\d{2,3})\b/.exec(text);
      // Bilden i största storlek ur srcset, annars src. Adresserna görs absoluta.
      const srcset: string[][] = (img.getAttribute("srcset") ?? "").split(",").map((p: string) => p.trim().split(/\s+/)).filter((p: string[]) => p[0]);
      srcset.sort((a: string[], b: string[]) => parseInt(b[1] ?? "0", 10) - parseInt(a[1] ?? "0", 10));
      const rå = srcset[0]?.[0] ?? img.getAttribute("src") ?? "";
      let bild = "";
      try {
        bild = new URL(rå, location.href).href;
      } catch {
        /* ogiltig adress */
      }
      ut.push({ titel: rader[0] ?? "", alt: img.getAttribute("alt") ?? "", text, bredd: bredd ? Number(bredd[1]) : null, bild });
    }
    return ut;
  });
}

/**
 * Väntar tills sidans bilder ritats: en JavaScript-ritad butik (Bolia: noll <img> i HTML:en) har sina produktbilder först efter hydreringen. Stannar när det finns minst tre stora bilder, annars efter taket.
 */
async function vantaPaBilder(sida: Sida, takMs = 3_000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < takMs) {
    const n = await sida.evaluate(() => Array.from(document.querySelectorAll("img")).filter((i) => i.getBoundingClientRect().width >= 180 && i.getBoundingClientRect().height >= 180).length).catch(() => 0);
    if (n >= 3) return;
    await sida.waitForTimeout(250);
  }
}

/**
 * Alla stora bilder på den ritade sidan med plats, storlek, länk och förfäder (produktsida.galleriUrDom väljer bland dem). Bilden i största storlek ur srcset, annars den som visas.
 * Körs i sidan: bara serialiserbara värden ut.
 */
export async function lasDomBilder(sida: Sida): Promise<DomBild[]> {
  return await sida.evaluate(() => {
    const ut: Array<{ src: string; alt: string; w: number; h: number; y: number; nw: number; href: string | null; forf: string[]; val: boolean }> = [];
    for (const img of Array.from(document.querySelectorAll("img")).slice(0, 500) as HTMLImageElement[]) {
      const r = img.getBoundingClientRect();
      if (r.width < 150 || r.height < 150) continue;
      const srcset: string[][] = (img.getAttribute("srcset") ?? "").split(",").map((p: string) => p.trim().split(/\s+/)).filter((p: string[]) => p[0]);
      srcset.sort((a: string[], b: string[]) => parseInt(b[1] ?? "0", 10) - parseInt(a[1] ?? "0", 10));
      const rå = img.currentSrc || img.getAttribute("src") || img.getAttribute("data-src") || img.getAttribute("data-lazy-src") || srcset[0]?.[0] || "";
      let src = "";
      try {
        src = rå ? new URL(rå, location.href).href : "";
      } catch {
        /* ogiltig adress */
      }
      const forf: string[] = [];
      for (let e = img.parentElement, i = 0; e && i < 7; e = e.parentElement, i++) {
        const tagg = e.tagName.toLowerCase();
        if (tagg === "body" || tagg === "html" || tagg === "main") break;
        const klass = typeof e.className === "string" ? e.className : (e.getAttribute("class") ?? "");
        forf.push(`${tagg}${e.id ? "#" + e.id : ""}.${klass.trim().split(/\s+/).slice(0, 4).join(".")}`);
      }
      const a = img.closest("a[href]");
      let href: string | null = null;
      try {
        href = a ? new URL(a.getAttribute("href") ?? "", location.href).href : null;
      } catch {
        href = null;
      }
      ut.push({
        src,
        alt: img.getAttribute("alt") ?? "",
        w: Math.round(r.width),
        h: Math.round(r.height),
        y: Math.round(r.top + window.scrollY),
        nw: img.naturalWidth,
        href,
        forf,
        val: !!img.closest("label, option, select, [role=radio], [role=option], [role=menuitemradio]"),
      });
    }
    return ut;
  });
}

/** Test: egen läsare i stället för webbläsaren. `null` återställer. */
let testLasare: ((url: string, medVarianter: boolean) => Promise<SidaInnehall | null>) | null = null;
export function settWebblasareForTest(fn: typeof testLasare): void {
  testLasare = fn;
}

/**
 * Öppnar sidan i webbläsaren och ger det den ritade sidan säger. `medVarianter`: läs också variantpanelen. Null när webbläsaren är avstängd eller inte går att starta, sidan inte svarar (status ≥ 400) eller
 * tar längre än taket. Kastar aldrig.
 */
export async function lasMedWebblasare(url: string, medVarianter: boolean): Promise<SidaInnehall | null> {
  if (testLasare) return testLasare(url, medVarianter);
  if (!webblasarePa() || Date.now() < avstangdTill || !/^https?:\/\//i.test(url)) return null;
  await iKo();
  const t0 = Date.now();
  let kontext: Kontext | null = null;
  try {
    const b = await hamtaWebblasare();
    kontext = await b.newContext({ locale: "sv-SE", userAgent: UA, viewport: { width: 1400, height: 1000 } });
    // Typsnitt och media behövs inte. Bilderna MÅSTE få laddas: Sweefs variantpanel ritar inga <img> alls när bildhämtningen avbryts (mätt 2026-12-16: 0 bilder mot 15).
    await kontext.route("**/*", (r) => (/^(font|media)$/.test(r.request().resourceType()) ? r.abort() : r.continue()));
    const k = kontext;
    const arbete = (async (): Promise<SidaInnehall | null> => {
      const sida = await k.newPage();
      const svar = await sida.goto(url, { waitUntil: "domcontentloaded", timeout: 12_000 });
      if (!svar || svar.status() >= 400) {
        log(`${url.slice(0, 70)}: status ${svar?.status() ?? "ingen"}`);
        return null;
      }
      const varianter = medVarianter ? await lasVariantpanel(sida).catch((e) => { log("panelfel", String(e).slice(0, 200)); return []; }) : [];
      // Sidor utan variantpanel: vänta in att bilderna ritats (JavaScript-ritade butiker) och samla galleriet med plats och länk (produktsida.galleriUrDom).
      if (!medVarianter) await vantaPaBilder(sida);
      const dom = await lasDomBilder(sida).catch((e) => { log("galleri", String(e).slice(0, 120)); return [] as DomBild[]; });
      const html = (await sida.content()).slice(0, 3_000_000);
      const alias = sitsalias(html);
      return { ...lasSida(html, sida.url()), ...(varianter.length > 0 ? { varianter } : {}), ...(alias.length > 0 ? { sitsalias: alias } : {}), ...(dom.length > 0 ? { dom } : {}) };
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tak = new Promise<null>((r) => {
      timer = setTimeout(() => r(null), SIDA_TAK_MS);
    });
    const s = await Promise.race([arbete, tak]);
    if (timer) clearTimeout(timer);
    log(`${url.slice(0, 70)}: ${s ? `läst på ${Date.now() - t0} ms, ${s.bilder.length} bilder, ${s.varianter?.length ?? 0} varianter` : `gav inget på ${Date.now() - t0} ms`}`);
    return s;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Executable doesn't exist|browserType\.launch|Failed to launch/i.test(msg)) {
      avstangdTill = Date.now() + 10 * 60_000;
      log(`webbläsaren går inte att starta (${msg.split("\n")[0].slice(0, 100)}) — avstängd i 10 minuter`);
    } else log(`${url.slice(0, 70)}: föll — ${msg.split("\n")[0].slice(0, 100)}`);
    return null;
  } finally {
    await kontext?.close().catch(() => undefined);
    slappKo();
  }
}

// --- Kortet mot raden ---------------------------------------------------------------------------------------------------------------------------------------------------------------

const slug = (s: string): string => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const ord = (s: string): string[] => slug(s).split(" ").filter(Boolean);

/** Ord som aldrig skiljer en variant från en annan: kategorin, antalet sitsar, enheten. */
const BRUS = new Set(["soffa", "soffor", "sofa", "sits", "sitssoffa", "cm", "mm", "produktbild", "i", "3d", "pa"]);
/** Tyg- och färgord i kortets namn: samma modell, annan klädsel. Bilden visar modellen, inte exakt kortets tyg (appen säger det), så de räknas inte som variant. */
const TYGORD = new Set([
  "linne", "linen", "linnetyg", "loose", "edition", "sammet", "velvet", "manchester", "boucle", "tyg", "husets", "kladsel", "los", "purolino", "solemio", "canapa", "nuvole", "alibi",
  "beige", "vit", "vitt", "gra", "gron", "bla", "brun", "svart", "rosa", "sand", "senap", "senapsgul", "gul", "creme", "ivory", "off", "white",
]);

/** Delen av en bildtext som är variantens namn: "Produktbild i 3D på Valen XL" -> "Valen XL". */
export const variantNamn = (r: Pick<Variantrad, "alt" | "titel">): string => r.alt.replace(/^\s*produktbild\s+i\s+3d\s+p\S*\s+/i, "").trim() || r.titel;

const normSits = (s: string): string => s.replace(",", ".");
const SITS = /(\d(?:[.,]\d)?)\s*-?\s*sits(?:soffa)?\b/i;

/**
 * Butikens EGNA uttalanden om antal sitsar per storlek, ur sidans bildtexter och beskrivningar: "Valen XL 3,5-sits soffa", "Valen 224 3-sitssoffa", "Valen 330 4-sits soffa" (sweef.se/p/soffor/valen, 2026-12-17).
 * Kortet "Valen 3,5-sits" är då Sweefs XL, och det är butiken som säger det, inte en gissning. Bara mönstret MODELL STORLEK ANTAL-sits räknas (storleken är XL/XXL eller ett tal på tre siffror). Ren funktion.
 */
export function sitsalias(html: string): Sitsalias[] {
  const ut = new Map<string, Sitsalias>();
  for (const m of html.matchAll(/\b([A-Za-zÅÄÖåäö]{3,})\s+(XXL|XL|\d{3})\s+(\d(?:[.,]\d)?)\s?-?\s?sits(?:soffa)?\b/gi)) {
    const familj = slug(m[1]);
    const storlek = slug(m[2]);
    const sits = normSits(m[3]);
    ut.set(`${familj}|${storlek}|${sits}`, { familj, storlek, sits });
  }
  return [...ut.values()];
}

/** Är sidan butikens Pre-made-sida ("…/valen-pre-made")? Dess rader heter "Soffa XL - Sand 402 (Husets tyg)" och bär inte modellens namn. */
export function arPremadeSida(url: string): boolean {
  try {
    return /pre-?made/i.test(new URL(url).pathname.replace(/\/+$/, "").split("/").pop() ?? "");
  } catch {
    return false;
  }
}
const arPremadeKort = (model: string): boolean => /pre[\s-]?made/i.test(model);

export interface Radkontext {
  /** Sidan raderna kommer från. Pre-made-sidor har rader utan modellnamn och matchas bara av Pre-made-kort (och tvärtom). */
  sidaUrl?: string;
  /** Sidans egna uttalanden om sitsar per storlek (sitsalias). */
  alias?: Sitsalias[];
}

/**
 * Raden som är KORTETS variant, eller null. Orden jämförs som mängder när modellens eget namn (första ordet) och märket tagits bort:
 *   kortet  "Valen 250 (250 cm)"          -> {250}          raden "Valen 250"      -> {250}           = stämmer
 *   kortet  "Valen (285 cm) Xl"           -> {285, xl}      raden "Valen XL" (B 285) -> {xl}          = stämmer (måttet är radens bredd)
 *   kortet  "Elefanten rak - Casual (260 cm)" -> {rak, casual, 260}   raden "Elefanten Soffa rak - Casual" (B 260) -> {rak, casual} = stämmer
 *   kortet  "Valen 300 (300 cm)"          -> {300}          ingen rad 300 (finns 224, 250, 330) -> null
 *   kortet  "Valen 3,5-sits"              -> sidan säger "Valen XL 3,5-sits soffa" (sitsalias) -> "Valen XL" -> raden "Valen XL"; säger sidan inget, eller två olika storlekar, blir det null
 *   kortet  "Valen Pre-made (XL)"         -> {xl}  på Pre-made-sidan: raden "Soffa XL - Sand 402 (Husets tyg)" -> {xl}; ett Pre-made-kort tar aldrig en rad på den vanliga sidan, och tvärtom
 * Har raden ett tal i namnet (250) ska kortet ha samma tal. Tyg- och färgord i kortet räknas bort. Exakt en rad ska stämma, annars null (ingen gissning mellan två varianter). Ren funktion.
 */
export function valjVariantrad(model: string, brand: string, rader: Variantrad[], ctx: Radkontext = {}): Variantrad | null {
  const premadeSida = ctx.sidaUrl ? arPremadeSida(ctx.sidaUrl) : false;
  const premadeKort = arPremadeKort(model);
  // En Pre-made-soffa (färdig i ett visst tyg) och den vanliga är två produkter med två bilder: aldrig den enas bild åt den andra.
  if (premadeSida !== premadeKort) return null;

  let kortModell = model;
  const sits = SITS.exec(model);
  if (sits) {
    const fam0 = ord(model)[0] ?? "";
    const storlekar = new Set((ctx.alias ?? []).filter((a) => a.familj === fam0 && a.sits === normSits(sits[1])).map((a) => a.storlek));
    // Butiken ska ha sagt det, och sagt EN storlek. Annars är "3,5-sits" en gissning.
    if (storlekar.size !== 1) return null;
    kortModell = model.replace(SITS, ` ${[...storlekar][0]} `);
  }

  const kortOrd = ord(kortModell).filter((w) => !(premadeKort && (w === "pre" || w === "made" || w === "premade")));
  const fam = kortOrd[0] ?? "";
  if (fam.length < 3) return null;
  const marke = new Set(ord(brand));
  const rensa = (o: string[], tyg: boolean): string[] => o.filter((w) => w !== fam && !marke.has(w) && !BRUS.has(w) && !(tyg && TYGORD.has(w)));
  const kort = rensa(kortOrd.slice(1), true);
  const traffar = rader.filter((r) => {
    // Pre-made-radens namn är "Soffa XL - Sand 402 (Husets tyg)": storleken står före tyget.
    const namn = ord(premadeSida ? variantNamn(r).split(/\s+[-–—]\s+/)[0] : variantNamn(r));
    const harFam = namn[0] === fam;
    // Raden ska höra till samma modell: dess namn börjar med kortets modellord (utom på en Pre-made-sida, där sidan själv är modellen).
    if (!harFam && !premadeSida) return false;
    const radOrd = new Set(rensa(harFam ? namn.slice(1) : namn, false));
    const tal = [...radOrd].filter((w) => /^\d+$/.test(w));
    const kortMangd = new Set(kort);
    // Kortets mått i cm som är radens bredd är ingen variantskillnad ("Valen (285 cm) Xl"), men bara när raden inte själv bär ett tal.
    if (tal.length === 0 && r.bredd !== null) kortMangd.delete(String(r.bredd));
    if (radOrd.size === 0 || kortMangd.size !== radOrd.size) return false;
    for (const w of radOrd) if (!kortMangd.has(w)) return false;
    return true;
  });
  return traffar.length === 1 ? traffar[0] : null;
}

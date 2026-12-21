/**
 * Loopa-annonsen -> det Facebook ska visa.
 *
 * LOOPA ÄR SANNINGEN, och den kanoniska sanningen är PRODUKTSIDAN (/butik/objekt/<loopaId>): det är dit
 * Facebook-läsaren skickas, och det som står på Facebook måste vara det som står där. Därför byggs
 * allt ur SAMMA projektion som produktsidan läser — `jobToProduct` med adminens rättelser pålagda —
 * och inte ur en egen tolkning av jobbet. Titeln är produktsidans titel, priset produktsidans pris,
 * skicket produktsidans skicketikett.
 *
 * PRISET ÄR BARA MÖBELN (beslut 2026-12-20). Texten säger att möbeln hämtas i säljarens ort eller
 * fraktas för hemleveransens belopp — samma ord som Blocket (adContent.ts `hamtaEllerFrakt`). Mellan
 * 2026-12-15 och 2026-12-20 var frakten inräknad och rubriken slutade på "(Gratis Frakt)"; sådana
 * inlägg skrivs om av avstämningen (avstamning.ts).
 *
 * INGENTING HITTAS PÅ. Uppskattade mått skrivs inte ut (samma regel som Blocket-mappningen), saknas
 * skicket står det inte, och beskrivningen är generatorns egna stycke om möbeln — kapat, aldrig
 * omskrivet.
 */

import path from "node:path";
import { adImages, adTitle, hamtaEllerFrakt } from "../../adContent.js";
import { saljarensOrt } from "../blocket/saljare.js";
import { jobToProduct } from "../../butik/normalize.js";
import { annonsensBeskrivning } from "../../annonsSkick.js";
import { annonstext, hamta, medRattelser, tillampaPaProdukt } from "../../butik/overrides.js";
import { fraktFor } from "../../butik/delivery.js";
import { baseUrl } from "../../butik/seo.js";
import type { Product } from "../../butik/types.js";
import { jobDir } from "../../jobStore.js";
import { loopaIdFor } from "../../loopaId.js";
import type { ConditionGrade, ConditionJob } from "../../types.js";
import type { GroupContentSnapshot, MarketplaceContentSnapshot } from "./types.js";

/** Facebook Marketplace tar tio bilder. Jobben har som mest sju. */
export const MAX_FACEBOOK_IMAGES = 10;

/** Marketplace-rubriken. Facebook kapar vid 100 tecken; vi kapar själva vid ett ordslut innan dess. */
export const MARKETPLACE_TITLE_MAX = 99;

/** Beskrivningens korta möbelstycke. Resten står på Loopa-sidan — det är dit vi vill ha läsaren. */
const DESCRIPTION_MAX = 600;

const SEK = new Intl.NumberFormat("sv-SE");

export function formatSek(n: number): string {
  return `${SEK.format(Math.round(n))} kr`;
}

/** Den kanoniska adressen till möbeln — samma som butiken själv skriver i sina delningskort. */
export function canonicalListingUrl(loopaId: string): string {
  return `${baseUrl()}/butik/objekt/${loopaId}`;
}

export interface FacebookListing {
  loopaId: string;
  jobId: string;
  title: string;
  /** Priset i annonsen, i hela kronor: bara möbeln. Frakten står i texten. */
  price: number;
  grade: ConditionGrade | null;
  /** Det publika skickordet, t.ex. "Mycket bra skick" (samma som Tradera och Blocket). Null utan betyg. */
  conditionLabel: string | null;
  /** Generatorns stycke om möbeln, kapat. Aldrig omskrivet. */
  description: string;
  brand: string | null;
  model: string | null;
  categorySlug: string;
  /** Bara UPPMÄTTA mått, i hela centimeter. Null när något är uppskattat eller saknas helt. */
  dimensionsCm: { width: number | null; depth: number | null; height: number | null } | null;
  /** Bildernas sökvägar på disk, omslaget först. */
  imagePaths: string[];
  canonicalUrl: string;
  /** Regionen på varan. Stockholm så länge — se Product.region. */
  location: string;
  /** Hemleveransens pris. INTE inräknat i `price`. Null när möbeln inte hemlevereras. */
  deliveryFeeSek: number | null;
  /** Orten möbeln hämtas i (blocket/saljare.ts `saljarensOrt`). Null = "Hämtas" utan plats. */
  hamtOrt: string | null;
}

export type ListingReadiness = { ok: true; listing: FacebookListing } | { ok: false; reason: string };

/**
 * Annonsen som Facebook ska få den, eller skälet till att den inte kan läggas ut.
 *
 * Samma grundkrav som Tradera- och Blocket-vägarna, med samma ord: en färdig analys, en rubrik, ett
 * pris, minst en bild. Ovanpå det kravet att jobbet alls är en butiksvara — affärsjobb och
 * annonshärledda jobb distribueras inte.
 */
export async function facebookListingFor(rajob: ConditionJob): Promise<ListingReadiness> {
  const job = await medRattelser(rajob);
  if (!job.result) return { ok: false, reason: "Analysen är inte klar än." };
  const loopaId = loopaIdFor(job.id);

  const harlett = jobToProduct(job, "live");
  if (!harlett) return { ok: false, reason: "Det här jobbet är inte en butiksvara — en affärsskanning distribueras inte." };
  const overstyrning = await hamta(loopaId);
  const product: Product = tillampaPaProdukt(harlett, overstyrning);

  /**
   * ANNONSRUBRIKEN, samma som Tradera och Blocket får ("Brun läderfåtölj från Mio") — med adminens
   * rättelse, som medRattelser lagt på kopian. Butikens kortrubrik (märke + modell) är byggd för ett
   * rutnät där kategorin står bredvid; ensam i ett Marketplace-flöde blev den "Mio ." och Facebook
   * bad själv om en längre rubrik. Kortrubriken är reserven när annonsen saknar rubrik.
   */
  const title = (adTitle(job) || product.title).replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, reason: "Annonsen saknar rubrik." };

  const price = product.priceSek;
  if (!price || price <= 0) return { ok: false, reason: "Det finns inget pris att sätta i annonsen." };

  // Samma avgift som kassan tar för just den här möbeln (soffor 700 kr).
  const deliveryFeeSek = product.homeDeliveryAvailable ? fraktFor(product.categorySlug) : null;

  const images = (await adImages(job)).slice(0, MAX_FACEBOOK_IMAGES);
  if (images.length === 0) return { ok: false, reason: "Jobbet har inga bilder kvar på disk." };
  const dir = path.join(jobDir(job.id), "originals");

  const text = annonstext(job, overstyrning);
  const description = shortDescription(annonsensBeskrivning(text?.description ?? "", product.condition?.defectCount ?? 0));

  const dims = product.dimensions;
  const cm = (mm: number | null) => (typeof mm === "number" && Number.isFinite(mm) && mm > 0 ? Math.round(mm / 10) : null);
  const dimensionsCm =
    dims && !dims.estimated && (dims.widthMm || dims.depthMm || dims.heightMm)
      ? { width: cm(dims.widthMm), depth: cm(dims.depthMm), height: cm(dims.heightMm) }
      : null;

  return {
    ok: true,
    listing: {
      loopaId,
      jobId: job.id,
      title,
      price: Math.round(price),
      grade: product.condition?.grade ?? null,
      // Samma skickord som Tradera och Blocket visar — inte Loopas interna etikett ("Slitet skick").
      conditionLabel: product.condition?.canonical ?? null,
      description,
      brand: product.brand,
      model: product.model,
      categorySlug: product.categorySlug,
      dimensionsCm,
      imagePaths: images.map((image) => path.join(dir, image.path)),
      canonicalUrl: canonicalListingUrl(loopaId),
      location: product.region || "Stockholm",
      deliveryFeeSek,
      hamtOrt: await saljarensOrt(rajob),
    },
  };
}

/**
 * Leveransraden: hämtas själv eller fraktas för beloppet. Priset i inlägget är bara möbeln (2026-12-20).
 */
function deliveryLine(l: FacebookListing): string | null {
  if (!l.deliveryFeeSek) return null;
  return `${hamtaEllerFrakt(l.hamtOrt, l.deliveryFeeSek)[0]} Frakten ingår inte i priset.`;
}

/**
 * Kapar beskrivningen vid ett meningsslut. Meningar som lovar hämtning eller frakt tas bort — de
 * gäller kanalen de skrevs för, och på Facebook är löftet i stället länken till Loopa.
 */
export function shortDescription(text: string, max = DESCRIPTION_MAX): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const meningar = clean.split(/(?<=[.!?])\s+/).filter((m) => !/(hämt|avhämt|frakt|levereras|leverans|skicka[rs]?(?![a-zà-ÿ])|postas|budbil)/i.test(m));
  let out = "";
  for (const m of meningar) {
    if ((out + " " + m).trim().length > max) break;
    out = `${out} ${m}`.trim();
  }
  if (!out) out = clean.slice(0, max).replace(/\s+\S*$/, "").trim();
  return out;
}

/** Rubriken kapad vid ett ordslut, helst. En rubrik som slutar mitt i ett ord ser ut som ett fel. */
export function capTitle(title: string, max = MARKETPLACE_TITLE_MAX): string {
  const clean = title.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return (space >= max - 20 ? cut.slice(0, space) : cut).replace(/[\s,;:–-]+$/, "");
}

/**
 * Rubrikens slut på Facebook 2026-12-15–2026-12-20, när leveransen var inräknad i priset. Sedan dess bär
 * rubriken inget tillägg; inlägg som har det skrivs om (avstamning.ts), och igenkänningen måste hitta dem.
 */
export const RUBRIK_TILLAGG = " (Gratis Frakt)";
/** Tidigare tillägg som kan stå på inlägg och i chattar. Det sista gick ut med frakten UTANFÖR priset. */
const GAMLA_TILLAGG = [", inkl. hemleverans", ", hemleverans finns"];

/** Säger rubriken (eller textinläggets första rad) att leveransen ingår? Då är också priset med frakt. */
export function leveransenIngar(text: string | null | undefined): boolean {
  return /inkl\.? hemleverans|gratis frakt/i.test(text ?? "");
}

/** Bär rubriken (eller första raden) tillägget från 2026-12-15? */
export function harTillagget(text: string | null | undefined): boolean {
  return /\(gratis frakt\)/i.test(text ?? "");
}

/** Rubriken utan leveranstillägg — det som gäller sedan 2026-12-20. */
export function utanLeveranstillagg(title: string): string {
  return capTitle(utanTillagg(title));
}

function utanTillagg(title: string): string {
  const clean = title.replace(/\s+/g, " ").trim();
  for (const t of [RUBRIK_TILLAGG, ...GAMLA_TILLAGG]) if (clean.endsWith(t)) return clean.slice(0, -t.length);
  return clean;
}

/** Rubriken med tillägget, kapad så att det får plats. Dubbleras aldrig. */
export function medHemleverans(title: string): string {
  const bas = utanTillagg(title);
  if (harTillagget(bas)) return capTitle(bas);
  return capTitle(bas, MARKETPLACE_TITLE_MAX - RUBRIK_TILLAGG.length).replace(/[\s,;:.–-]+$/, "") + RUBRIK_TILLAGG;
}

/**
 * Samma annons under sina gamla och sin nya rubrik. Inlägg från före tillägget, och chattar om dem, bär
 * rubriken utan det — igenkänningen på rubrik måste hitta alla.
 */
export function rubrikVarianter(title: string): string[] {
  const clean = title.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const bas = utanTillagg(clean);
  return [...new Set([clean, bas, medHemleverans(bas), ...GAMLA_TILLAGG.map((t) => bas.replace(/[\s,;:.–-]+$/, "") + t)])];
}

function dimensionsLine(l: FacebookListing): string | null {
  if (!l.dimensionsCm) return null;
  const parts = [
    l.dimensionsCm.width !== null ? `B ${l.dimensionsCm.width}` : null,
    l.dimensionsCm.depth !== null ? `D ${l.dimensionsCm.depth}` : null,
    l.dimensionsCm.height !== null ? `H ${l.dimensionsCm.height}` : null,
  ].filter(Boolean);
  return parts.length ? `Mått: ${parts.join(" × ")} cm` : null;
}

/**
 * Marketplace-texten.
 *
 *   {{rubrik}}          (Marketplace har ett eget rubrikfält; texten börjar med stycket)
 *   {{kort beskrivning}}
 *   Skick: …  Mått: …  Pris: …  Hämtas i … eller fraktas för 600 kr. Frakten ingår inte i priset.
 *
 * Ingen Loopa-länk och ingen hänvisning till Loopas kassa i beskrivningen (beslut 2026-12-10).
 */
export function marketplaceCopy(l: FacebookListing): { title: string; description: string } {
  const rader = [
    l.description,
    "",
    l.conditionLabel ? `Skick: ${l.conditionLabel}` : null,
    dimensionsLine(l),
    `Pris: ${formatSek(l.price)}`,
    deliveryLine(l),
  ].filter((r): r is string => r !== null);
  return { title: utanLeveranstillagg(l.title), description: rader.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

/** Grupp-inlägget. Rubrik och pris i första raden — det är den som syns i flödet. */
export function groupPostCopy(l: FacebookListing): string {
  const rader = [
    `${utanTillagg(l.title)} säljes – ${formatSek(l.price)}`,
    "",
    l.description || null,
    l.description ? "" : null,
    l.conditionLabel ? `Skick: ${l.conditionLabel}` : null,
    dimensionsLine(l),
    deliveryLine(l),
    "",
    "Fler bilder och köp via Loopa:",
    l.canonicalUrl,
  ].filter((r): r is string => r !== null);
  return rader.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function marketplaceSnapshot(l: FacebookListing, category: string): MarketplaceContentSnapshot {
  const copy = marketplaceCopy(l);
  return {
    title: copy.title,
    price: l.price,
    description: copy.description,
    category,
    condition: l.conditionLabel,
    location: l.location,
    imageCount: l.imagePaths.length,
    canonicalUrl: l.canonicalUrl,
  };
}

/**
 * Säljinlägget i en köp/sälj-grupp ("Sälj något"). Samma formulär som Marketplace — rubrik, pris och
 * beskrivning är egna fält — så det är Marketplace-texten som gäller, utan Loopa-adressen.
 */
export function groupListingCopy(l: FacebookListing): { title: string; description: string } {
  return marketplaceCopy(l);
}

export function groupSnapshot(l: FacebookListing): GroupContentSnapshot {
  return { kind: "post", text: groupPostCopy(l), imageCount: l.imagePaths.length, canonicalUrl: l.canonicalUrl };
}

export function groupListingSnapshot(l: FacebookListing): GroupContentSnapshot {
  const copy = groupListingCopy(l);
  return { kind: "listing", text: copy.description, title: copy.title, price: l.price, imageCount: l.imagePaths.length, canonicalUrl: l.canonicalUrl };
}

// ---------------------------------------------------------------------------
// Marketplace-fälten
// ---------------------------------------------------------------------------

/**
 * Loopas nio butikskategorier -> etiketter att pröva i Marketplace-kategoriväljaren, bäst först.
 *
 * VERIFIERAT 2026-09-25 mot den riktiga ytan: Marketplace har INGA möbelunderkategorier. Väljaren är en
 * dialog med knappar per kategori, och "Möbler" (under rubriken Hem och trädgård) är ett löv som väljs
 * direkt. Belysning ligger inte under Möbler hos Facebook men har ingen egen kategori som passar bättre
 * än Hushåll; Möbler står kvar som reserv överallt eftersom det aldrig är ett felaktigt val för en
 * möbelbutik.
 */
export const MARKETPLACE_CATEGORY_CANDIDATES: Record<string, string[]> = {
  soffor: ["Möbler", "Furniture"],
  fatoljer: ["Möbler", "Furniture"],
  bord: ["Möbler", "Furniture"],
  stolar: ["Möbler", "Furniture"],
  forvaring: ["Möbler", "Furniture"],
  sangar: ["Möbler", "Furniture"],
  "skrivbord-kontor": ["Möbler", "Furniture"],
  belysning: ["Hushåll", "Möbler", "Furniture"],
  ovrigt: ["Möbler", "Furniture"],
};

export function marketplaceCategoryCandidates(categorySlug: string): string[] {
  return MARKETPLACE_CATEGORY_CANDIDATES[categorySlug] ?? MARKETPLACE_CATEGORY_CANDIDATES.ovrigt;
}

/**
 * Loopas betyg -> Marketplace-skicket, bäst först.
 *
 * VERIFIERAT 2026-09-25: Facebooks svenska alternativ är exakt "Nytt", "Använd – nyskick",
 * "Använd – i gott skick" och "Använd – i använt skick". Samma försiktighet som Tradera och Blocket:
 * A blir inte "Nytt" — nytt är ett påstående om möbelns historia som en bildbesiktning inte kan
 * belägga — och B ("Mycket gott skick" med enstaka märken) blir "i gott skick", inte "nyskick".
 */
export const MARKETPLACE_CONDITION_CANDIDATES: Record<ConditionGrade, string[]> = {
  A: ["Använd – nyskick", "Used - like new"],
  B: ["Använd – i gott skick", "Used - good"],
  C: ["Använd – i gott skick", "Used - good"],
  D: ["Använd – i använt skick", "Used - fair"],
  E: ["Använd – i använt skick", "Used - fair"],
  F: ["Använd – i använt skick", "Used - fair"],
};

export function marketplaceConditionCandidates(grade: ConditionGrade | null): string[] {
  return grade ? MARKETPLACE_CONDITION_CANDIDATES[grade] : [];
}

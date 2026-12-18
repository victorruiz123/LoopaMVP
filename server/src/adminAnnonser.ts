/**
 * Adminpanelens annonsvy: allt vi fått in, vad det är värt, och vad som hänt med det.
 *
 * EN RAD PER JOBB, inte per butiksvara. Skillnaden är hela poängen med vyn: 67 av 172 besiktigade
 * jobb har ingen annons alls, och de syns ingenstans i produkten i dag — inte i butiken (de faller
 * på `shopReadiness`), inte i profilen (den visar bara kort). Panelen som ska svara på "vad får vi
 * in" måste visa dem, med det som fattas utskrivet, annars mäter den bara det som redan lyckats.
 *
 * SEX KÄLLOR SLÅS IHOP HÄR, och alla sex ägs av någon annan:
 *
 *   jobStore          besiktningen, annonstexten, prisstegen, Tradera-publiceringen
 *   butik/store       tillståndet och huvudboken över varje övergång
 *   butik/normalize   projektionen till en butiksvara — titel, kategori, mått, bild
 *   butik/overrides   adminens egna rättelser, pålagda sist
 *   butik/orders      ordrarna på möbeln
 *   analys/store      visningar och klick
 *
 * Ingenting räknas om här som någon annan redan räknar. Panelen får INTE bli ett andra svar på
 * "vad kostar den" eller "är den såld" — den ska visa samma tal som butiken och profilen visar, och
 * ett tal som räknas på två ställen börjar avvika samma dag det ena stället ändras.
 */

import { getJob, listJobs, listRemovedJobs, ownerIdOf, persist } from "./jobStore.js";
import { loopaIdFor } from "./loopaId.js";
import { epostPerKonto, isInternEmail } from "./admin.js";
import { jobToProduct } from "./butik/normalize.js";
import { shopReadiness } from "./butik/state.js";
import {
  claimForSale,
  ensureRecord,
  markDelivered,
  markReturned,
  publish,
  release,
  store as butikStore,
  unpublish,
  type ButikRecord,
} from "./butik/store.js";
import { invalidate } from "./butik/inventory.js";
import { allOrders, ordersForProduct, type Order } from "./butik/orders.js";
import * as overrides from "./butik/overrides.js";
import { allStatistik, globalStatistik, handelserFor, statistikFor, tomStatistik, type AnalysHandelse, type AnnonsStatistik } from "./analys/store.js";
import {
  armPriceLadder,
  bekraftaKanalPris,
  kanalPrisLagen,
  klockanStartad,
  makePriceLadder,
  nextRung,
  prisUrFas,
  startaKlockan,
  synkaKanaler,
  type KanalPrisLage,
  type PrisKanal,
} from "./priceLadder.js";
import type { BlocketPublication, ConditionJob, KvarlamnadAnnons, PriceLadder, TraderaPublication } from "./types.js";
import { markApproved, traderaAdBlocks } from "./integrations/tradera/publish.js";
import { renderAdPlain, resolveAdPrice } from "./adContent.js";
import { beskrivKanaler, markChannelsPublishing, planAutoPublish, runAutoPublish, type ChannelPlan } from "./integrations/autoPublish.js";
import { normaliseraPostnummer, saljarensPostnummer } from "./integrations/blocket/saljare.js";
import { allaGranskningar, hamtaGranskning, type AnnonsGranskning } from "./granskning/store.js";
import { blocketPaket, type BlocketPaket } from "./integrations/blocket/publish.js";
import { channelSummaries, listingChannelStatus, type ListingChannelStatus } from "./integrations/facebook/admin.js";
import { onListingLive } from "./integrations/facebook/queue.js";
import { annonsensFrakt, prisMedHemleverans } from "./hemleverans.js";
import type { PublicationStatus as FacebookPublicationStatus } from "./integrations/facebook/types.js";
import type { Product, ProductEvent, ProductState } from "./butik/types.js";

/** Var i pipelinen jobbet står, i klartext för en människa som läser en lista. */
export type AnnonsLage = "misslyckad" | "pagaende" | "utan-annons" | "utkast" | "vantar" | "intern" | "live" | "reserverad" | "sald" | "levererad" | "returnerad" | "borttagen";

export interface AdminAnnonsRad {
  /** Loopa-ID:t. Adressen möbeln har utåt, och nyckeln allt annat slås upp på. */
  id: string;
  jobId: string;
  ownerId: string | null;
  /** Säljarens e-postadress — det panelen visar i stället för id:t. Null när den inte går att slå upp. */
  ownerEmail: string | null;
  createdAt: string;
  lage: AnnonsLage;
  /** Butikens tillstånd, när möbeln finns där. Null = aldrig inlagd. */
  state: ProductState | null;
  titel: string;
  brand: string | null;
  model: string | null;
  categorySlug: string | null;
  imageUrl: string | null;
  grade: string | null;
  /** Vad som fattas innan möbeln får ligga i butiken. Tom lista = ingenting. */
  saknas: string[];
  /** Sant när en admin rättat något på annonsen. */
  overstyrd: boolean;
  /**
   * Partnern möbeln kom via, som slug: villkorens partner (saleTerms.partner) eller, före "Sälj med
   * Loopa", den som stod på jobbet när det filmades (partnerVidFilmning). Null = ingen.
   */
  partner: string | null;
  /** Säljaren har tryckt "Sälj med Loopa" — villkoren är satta. Det som skiljer en annons från en filmning. */
  begard: boolean;

  // --- pris ---
  /** Priset som ligger nu: prisstegen om den finns, annars prismotorns förslag. */
  prisNu: number | null;
  /** Priset annonsen LADES UPP med. Skilt från prisNu — det är hela frågan stegen finns för. */
  prisStart: number | null;
  prisGolv: number | null;
  /** Prismotorns eget förslag, som jämförelse mot vad säljaren valde. */
  prisForslag: number | null;
  /** Nypris, när det är känt. Besparingen räknas ur det. */
  prisNy: number | null;
  /** Hur många sänkningar stegen redan gjort. */
  sankningar: number;
  nextDropAt: string | null;
  /**
   * Någon marknadsplats visar ett annat pris än stegens. Det listan ska kunna flagga: möbeln har
   * sänkts hos oss, men Blocket (eller Tradera) ligger kvar — se `prisKanaler` på detaljen.
   */
  prisUrFas: boolean;

  // --- tid ---
  /** När möbeln lades i butiken. Null = aldrig. */
  listedAt: string | null;
  soldAt: string | null;
  soldChannel: "butik" | "tradera" | null;
  /** Dygn uppe: från listedAt till försäljningen, eller till nu för det som fortfarande ligger. */
  dagarUppe: number | null;

  // --- kanaler ---
  traderaStatus: TraderaPublication["status"] | null;
  traderaItemId: number | null;
  /** Blockets läge, för listan. Null = annonsen har aldrig lagts ut dit. */
  blocketStatus: BlocketPublication["status"] | null;
  /** När säljaren tryckte "Sälj med Loopa". Null = aldrig. Kön sorteras på den. */
  begardAt: string | null;
  /**
   * Facebook-distributionen, för listan. Marketplace-läget är null när annonsen aldrig köats dit;
   * gruppräkningen är "publicerade av köade" — 8/11 betyder att elva grupp-inlägg köats och åtta gått ut.
   * Se integrations/facebook/.
   */
  facebookMarketplaceStatus: FacebookPublicationStatus | null;
  facebookGroupsPublished: number;
  facebookGroupsTotal: number;

  // --- mätning ---
  statistik: AnnonsStatistik;
  /** Klick delat med visningar. Null när ingen sett annonsen — noll vore en påstådd nolla. */
  ctr: number | null;
  ordrar: number;
  /** AI-granskningens senaste besked, för märket i listan. Null = aldrig granskad. Se granskning/agent.ts. */
  granskning: { status: AnnonsGranskning["status"]; beslut: AnnonsGranskning["beslut"] } | null;
}

export interface AdminAnnonsDetalj extends AdminAnnonsRad {
  /** Varan som butiken visar den, med rättelserna pålagda. Null när jobbet inte projicerar. */
  produkt: Product | null;
  /** Vad besiktningen och generatorn HÄRLEDDE, före rättelserna. Det man jämför mot. */
  harlett: Product | null;
  overstyrning: overrides.Overstyrning | null;
  /** Adressen till den admin som senast rättade annonsen. */
  overstyrdAvEmail: string | null;
  annonstext: { title: string; description: string; conditionText: string } | null;
  /**
   * Den BYGGDA beskrivningen som ren text — hela annonsen, så som besiktningen skriver den.
   *
   * Det panelen visar i beskrivningsfältet när ingen skrivit över den, och det en admin utgår ifrån
   * när de gör det. Utan den var "ändra beskrivningen" att skriva en annons från tomt papper, eller
   * att kopiera den ur Blocket-paketet längre ner — som bara finns när säljaren beställt.
   *
   * TRADERAS VARIANT. Den och Blockets skiljer sig på en enda rad (länken till den köpfria sidan,
   * se AdOptions.infoPage), och Tradera är den som bär mest. Skrivs beskrivningen över går texten
   * ut ordagrant på båda, och skillnaden upphör.
   *
   * Null = jobbet har ingen färdig annons att bygga av.
   */
  harleddBeskrivning: string | null;
  ladder: PriceLadder | null;
  /**
   * Var varje marknadsplats står mot stegen: vilket möbelpris den bekräftats ligga på, vilket den
   * ska ligga på, och varför den inte flyttats när den inte är i fas. Tom när inget ligger uppe.
   * Knappen "Ändrat för hand" (`AndringsPatch.kanalPris`) sätter kvittot när en människa gjort det.
   */
  prisKanaler: KanalPrisLage[];
  /** Provkörningen av redigeringsrobotarna: vad den skulle byta, och hur den senaste gick. */
  prov: {
    forslag: Awaited<ReturnType<typeof import("./integrations/provRedigering.js").provForslag>>;
    senaste: import("./integrations/provRedigering.js").ProvRedigering | null;
  } | null;
  /** Publiceringen mot Tradera i sin helhet — länken, felet, vem som godkände. */
  tradera: TraderaPublication | null;
  /** Publiceringen mot Blocket: länken, torrkörningsflaggan och robotens steg. Null = aldrig försökt. */
  blocket: BlocketPublication | null;
  /** Äldre annonser som ligger kvar efter en omläggning, för att en köpare skrivit till dem. */
  kvarlamnadeAnnonser: KvarlamnadAnnons[];
  /**
   * Säljarens postnummer — det Blocket-annonsen läggs på — och var det kom ifrån.
   *
   * "jobb" = skrevs när säljaren tryckte "Sälj med Loopa" eller sattes av admin; "konto" = läst ur
   * säljarens konto med servicenyckeln, just nu. Null = finns ingenstans, och då står Blocket stilla
   * tills någon fyller i det (se `postnummer` i AndringsPatch).
   */
  postnummer: string | null;
  postnummerKalla: "jobb" | "konto" | null;
  /**
   * Annonsen färdig att lägga på Blocket för hand: fälten, texten och bilderna.
   *
   * Finns bara när säljaren tryckt "Sälj med Loopa" — utan beställningen finns ingen annons att lägga
   * ut, och ett paket i panelen hade sett ut som en uppmaning att sälja någon annans möbel.
   */
  blocketPaket: BlocketPaket | null;
  /**
   * Vad ett tryck på "Godkänn och lägg ut" skulle göra, kanal för kanal — läst NU.
   *
   * Panelen ska kunna säga vad knappen gör innan den trycks, och det går inte att härleda ur jobbet:
   * det hänger på serverns miljö (nycklar, session, torrkörningsläge). Utan den här visade panelen
   * "går upp på Tradera" för en server där Tradera saknar nycklar och Blocket är det enda som kör.
   */
  kanaler: ChannelPlan[];
  /**
   * Facebook-kanalerna i sin helhet: Marketplace-posten och varje grupp-inlägg med läge, adress,
   * skäl och steg. Det panelen visar under "Facebook" på annonsen.
   */
  facebook: ListingChannelStatus;
  /** Butikens huvudbok för möbeln: varje övergång, med vem och varför. */
  handelser: ProductEvent[];
  /** Mätningens råa rader, nyast först. */
  matningar: AnalysHandelse[];
  ordrarRader: Order[];
  progress: { stage: string; pct?: number } | null;
  error: string | null;
  /** Annonsgranskarens senaste körning i sin helhet: beslutet, problemen och stegen den tog. */
  granskningDetalj: AnnonsGranskning | null;
}

// ---------------------------------------------------------------------------
// Läsningen
// ---------------------------------------------------------------------------

/** Annonsen kan sitta på tre ställen — samma regel som profilen och det publika kortet följer. */
function listingOf(job: ConditionJob) {
  return job.result?.listing ?? job.listing ?? job.pendingListing ?? null;
}

/**
 * Ett läge som går att sortera på och läsa i en lista.
 *
 * Butikens tillstånd vinner när det finns — det är den enda källan till om möbeln är såld. Saknas
 * det säger jobbet var i pipelinen det står, och de tre lägena före butiken är just de som annars är
 * osynliga: föll, kör fortfarande, eller blev aldrig en annons.
 */
/**
 * `intern`: säljaren är ett av VÅRA konton (admin eller INTERN_EMAILS, se admin.ts). Dess tryck på
 * "Sälj med Loopa" står då inte i godkännandekön — det är ett test, inte en säljare som väntar på
 * oss — utan som läget "intern". Det kan fortfarande godkännas för hand om vi vill sälja på riktigt.
 */
export function lageAv(job: ConditionJob, record: ButikRecord | undefined, intern = false): AnnonsLage {
  /**
   * Borttagen går FÖRE allt annat, även före butikens tillstånd.
   *
   * Posten i butikslagret står kvar som utkast efter en borttagning — huvudboken stryker inga rader
   * — och "utkast" är precis det fel läget att visa: det säger att möbeln är på väg in, när den är
   * på väg ut. Att raden syns alls är hela poängen med att jobbet behålls; se jobStore.markJobRemoved.
   */
  if (job.removedAt) return "borttagen";
  if (record) {
    if (record.state === "live") return "live";
    if (record.state === "reserved") return "reserverad";
    if (record.state === "sold") return "sald";
    if (record.state === "delivered") return "levererad";
    if (record.state === "returned") return "returnerad";
  }
  // Säljaren har tryckt "Sälj med Loopa" och ingen har svarat än. Går före utkastet: en möbel som
  // redan finns som utkast i lagret men står i kön är i första hand något som väntar på oss.
  if (job.tradera?.status === "pending") return intern ? "intern" : "vantar";
  if (record) return "utkast";
  if (job.error) return "misslyckad";
  if (!job.result) return "pagaende";
  return "utan-annons";
}

function dygnMellan(fran: string | null, till: string | null): number | null {
  if (!fran) return null;
  const start = Date.parse(fran);
  const slut = till ? Date.parse(till) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(slut)) return null;
  return Math.max(0, Math.round((slut - start) / 86_400_000));
}

/**
 * Klickfrekvensen.
 *
 * Nämnaren är sidvisningar OCH listvisningar tillsammans: en möbel som visats tusen gånger i ett
 * rutnät och klickats tio gånger har en frekvens, och att räkna bara på dem som redan öppnat
 * produktsidan hade svarat på en annan fråga än den panelen ställer.
 */
function ctrAv(s: AnnonsStatistik): number | null {
  const namnare = s.visningar + s.listvisningar;
  return namnare > 0 ? s.klick / namnare : null;
}

function radAv(
  job: ConditionJob,
  record: ButikRecord | undefined,
  overstyrning: overrides.Overstyrning | undefined,
  produkt: Product | null,
  statistik: AnnonsStatistik,
  ordrar: number,
  epost: Map<string, string>,
  facebook: { marketplace: FacebookPublicationStatus | null; groupsPublished: number; groupsTotal: number } | undefined,
): AdminAnnonsRad {
  const id = loopaIdFor(job.id);
  const ownerId = ownerIdOf(job);
  const listing = listingOf(job);
  const ladder = job.priceLadder ?? null;
  const pris = job.result?.price;
  const listedAt = record?.listedAt ?? null;

  return {
    id,
    jobId: job.id,
    ownerId,
    ownerEmail: job.ownerEmail ?? (ownerId ? (epost.get(ownerId) ?? null) : null),
    createdAt: job.createdAt,
    lage: lageAv(job, record, isInternEmail(job.ownerEmail ?? (ownerId ? epost.get(ownerId) : null))),
    state: record?.state ?? null,
    /**
     * Titeln i tre steg ner: butikens projicerade titel, annonsgeneratorns rubrik, och till sist
     * märke + modell. Sista utvägen är Loopa-ID:t — en rad utan namn är fortfarande en rad som ska gå
     * att klicka på, och ett jobb som föll före generatorn har inget annat namn.
     */
    titel:
      produkt?.title ??
      listing?.result?.listing.title ??
      [job.identity?.brand, job.identity?.model].filter(Boolean).join(" ") ??
      id,
    brand: produkt?.brand ?? job.identity?.brand ?? null,
    model: produkt?.model ?? job.identity?.model ?? null,
    categorySlug: produkt?.categorySlug ?? null,
    imageUrl: produkt?.imageUrl ?? null,
    grade: job.result?.grade?.grade ?? null,
    saknas: produkt ? shopReadiness(produkt).missing : ["besiktning"],
    overstyrd: !!overstyrning,
    partner: job.saleTerms?.partner ?? job.partnerVidFilmning ?? null,
    begard: !!job.saleTerms,

    prisNu: produkt?.priceSek ?? (ladder ? Math.round(ladder.currentPrice) : null),
    prisStart: ladder ? Math.round(ladder.startPrice) : null,
    prisGolv: ladder ? Math.round(ladder.floorPrice) : null,
    prisForslag: pris?.status === "ok" && pris.default !== null ? Math.round(pris.default) : null,
    prisNy: produkt?.retailPriceSek ?? null,
    sankningar: ladder?.drops.length ?? 0,
    nextDropAt: ladder?.nextDropAt ?? null,
    prisUrFas: prisUrFas(job),

    listedAt,
    soldAt: record?.soldAt ?? null,
    soldChannel: record?.soldChannel ?? null,
    dagarUppe: dygnMellan(listedAt, record?.soldAt ?? null),

    traderaStatus: job.tradera?.status ?? null,
    traderaItemId: job.tradera?.itemId ?? null,
    blocketStatus: job.blocket?.status ?? null,
    begardAt: job.tradera?.startedAt ?? null,
    facebookMarketplaceStatus: facebook?.marketplace ?? null,
    facebookGroupsPublished: facebook?.groupsPublished ?? 0,
    facebookGroupsTotal: facebook?.groupsTotal ?? 0,

    statistik,
    ctr: ctrAv(statistik),
    ordrar,
    granskning: null,
  };
}

/**
 * Alla annonser, nyast först.
 *
 * Läser hela lagret en gång per anrop — samma val som `listAccounts` gör, och av samma skäl: det är
 * 193 filer i dag, panelen öppnas av en handfull människor, och ett index som kan bli inaktuellt är
 * en sämre affär än en läsning som tar en halv sekund.
 */
export async function listaAnnonser(): Promise<{ rader: AdminAnnonsRad[]; summering: Summering; partners: PartnerSummering[] }> {
  /**
   * De borttagna annonserna står MED i listan, och det är därför de behålls på disk.
   *
   * `listJobs` utesluter dem — det är grinden som gör en borttagning verklig i produkten (se
   * jobStore.ts). Panelen är det enda stället som ska se dem, och den frågar uttryckligen. Raden ser
   * ut som vilken annan som helst, med läget "borttagen": vi ska kunna svara på vad som hände med en
   * möbel som låg uppe i en vecka, inte bara på vad som ligger uppe nu.
   */
  const [aktiva, borttagna, records, overstyrningar, statistik, facebook] = await Promise.all([
    listJobs(),
    listRemovedJobs(),
    butikStore().all(),
    overrides.alla(),
    allStatistik(),
    // Facebook-lagret läses en gång för hela listan, som ordrarna nedan. Faller det står raderna kvar utan Facebook.
    channelSummaries().catch(() => new Map()),
  ]);
  const granskningar = await allaGranskningar();
  const epost = await epostPerKonto();
  const jobs = [...aktiva, ...borttagna].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const byId = new Map(records.map((r) => [r.id, r]));

  /**
   * Ordrarna slås upp en gång för HELA listan och inte per rad.
   *
   * `ordersForProduct` läser orderfilen; anropad i en slinga över 193 rader läser den samma fil 193
   * gånger. Skillnaden syns direkt i en panel som ska öppnas medan man pratar med en kund.
   */
  const ordrarPerId = new Map<string, number>();
  for (const order of await allOrders()) {
    ordrarPerId.set(order.productId, (ordrarPerId.get(order.productId) ?? 0) + 1);
  }

  const rader: AdminAnnonsRad[] = [];
  for (const job of jobs) {
    const id = loopaIdFor(job.id);
    const record = byId.get(id);
    const overstyrning = overstyrningar.get(id);
    const harlett = jobToProduct(job, record?.state ?? "draft");
    const produkt = harlett ? overrides.tillampaPaProdukt(harlett, overstyrning) : null;
    const g = granskningar.get(id);
    rader.push({
      ...radAv(job, record, overstyrning, produkt, statistik.get(id) ?? tomStatistik(), ordrarPerId.get(id) ?? 0, epost, facebook.get(id)),
      granskning: g ? { status: g.status, beslut: g.beslut } : null,
    });
  }

  return { rader, summering: summera(rader), partners: await partnerSummering(rader) };
}

export interface PartnerSummering {
  slug: string;
  namn: string;
  /** Hela länken, att kopiera ur panelen och skicka till partnern. */
  lank: string;
  /** Partnerns kunder säljer med 0 % provision. Falskt för en ren spårlänk (partner/partners.ts). */
  utanProvision: boolean;
  /** Besök via länken. Räknas från driftsättningen; en besökare som laddar om räknas två gånger. */
  besok: number;
  /** Möbler som filmats via länken, oavsett om de blev en annons. Borttagna räknas med. */
  filmade: number;
  /** Annonser som lagts upp via länken — "Sälj med Loopa" tryckt med partnern. Borttagna räknas med. */
  annonser: number;
  live: number;
  salda: number;
  /** Möbelpris för det som sålts via länken. */
  saltVarde: number;
}

/** En rad per partner, också för den som inte gett något än — en nolla är också ett svar. */
async function partnerSummering(rader: AdminAnnonsRad[]): Promise<PartnerSummering[]> {
  const { PARTNERS, besoksHandelse, partnerLank } = await import("./partner/partners.js");
  const global = await globalStatistik();
  return Object.values(PARTNERS).map((p) => {
    const egna = rader.filter((r) => r.partner === p.slug);
    const salda = egna.filter((r) => r.soldAt);
    return {
      slug: p.slug,
      namn: p.namn,
      lank: partnerLank(p.slug),
      utanProvision: p.utanProvision,
      besok: global[besoksHandelse(p.slug)] ?? 0,
      filmade: egna.length,
      annonser: egna.filter((r) => r.begard).length,
      live: egna.filter((r) => r.lage === "live").length,
      salda: salda.length,
      saltVarde: salda.reduce((s, r) => s + (r.prisNu ?? 0), 0),
    };
  });
}

export interface Summering {
  antal: number;
  /** Väntar på godkännande. Det tal panelen finns för att få ner till noll. */
  vantar: number;
  live: number;
  salda: number;
  utanAnnons: number;
  /** Samlat pris på det som ligger uppe just nu. */
  varde: number;
  visningar: number;
  klick: number;
  /** Median dygn uppe för det som sålts. Median och inte medel: en enda liggare drar medelvärdet. */
  medianDagarTillSald: number | null;
}

function summera(rader: AdminAnnonsRad[]): Summering {
  const salda = rader.filter((r) => r.soldAt);
  const dagar = salda.map((r) => r.dagarUppe).filter((d): d is number => d !== null).sort((a, b) => a - b);
  return {
    antal: rader.length,
    vantar: rader.filter((r) => r.lage === "vantar").length,
    live: rader.filter((r) => r.lage === "live").length,
    salda: salda.length,
    utanAnnons: rader.filter((r) => r.lage === "utan-annons" || r.lage === "misslyckad").length,
    varde: rader.filter((r) => r.lage === "live").reduce((s, r) => s + (r.prisNu ?? 0), 0),
    visningar: rader.reduce((s, r) => s + r.statistik.visningar, 0),
    klick: rader.reduce((s, r) => s + r.statistik.klick, 0),
    medianDagarTillSald: dagar.length ? dagar[Math.floor(dagar.length / 2)] : null,
  };
}

/**
 * Jobbet bakom ett Loopa-ID. Slås upp genom att räkna om id:t — samma väg som publicCard tar.
 *
 * OCH SEDAN BLAND DE BORTTAGNA. `jobByLoopaId` går via `listJobs`, som med flit inte ser dem: det är
 * grinden som gör en borttagning verklig utåt. Men panelen VISAR raden, och en rad som går att klicka
 * på måste gå att öppna — annars är "borttagen" ett läge man ser och inte kan undersöka.
 */
export async function jobbFor(loopaId: string): Promise<ConditionJob | undefined> {
  const { jobByLoopaId } = await import("./publicCard.js");
  const aktivt = await jobByLoopaId(loopaId);
  if (aktivt) return aktivt;
  const { normalizeLoopaId } = await import("./loopaId.js");
  const wanted = normalizeLoopaId(loopaId);
  if (!wanted) return undefined;
  return (await listRemovedJobs()).find((job) => loopaIdFor(job.id) === wanted);
}

/**
 * Annonsen som besiktningen skriver den, oavsett vad någon skrivit över den med.
 *
 * `adText` PLOCKAS BORT MED FLIT. Kopian från `medRattelser` bär den handskrivna texten, och
 * `composeAd` lämnar då tillbaka just den — vilket hade gjort fältets platshållare till en kopia av
 * fältets eget innehåll. Panelen ska visa det man kommer tillbaka TILL när man trycker ↺, alltså
 * den byggda texten, med övriga rättelser (rubrik, möbelstycke) pålagda.
 */
function harleddBeskrivning(rattad: ConditionJob, frakt: number): string | null {
  if (!rattad.result?.listing?.result) return null;
  return renderAdPlain(traderaAdBlocks({ ...rattad, adText: undefined }, frakt));
}

export async function annonsDetalj(loopaId: string): Promise<AdminAnnonsDetalj | null> {
  const job = await jobbFor(loopaId);
  if (!job) return null;
  const id = loopaIdFor(job.id);
  const record = (await butikStore().get(id)) ?? undefined;
  const overstyrning = (await overrides.hamta(id)) ?? undefined;
  const harlett = jobToProduct(job, record?.state ?? "draft");
  const produkt = harlett ? overrides.tillampaPaProdukt(harlett, overstyrning) : null;
  const ordrarRader = await ordersForProduct(id);
  const statistik = await statistikFor(id);
  const postnummer = await saljarensPostnummer(job);
  const epost = await epostPerKonto();
  const facebook = await listingChannelStatus(id).catch(
    (): ListingChannelStatus => ({ marketplace: null, groups: [], groupsTotal: 0, groupsPublished: 0, groupsWouldPublish: 0, groupSelection: null }),
  );

  const granskningDetalj = await hamtaGranskning(id);
  return {
    granskningDetalj,
    ...radAv(job, record, overstyrning, produkt, statistik, ordrarRader.length, epost, {
      marketplace: facebook.marketplace?.status ?? null,
      groupsPublished: facebook.groupsPublished,
      groupsTotal: facebook.groupsTotal,
    }),
    facebook,
    overstyrdAvEmail: overstyrning?.updatedBy ? (epost.get(overstyrning.updatedBy) ?? null) : null,
    produkt,
    harlett,
    overstyrning: overstyrning ?? null,
    annonstext: overrides.annonstext(job, overstyrning),
    harleddBeskrivning: harleddBeskrivning(await overrides.medRattelser(job), annonsensFrakt(job, await overrides.kategoriMedRattelse(job))),
    ladder: job.priceLadder ?? null,
    prisKanaler: kanalPrisLagen(job),
    prov: await (async () => {
      const { provForslag } = await import("./integrations/provRedigering.js");
      return { forslag: await provForslag(job), senaste: job.provRedigering ?? null };
    })().catch(() => null),
    tradera: job.tradera ?? null,
    blocket: job.blocket ?? null,
    kvarlamnadeAnnonser: job.kvarlamnadeAnnonser ?? [],
    postnummer,
    postnummerKalla: postnummer ? (normaliseraPostnummer(job.sellerPostalCode) ? "jobb" : "konto") : null,
    blocketPaket: job.tradera ? await blocketPaket(job) : null,
    kanaler: (await planAutoPublish(job)).channels,
    handelser: await butikStore().events(id),
    matningar: await handelserFor(id),
    ordrarRader,
    progress: job.progress ? { stage: job.progress.stage, pct: (job.progress as { pct?: number }).pct } : null,
    error: job.error,
    granskning: granskningDetalj ? { status: granskningDetalj.status, beslut: granskningDetalj.beslut } : null,
  };
}

// ---------------------------------------------------------------------------
// Ändringarna
// ---------------------------------------------------------------------------

export interface AndringsPatch {
  /** Rättelser av innehållet. Se butik/overrides.ts. */
  falt?: Partial<Record<overrides.OverstyrbartFalt, string | number | null>>;
  /**
   * Fält som ska sluta vara rättade och följa besiktningen igen — ETT I TAGET, till skillnad från
   * `aterstall` som kastar allt. Skickas före `falt`, så att sätta och återställa i samma anrop
   * betyder "sätt": det är den ordning en människa menar när de gör båda på samma spara.
   */
  aterstallFalt?: overrides.OverstyrbartFalt[];
  /** Nytt pris nu. Flyttar prisstegens `currentPrice` och skrivs vidare till Tradera om den ligger uppe. */
  prisNu?: number;
  /**
   * Säljarens postnummer, satt av admin. Fem siffror i valfri form; null tömmer fältet.
   *
   * Vägen för konton som saknar adress (registrerade före adressfältet, 16 september): utan ett
   * postnummer läggs annonsen inte ut på Blocket, och säljaren ska inte behöva registrera om sig för
   * att admin ska kunna skriva in fem siffror efter ett samtal.
   */
  postnummer?: string | null;
  /** Nytt spann för prisstegen. Startpris och golv måste följas åt — se makePriceLadder. */
  ladder?: { startPrice: number; floorPrice: number; weeklyDropPct?: number };
  /**
   * "Ändrat för hand": en människa har satt stegens pris på kanalen själv — Blocket när roboten är
   * av, Tradera när nycklarna saknas. Skriver kanalens kvitto (priceLadder.ts bekraftaKanalPris) så
   * att panelen slutar flagga och stegen slutar försöka. Säger ingenting om vad som faktiskt står på
   * marknadsplatsen; det är den som trycker som intygar det.
   */
  kanalPris?: { kanal: PrisKanal };
  /**
   * Tillståndsbyte: godkänn, publicera, ta ner, markera såld, levererad, returnerad, släpp reservation.
   *
   * `godkann` är kö-knappen: möbeln går ut i Butiken OCH på Tradera i samma tryck. `publicera` är
   * bara butiken, för möbler som aldrig beställts till Tradera.
   */
  lage?: "godkann" | "publicera" | "ta-ner" | "sald" | "levererad" | "returnerad" | "slapp";
  /** Kanalen försäljningen skedde i. Bara meningsfull tillsammans med lage: "sald". */
  kanal?: "butik" | "tradera";
  /**
   * Kastar alla rättelser och låter annonsen falla tillbaka på besiktningen igen.
   *
   * Egen flagga och inte "sätt varje fält till null": null betyder UTTRYCKLIGEN TOMT och är ett
   * beslut i sig — "den här möbeln har ingen känd färg". Att återställa är det motsatta beslutet,
   * att inte ha någon åsikt, och de två går inte att uttrycka med samma värde.
   */
  aterstall?: boolean;
}

export class AndringsFel extends Error {}

/**
 * Verkställer en ändring och lämnar tillbaka annonsen som den blev.
 *
 * ALLT GÅR GENOM DE BEFINTLIGA VÄGARNA. Tillståndsbytena anropar butik/store.ts, som skriver
 * huvudboken och håller det villkorade skrivandet som hindrar dubbelförsäljning; prisstegen byggs av
 * makePriceLadder, som validerar spannet på samma sätt som säljarens eget reglage. En panel som
 * skrev tillstånd rakt in i posten hade tagit sig förbi precis det skyddet — och den dagen två
 * köpare vill ha samma soffa är panelen den som förlorar.
 */
export async function andraAnnons(
  loopaId: string,
  patch: AndringsPatch,
  adminId: string | null,
): Promise<AdminAnnonsDetalj> {
  const job = await jobbFor(loopaId);
  if (!job) throw new AndringsFel("Annonsen finns inte.");
  const id = loopaIdFor(job.id);

  if (patch.aterstall) await overrides.tabort(id);

  /**
   * Bara kända fältnamn släpps igenom, precis som `satt` gör med sin patch. Kroppen kommer utifrån,
   * och en lista med godtyckliga nycklar hade betytt att panelen kan radera vad som helst ur posten.
   */
  const attAterstalla = (patch.aterstallFalt ?? []).filter((f): f is overrides.OverstyrbartFalt =>
    (overrides.OVERSTYRBARA as readonly string[]).includes(f),
  );
  if (attAterstalla.length > 0) await overrides.taBortFalt(id, attAterstalla, adminId);

  if (patch.falt && Object.keys(patch.falt).length > 0) {
    await overrides.satt(id, patch.falt, adminId);
  }

  if (patch.ladder) {
    const byggd = makePriceLadder(patch.ladder);
    if ("error" in byggd) throw new AndringsFel(byggd.error);
    /**
     * Ett nytt spann behåller det pris som redan ligger uppe.
     *
     * `makePriceLadder` sätter `currentPrice` till startpriset, vilket är rätt för en NY steg men fel
     * här: annonsen ligger på ett pris köpare redan sett, och att höja tillbaka den till startpriset
     * för att golvet justerades hade varit en prishöjning ingen bett om.
     */
    const nuvarande = job.priceLadder?.currentPrice;
    if (typeof nuvarande === "number" && nuvarande <= byggd.startPrice && nuvarande >= byggd.floorPrice) {
      byggd.currentPrice = Math.round(nuvarande);
      byggd.nextDropAt = job.priceLadder?.nextDropAt ?? null;
      byggd.drops = job.priceLadder?.drops ?? [];
    }
    job.priceLadder = byggd;
    await persist(job);
  }

  if (typeof patch.prisNu === "number") {
    await sattPris(job, patch.prisNu);
  }

  if (patch.kanalPris) {
    const kanal = patch.kanalPris.kanal;
    if (kanal !== "tradera" && kanal !== "blocket") throw new AndringsFel("Okänd kanal.");
    if (!bekraftaKanalPris(job, kanal)) {
      throw new AndringsFel("Annonsen ligger inte uppe på den kanalen, eller har ingen prissteg — det finns inget att bekräfta.");
    }
    await persist(job);
  }

  if (patch.postnummer !== undefined) {
    // Fem siffror eller ingenting. Ett halvt postnummer står utåt under möbeln som om det vore sant.
    const postnummer = patch.postnummer === null ? null : normaliseraPostnummer(patch.postnummer);
    if (patch.postnummer !== null && !postnummer) throw new AndringsFel("Postnumret ska vara fem siffror.");
    job.sellerPostalCode = postnummer;
    await persist(job);
  }

  if (patch.lage) {
    await bytLage(id, patch.lage, patch.kanal ?? "butik", adminId, job);
  }

  /**
   * Ligger annonsen ute ska marknadsplatserna visa samma sak (integrations/annonsUppdatering.ts).
   * Text, rubrik och postnummer går till alla kanaler; ett nytt pris bara till Facebook — Tradera och
   * Blocket fick det nyss av synkaKanaler. Varje kanal jämför själv mot det som ligger ute, så en
   * ändring som inte syns i annonsen rör ingenting.
   */
  const textAndrad = Boolean(patch.aterstall) || attAterstalla.length > 0 || Object.keys(patch.falt ?? {}).length > 0 || patch.postnummer !== undefined;
  const prisAndrat = typeof patch.prisNu === "number" || Boolean(patch.ladder);
  if (textAndrad || prisAndrat) {
    const { schemalaggAnnonsUppdatering } = await import("./integrations/annonsUppdatering.js");
    void schemalaggAnnonsUppdatering(job, undefined, textAndrad ? "text" : "pris");
  }

  // Butikens index är härlett och hålls i minnet i 30 sekunder. En admin som rättar en titel ska se
  // den i butiken direkt, inte efter en halv minut.
  invalidate();

  const detalj = await annonsDetalj(loopaId);
  if (!detalj) throw new AndringsFel("Annonsen försvann under ändringen.");
  return detalj;
}

/**
 * Sätter priset som ligger nu.
 *
 * Kräver en prissteg. Utan den finns inget fält att skriva i: priset kommer då ur prismotorns
 * förslag, som är en uträkning och inte ett val — att skriva över den hade betytt att panelen
 * påstår något om motorn i stället för om annonsen. Den som vill sätta ett pris på en annons utan
 * steg får skapa en steg, vilket är exakt vad `ladder` i patchen gör.
 */
async function sattPris(job: ConditionJob, pris: number): Promise<void> {
  const belopp = Math.round(pris);
  if (!Number.isFinite(belopp) || belopp < 1) throw new AndringsFel("Priset måste vara ett belopp i kronor.");
  const ladder = job.priceLadder;
  if (!ladder) throw new AndringsFel("Annonsen har ingen prissteg. Sätt ett spann först.");
  if (belopp < ladder.floorPrice) throw new AndringsFel("Priset ligger under golvet. Sänk golvet först.");

  ladder.currentPrice = belopp;
  ladder.lastError = null;
  /**
   * Klockan följer med. Ett pris på golvet stänger av den; ett pris över golvet på en annons vars
   * klocka redan gått klart startar den igen — annars hade en höjning från golvet stått stilla för
   * alltid, och säljaren fått ett pris som "sänks varje vecka" men aldrig gör det. En klocka som
   * redan går rörs inte: nästa sänkning kommer när den skulle ha kommit.
   */
  if (belopp <= ladder.floorPrice || !klockanStartad(ladder) || ladder.floorReachedAt) startaKlockan(ladder);
  await persist(job);

  /**
   * Ligger annonsen uppe någonstans ska priset dit också — till VARJE kanal.
   *
   * Ett pris som bara ändras hos oss är två priser på samma möbel, och det är köparen som upptäcker
   * det. Samma synk som den veckovisa sänkningen (priceLadder.ts synkaKanaler): Tradera genom API:t,
   * Blocket genom roboten eller "Ändrat för hand" i panelen. Här gick förut bara Tradera, och bara
   * möbelkronor utan frakt (rättat 2026-09-26); Blocket gled isär i tysthet.
   *
   * `tvinga`: adminens tryck ska försöka nu, inte vänta ut en omförsökstid från ett tidigare avslag.
   * Ett fel bokförs på kanalen och syns i panelen — det kastas inte, för priset hos oss är redan satt.
   */
  await synkaKanaler(job, {}, { tvinga: true });
}

async function bytLage(
  id: string,
  lage: NonNullable<AndringsPatch["lage"]>,
  kanal: "butik" | "tradera",
  adminId: string | null,
  job: ConditionJob,
): Promise<void> {
  const actor = { kind: "admin" as const, userId: adminId };

  /**
   * En möbel som aldrig varit i butiken får en post först.
   *
   * Utan det kan panelen inte publicera det som `syncFromJobs` hoppat över — och det är just de
   * annonserna man öppnar panelen för att göra något åt.
   */
  if (lage === "godkann") return godkann(id, job, adminId);

  if (lage === "publicera") {
    const produkt = jobToProduct(job, "draft");
    const rattat = produkt ? overrides.tillampaPaProdukt(produkt, await overrides.hamta(id)) : null;
    if (!rattat) throw new AndringsFel("Jobbet går inte att visa som en vara — det saknar besiktning eller betyg.");
    const brist = shopReadiness(rattat);
    if (!brist.ready) throw new AndringsFel(`Annonsen saknar ${brist.missing.join(", ")}.`);
    await ensureRecord(id, job.id, "loopa", rattat.listedAt);
  }

  const utfall =
    lage === "publicera" ? await publish(id, actor)
    : lage === "ta-ner" ? await unpublish(id, actor)
    : lage === "sald" ? await claimForSale(id, kanal, actor)
    : lage === "levererad" ? await markDelivered(id, actor)
    : lage === "returnerad" ? await markReturned(id, actor)
    : await release(id, actor, "Reservationen släppt av admin.");

  /**
   * Null betyder att övergången inte var tillåten FRÅN det tillstånd möbeln stod i — inte att något
   * gick sönder. Felet skrivs som det, med tillståndet i, för annars läser det som en bugg.
   */
  if (!utfall) {
    const nu = await butikStore().get(id);
    throw new AndringsFel(
      nu ? `Går inte att göra det från läget "${nu.state}".` : "Möbeln finns inte i butikslagret.",
    );
  }
}

/**
 * Godkännandet: det säljaren beställde med "Sälj med Loopa", verkställt av en admin.
 *
 * ETT TRYCK, TRE STÄLLEN, i den här ordningen:
 *
 *   1. Butiken. Posten skapas om den saknas och går till `live` genom tillståndsmaskinen — samma väg
 *      som `publicera`. Det sker synkront; när svaret kommer ligger möbeln i rutnätet. Bara en förtur
 *      (efterlysning/fortur.ts) håller den kvar som utkast, och då publicerar `syncFromJobs` den när
 *      förturen gått ut — den läser `godkand()`, inte marknadsplatsernas svar.
 *   2. Tradera. Köas i bakgrunden som förut; panelen läser `tradera.status` för utfallet.
 *   3. Blocket. Samma annons, samma bilder, men lagd av en robot i Blockets eget formulär — det finns
 *      inget API. Tar minuter i stället för sekunder och kan behöva BankID. Se integrations/blocket/.
 *
 * KANALERNA ÄR OBEROENDE, och det är hela poängen med `planAutoPublish`. Saknas Tradera-nycklarna på
 * servern går möbeln ändå ut i Butiken och på Blocket; går Blocket-roboten i väggen ligger annonsen
 * kvar på Tradera. Halv framgång är ett riktigt utfall och syns som två statusar på jobbet, inte som
 * ett gemensamt "misslyckades". Trycket avvisas bara när INGEN kanal kan ta emot annonsen — och då
 * med varje kanals eget skäl utskrivet, för det är det admin behöver för att laga något.
 *
 * ETT ANDRA TRYCK publicerar det som saknas. En kanal som redan kör eller redan ligger uppe hoppas
 * över (`alreadyRunning`), så en möbel kan inte läggas upp två gånger — men ligger den på Tradera
 * medan Blocket föll, lägger nästa tryck bara upp Blocket.
 *
 * Ett avslag från en marknadsplats tar INTE ner möbeln ur butiken: godkännandet är Loopas beslut,
 * och det står.
 */
async function godkann(id: string, job: ConditionJob, adminId: string | null): Promise<void> {
  /**
   * Beställningen måste finnas. `job.tradera` skapas av säljarens egen knapp (markTraderaPending) och
   * av ingenting annat — fältet heter Tradera av historiska skäl men betyder "säljaren har beställt
   * en publicering". Utan den är det här inte ett godkännande utan ett beslut åt någon annan.
   */
  if (!job.tradera) {
    throw new AndringsFel("Säljaren har inte tryckt \"Sälj med Loopa\" på den här annonsen.");
  }

  /**
   * Vad trycket skulle göra, kanal för kanal — INNAN något skrivs.
   *
   * Planen är också grinden: är listan tom finns det ingenting att göra, och skälet står per kanal.
   * Den prövar samma krav som säljarens knapp gjorde, eftersom underlaget kan ha ändrats sedan dess.
   */
  const plan = await planAutoPublish(job);
  if (plan.willPublish.length === 0) throw new AndringsFel(varforIngenKanal(plan.channels));

  const produkt = jobToProduct(job, "draft");
  const rattat = produkt ? overrides.tillampaPaProdukt(produkt, await overrides.hamta(id)) : null;
  if (!rattat) throw new AndringsFel("Jobbet går inte att visa som en vara — det saknar besiktning eller betyg.");
  const brist = shopReadiness(rattat);
  if (!brist.ready) throw new AndringsFel(`Annonsen saknar ${brist.missing.join(", ")}.`);

  // Stämpeln först, och skild från kanalerna: möbeln är godkänd av en människa även om varje
  // marknadsplats sedan faller. Det är den butiken läser (`godkand`).
  await markApproved(job, adminId);
  await markChannelsPublishing(job, plan.willPublish, adminId);

  /**
   * Prisstegens klocka startar HÄR, när möbeln går ut i butiken — inte först när Tradera svarat.
   *
   * Butiken är en kanal den också, och den sjönk aldrig förut: klockan startades bara av en lyckad
   * Tradera-publicering, så en möbel som låg i butiken och på Blocket stod på startpriset i evighet.
   * Startar en gång; Tradera- och Blocket-vägarna rör den inte om den redan går (armPriceLadder).
   */
  const utpris = resolveAdPrice(job);
  if (utpris) await armPriceLadder(job.id, utpris.value);

  await ensureRecord(id, job.id, "loopa", rattat.listedAt);
  const { publishBlocked } = await import("./efterlysning/fortur.js");
  const holl = await publishBlocked(id).catch(() => false);
  if (!holl) {
    // Null = redan live (eller i en affär). Det är inget fel: godkännandet gäller ändå.
    await publish(id, { kind: "admin", userId: adminId });
  } else {
    console.info(`[butik] ${id} godkänd men hålls av en förtur — publiceras när den gått ut.`);
  }

  console.info(`[godkann] ${id} läggs ut på: ${plan.willPublish.join(", ")}`);
  void runAutoPublish(job.id, plan.willPublish);

  /**
   * Facebook går genom sin egen kö. Live-övergången ovan har redan köat möbeln via `onPublished`
   * (server.ts); det här täcker fallen där `publish` inte gav någon övergång — möbeln låg redan live
   * (ett andra tryck, "Lägg ut på Facebook") — och skadar aldrig: kön vägrar dubbletter per möbel och
   * per möbel × grupp. Fire-and-forget bakom sin egen catch, som allt annat Facebook: ett fel här kan
   * inte nå godkännandet, som redan är skrivet.
   */
  if (plan.willPublish.includes("facebook") && !holl) onListingLive(id, job.id);
}

/**
 * Godkännandet utan människa — samma väg som adminens tryck, med "auto" som stämpel i stället för ett
 * användar-id, så att man i efterhand ser vilka annonser som gick ut utan att någon öppnat dem.
 * Anropas bara av autoGodkannande.ts, som har prövat flaggan och kriterierna.
 */
export async function godkannAutomatiskt(job: ConditionJob): Promise<void> {
  await godkann(loopaIdFor(job.id), job, "auto");
}

/**
 * Varför ingen kanal kan ta emot annonsen, sagt så att det går att laga.
 *
 * Raderna per kanal bor i autoPublish.ts (`beskrivKanaler`): beställningens grind skriver samma
 * lista, och två formuleringar av den hade glidit isär.
 */
function varforIngenKanal(channels: ChannelPlan[]): string {
  return `Ingen kanal kan ta emot annonsen just nu. ${beskrivKanaler(channels)}`;
}

/** Nästa steg ner, för förhandsvisningen i panelen. Ren funktion — samma som stegen själv använder. */
export { nextRung };

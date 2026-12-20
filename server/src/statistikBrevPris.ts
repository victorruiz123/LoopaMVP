/**
 * Prisförslaget i statistikbrevet: en rekommendation per möbel som säljaren godkänner eller nekar
 * med en knapp i mejlet.
 *
 * TVÅ FÖRSLAG, BÅDA INOM SÄLJARENS EGEN STEG. Brevet föreslår aldrig ett pris säljaren inte redan
 * valt: prisstegen (priceLadder.ts) har startpris, golv och takt, och förslagen flyttar bara NÄR
 * nästa steg tas.
 *
 *   "sank"   — många har tittat men ingen har sparat, skrivit eller budat sedan förra brevet, och
 *              nästa sänkning ligger mer än två dagar bort. Förslaget: ta nästa steg nu. Godkänt
 *              flyttas `nextDropAt` till nu, och prisstegens eget varv (var 15:e minut) gör
 *              sänkningen — samma väg som veckans sänkning, med omläggning, kvitto per kanal och
 *              rad i `drops`. Klockan räknar sedan en vecka från den sänkningen.
 *   "behall" — det har kommit nytt intresse (kontakter, bevakare, favoriter) och nästa sänkning är
 *              nära. Förslaget: hoppa över den. Godkänt flyttas `nextDropAt` en takt framåt.
 *
 *   "golv"   — stegen är färdig: priset har legat på säljarens lägsta pris i minst GOLV_MIN_DAGAR
 *              dagar utan bud eller kontakt. Förslaget: ett steg till, UNDER det lägsta priset —
 *              det enda förslaget som går utanför säljarens egen plan, och därför bara på säljarens
 *              uttryckliga ja. Godkänt sänks golvet till det nya priset och `nextDropAt` sätts till
 *              nu; prisstegens varv tar sedan steget ner till det nya golvet, samma väg som en vanlig
 *              sänkning, och markerar golvet nått igen. Nekat förslag kommer inte tillbaka för samma
 *              möbel på GOLV_PAUS_DAGAR dagar (se statistikBrev.ts).
 *
 * Neka ändrar ingenting; stegen går som förut. Inga förslag när det finns bud (Tradera låter inte
 * priset sänkas och ett bud är redan ett svar), när en omläggning pågår eller när stegens klocka
 * inte går.
 *
 * LÄNKARNA är signerade (HMAC över förslagets id, samma hemlighet som avregistreringen) och pekar på
 * ett sparat förslag i data/statistikbrev/prisforslag.json. GET VISAR, POST VERKSTÄLLER — samma skäl
 * som avregistreringen: säkerhetsfilter i mejlprogram öppnar länkar i förväg, och en GET som sänkte
 * priset hade sänkt det åt någon som aldrig klickat. Ett förslag beslutas en gång och gäller i
 * GILTIG_DAGAR dagar. Har priset ändrats sedan brevet (veckans sänkning hann före, admin satte ett
 * nytt) verkställs ingenting — förslaget gällde ett annat läge.
 *
 * PROVBREV bär förslag som är märkta `prov`: länkarna fungerar och visar sidan, men ingenting
 * verkställs. Ett provbrev lånar en riktig kunds möbler, och den kundens pris är inte provarens.
 */

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { DATA_DIR } from "./jobStore.js";
import type { ConditionJob, PriceLadder } from "./types.js";

export const PRISFORSLAG_VAG = "/api/butik/statistikbrev/pris";

/** Hur länge ett förslag går att godkänna. Ungefär till nästa brev; därefter gäller ett nytt läge. */
export const GILTIG_DAGAR = 7;
/** "Sänk nu" bara när nästa sänkning ligger längre bort än så — annars kommer den ändå. */
export const SANK_MIN_KVAR_MS = 2 * 86_400_000;
/** Så många nya visningar och klick som behövs för att "ingen har nappat" ska betyda något. */
export const SANK_MIN_EXPONERING = 25;
/** "Behåll" när nästa sänkning ligger inom så här många dagar. */
export const BEHALL_INOM_MS = 4 * 86_400_000;
/** Nya bevakare + favoriter som räknas som intresse, utan kontakter. */
export const BEHALL_MIN_SPARADE = 2;
/** "Golv": priset ska ha legat på lägsta priset så här länge innan brevet föreslår att gå under det. */
export const GOLV_MIN_DAGAR = 3;
/** Ett nekat golvförslag kommer inte tillbaka för samma möbel förrän efter så här många dagar. */
export const GOLV_PAUS_DAGAR = 14;
/** Lägsta pris ett golvförslag någonsin föreslår. */
export const GOLV_ABSOLUT_MIN = 50;

const ROUNDING = 10;

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------

/** Det brevet behöver veta om möbelns prissteg. Plockas ur jobbet när brevet byggs. */
export interface PrisLage {
  currentPrice: number;
  floorPrice: number;
  /** Vad annonsen lades upp med — för golvförslagets prisresa. Saknas i äldre sparade lägen. */
  startPrice?: number;
  weeklyDropPct: number;
  nextDropAt: string | null;
  floorReachedAt: string | null;
  omlaggningPagar: boolean;
}

export interface PrisRekommendation {
  typ: "sank" | "behall" | "golv";
  franPris: number;
  /** "sank"/"golv": priset efter sänkningen. "behall": priset den planerade sänkningen hade gett. */
  tillPris: number;
  /**
   * Den planerade sänkningen när förslaget gjordes. För "golv", som inte har någon planerad
   * sänkning, är det `floorReachedAt` — läget förslaget gällde, kontrolleras när säljaren svarar.
   */
  nastaSankning: string;
  /** "golv": vad annonsen lades upp med, för prisresan i brevet. */
  startPris?: number;
  /** Hela rekommendationen i en mening, för textbrevet och sidan. */
  skal: string;
  /** Bara skälet — det som står under prisraden i HTML-brevet. */
  varfor: string;
}

export interface PrisForslag extends PrisRekommendation {
  id: string;
  jobId: string;
  epost: string;
  skapad: string;
  giltigTill: string;
  prov?: boolean;
  /** För bekräftelsesidan: möbelns namn, omslag och kort, som de stod i brevet. */
  titel?: string;
  bildUrl?: string | null;
  kortUrl?: string | null;
  beslut: { val: "ja" | "nej"; at: string } | null;
}

/** Siffrorna förslaget vilar på: nya sedan förra brevet (null = okänt, räknas som 0). */
export interface NyttIntresse {
  exponering: number;
  kontakter: number;
  sparade: number;
  bud: number;
}

// ---------------------------------------------------------------------------
// Rena delar
// ---------------------------------------------------------------------------

export function prisLageFor(job: ConditionJob): PrisLage | null {
  const l: PriceLadder | null | undefined = job.priceLadder;
  if (!l || !Number.isFinite(l.currentPrice)) return null;
  return {
    currentPrice: Math.round(l.currentPrice),
    floorPrice: Math.round(l.floorPrice),
    ...(Number.isFinite(l.startPrice) ? { startPrice: Math.round(l.startPrice) } : {}),
    weeklyDropPct: l.weeklyDropPct,
    nextDropAt: l.nextDropAt,
    floorReachedAt: l.floorReachedAt,
    omlaggningPagar: Object.keys(l.omlaggning ?? {}).length > 0,
  };
}

/** Samma räkning som priceLadder.ts `nextRung` — dubblerad för att hålla brevet fritt från stegens beroenden. */
export function nastaSteg(current: number, floor: number, pct: number): number {
  if (current <= floor) return floor;
  let next = Math.round((current * (1 - pct)) / ROUNDING) * ROUNDING;
  if (next >= current) next = current - ROUNDING;
  return Math.max(floor, next);
}

function kr(n: number): string {
  return `${n.toLocaleString("sv-SE")} kr`;
}

function dag(iso: string): string {
  return new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm", day: "numeric", month: "long" });
}

/**
 * "Golv"-förslaget: ett steg under säljarens lägsta pris, i stegens egen takt. Null när priset inte
 * legat på golvet länge nog, när det finns intresse att vänta på, eller när steget blir för litet.
 */
export function golvRekommendation(lage: PrisLage, nytt: NyttIntresse, totalaBud: number, nu: Date): PrisRekommendation | null {
  if (!lage.floorReachedAt || lage.omlaggningPagar || totalaBud > 0 || nytt.bud > 0 || nytt.kontakter > 0) return null;
  if (lage.currentPrice > lage.floorPrice) return null;
  const pagatt = nu.getTime() - Date.parse(lage.floorReachedAt);
  if (!Number.isFinite(pagatt) || pagatt < GOLV_MIN_DAGAR * 86_400_000) return null;
  const till = nastaSteg(lage.currentPrice, GOLV_ABSOLUT_MIN, lage.weeklyDropPct);
  if (till >= lage.currentPrice) return null;
  const dagar = Math.floor(pagatt / 86_400_000);
  const tittat =
    nytt.exponering > 0
      ? ` ${nytt.exponering.toLocaleString("sv-SE")} ${nytt.exponering === 1 ? "person har" : "personer har"} tittat sedan förra brevet, men ingen har slagit till.`
      : "";
  const varfor =
    `Möbeln har legat på ditt lägsta pris i ${dagar} dagar.${tittat} ` +
    `Ett lite lägre pris ger annonsen ny fart och når köparna som väntat på rätt läge — och en såld möbel är värd mer än en som står kvar.`;
  return {
    typ: "golv",
    franPris: lage.currentPrice,
    tillPris: till,
    ...(lage.startPrice && lage.startPrice > lage.currentPrice ? { startPris: lage.startPrice } : {}),
    nastaSankning: lage.floorReachedAt,
    varfor,
    skal: `${varfor} Vill du gå under ditt lägsta pris och sänka till ${kr(till)}? Du bestämmer — svarar du inte ligger priset kvar på ${kr(lage.currentPrice)}.`,
  };
}

/** Rekommendationen för en möbel, eller null. Ren. */
export function prisRekommendation(lage: PrisLage | null | undefined, nytt: NyttIntresse, totalaBud: number, nu: Date): PrisRekommendation | null {
  if (lage?.floorReachedAt) return golvRekommendation(lage, nytt, totalaBud, nu);
  if (!lage || !lage.nextDropAt || lage.floorReachedAt || lage.omlaggningPagar) return null;
  if (lage.currentPrice <= lage.floorPrice || totalaBud > 0) return null;
  const kvar = Date.parse(lage.nextDropAt) - nu.getTime();
  if (!Number.isFinite(kvar)) return null;
  const till = nastaSteg(lage.currentPrice, lage.floorPrice, lage.weeklyDropPct);
  if (till >= lage.currentPrice) return null;
  const bas = { franPris: lage.currentPrice, tillPris: till, nastaSankning: lage.nextDropAt };

  const intresse = nytt.kontakter > 0 || nytt.sparade >= BEHALL_MIN_SPARADE;
  if (intresse && kvar > 0 && kvar <= BEHALL_INOM_MS) {
    const vad =
      nytt.kontakter > 0
        ? `${nytt.kontakter === 1 ? "en köpare har" : `${nytt.kontakter} köpare har`} hört av sig`
        : `${nytt.sparade} personer har sparat möbeln`;
    const varfor = `Sedan förra rapporten ${vad}. Intresset finns — då är det onödigt att sänka just nu.`;
    return {
      typ: "behall",
      ...bas,
      varfor,
      skal: `Sedan förra rapporten ${vad}. Vi rekommenderar att behålla ${kr(lage.currentPrice)} en vecka till i stället för att sänka till ${kr(till)} den ${dag(lage.nextDropAt)}.`,
    };
  }

  if (!intresse && nytt.bud === 0 && nytt.exponering >= SANK_MIN_EXPONERING && kvar > SANK_MIN_KVAR_MS) {
    const tittat = `${nytt.exponering.toLocaleString("sv-SE")} personer har tittat sedan förra rapporten, men ingen har sparat, skrivit eller budat`;
    return {
      typ: "sank",
      ...bas,
      varfor: `${tittat}. Möbeln syns — det är priset som håller köparna borta.`,
      skal: `${tittat}. Vi rekommenderar att sänka till ${kr(till)} nu i stället för den ${dag(lage.nextDropAt)}.`,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Lagret
// ---------------------------------------------------------------------------

const KATALOG = () => process.env.STATISTIK_BREV_DIR?.trim() || path.join(DATA_DIR, "statistikbrev");
const FIL = () => path.join(KATALOG(), "prisforslag.json");
/** Beslutade och utgångna förslag sparas så här länge, för felsökning. */
const BEHALL_GAMLA_MS = 60 * 86_400_000;

type Lager = Record<string, PrisForslag>;

function lasLager(): Lager {
  try {
    return existsSync(FIL()) ? (JSON.parse(readFileSync(FIL(), "utf8")) as Lager) : {};
  } catch {
    return {};
  }
}

function skrivLager(l: Lager, nu = Date.now()): void {
  for (const [id, f] of Object.entries(l)) if (nu - Date.parse(f.giltigTill) > BEHALL_GAMLA_MS) delete l[id];
  mkdirSync(KATALOG(), { recursive: true });
  const tmp = `${FIL()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(l, null, 2), "utf8");
  renameSync(tmp, FIL());
}

/** Ett nytt förslag, inte sparat. Sparas med `sparaForslag` först när brevet gått iväg. */
export function nyttForslag(
  jobId: string,
  epost: string,
  r: PrisRekommendation,
  nu: Date,
  prov = false,
  mobel: { titel?: string; bildUrl?: string | null; kortUrl?: string | null } = {},
): PrisForslag {
  return {
    ...r,
    ...(mobel.titel ? { titel: mobel.titel } : {}),
    ...(mobel.bildUrl ? { bildUrl: mobel.bildUrl } : {}),
    ...(mobel.kortUrl ? { kortUrl: mobel.kortUrl } : {}),
    id: randomUUID(),
    jobId,
    epost: epost.trim().toLowerCase(),
    skapad: nu.toISOString(),
    giltigTill: new Date(nu.getTime() + GILTIG_DAGAR * 86_400_000).toISOString(),
    ...(prov ? { prov: true } : {}),
    beslut: null,
  };
}

export function sparaForslag(forslag: PrisForslag[]): void {
  if (forslag.length === 0) return;
  const l = lasLager();
  for (const f of forslag) l[f.id] = f;
  skrivLager(l);
}

/** Har säljaren nekat ett golvförslag för möbeln de senaste GOLV_PAUS_DAGAR dagarna? Då tjatar brevet inte. */
export function golvNekatNyligen(jobId: string, nu: Date): boolean {
  const grans = nu.getTime() - GOLV_PAUS_DAGAR * 86_400_000;
  return Object.values(lasLager()).some((f) => f.jobId === jobId && f.typ === "golv" && !f.prov && f.beslut?.val === "nej" && Date.parse(f.beslut.at) > grans);
}

export function hamtaForslag(id: string): PrisForslag | null {
  return lasLager()[id] ?? null;
}

// ---------------------------------------------------------------------------
// Länkarna
// ---------------------------------------------------------------------------

function hemlighet(): string | null {
  return process.env.STATISTIK_BREV_HEMLIGHET?.trim() || process.env.MEDIA_COOKIE_SECRET?.trim() || null;
}

export function forslagToken(id: string, nyckel = hemlighet()): string | null {
  if (!nyckel) return null;
  return createHmac("sha256", nyckel).update(`prisforslag:${id}`).digest("base64url");
}

export function forslagTokenStammer(id: string, token: string, nyckel = hemlighet()): boolean {
  const ratt = forslagToken(id, nyckel);
  if (!ratt) return false;
  const a = Buffer.from(ratt);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Godkänn- och nekalänken. Null utan publik adress eller hemlighet — då visar brevet inga knappar. */
export function forslagLankar(id: string): { ja: string; nej: string } | null {
  const base = (process.env.LOOPA_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  const t = forslagToken(id);
  if (!base || !t) return null;
  const u = (val: string) => `${base}${PRISFORSLAG_VAG}?f=${encodeURIComponent(id)}&t=${t}&val=${val}`;
  return { ja: u("ja"), nej: u("nej") };
}

/** Frågan förslaget ställer, som rubrik i brevet och på sidan. */
export function forslagRubrik(r: PrisRekommendation): string {
  if (r.typ === "golv") return `Ett sista steg ner till ${kr(r.tillPris)}?`;
  return r.typ === "sank" ? `Sänk till ${kr(r.tillPris)} nu?` : `Behåll ${kr(r.franPris)} en vecka till?`;
}

/** Datum för brevet och sidan: "15 december". */
export function forslagDag(iso: string): string {
  return dag(iso);
}

/** Knapptexterna, samma i text och HTML. */
export function knappText(r: PrisRekommendation): { ja: string; nej: string } {
  if (r.typ === "golv") return { ja: `Ja, sänk till ${kr(r.tillPris)}`, nej: `Nej, behåll ${kr(r.franPris)}` };
  return r.typ === "sank" ? { ja: `Ja, sänk till ${kr(r.tillPris)}`, nej: "Nej, följ planen" } : { ja: `Ja, behåll ${kr(r.franPris)}`, nej: "Nej, sänk som planerat" };
}

// ---------------------------------------------------------------------------
// Verkställandet
// ---------------------------------------------------------------------------

export type Utfall = { ok: true; text: string } | { ok: false; text: string };

/** Beroenden som tester byter ut. */
export interface PrisBeroenden {
  getJob: (id: string) => Promise<ConditionJob | undefined>;
  persist: (job: ConditionJob) => Promise<void>;
  annonsenLever: (job: ConditionJob) => Promise<boolean>;
  intervallMs: () => number;
  /** Har möbeln bud eller är den såld på Tradera, enligt robotarnas senaste avläsning? */
  harBud: (job: ConditionJob) => Promise<boolean>;
  /** Ett kort brev till admin om säljarens beslut. Får falla utan att beslutet faller. */
  meddelaAdmin: (amne: string, text: string) => Promise<void>;
}

async function standardBeroenden(): Promise<PrisBeroenden> {
  const js = await import("./jobStore.js");
  const pl = await import("./priceLadder.js");
  return {
    getJob: js.getJob,
    persist: js.persist,
    annonsenLever: pl.annonsenLever,
    intervallMs: pl.dropIntervalMs,
    harBud: async (job) => {
      const { statistikFor } = await import("./kanalStatistik.js");
      const t = statistikFor(job, new Date()).tradera;
      return (t?.annonser ?? []).some((a) => a.aktuell && (a.bud > 0 || a.status === "Sold"));
    },
    meddelaAdmin: async (subject, body) => {
      const { adminEmails } = await import("./admin.js");
      const { sendLetter } = await import("./efterlysning/notify.js");
      for (const to of adminEmails()) await sendLetter({ to, subject, body, kind: "pris" });
    },
  };
}

let pagar = Promise.resolve();

/**
 * Verkställer säljarens svar. Ett åt gången i processen, så två klick i rad inte verkställs två
 * gånger. Förslaget bokförs som beslutat först när ändringen är sparad.
 */
export function besluta(id: string, val: "ja" | "nej", nu = new Date(), beroenden?: Partial<PrisBeroenden>): Promise<Utfall> {
  const kor = pagar.then(() => beslutaNu(id, val, nu, beroenden));
  pagar = kor.then(
    () => undefined,
    () => undefined,
  );
  return kor;
}

async function beslutaNu(id: string, val: "ja" | "nej", nu: Date, b?: Partial<PrisBeroenden>): Promise<Utfall> {
  const l = lasLager();
  const f = l[id];
  if (!f) return { ok: false, text: "Förslaget finns inte längre." };
  if (f.beslut) {
    return { ok: false, text: `Du svarade redan ${f.beslut.val === "ja" ? "ja" : "nej"} på det här förslaget (${dag(f.beslut.at)}).` };
  }
  if (nu.getTime() > Date.parse(f.giltigTill)) return { ok: false, text: "Förslaget har gått ut. Nästa brev har ett nytt, om det finns något att föreslå." };

  // Filen läses om precis före skrivningen: mellan läsningen ovan och hit kan kvällens utskick ha
  // sparat nya förslag, och att skriva tillbaka den gamla läsningen hade raderat dem — och gjort de
  // säljarnas knappar döda.
  const bokfor = () => {
    const farsk = lasLager();
    farsk[id] = { ...(farsk[id] ?? f), beslut: { val, at: nu.toISOString() } };
    skrivLager(farsk, nu.getTime());
  };

  if (f.prov) {
    bokfor();
    return { ok: true, text: "Det här var ett provbrev — ingenting har ändrats." };
  }

  if (val === "nej") {
    bokfor();
    console.info(`[statistikbrev] ${f.epost} nekade prisförslaget (${f.typ}) för ${f.jobId.slice(0, 8)}`);
    return {
      ok: true,
      text:
        f.typ === "golv"
          ? `Priset ligger kvar på ${kr(f.franPris)}, ditt lägsta pris.`
          : f.typ === "sank" ? `Priset ligger kvar på ${kr(f.franPris)} och sänks som planerat den ${dag(f.nastaSankning)}.` : `Priset sänks som planerat till ${kr(f.tillPris)} den ${dag(f.nastaSankning)}.`,
    };
  }

  const d = { ...(await standardBeroenden()), ...b };
  const job = await d.getJob(f.jobId);
  const ladder = job?.priceLadder;
  if (!job || !ladder || !(await d.annonsenLever(job))) return { ok: false, text: "Möbeln ligger inte ute längre, så det finns inget pris att ändra." };
  const sammaLage =
    f.typ === "golv"
      ? Math.round(ladder.currentPrice) === f.franPris && ladder.floorReachedAt === f.nastaSankning && f.tillPris < f.franPris
      : Math.round(ladder.currentPrice) === f.franPris && ladder.nextDropAt === f.nastaSankning && !ladder.floorReachedAt;
  if (!sammaLage) {
    return { ok: false, text: `Priset har ändrats sedan brevet (nu ${kr(Math.round(ladder.currentPrice))}), så förslaget gäller inte längre. Ingenting har ändrats.` };
  }
  if (Object.keys(ladder.omlaggning ?? {}).length > 0) return { ok: false, text: "Annonsen läggs om just nu. Försök igen om en stund." };
  // Bud som kommit efter brevet: då är en sänkning fel för säljaren (och Tradera tillåter den inte).
  if (f.typ !== "behall" && (await d.harBud(job))) {
    bokfor();
    return { ok: false, text: `Goda nyheter — det har kommit bud på Tradera sedan brevet. Vi låter priset ligga kvar på ${kr(f.franPris)}.` };
  }

  if (f.typ === "golv") {
    // Säljaren har sagt ja till ett nytt, lägre golv. Stegens varv tar steget ner till det inom en
    // kvart (nextRung landar exakt på det nya golvet) och markerar golvet nått igen.
    ladder.floorPrice = f.tillPris;
    ladder.floorReachedAt = null;
    ladder.nextDropAt = nu.toISOString();
  } else if (f.typ === "sank") {
    // Veckans sänkning, tidigarelagd: prisstegens varv tar den inom en kvart (priceLadder.ts tickPriceLadders).
    ladder.nextDropAt = nu.toISOString();
  } else {
    ladder.nextDropAt = new Date(Date.parse(f.nastaSankning) + d.intervallMs()).toISOString();
  }
  await d.persist(job);
  bokfor();
  console.info(`[statistikbrev] ${f.epost} godkände prisförslaget (${f.typ}) för ${f.jobId.slice(0, 8)}: nästa sänkning ${ladder.nextDropAt}`);
  const namn = f.titel ?? f.jobId.slice(0, 8);
  try {
    await d.meddelaAdmin(
      f.typ === "golv"
        ? `${namn}: säljaren godkände sänkning under lägsta priset till ${kr(f.tillPris)}`
        : f.typ === "sank" ? `${namn}: säljaren godkände sänkning till ${kr(f.tillPris)}` : `${namn}: säljaren behåller ${kr(f.franPris)} en vecka till`,
      [
        `${f.epost} godkände prisförslaget i statistikbrevet.`,
        "",
        f.skal,
        "",
        f.typ !== "behall" ? `Prisstegen gör sänkningen vid nästa varv (inom en kvart).${f.typ === "golv" ? ` Nytt lägsta pris: ${kr(f.tillPris)}.` : ""}` : `Nästa sänkning är flyttad till ${dag(ladder.nextDropAt!)}.`,
        f.kortUrl ? `Annonsen: ${f.kortUrl}` : `Jobb: ${f.jobId}`,
      ].join("\n"),
    );
  } catch (err) {
    console.warn(`[statistikbrev] brevet till admin om prisförslaget föll: ${err instanceof Error ? err.message : String(err)}`);
  }
  return {
    ok: true,
    text:
      f.typ !== "behall"
        ? `Klart! Priset sänks till ${kr(f.tillPris)} inom en kvart, och vi uppdaterar annonserna på marknadsplatserna åt dig strax därefter.`
        : `Klart! Priset ligger kvar på ${kr(f.franPris)}. Nästa sänkning blir den ${dag(ladder.nextDropAt)}.`,
  };
}

// ---------------------------------------------------------------------------
// Sidan
// ---------------------------------------------------------------------------

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function profilUrl(): string | null {
  const base = (process.env.LOOPA_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  return base ? `${base}/butik/profil` : null;
}

/** Sidan i Loopas egna färger, samma som brevet (statistikBrevHtml.ts). */
function sida(res: ServerResponse, status: number, rubrik: string, innehall: string): void {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  res.end(`<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(rubrik)} – Loopa</title>
<style>
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:#faf7f1;color:#14110d;line-height:1.5;-webkit-font-smoothing:antialiased}
main{max-width:480px;margin:0 auto;padding:28px 16px 48px}
.logo{font-size:28px;font-weight:800;letter-spacing:-.04em;color:#e4572e;text-decoration:none}
.kort{margin-top:24px;background:#fff;border:1px solid #e6e1d4;border-radius:20px;overflow:hidden;box-shadow:0 1px 2px rgba(20,17,13,.04),0 8px 24px rgba(20,17,13,.06)}
.kort img{display:block;width:100%;height:220px;object-fit:cover;background:#f6f2ea}
.inre{padding:22px 22px 24px}
.titel{font-size:14px;font-weight:600;color:#5c5750}
h1{font-size:26px;line-height:1.2;letter-spacing:-.02em;margin:6px 0 0;font-weight:800}
.pris{display:flex;align-items:center;gap:12px;margin:18px 0 4px;padding:14px 16px;border-radius:14px;background:#f6f2ea}
.pris .fran{font-size:17px;color:#918b81;text-decoration:line-through;white-space:nowrap}
.pris .pil{color:#918b81}
.pris .till{font-size:28px;font-weight:800;letter-spacing:-.02em;color:#e4572e;white-space:nowrap}
.pris .not{font-size:13px;line-height:1.35;color:#5c5750;margin-left:auto;text-align:right;min-width:0}
@media (max-width:400px){.pris{gap:8px;padding:12px}.pris .fran{font-size:15px}.pris .till{font-size:24px}.pris .not{font-size:12px}}
.resa{display:flex;align-items:flex-end;gap:8px;margin:18px 0 0;padding:14px 16px;border-radius:14px;background:#f6f2ea}
.steg .etikett{font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#918b81}
.steg .belopp{font-size:16px;font-weight:700;color:#5c5750;white-space:nowrap}
.steg.forbi .belopp{text-decoration:line-through;color:#918b81}
.steg.ny .etikett{color:#e4572e}
.steg.ny .belopp{font-size:26px;font-weight:800;letter-spacing:-.02em;color:#e4572e}
.led{flex:1;min-width:12px;height:2px;margin-bottom:11px;background:repeating-linear-gradient(90deg,#d8d1c2 0 4px,transparent 4px 8px)}
.lapp{display:inline-block;margin-top:10px;padding:5px 12px;border-radius:999px;background:#fbe9e2;color:#8a2f14;font-size:13px;font-weight:700}
p{margin:14px 0 0;font-size:15px;color:#3d3831}
form{margin:0}
.knappar{display:flex;flex-direction:column;gap:10px;margin-top:22px}
button,.lank{display:block;width:100%;font:inherit;font-size:16px;font-weight:700;padding:15px 22px;border-radius:999px;border:1px solid transparent;cursor:pointer;text-align:center;text-decoration:none}
.primar{background:#e4572e;color:#fff}
.primar:hover{background:#d14a23}
.sekundar{background:#fff;color:#14110d;border-color:#e6e1d4}
.sekundar:hover{background:#f6f2ea}
.fint{font-size:13px;color:#918b81;margin-top:16px;text-align:center}
.ikon{width:56px;height:56px;border-radius:28px;display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:800;margin-bottom:14px}
.ok{background:#e6f4ea;color:#1f7a43}
.stopp{background:#f6f2ea;color:#5c5750}
</style>
</head><body><main><a class="logo" href="https://loopa.nu">loopa</a>${innehall}</main></body></html>`);
}

function prisRad(f: PrisForslag): string {
  if (f.typ === "golv") {
    const pct = Math.round((1 - f.tillPris / f.franPris) * 100);
    const steg = (etikett: string, pris: string, klass: string) => `<div class="steg ${klass}"><div class="etikett">${esc(etikett)}</div><div class="belopp">${esc(pris)}</div></div>`;
    return `<div class="resa">${f.startPris ? steg("Startpris", kr(f.startPris), "forbi") + `<div class="led"></div>` : ""}${steg("Ditt lägsta", kr(f.franPris), "nu")}<div class="led"></div>${steg("Förslag", kr(f.tillPris), "ny")}</div><div class="lapp">−${pct} % · ett steg under ditt lägsta pris</div>`;
  }
  if (f.typ === "sank") {
    return `<div class="pris"><span class="fran">${esc(kr(f.franPris))}</span><span class="pil">→</span><span class="till">${esc(kr(f.tillPris))}</span><span class="not">nu i stället för<br>${esc(dag(f.nastaSankning))}</span></div>`;
  }
  return `<div class="pris"><span class="till">${esc(kr(f.franPris))}</span><span class="not">i stället för ${esc(kr(f.tillPris))}<br>den ${esc(dag(f.nastaSankning))}</span></div>`;
}

function kortHtml(f: PrisForslag | null, inre: string): string {
  const bild = f?.bildUrl ? `<img src="${esc(f.bildUrl)}" alt="${esc(f.titel ?? "")}">` : "";
  return `<div class="kort">${bild}<div class="inre">${inre}</div></div>`;
}

function efterKnappar(f: PrisForslag | null): string {
  const lankar = [
    f?.kortUrl ? `<a class="lank primar" href="${esc(f.kortUrl)}">Se annonsen</a>` : "",
    profilUrl() ? `<a class="lank sekundar" href="${esc(profilUrl()!)}">Öppna din profil</a>` : "",
  ].filter(Boolean);
  return lankar.length ? `<div class="knappar">${lankar.join("")}</div>` : "";
}

/** Resultatet: en bock när det gick, en neutral ikon när ingenting ändrades. */
function utfallSida(res: ServerResponse, status: number, f: PrisForslag | null, ok: boolean, rubrik: string, text: string): void {
  sida(
    res,
    status,
    rubrik,
    kortHtml(
      f,
      `<div class="ikon ${ok ? "ok" : "stopp"}">${ok ? "✓" : "–"}</div>${f?.titel ? `<div class="titel">${esc(f.titel)}</div>` : ""}<h1>${esc(rubrik)}</h1><p>${esc(text)}</p>${efterKnappar(f)}`,
    ),
  );
}

/** Hanterar GET (bekräftelsesidan) och POST (beslutet). Sant om vägen var vår. */
export async function hanteraPrisforslag(req: IncomingMessage, res: ServerResponse, url: URL, beroenden?: Partial<PrisBeroenden>): Promise<boolean> {
  if (url.pathname.replace(/\/+$/, "") !== PRISFORSLAG_VAG) return false;
  const id = url.searchParams.get("f") ?? "";
  const token = url.searchParams.get("t") ?? "";
  const val = url.searchParams.get("val") === "nej" ? "nej" : url.searchParams.get("val") === "ja" ? "ja" : null;
  if (!id || !val || !forslagTokenStammer(id, token)) {
    utfallSida(res, 400, null, false, "Länken fungerar inte", "Länken är ofullständig. Svara på mejlet du fick, så hjälper vi dig.");
    return true;
  }
  if (req.method === "POST") {
    req.resume();
    const f = hamtaForslag(id);
    try {
      const u = await besluta(id, val, new Date(), beroenden);
      utfallSida(res, u.ok ? 200 : 409, f, u.ok, u.ok ? (val === "ja" ? "Klart!" : "Då kör vi enligt planen") : "Ingenting ändrades", u.text.replace(/^Klart! /, ""));
    } catch (err) {
      console.warn(`[statistikbrev] prisförslaget ${id} föll: ${err instanceof Error ? err.message : String(err)}`);
      utfallSida(res, 500, f, false, "Något gick fel", "Det gick inte att spara just nu. Försök igen om en stund, eller svara på mejlet.");
    }
    return true;
  }
  if (req.method === "GET" || req.method === "HEAD") {
    const f = hamtaForslag(id);
    if (!f) {
      utfallSida(res, 404, null, false, "Förslaget finns inte längre", "Nästa brev har ett nytt förslag, om det finns något att föreslå.");
      return true;
    }
    if (f.beslut) {
      utfallSida(res, 200, f, true, "Redan besvarat", `Du svarade ${f.beslut.val === "ja" ? "ja" : "nej"} på det här förslaget den ${dag(f.beslut.at)}.`);
      return true;
    }
    // Båda svaren går att ge här — den som tryckte fel i mejlet ska inte behöva gå tillbaka.
    // Knappen säljaren tryckte på i brevet står först och är den framhävda.
    const k = knappText(f);
    const bas = `${PRISFORSLAG_VAG}?f=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`;
    const knapp = (v: "ja" | "nej", primar: boolean) =>
      `<form method="post" action="${esc(`${bas}&val=${v}`)}"><button type="submit" class="${primar ? "primar" : "sekundar"}">${esc(v === "ja" ? k.ja : k.nej)}</button></form>`;
    const knappar = val === "ja" ? knapp("ja", true) + knapp("nej", false) : knapp("nej", true) + knapp("ja", false);
    sida(
      res,
      200,
      forslagRubrik(f),
      kortHtml(
        f,
        `${f.titel ? `<div class="titel">${esc(f.titel)}</div>` : ""}<h1>${esc(forslagRubrik(f))}</h1>${prisRad(f)}<p>${esc(f.varfor ?? f.skal)}</p>
<div class="knappar">${knappar}</div>
<div class="fint">Ändringen gäller på alla marknadsplatser där möbeln ligger ute. ${f.typ === "golv" ? `Säger du ja blir ${esc(kr(f.tillPris))} ditt nya lägsta pris.` : "Lägsta priset du valt gäller alltid."}</div>`,
      ),
    );
    return true;
  }
  res.writeHead(405, { Allow: "GET, POST" });
  res.end();
  return true;
}

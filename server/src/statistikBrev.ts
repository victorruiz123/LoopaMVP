/**
 * Statistikbrevet till säljaren: hur deras möbler går på Tradera och Blocket. Utåt heter det
 * MORGONRAPPORTEN (sedan 2026-12-20) och går varje morgon: STATISTIK_BREV_DAGAR=1, STATISTIK_BREV_TID=07:00.
 *
 * SAMMA SIFFROR SOM ANNONSVYN. Ingenting läses här — brevet byggs ur robotarnas senaste avläsning
 * (kanalStatistik.ts `statistikFor`), precis som "Så går annonsen" i säljarens vy. Det som står i
 * brevet är alltså exakt det säljaren hade sett om de loggat in.
 *
 * ETT BREV PER SÄLJARE, inte per möbel. Den som har fyra möbler ute ska få ett brev med fyra
 * avsnitt, inte fyra brev samma morgon. Säljaren är `ownerEmail` på jobbet — den adress som redan
 * bär "Din möbel är såld" (butik/notiser.ts).
 *
 * "SEDAN FÖRRA BREVET". Varje skickat brev sparar sina summor per möbel i data/statistikbrev/
 * senast.json, och nästa brev visar skillnaden: "+52 visningar" säger mer än "340". Första brevet
 * har inget att jämföra med och visar bara talen.
 *
 * TAKTEN är STATISTIK_BREV_DAGAR (dagar mellan två brev till samma adress). FÖRVALET ÄR 0 = AV:
 * brevet går till riktiga kunder så fort EMAIL_PROVIDER=gmail/smtp, och det ska vara ett aktivt beslut
 * att slå på det, inte något som följer med en utrullning.
 *
 * KLOCKSLAGET är STATISTIK_BREV_TID (svensk tid, förval 07:00). `startStatistikBrev` tittar var tionde
 * minut och släpper fram brevet från klockslaget och två timmar framåt — så brevet går 18:00 och inte
 * när ett statistiksvep råkar bli klart, och en omstart 18:30 tappar inte dagens brev. Fyra dagar
 * räknas med en timmes marginal, så brevet glider inte: 18:05 i dag blir 18:00 om fyra dagar.
 * STATISTIK_BREV_FORST (ÅÅÅÅ-MM-DD) är första dagen något får skickas; före den väntar brevet.
 *
 * AVREGISTRERING: adresser i data/statistikbrev/avregistrerade.json (en JSON-lista) får inga brev.
 * Brevet bär en signerad länk och List-Unsubscribe-huvuden som lägger in adressen där — se
 * statistikBrevAvregistrering.ts. Utan LOOPA_PUBLIC_URL eller hemlighet faller brevet tillbaka på
 * "svara på mejlet", och då läggs den som svarar in för hand.
 *
 * SÅLDA MÖBLER får inga fler brev: butikens tillstånd sold/delivered/returned, eller en Tradera-
 * annons som står som Såld, tar möbeln ur brevet. Går butikslagret inte att läsa skickas ingenting
 * — hellre ett brev för sent än ett "så går annonsen" om en möbel som redan är såld.
 *
 * KUNDBREVSTAKET (notify/outbox.ts) gäller inte längre brevet (sorten "statistikbrev" är undantagen
 * sedan morgonrapporten blev daglig). Prövningen i förväg står kvar och svarar då alltid null.
 *
 * ETT BREV SOM FÖLL bokförs inte, och försöks igen vid nästa svep. Ett skickat brev bokförs direkt,
 * så en krasch mitt i körningen skickar aldrig samma brev två gånger.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DATA_DIR, listJobs } from "./jobStore.js";
import { statistikFor, summaTradera, type KanalStatistikSvar } from "./kanalStatistik.js";
import { sendLetter } from "./efterlysning/notify.js";
import { kundbrevVantarTill, type Letter } from "./notify/outbox.js";
import { avregistrerade, avregistreringsHuvuden, avregistreringsLank } from "./statistikBrevAvregistrering.js";
import type { ConditionJob } from "./types.js";
import { byggHtml } from "./statistikBrevHtml.js";
import { publicCardFor } from "./publicCard.js";
import { loopaIdFor } from "./loopaId.js";
import { forslagLankar, forslagRubrik, golvNekatNyligen, knappText, nyttForslag, prisLageFor, prisRekommendation, sparaForslag, type PrisForslag, type PrisLage } from "./statistikBrevPris.js";

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------

/** Summorna för en möbel, som de stod när ett brev skickades. Det nästa brev jämför med. */
export interface MobelSumma {
  traderaVisningar: number | null;
  traderaBevakare: number | null;
  traderaBud: number | null;
  blocketKlick: number | null;
  blocketKontakter: number | null;
  blocketFavoriter: number | null;
}

export interface Mobel {
  jobId: string;
  titel: string;
  statistik: KanalStatistikSvar;
  /** Möbelns omslag, absolut adress. Null när kortet inte är publikt eller ingen bas är satt. */
  bildUrl?: string | null;
  /** Möbelns publika kort (/c/LP-…), absolut adress. */
  kortUrl?: string | null;
  /** Prisstegens läge, för prisförslaget. Null utan steg. */
  pris?: PrisLage | null;
}

interface SenastSkickat {
  at: string;
  perMobel: Record<string, MobelSumma>;
}

type Lager = Record<string, SenastSkickat>;

// ---------------------------------------------------------------------------
// Lagret
// ---------------------------------------------------------------------------

const KATALOG = () => process.env.STATISTIK_BREV_DIR?.trim() || path.join(DATA_DIR, "statistikbrev");
const SENAST = () => path.join(KATALOG(), "senast.json");

function lasJson<T>(fil: string, tom: T): T {
  try {
    return existsSync(fil) ? (JSON.parse(readFileSync(fil, "utf8")) as T) : tom;
  } catch {
    return tom;
  }
}

function lasLager(): Lager {
  return lasJson<Lager>(SENAST(), {});
}

function skrivLager(l: Lager): void {
  mkdirSync(KATALOG(), { recursive: true });
  writeFileSync(SENAST(), JSON.stringify(l, null, 2), "utf8");
}

// ---------------------------------------------------------------------------
// Rena delar
// ---------------------------------------------------------------------------

/** Dagar mellan två brev till samma adress; 0 = av. */
export function brevDagar(): number {
  const d = Number(process.env.STATISTIK_BREV_DAGAR ?? 0);
  return Number.isFinite(d) && d > 0 ? d : 0;
}

/** Möbelns namn: annonsens rubrik, annars märke och modell, annars ett ord som ändå läser. */
export function titelFor(job: ConditionJob): string {
  const listing = job.result?.listing ?? job.listing ?? null;
  const rubrik = listing?.result?.listing.title?.trim();
  if (rubrik) return rubrik;
  const namn = [job.identity?.brand, job.identity?.model].filter(Boolean).join(" ").trim();
  return namn || "Din möbel";
}

/**
 * Traderas visningar för MÖBELN, inte för den annons som ligger ute just nu.
 *
 * När Loopa lägger om en annons (prisstegen) börjar Tradera räkna från noll på den nya, och den
 * gamla försvinner ur listan. Totalen räknas därför ur dagspunkterna: varje dags ökning läggs till,
 * och en dag då talet faller (en ny annons) läggs den nya annonsens tal till i stället. `till` ger
 * totalen som den stod vid en tidpunkt. Null utan dagspunkter. Ren.
 */
export function traderaVisningarTotalt(historik: Array<{ at: string; visningar: number }>, till?: Date): number | null {
  const h = till ? historik.filter((p) => new Date(p.at).getTime() <= till.getTime()) : historik;
  if (h.length === 0) return null;
  let summa = h[0].visningar;
  for (let i = 1; i < h.length; i++) {
    const d = h[i].visningar - h[i - 1].visningar;
    summa += d >= 0 ? d : h[i].visningar;
  }
  return summa;
}

export function summaFor(s: KanalStatistikSvar): MobelSumma {
  const t = s.tradera ? summaTradera(s.tradera.annonser) : null;
  // Dagens punkt i historiken ÄR senaste avläsningen (kanalStatistik.ts `medDagspunkt`), så totalen
  // ur historiken täcker också nuet. Saknas historik står annonsens eget tal.
  if (t && s.tradera) t.visningar = traderaVisningarTotalt(s.tradera.historik) ?? t.visningar;
  const b = s.blocket
    ? s.blocket.annonser.reduce(
        (a, x) => ({ klick: a.klick + x.klick, kontakter: a.kontakter + x.kontakter, favoriter: a.favoriter + x.favoriter }),
        { klick: 0, kontakter: 0, favoriter: 0 },
      )
    : null;
  return {
    traderaVisningar: t?.visningar ?? null,
    traderaBevakare: t?.bevakare ?? null,
    traderaBud: t?.bud ?? null,
    blocketKlick: b?.klick ?? null,
    blocketKontakter: b?.kontakter ?? null,
    blocketFavoriter: b?.favoriter ?? null,
  };
}

/**
 * Hur gamla siffror som får stå i ett brev. Robotarna läser inte alltid allt i varje svep — en
 * utgången Tradera-session eller ett avbrutet Blocket-varv lämnar förra avläsningen kvar — och ett
 * brev som visar fyra dagar gamla tal som om de vore nya är värre än ett brev utan dem.
 */
export function maxAlderMs(): number {
  const h = Number(process.env.STATISTIK_BREV_MAX_ALDER_TIMMAR ?? 72);
  return (Number.isFinite(h) && h > 0 ? h : 72) * 3_600_000;
}

/** Tar bort en kanal vars senaste avläsning är äldre än `maxAlderMs`. Ren. */
export function farskaSiffror(s: KanalStatistikSvar, nu: Date, max = maxAlderMs()): KanalStatistikSvar {
  const farsk = (at: string | undefined) => !!at && nu.getTime() - new Date(at).getTime() <= max;
  return { tradera: s.tradera && farsk(s.tradera.at) ? s.tradera : null, blocket: s.blocket && farsk(s.blocket.at) ? s.blocket : null };
}

/** Omslag och kort för brevet. Bara för jobb med publikt kort — samma regel som porten (publicCard.ts). */
export function publikaAdresser(job: ConditionJob): { bildUrl: string | null; kortUrl: string | null } {
  const base = (process.env.LOOPA_PUBLIC_URL ?? "").replace(/\/+$/, "");
  if (!base) return { bildUrl: null, kortUrl: null };
  try {
    const kort = publicCardFor(job);
    if (!kort) return { bildUrl: null, kortUrl: null };
    return { bildUrl: kort.cover ? `${base}${kort.cover.url}` : null, kortUrl: `${base}/c/${loopaIdFor(job.id)}` };
  } catch {
    return { bildUrl: null, kortUrl: null };
  }
}

/** En kanal som saknades i det här brevet behåller förra brevets tal, så nästa jämförelse blir rätt. Ren. */
export function behallForra(nu: MobelSumma, fore: MobelSumma | undefined): MobelSumma {
  if (!fore) return nu;
  const ut = { ...nu };
  for (const k of Object.keys(ut) as Array<keyof MobelSumma>) if (ut[k] === null) ut[k] = fore[k];
  return ut;
}

/** Butikens tillstånd då möbeln inte längre är till salu. */
const SALDA_LAGEN = new Set(["sold", "delivered", "returned"]);

/** Jobb-id:n och Loopa-id:n för möbler som är sålda i butikslagret. Kastar om lagret inte går att läsa. */
export async function saldaMobler(): Promise<Set<string>> {
  const { store } = await import("./butik/store.js");
  const ut = new Set<string>();
  for (const r of await store().all()) {
    if (!SALDA_LAGEN.has(r.state)) continue;
    ut.add(r.id);
    if (r.jobId) ut.add(r.jobId);
  }
  return ut;
}

/** Sant när möbeln är såld: i butikslagret, eller enligt Traderas aktuella annons. Ren. */
export function arSald(job: ConditionJob, statistik: KanalStatistikSvar, salda: Set<string>): boolean {
  if (salda.has(job.id) || salda.has(loopaIdFor(job.id))) return true;
  const t = statistik.tradera?.annonser ?? [];
  const aktuell = t.find((a) => a.aktuell) ?? null;
  return aktuell?.status === "Sold";
}

/**
 * Säljarens möbler med siffror att berätta om, grupperade på adress. Testlägesjobb, borttagna och
 * sålda hoppas över.
 */
export function grupperaPaSaljare(jobs: ConditionJob[], nu = new Date(), salda: Set<string> = new Set()): Map<string, Mobel[]> {
  const ut = new Map<string, Mobel[]>();
  for (const job of jobs) {
    const epost = job.ownerEmail?.trim().toLowerCase();
    // `testlage` finns bara på nyare jobb; läses utan att kräva att typen har fältet.
    const testlage = (job as ConditionJob & { testlage?: boolean }).testlage === true;
    if (!epost || !epost.includes("@") || testlage || job.removedAt) continue;
    const statistik = farskaSiffror(statistikFor(job, nu), nu);
    const harTradera = !!statistik.tradera && statistik.tradera.annonser.length > 0;
    const harBlocket = !!statistik.blocket && statistik.blocket.annonser.length > 0;
    if (!harTradera && !harBlocket) continue;
    if (arSald(job, statistik, salda)) continue;
    const lista = ut.get(epost) ?? [];
    lista.push({ jobId: job.id, titel: titelFor(job), statistik, pris: prisLageFor(job), ...publikaAdresser(job) });
    ut.set(epost, lista);
  }
  return ut;
}

/** Är det dags för ett nytt brev till adressen? Ren. En timmes marginal så svepets drift inte skjuter brevet ett varv. */
export function arDags(senast: string | null | undefined, nu: Date, dagar: number): boolean {
  if (dagar <= 0) return false;
  if (!senast) return true;
  return nu.getTime() - new Date(senast).getTime() >= dagar * 86_400_000 - 3_600_000;
}

/** Klockslaget brevet går, "HH:MM" i svensk tid. STATISTIK_BREV_TID, förval 07:00; ogiltigt → 07:00. */
export function brevTid(): string {
  const t = (process.env.STATISTIK_BREV_TID ?? "07:00").trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : "07:00";
}

/** "senaste dygnet" / "senaste 4 dagarna". Ren. */
export function periodText(dagar: number): string {
  return dagar === 1 ? "senaste dygnet" : `senaste ${dagar} dagarna`;
}

/** Brevets namn utåt. */
export const RAPPORT_NAMN = "Morgonrapport";

/** Så länge efter klockslaget brevet får gå: en omstart eller ett kundbrevstak ska inte tappa dagen. */
const FONSTER_MIN = 120;

function stockholmsMinut(nu: Date): number {
  const [h, m] = nu
    .toLocaleTimeString("sv-SE", { timeZone: "Europe/Stockholm", hour: "2-digit", minute: "2-digit", hour12: false })
    .split(":")
    .map(Number);
  return h * 60 + m;
}

/** Sant från brevets klockslag och två timmar framåt, svensk tid. Ren mot process.env. */
export function inomSkickfonstret(nu: Date, tid = brevTid()): boolean {
  const [h, m] = tid.split(":").map(Number);
  const fran = h * 60 + m;
  const nuMin = stockholmsMinut(nu);
  return nuMin >= fran && nuMin < Math.min(fran + FONSTER_MIN, 24 * 60);
}

/** Första dagen brev får gå (STATISTIK_BREV_FORST, ÅÅÅÅ-MM-DD), eller null. */
export function forstaDag(): string | null {
  const d = (process.env.STATISTIK_BREV_FORST ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

/** Sant när dagens datum i Stockholm har nått STATISTIK_BREV_FORST (eller den inte är satt). Ren. */
export function harStartat(nu: Date, forst = forstaDag()): boolean {
  return !forst || nu.toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" }) >= forst;
}

// ---------------------------------------------------------------------------
// "Sedan senast"
// ---------------------------------------------------------------------------

/**
 * Det brevet jämför med. `brev` = summorna i förra brevet till samma adress. `historik` = första
 * brevet, eller en möbel som inte fanns med förra gången: då räknas läget för `dagar` dagar sedan ur
 * det som redan sparas — Traderas dagspunkter och Blockets egen historik dag för dag. Säljaren ska
 * alltid se både totalen och vad som hänt på sistone, också i allra första brevet.
 */
export interface Jamforelse {
  at: string;
  kalla: "brev" | "historik";
  perMobel: Record<string, MobelSumma>;
}

function stockholmsDatum(d: Date): string {
  return d.toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });
}

const MARGINAL_MS = 86_400_000;

/**
 * Möbelns summor som de stod vid `tid`, ur historiken. Null för en kanal vars historik börjar efter
 * `tid` — då vet vi inte, och då ska brevet inte gissa. Ren.
 */
export function summaVid(m: Mobel, tid: Date): MobelSumma {
  const ut: MobelSumma = {
    traderaVisningar: null,
    traderaBevakare: null,
    traderaBud: null,
    blocketKlick: null,
    blocketKontakter: null,
    blocketFavoriter: null,
  };
  const h = m.statistik.tradera?.historik ?? [];
  // Började historiken strax efter `tid` (inom ett dygn) räknas dess första punkt som läget då: hellre
  // en jämförelse som är några timmar kort än ingen alls i första brevet.
  const grans = new Date(tid.getTime() + MARGINAL_MS);
  const fore = h.filter((p) => new Date(p.at).getTime() <= tid.getTime());
  const p = fore[fore.length - 1] ?? (h[0] && new Date(h[0].at) <= grans ? h[0] : undefined);
  if (p) {
    ut.traderaVisningar = traderaVisningarTotalt(h, new Date(p.at));
    ut.traderaBevakare = p.bevakare;
    ut.traderaBud = p.bud;
  }
  const b = m.statistik.blocket;
  if (b && b.annonser.length > 0) {
    const dag = stockholmsDatum(tid);
    const sistaKanda = stockholmsDatum(new Date(tid.getTime() + MARGINAL_MS));
    let klick = 0;
    let kontakter = 0;
    let favoriter = 0;
    let kand = true;
    for (const a of b.annonser) {
      const dagar = a.perDag ?? [];
      if (dagar.length === 0) {
        kand = false;
        break;
      }
      // Blockets historik börjar den dag annonsen lades upp. Lades den upp efter `tid` hade den
      // ingenting då — allt den har nu är nytt sedan dess.
      if (dagar[0].datum > sistaKanda) continue;
      const efter = dagar.filter((d) => d.datum > dag);
      klick += Math.max(0, a.klick - efter.reduce((n, d) => n + d.klick, 0));
      kontakter += Math.max(0, a.kontakter - efter.reduce((n, d) => n + d.chattsvar + d.mejlsvar, 0));
      const vid = dagar.filter((d) => d.datum <= dag);
      favoriter += vid[vid.length - 1]?.favoriter ?? 0;
    }
    if (kand) {
      ut.blocketKlick = klick;
      ut.blocketKontakter = kontakter;
      ut.blocketFavoriter = favoriter;
    }
  }
  return ut;
}

/** Vad brevet jämför med. Ren. */
export function jamforelseFor(mobler: Mobel[], fore: SenastSkickat | null, nu: Date, dagar: number): Jamforelse {
  const tid = fore ? new Date(fore.at) : new Date(nu.getTime() - dagar * 86_400_000);
  const perMobel: Record<string, MobelSumma> = {};
  for (const m of mobler) {
    const iBrev = fore?.perMobel[m.jobId];
    perMobel[m.jobId] = iBrev ? behallForra(iBrev, summaVid(m, tid)) : summaVid(m, tid);
  }
  return { at: tid.toISOString(), kalla: fore ? "brev" : "historik", perMobel };
}

/**
 * Förändringen i ett tal. Visningar och klick kan bara växa — är de lägre nu har annonsen lagts om
 * och börjat räkna från noll, och då är allt den nya annonsen fått nytt sedan sist. Bevakare, bud och
 * favoriter kan däremot gå ner på riktigt. Null när jämförelsen saknas. Ren.
 */
export function okning(nu: number | null, fore: number | null | undefined, vaxer: boolean): number | null {
  if (nu === null || fore === null || fore === undefined) return null;
  return vaxer && nu < fore ? nu : nu - fore;
}

const TRADERA_STATUS: Record<string, string> = { Active: "Ligger ute", Unsold: "Gick ut osåld", Sold: "Såld" };

function tal(n: number): string {
  return n.toLocaleString("sv-SE");
}

/** "340 totalt, +52 sedan 19 nov". */
function visa(nu: number, fore: number | null | undefined, vaxer: boolean, sedan: string): string {
  const d = okning(nu, fore, vaxer);
  if (d === null) return `${tal(nu)} totalt`;
  return `${tal(nu)} totalt, ${d > 0 ? "+" : d < 0 ? "−" : "±"}${tal(Math.abs(d))} sedan ${sedan}`;
}

function kortDag(iso: string): string {
  return new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm", day: "numeric", month: "short" });
}

function tidpunkt(iso: string): string {
  return new Date(iso).toLocaleString("sv-SE", {
    timeZone: "Europe/Stockholm",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function profilLank(): string | null {
  const base = (process.env.LOOPA_PUBLIC_URL ?? "").replace(/\/+$/, "");
  return base ? `${base}/butik/profil` : null;
}

/**
 * Prisförslagen för brevets möbler, ett per möbel som har något att föreslå (statistikBrevPris.ts).
 * Intresset räknas som det NYA sedan jämförelsen — samma tal som lapparna i brevet. Ren.
 */
export function prisRekommendationer(mobler: Mobel[], fore: SenastSkickat | null, nu: Date, dagar: number) {
  const jamfor = jamforelseFor(mobler, fore, nu, dagar);
  const ut = new Map<string, NonNullable<ReturnType<typeof prisRekommendation>>>();
  for (const m of mobler) {
    const s = summaFor(m.statistik);
    const f = jamfor.perMobel[m.jobId];
    const ny = (k: keyof MobelSumma, vaxer: boolean) => Math.max(0, okning(s[k], f?.[k], vaxer) ?? 0);
    const r = prisRekommendation(
      m.pris,
      {
        exponering: ny("traderaVisningar", true) + ny("blocketKlick", true),
        kontakter: ny("blocketKontakter", true),
        sparade: ny("traderaBevakare", false) + ny("blocketFavoriter", false),
        bud: ny("traderaBud", false),
      },
      s.traderaBud ?? 0,
      nu,
    );
    if (r) ut.set(m.jobId, r);
  }
  return ut;
}

/** Brevet till en säljare. Ren: allt kommer in som argument. */
export function byggBrev(
  epost: string,
  mobler: Mobel[],
  fore: SenastSkickat | null,
  fornamn: string | null = null,
  nu = new Date(),
  dagar = brevDagar() || 4,
  /** Prisförslagen per jobb-id, med id för länkarna. */
  forslag: Record<string, PrisForslag> = {},
): Letter {
  const jamfor = jamforelseFor(mobler, fore, nu, dagar);
  const sedan = kortDag(jamfor.at);
  const rader: string[] = [];
  const antal = mobler.length;
  const tradera = mobler.some((m) => m.statistik.tradera);
  const blocket = mobler.some((m) => m.statistik.blocket);
  const kanaler = tradera && blocket ? "Tradera och Blocket" : tradera ? "Tradera" : "Blocket";
  const idag = nu.toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm", weekday: "long", day: "numeric", month: "long" });
  rader.push(`${RAPPORT_NAMN.toUpperCase()} – ${idag}`, "");
  rader.push(fornamn ? `God morgon ${fornamn}!` : "God morgon!", "");
  rader.push(
    `Så här går försäljningen av ${antal === 1 ? "din möbel" : "dina möbler"} på ${kanaler}: totalt sedan annonsen lades upp, och vad som hänt ${
      fore ? `sedan förra rapporten (${tidpunkt(fore.at)})` : `${periodText(dagar).replace("senaste", "de senaste")} (sedan ${sedan})`
    }.`,
  );

  for (const m of mobler) {
    const f = jamfor.perMobel[m.jobId] ?? null;
    const s = summaFor(m.statistik);
    rader.push("", `── ${m.titel} ──`);
    if (m.kortUrl) rader.push(`Annonsen: ${m.kortUrl}`);

    const t = m.statistik.tradera;
    if (t && t.annonser.length > 0) {
      const aktuell = t.annonser.find((a) => a.aktuell) ?? t.annonser[0];
      const status = TRADERA_STATUS[aktuell.status] ?? aktuell.status;
      const pris = aktuell.prisSek !== null ? `, ${tal(aktuell.prisSek)} kr` : "";
      rader.push(`Tradera — ${status}${pris} (avläst ${tidpunkt(t.at)})`);
      rader.push(`  Visningar: ${visa(s.traderaVisningar!, f?.traderaVisningar, true, sedan)}`);
      rader.push(`  Bevakare: ${visa(s.traderaBevakare!, f?.traderaBevakare, false, sedan)}`);
      rader.push(`  Bud: ${visa(s.traderaBud!, f?.traderaBud, false, sedan)}`);
      const konv = t.annonser.some((a) => a.konversationer !== null) ? t.annonser.reduce((n, a) => n + (a.konversationer ?? 0), 0) : null;
      if (konv) rader.push(`  Köpare som skrivit: ${tal(konv)}`);
    }

    const b = m.statistik.blocket;
    if (b && b.annonser.length > 0) {
      const aktuell = b.annonser.find((a) => a.aktuell) ?? b.annonser[0];
      const kvar = aktuell.dagarKvar !== null && aktuell.dagarKvar < 30 ? ` — ${aktuell.dagarKvar} ${aktuell.dagarKvar === 1 ? "dag" : "dagar"} kvar` : "";
      rader.push(`Blocket${kvar} (avläst ${tidpunkt(b.at)})`);
      rader.push(`  Klick: ${visa(s.blocketKlick!, f?.blocketKlick, true, sedan)}`);
      rader.push(`  Kontakter: ${visa(s.blocketKontakter!, f?.blocketKontakter, true, sedan)}`);
      rader.push(`  Sparad som favorit: ${visa(s.blocketFavoriter!, f?.blocketFavoriter, false, sedan)}`);
      const besokare = b.annonser.reduce<number | null>((n, a) => (a.besokare === null ? n : (n ?? 0) + a.besokare), null);
      if (besokare !== null) rader.push(`  Besökare: ${tal(besokare)}`);
    }

    const pf = forslag[m.jobId];
    const lankar = pf ? forslagLankar(pf.id) : null;
    if (pf && lankar) {
      const k = knappText(pf);
      rader.push("", `PRISFÖRSLAG: ${forslagRubrik(pf)}`, pf.skal, `  ${k.ja}: ${lankar.ja}`, `  ${k.nej}: ${lankar.nej}`);
    }
  }

  rader.push("");
  const lank = profilLank();
  if (lank) rader.push(`Allt finns också i din profil: ${lank}`);
  const avreg = avregistreringsLank(epost);
  rader.push(
    "",
    avreg ? `Vill du inte få morgonrapporten? Avsluta här: ${avreg}` : "Vill du inte få morgonrapporten? Svara på mejlet så slutar vi skicka den.",
    "",
    "Hälsningar,",
    "Loopa",
  );

  const medForslag = mobler.filter((m) => forslag[m.jobId] && forslagLankar(forslag[m.jobId].id)).length;
  const subject =
    `${RAPPORT_NAMN}: ` +
    (antal === 1 ? `så går försäljningen av ${mobler[0].titel}` : `så går försäljningen av dina ${antal} möbler`) +
    (medForslag === 1 ? " – ett prisförslag väntar" : medForslag > 1 ? ` – ${medForslag} prisförslag väntar` : "");
  const html = byggHtml({ mobler, summor: mobler.map((m) => summaFor(m.statistik)), jamfor, dagar, kanaler, profilUrl: lank, fornamn, avregistreraUrl: avreg, nu, forslag });
  const headers = avregistreringsHuvuden(avreg);
  return { to: epost, subject, body: rader.join("\n"), html, kind: "statistikbrev", ...(avreg ? { headers } : {}) };
}

/**
 * Förnamn per adress ur profiltabellen — samma uppslag som massutskicket (utskick.ts). Går det inte
 * (ingen servicenyckel, Supabase nere) blir hälsningen "Hej!" och brevet går ändå.
 */
async function fornamnPerEpost(): Promise<Map<string, string>> {
  try {
    const { listaMottagare } = await import("./utskick.js");
    return new Map((await listaMottagare()).map((m) => [m.epost, m.fornamn]));
  } catch (err) {
    console.warn(`[statistikbrev] förnamnen gick inte att läsa: ${err instanceof Error ? err.message : String(err)}`);
    return new Map();
  }
}

// ---------------------------------------------------------------------------
// Körningen
// ---------------------------------------------------------------------------

export interface BrevUtfall {
  skickade: number;
  fel: number;
  hoppade: number;
  /** Stoppade av kundbrevstaket: ett annat kundbrev gick nyss. Försöks igen vid nästa svep. */
  vantar?: number;
  detalj: string;
  /** Saker i konfigurationen som gör brevet sämre än det borde vara. */
  varningar?: string[];
}

/** Vad som saknas i miljön för ett fullständigt brev. Ren mot process.env. */
export function konfigVarningar(): string[] {
  const v: string[] = [];
  if (!(process.env.LOOPA_PUBLIC_URL ?? "").trim()) v.push("LOOPA_PUBLIC_URL saknas: inga länkar, bilder eller avregistreringslänk i breven.");
  if (!process.env.STATISTIK_BREV_HEMLIGHET?.trim() && !process.env.MEDIA_COOKIE_SECRET?.trim())
    v.push("STATISTIK_BREV_HEMLIGHET (eller MEDIA_COOKIE_SECRET) saknas: ingen avregistreringslänk, bara \"svara på mejlet\".");
  return v;
}

const PAUS_MS = Number(process.env.STATISTIK_BREV_PAUS_MS ?? 1500);

/**
 * Sparar brevets prisförslag innan brevet går. Falskt om det inte gick — då ska brevet inte gå, för
 * knappar som leder till "förslaget finns inte" är värre än ett brev en omgång senare.
 */
function sparatForst(forslag: Record<string, PrisForslag>, till: string): boolean {
  try {
    sparaForslag(Object.values(forslag));
    return true;
  } catch (err) {
    console.warn(`[statistikbrev] prisförslagen till ${till} gick inte att spara, brevet väntar: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

let pagar: Promise<BrevUtfall> | null = null;

/**
 * Skickar brev till varje säljare som är skyldig ett.
 *
 * `tvinga` struntar i takten och tidsfönstret (för terminalen) — men aldrig i avregistreringen.
 * `forhandsgranska` returnerar breven utan att skicka eller bokföra något.
 */
export function skickaStatistikBrev(
  opt: {
    tvinga?: boolean;
    forhandsgranska?: (l: Letter) => void;
    nu?: Date;
    /**
     * Provsändning: brevet till FÖRSTA säljaren skickas till den här adressen i stället, med [PROV] i
     * ämnet, och ingenting bokförs. Ingen kund får något och nästa riktiga brev påverkas inte.
     */
    provTill?: string;
  } = {},
): Promise<BrevUtfall> {
  if (pagar) return pagar;
  pagar = (async () => {
    const nu = opt.nu ?? new Date();
    const dagar = opt.tvinga ? 1 : brevDagar();
    if (dagar === 0) return { skickade: 0, fel: 0, hoppade: 0, detalj: "Avstängt (STATISTIK_BREV_DAGAR=0)." };
    if (!opt.tvinga && !harStartat(nu)) return { skickade: 0, fel: 0, hoppade: 0, detalj: `Startar ${forstaDag()} kl. ${brevTid()}, väntar.` };
    if (!opt.tvinga && !inomSkickfonstret(nu)) return { skickade: 0, fel: 0, hoppade: 0, detalj: `Går kl. ${brevTid()} svensk tid, väntar.` };

    let salda: Set<string>;
    try {
      salda = await saldaMobler();
    } catch (err) {
      return { skickade: 0, fel: 0, hoppade: 0, detalj: `Butikslagret gick inte att läsa (${err instanceof Error ? err.message : String(err)}) — inga brev, försöker vid nästa svep.` };
    }
    let stopp: Set<string>;
    try {
      stopp = avregistrerade();
    } catch (err) {
      return { skickade: 0, fel: 0, hoppade: 0, detalj: `${err instanceof Error ? err.message : String(err)} — inga brev skickas förrän filen är lagad.` };
    }
    const varningar = konfigVarningar();
    if (varningar.length && !opt.forhandsgranska) for (const v of varningar) console.warn(`[statistikbrev] ${v}`);

    const perSaljare = grupperaPaSaljare(await listJobs(), nu, salda);
    const namn = await fornamnPerEpost();
    const lager = lasLager();
    let skickade = 0;
    let fel = 0;
    let hoppade = 0;
    let vantar = 0;

    for (const [epost, mobler] of perSaljare) {
      const fore = lager[epost] ?? null;
      if (stopp.has(epost) || (!opt.tvinga && !arDags(fore?.at, nu, dagar))) {
        hoppade++;
        continue;
      }
      // Kundbrevstaket i förväg: ett annat kundbrev gick nyss. Inte ett fel — nästa svep försöker igen.
      // Gäller inte provbrev, som inte går till kunden.
      if (!opt.provTill) {
        const oppnar = await kundbrevVantarTill(epost, "statistikbrev", nu);
        if (oppnar) {
          vantar++;
          if (opt.forhandsgranska) console.log(`\n(väntar: ${epost} fick nyss ett annat kundbrev — tidigast ${tidpunkt(oppnar)})`);
          continue;
        }
      }
      const brevdagar = brevDagar() || 4;
      const rek = prisRekommendationer(mobler, fore, nu, brevdagar);
      for (const [jobId, r] of rek) if (r.typ === "golv" && golvNekatNyligen(jobId, nu)) rek.delete(jobId);
      const forslagFor = (till: string, prov: boolean) =>
        Object.fromEntries(
          [...rek].map(([jobId, r]) => {
            const m = mobler.find((x) => x.jobId === jobId);
            return [jobId, nyttForslag(jobId, till, r, nu, prov, { titel: m?.titel, bildUrl: m?.bildUrl, kortUrl: m?.kortUrl })];
          }),
        );
      const forslag = forslagFor(epost, false);
      const brev = byggBrev(epost, mobler, fore, namn.get(epost) ?? null, nu, brevdagar, forslag);
      if (opt.provTill) {
        // Byggt för provadressen, så avregistreringslänken och List-Unsubscribe pekar på den och
        // aldrig på kunden vars möbler brevet lånar. Prisförslagen är märkta prov: länkarna visar
        // sidan men ändrar aldrig kundens pris.
        const provForslag = forslagFor(opt.provTill, true);
        const egen = byggBrev(opt.provTill, mobler, fore, namn.get(epost) ?? null, nu, brevdagar, provForslag);
        const prov = { ...egen, subject: `[PROV] ${egen.subject}`, kind: "statistikbrev-prov" };
        opt.forhandsgranska?.(prov);
        // Provbrevet går iväg på riktigt (terminalen skickar med `forhandsgranska` bara för att skriva ut
        // det), så länkarna i det ska fungera. Förslagen är märkta prov och ändrar aldrig något.
        if (!sparatForst(provForslag, opt.provTill)) return { skickade: 0, fel: 1, hoppade: 0, detalj: "Provbrevets prisförslag gick inte att spara — inget skickat." };
        const ok = await sendLetter(prov);
        return { skickade: ok ? 1 : 0, fel: ok ? 0 : 1, hoppade: 0, detalj: ok ? `Provbrev skickat till ${opt.provTill} (byggt av ${mobler.length} ${mobler.length === 1 ? "möbel" : "möbler"}).` : `Provbrevet till ${opt.provTill} föll — se loggen ovan.` };
      }
      if (opt.forhandsgranska) {
        opt.forhandsgranska(brev);
        skickade++;
        continue;
      }
      if (skickade + fel > 0 && PAUS_MS > 0) await new Promise((r) => setTimeout(r, PAUS_MS));
      // Förslagen sparas FÖRE brevet, så att knapparna fungerar i samma stund som brevet kommer fram.
      // Ett förslag i ett brev som sedan föll är ofarligt: ingen har länken, och det rensas bort.
      if (!sparatForst(forslag, epost)) {
        fel++;
        continue;
      }
      if (await sendLetter(brev)) {
        lager[epost] = { at: nu.toISOString(), perMobel: Object.fromEntries(mobler.map((m) => [m.jobId, behallForra(summaFor(m.statistik), fore?.perMobel[m.jobId])])) };
        skrivLager(lager);
        skickade++;
      } else {
        fel++;
      }
    }
    const verb = opt.forhandsgranska ? "förhandsgranskade" : "skickade";
    return {
      skickade,
      fel,
      hoppade,
      vantar,
      varningar,
      detalj: `${skickade} brev ${verb}, ${fel} föll, ${vantar} väntar på kundbrevstaket, ${hoppade} inte dags/avregistrerade (${perSaljare.size} säljare med siffror, sålda möbler borträknade).`,
    };
  })().finally(() => {
    pagar = null;
  });
  return pagar;
}

// ---------------------------------------------------------------------------
// Schemat
// ---------------------------------------------------------------------------

/**
 * Startar brevets klocka i serverprocessen. Tittar var tionde minut; `skickaStatistikBrev` avgör
 * resten (klockslag, startdag, takt per adress, avregistrering, kundbrevstak). Av när
 * STATISTIK_BREV_DAGAR är 0.
 */
export function startStatistikBrev(): void {
  if (brevDagar() === 0) {
    console.info("[statistikbrev] avstängt (STATISTIK_BREV_DAGAR=0)");
    return;
  }
  const titta = async () => {
    const nu = new Date();
    if (!harStartat(nu) || !inomSkickfonstret(nu)) return;
    try {
      const b = await skickaStatistikBrev({ nu });
      if (b.skickade || b.fel || b.vantar || /gick inte att läsa/.test(b.detalj)) console.info(`[statistikbrev] ${b.detalj}`);
    } catch (err) {
      console.warn(`[statistikbrev] föll: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  setTimeout(() => void titta(), 60_000).unref();
  setInterval(() => void titta(), 10 * 60_000).unref();
  const forst = forstaDag();
  console.info(`[statistikbrev] var ${brevDagar()}:e dag kl. ${brevTid()} svensk tid${forst ? `, första dagen ${forst}` : ""}`);
}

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
 * Neka ändrar ingenting; stegen går som förut. Inga förslag när det finns bud (Tradera låter inte
 * priset sänkas och ett bud är redan ett svar), när golvet är nått, när en omläggning pågår eller
 * när stegens klocka inte går.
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

const ROUNDING = 10;

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------

/** Det brevet behöver veta om möbelns prissteg. Plockas ur jobbet när brevet byggs. */
export interface PrisLage {
  currentPrice: number;
  floorPrice: number;
  weeklyDropPct: number;
  nextDropAt: string | null;
  floorReachedAt: string | null;
  omlaggningPagar: boolean;
}

export interface PrisRekommendation {
  typ: "sank" | "behall";
  franPris: number;
  /** "sank": priset efter sänkningen. "behall": priset den planerade sänkningen hade gett. */
  tillPris: number;
  /** Den planerade sänkningen när förslaget gjordes. */
  nastaSankning: string;
  /** En mening om varför, i klartext för säljaren. */
  skal: string;
}

export interface PrisForslag extends PrisRekommendation {
  id: string;
  jobId: string;
  epost: string;
  skapad: string;
  giltigTill: string;
  prov?: boolean;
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

/** Rekommendationen för en möbel, eller null. Ren. */
export function prisRekommendation(lage: PrisLage | null | undefined, nytt: NyttIntresse, totalaBud: number, nu: Date): PrisRekommendation | null {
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
    return {
      typ: "behall",
      ...bas,
      skal: `Sedan förra brevet ${vad}. Vi rekommenderar att behålla ${kr(lage.currentPrice)} en vecka till i stället för att sänka till ${kr(till)} den ${dag(lage.nextDropAt)}.`,
    };
  }

  if (!intresse && nytt.bud === 0 && nytt.exponering >= SANK_MIN_EXPONERING && kvar > SANK_MIN_KVAR_MS) {
    return {
      typ: "sank",
      ...bas,
      skal: `${nytt.exponering.toLocaleString("sv-SE")} har tittat sedan förra brevet, men ingen har sparat, skrivit eller budat. Vi rekommenderar att sänka till ${kr(till)} nu i stället för den ${dag(lage.nextDropAt)}.`,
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
export function nyttForslag(jobId: string, epost: string, r: PrisRekommendation, nu: Date, prov = false): PrisForslag {
  return {
    ...r,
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

/** Knapptexterna, samma i text och HTML. */
export function knappText(r: PrisRekommendation): { ja: string; nej: string } {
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
}

async function standardBeroenden(): Promise<PrisBeroenden> {
  const js = await import("./jobStore.js");
  const pl = await import("./priceLadder.js");
  return { getJob: js.getJob, persist: js.persist, annonsenLever: pl.annonsenLever, intervallMs: pl.dropIntervalMs };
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

  const bokfor = () => {
    l[id] = { ...f, beslut: { val, at: nu.toISOString() } };
    skrivLager(l, nu.getTime());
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
      text: f.typ === "sank" ? `Priset ligger kvar på ${kr(f.franPris)} och sänks som planerat den ${dag(f.nastaSankning)}.` : `Priset sänks som planerat till ${kr(f.tillPris)} den ${dag(f.nastaSankning)}.`,
    };
  }

  const d = { ...(await standardBeroenden()), ...b };
  const job = await d.getJob(f.jobId);
  const ladder = job?.priceLadder;
  if (!job || !ladder || !(await d.annonsenLever(job))) return { ok: false, text: "Möbeln ligger inte ute längre, så det finns inget pris att ändra." };
  if (Math.round(ladder.currentPrice) !== f.franPris || ladder.nextDropAt !== f.nastaSankning || ladder.floorReachedAt) {
    return { ok: false, text: `Priset har ändrats sedan brevet (nu ${kr(Math.round(ladder.currentPrice))}), så förslaget gäller inte längre. Ingenting har ändrats.` };
  }
  if (Object.keys(ladder.omlaggning ?? {}).length > 0) return { ok: false, text: "Annonsen läggs om just nu. Försök igen om en stund." };

  if (f.typ === "sank") {
    // Veckans sänkning, tidigarelagd: prisstegens varv tar den inom en kvart (priceLadder.ts tickPriceLadders).
    ladder.nextDropAt = nu.toISOString();
  } else {
    ladder.nextDropAt = new Date(Date.parse(f.nastaSankning) + d.intervallMs()).toISOString();
  }
  await d.persist(job);
  bokfor();
  console.info(`[statistikbrev] ${f.epost} godkände prisförslaget (${f.typ}) för ${f.jobId.slice(0, 8)}: nästa sänkning ${ladder.nextDropAt}`);
  return {
    ok: true,
    text:
      f.typ === "sank"
        ? `Klart! Priset sänks till ${kr(f.tillPris)} inom en kvart, på alla marknadsplatser där möbeln ligger ute.`
        : `Klart! Priset ligger kvar på ${kr(f.franPris)}. Nästa sänkning blir den ${dag(ladder.nextDropAt)}.`,
  };
}

// ---------------------------------------------------------------------------
// Sidan
// ---------------------------------------------------------------------------

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function sida(res: ServerResponse, status: number, rubrik: string, innehall: string): void {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  res.end(`<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(rubrik)} – Loopa</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:440px;margin:15vh auto;padding:0 20px;color:#14110d;background:#faf7f1;line-height:1.5}
h1{font-size:1.4rem}button{font:inherit;font-weight:700;padding:12px 22px;border-radius:999px;border:0;background:#e4572e;color:#fff;cursor:pointer}
.nej{background:#fff;color:#14110d;border:1px solid #e6e1d4}</style>
</head><body><h1>${esc(rubrik)}</h1>${innehall}</body></html>`);
}

/** Hanterar GET (bekräftelsesidan) och POST (beslutet). Sant om vägen var vår. */
export async function hanteraPrisforslag(req: IncomingMessage, res: ServerResponse, url: URL, beroenden?: Partial<PrisBeroenden>): Promise<boolean> {
  if (url.pathname.replace(/\/+$/, "") !== PRISFORSLAG_VAG) return false;
  const id = url.searchParams.get("f") ?? "";
  const token = url.searchParams.get("t") ?? "";
  const val = url.searchParams.get("val") === "nej" ? "nej" : url.searchParams.get("val") === "ja" ? "ja" : null;
  if (!id || !val || !forslagTokenStammer(id, token)) {
    sida(res, 400, "Länken fungerar inte", "<p>Länken är ofullständig. Svara på mejlet du fick, så hjälper vi dig.</p>");
    return true;
  }
  if (req.method === "POST") {
    req.resume();
    try {
      const u = await besluta(id, val, new Date(), beroenden);
      sida(res, u.ok ? 200 : 409, u.ok ? "Tack!" : "Ingenting ändrades", `<p>${esc(u.text)}</p>`);
    } catch (err) {
      console.warn(`[statistikbrev] prisförslaget ${id} föll: ${err instanceof Error ? err.message : String(err)}`);
      sida(res, 500, "Något gick fel", "<p>Det gick inte att spara just nu. Försök igen om en stund, eller svara på mejlet.</p>");
    }
    return true;
  }
  if (req.method === "GET" || req.method === "HEAD") {
    const f = hamtaForslag(id);
    if (!f) {
      sida(res, 404, "Förslaget finns inte längre", "<p>Nästa brev har ett nytt förslag, om det finns något att föreslå.</p>");
      return true;
    }
    if (f.beslut) {
      sida(res, 200, "Redan besvarat", `<p>Du svarade ${f.beslut.val === "ja" ? "ja" : "nej"} på det här förslaget den ${esc(dag(f.beslut.at))}.</p>`);
      return true;
    }
    const k = knappText(f);
    sida(
      res,
      200,
      f.typ === "sank" ? "Sänka priset nu?" : "Behålla priset en vecka till?",
      `<p>${esc(f.skal)}</p>
<form method="post"><button type="submit" class="${val === "nej" ? "nej" : ""}">${esc(val === "ja" ? k.ja : k.nej)}</button></form>`,
    );
    return true;
  }
  res.writeHead(405, { Allow: "GET, POST" });
  res.end();
  return true;
}

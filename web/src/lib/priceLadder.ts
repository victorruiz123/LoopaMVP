import { currentLang } from "./i18n";
import { prisGranser } from "./priceLimits";
import type { PriceEstimate } from "../types";

/**
 * Prisstegens räkning, klientsidan.
 *
 * Spegel av server/src/priceLadder.ts, med samma motivering som types.ts och labels.ts bär: motorn är
 * fristående och webbklienten importerar inte ur den. Skillnaden är att här RÄKNAS stegen om medan
 * säljaren drar i reglaget — förhandsvisningen måste följa fingret, och ett serveranrop per pixel är
 * inte ett alternativ. Servern räknar ändå om sitt eget svar; det här talet är en visning, inte ett
 * beslut.
 */

/** 15 % i veckan — förvalet hela funktionen är byggd kring. Säljaren kan välja en annan takt per annons. */
export const WEEKLY_DROP = 0.15;

/**
 * Takten säljaren får välja, i hela procent per vecka. Samma gränser som servern (makePriceLadder):
 * under 1 % står priset i praktiken stilla, över 50 % är ett ras ingen menar.
 */
export const WEEKLY_DROP_MIN_PCT = 1;
export const WEEKLY_DROP_MAX_PCT = 50;

/** En takt i hela procent inom gränserna. Allt annat läser som förvalet. */
export function clampWeeklyDropPct(value: number): number {
  if (!Number.isFinite(value)) return Math.round(WEEKLY_DROP * 100);
  return Math.min(WEEKLY_DROP_MAX_PCT, Math.max(WEEKLY_DROP_MIN_PCT, Math.round(value)));
}

const ROUNDING = 10;

/** Nästa steg ner. Faller alltid, stannar på golvet. */
export function nextRung(current: number, floor: number, pct: number = WEEKLY_DROP): number {
  if (current <= floor) return floor;
  let next = Math.round((current * (1 - pct)) / ROUNDING) * ROUNDING;
  if (next >= current) next = current - ROUNDING;
  return Math.max(floor, next);
}

/** Hela stegen: startpriset först, golvet sist. */
export function ladderRungs(
  start: number,
  floor: number,
  pct: number = WEEKLY_DROP,
  maxWeeks = 104,
): number[] {
  const rungs = [Math.round(start)];
  let price = rungs[0];
  while (price > floor && rungs.length <= maxWeeks) {
    price = nextRung(price, floor, pct);
    rungs.push(price);
  }
  return rungs;
}

/** Antal veckor tills golvet nås. 0 när startpriset redan ÄR golvet. */
export function weeksToFloor(start: number, floor: number, pct: number = WEEKLY_DROP): number {
  return ladderRungs(start, floor, pct).length - 1;
}

/** Avrundning till jämna tior — samma som stegen använder, så reglagen inte ger tal stegen aldrig kan nå. */
export function roundToRung(value: number): number {
  return Math.max(ROUNDING, Math.round(value / ROUNDING) * ROUNDING);
}

/**
 * Reglagens ytterlägen.
 *
 * SEDAN 2026-12-17 ÄR DE GRÄNSER, inte marginaler: högsta pris är taket (aldrig över prisets "högt", aldrig mer än 40 % över rekommenderat) och lägsta är golvet (150 kr, och 60 % av "snabb").
 * Loopa vill att möblerna blir sålda, så en säljare får inte sätta ett pris som ingen köper — och inte ett så lågt att försäljningen knappt är värd att göra. Se priceLimits.ts, som servern
 * har en identisk kopia av och som avvisar allt utanför.
 *
 * Utan ett pris att mäta mot (bara ManuellPrisplan, som inte använder det här) gäller de gamla, vida marginalerna nedan.
 */
export function ladderBounds(price: PriceEstimate): { min: number; max: number; step: number } {
  const gransen = prisGranser(price);
  if (gransen) return { min: gransen.floorMin, max: gransen.startMax, step: gransen.step };
  const mid = price.default ?? 1000;
  const low = price.low ?? Math.round(mid * 0.7);
  const high = price.high ?? Math.round(mid * 1.3);
  const min = Math.max(ROUNDING, roundToRung(low * 0.5));
  const max = Math.max(min + ROUNDING * 10, roundToRung(high * 1.3));
  return { min, max, step: max > 6000 ? 50 : ROUNDING };
}

/** Datumet skrivs på skärmens språk — "3 sep", "3 Sep", "3 sept.". En formaterare per språk. */
const DAY_FORMATS = new Map<string, Intl.DateTimeFormat>();

function day(): Intl.DateTimeFormat {
  const lang = currentLang();
  let found = DAY_FORMATS.get(lang);
  if (!found) {
    found = new Intl.DateTimeFormat(lang, { day: "numeric", month: "short" });
    DAY_FORMATS.set(lang, found);
  }
  return found;
}

/** "12 sep". Kort form — datumet står bredvid ett pris och ska inte konkurrera med det. */
export function formatDropDate(iso: string | null): string {
  if (!iso) return "–";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "–" : day().format(date);
}

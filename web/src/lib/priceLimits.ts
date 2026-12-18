/**
 * Hur högt och hur lågt säljaren får sätta sitt pris — klientsidan.
 *
 * IDENTISK SPEGEL av server/src/priceLimits.ts (där motiveringen står): webbklienten importerar inte ur servern, och servern avvisar ändå allt utanför gränserna, så reglaget ska aldrig
 * tillåta något servern säger nej till. `tests/pris-granser.test.ts` håller de två filerna lika. Inga importer med flit: filen ska gå att läsa från ett test utan webbläsaren.
 */

export const HOGT_TAK_ANDEL = 1.4;
export const GOLV_ANDEL_AV_SNABB = 0.6;
export const GOLV_MIN_KR = 150;

export interface PrisGranser {
  startMax: number;
  floorMin: number;
  step: number;
}

export interface PrisTal {
  status?: string;
  low: number | null;
  default: number | null;
  high: number | null;
}

const tio = (v: number): number => Math.max(10, Math.round(v / 10) * 10);

export function prisGranser(price: PrisTal | null | undefined): PrisGranser | null {
  if (!price || (price.status !== undefined && price.status !== "ok")) return null;
  const rek = price.default;
  if (rek === null || rek === undefined || !Number.isFinite(rek) || rek <= 0) return null;
  const low = price.low ?? rek * 0.7;
  const high = price.high ?? rek * HOGT_TAK_ANDEL;

  const grovtTak = Math.max(tio(rek), tio(Math.min(high, rek * HOGT_TAK_ANDEL)));
  const step = grovtTak > 6000 ? 50 : 10;
  const startMax = Math.max(step, Math.floor(grovtTak / step) * step);
  const floorMin = Math.min(startMax, Math.ceil(Math.max(GOLV_MIN_KR, tio(low * GOLV_ANDEL_AV_SNABB)) / step) * step);
  return { startMax, floorMin, step };
}

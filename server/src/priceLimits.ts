/**
 * Hur högt och hur lågt säljaren får sätta sitt pris (2026-12-17).
 *
 * VARFÖR. Loopa vill att möblerna blir SÅLDA. En säljare som sätter startpriset långt över vad liknande möbler annonseras för får en annons som ingen köper, och en möbel som ligger kvar är
 * ingen vinst för någon. Därför är taket hårt: startpriset får inte ligga över AI-lägets "högt" (och aldrig mer än 40 % över rekommenderat). Golvet är mjukare — vi tar emot väldigt låga priser —
 * men inte så låga att försäljningen knappt är värd att göra: Loopa tar 20 % av möbelpriset (se web/src/lib/fees.ts), så ett pris på 20 kr ger oss fyra kronor.
 *
 *   startMax = det LÄGRE av prisets "högt" och 140 % av rekommenderat (aldrig under rekommenderat)
 *   floorMin = det HÖGRE av 150 kr och 60 % av "snabb" (aldrig över startMax)
 *
 * Talen är MIN VAL, inte uppmätta: justera dem här och i web/src/lib/priceLimits.ts, som är en identisk spegel (webben läser inte ur servern, och ett test håller de två lika). De beror bara
 * på prisets tre tal, inte på miljövariabler, så att reglaget och servern aldrig kan vara oense om vad som är tillåtet.
 *
 * GÄLLER SÄLJAREN. Admin-panelen sätter prisstegen direkt via makePriceLadder och är inte begränsad: en människa på Loopa som vet något får gå förbi.
 */

/** Taket över rekommenderat, som andel. Samma tal som AI-lägets "högt" justeras till (pris.ts hogtAndel). */
export const HOGT_TAK_ANDEL = 1.4;
/** Golvet under "snabb", som andel. */
export const GOLV_ANDEL_AV_SNABB = 0.6;
/** Golvet i kronor, oavsett vad möbeln är värd. */
export const GOLV_MIN_KR = 150;

export interface PrisGranser {
  /** Högsta startpris. */
  startMax: number;
  /** Lägsta pris (golv). */
  floorMin: number;
  /** Reglagens steg: 10 kr, 50 kr över 6 000 kr. Båda gränserna ligger på stegen, så att reglaget kan nå dem. */
  step: number;
}

/** Det som behövs av ett pris: de tre talen. Strukturellt, så att både PriceEstimate och en bunt av tre tal passar. */
export interface PrisTal {
  status?: string;
  low: number | null;
  default: number | null;
  high: number | null;
}

const tio = (v: number): number => Math.max(10, Math.round(v / 10) * 10);

/** Gränserna för ett pris, eller null när det inte finns något pris att utgå från (då gäller bara de allmänna kraven i makePriceLadder). Ren funktion. */
export function prisGranser(price: PrisTal | null | undefined): PrisGranser | null {
  if (!price || (price.status !== undefined && price.status !== "ok")) return null;
  const rek = price.default;
  if (rek === null || rek === undefined || !Number.isFinite(rek) || rek <= 0) return null;
  const low = price.low ?? rek * 0.7;
  const high = price.high ?? rek * HOGT_TAK_ANDEL;

  const grovtTak = Math.max(tio(rek), tio(Math.min(high, rek * HOGT_TAK_ANDEL)));
  const step = grovtTak > 6000 ? 50 : 10;
  // Taket rundas NER och golvet UPP till reglagets steg: ett tal reglaget inte kan nå är ingen gräns, och taket får aldrig hamna över det som tillåtits.
  const startMax = Math.max(step, Math.floor(grovtTak / step) * step);
  const floorMin = Math.min(startMax, Math.ceil(Math.max(GOLV_MIN_KR, tio(low * GOLV_ANDEL_AV_SNABB)) / step) * step);
  return { startMax, floorMin, step };
}

const kr = (n: number): string => `${n.toLocaleString("sv-SE")} kr`;

/**
 * Vad som hindrar säljarens plan, eller null när den är inom gränserna. Texten är till säljaren: den säger vad som gäller och varför, och aldrig att något är "fel".
 * Ingen gräns (inget pris att utgå från) ger null.
 */
export function kontrolleraPrisplan(startPrice: number, floorPrice: number, price: PrisTal | null | undefined): string | null {
  const g = prisGranser(price);
  if (!g) return null;
  if (startPrice > g.startMax) {
    return `Högsta pris för den här möbeln är ${kr(g.startMax)}. Sätter man priset högre än så blir det sällan sålt, och vi vill att din möbel ska säljas.`;
  }
  if (floorPrice < g.floorMin) {
    return `Lägsta pris för den här möbeln är ${kr(g.floorMin)}. Går man lägre blir försäljningen knappt värd att göra.`;
  }
  return null;
}

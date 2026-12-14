/**
 * Sållningen före AI: rent kodjobb, kostar ingenting.
 *
 * Hundratals eller tusentals annonser kommer in från alla källor. AI är det dyra steget, så koden tar
 * bort allt som uppenbart är fel INNAN något betalas: slut, över taket, fel ort, förbjudna ord,
 * dubbletter och annonser som inte nämner något av det köparen sökte. Det som blir kvar (förval 150)
 * rangordnas på hur väl orden träffar, och det är den listan AI-stegen får se.
 *
 * ETT OKÄNT VÄRDE ÄR INTE ETT FEL VÄRDE. En annons utan pris eller ort stryks inte för att uppgiften
 * saknas — då hade varje källa som utelämnar den uppgiften försvunnit tyst. Den får vara kvar, och
 * AI-steget och köparen ser att uppgiften inte finns.
 *
 * SÅLLNINGEN BESLUTAR INTE VAD SOM ÄR BÄST. Den får bara ta bort det som är fel och sortera grovt.
 * "Är detta rätt soffa?" avgörs av AI-steget, som ser bilderna.
 */

import { fold } from "../butik/catalog.js";
import type { BuySpec, Listing } from "./types.js";

export interface Candidate {
  listing: Listing;
  score: number;
  /** Vilka av köparens ord som träffade. Används i motiveringen, aldrig påhittade. */
  matched: string[];
}

export interface PrefilterStats {
  considered: number;
  ended: number;
  overPrice: number;
  wrongRegion: number;
  excluded: number;
  duplicates: number;
  noMatch: number;
  kept: number;
}

export interface PrefilterResult {
  candidates: Candidate[];
  stats: PrefilterStats;
}

const STOPWORDS = new Set([
  "och", "med", "som", "till", "for", "ett", "den", "det", "att", "inte", "max", "min", "kr", "garna",
  "har", "jag", "vill", "soker", "efter", "pa", "av", "en", "i", "om", "eller", "gar", "helst", "typ",
]);

/** Ord ur köparens fria text som är värda att leta efter. */
function queryTokens(query: string): string[] {
  return fold(query)
    .split(" ")
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

/** Hela ord eller fraser — "ek" ska inte träffa "kontor". */
function containsTerm(haystack: string, term: string): boolean {
  return term.length > 0 && ` ${haystack} `.includes(` ${term} `);
}

export function prefilter(
  listings: Listing[],
  spec: BuySpec,
  opts: { limit?: number; now?: number } = {},
): PrefilterResult {
  const limit = opts.limit ?? 150;
  const now = opts.now ?? Date.now();
  const stats: PrefilterStats = {
    considered: listings.length,
    ended: 0,
    overPrice: 0,
    wrongRegion: 0,
    excluded: 0,
    duplicates: 0,
    noMatch: 0,
    kept: 0,
  };

  const models = spec.models.map(fold).filter(Boolean);
  const brands = spec.brands.map(fold).filter(Boolean);
  const keywords = spec.keywords.map(fold).filter(Boolean);
  const tokens = queryTokens(spec.query);
  const exclude = spec.excludeWords.map(fold).filter(Boolean);
  const regions = spec.regions.map(fold).filter(Boolean);
  const hasTerms = models.length + brands.length + keywords.length + tokens.length > 0;

  const scored: Candidate[] = [];

  for (const listing of listings) {
    if (listing.endsAt && new Date(listing.endsAt).getTime() <= now) {
      stats.ended++;
      continue;
    }
    if (listing.priceSek !== null) {
      if (spec.maxPriceSek !== null && listing.priceSek > spec.maxPriceSek) {
        stats.overPrice++;
        continue;
      }
      if (spec.minPriceSek !== null && listing.priceSek < spec.minPriceSek) {
        stats.overPrice++;
        continue;
      }
    }
    if (regions.length && listing.location) {
      const loc = fold(listing.location);
      if (!regions.some((r) => loc.includes(r))) {
        stats.wrongRegion++;
        continue;
      }
    }

    const title = fold(listing.title);
    const body = fold(listing.description ?? "");
    if (exclude.some((w) => containsTerm(title, w) || containsTerm(body, w))) {
      stats.excluded++;
      continue;
    }

    // Titelträff väger fullt, träff bara i beskrivningen hälften.
    let score = 0;
    const matched: string[] = [];
    const hit = (term: string, weight: number, label: string) => {
      if (containsTerm(title, term)) {
        score += weight;
        matched.push(label);
      } else if (containsTerm(body, term)) {
        score += weight / 2;
        matched.push(label);
      }
    };
    models.forEach((m, i) => hit(m, 4, spec.models[i]));
    brands.forEach((b, i) => hit(b, 3, spec.brands[i]));
    keywords.forEach((k, i) => hit(k, 1, spec.keywords[i]));
    tokens.forEach((t) => hit(t, 1, t));

    if (hasTerms && score === 0) {
      stats.noMatch++;
      continue;
    }
    // En annons utan bild kan AI-steget inte bedöma. Den får inte försvinna, men den ska inte ligga först.
    if (listing.imageUrls.length > 0) score += 0.25;

    scored.push({ listing, score, matched: [...new Set(matched)] });
  }

  const unique = dedupe(scored, stats);
  unique.sort((a, b) => b.score - a.score || (a.listing.priceSek ?? Infinity) - (b.listing.priceSek ?? Infinity));
  const candidates = unique.slice(0, limit);
  stats.kept = candidates.length;
  return { candidates, stats };
}

/**
 * Samma sak annonserad två gånger — på två sajter eller av en säljare som lagt upp den igen.
 *
 * Likhet = nästan samma ord i rubriken OCH ungefär samma pris. Bara text, aldrig bildjämförelse: vi
 * laddar inte ned bilder här. Det fångar den vanliga dubbletten (korspublicerad annons) och missar
 * den som skrivits om, vilket är rätt sida att fela på — hellre en dubblett för mycket än en
 * kandidat för lite.
 */
function dedupe(list: Candidate[], stats: PrefilterStats): Candidate[] {
  const byKey = new Map<string, Candidate>();
  for (const c of list) {
    const prev = byKey.get(c.listing.key);
    if (!prev || c.score > prev.score) byKey.set(c.listing.key, c);
  }

  // Hinkar på rubrikens längsta ord, så att vi inte jämför varje annons med alla andra.
  const buckets = new Map<string, Array<{ c: Candidate; tokens: Set<string> }>>();
  const kept: Candidate[] = [];
  const ordered = [...byKey.values()].sort((a, b) => b.score - a.score);

  for (const c of ordered) {
    // Siffror behålls även ensamma: "2-sits" och "3-sits" är olika soffor, och bara ett tecken skiljer dem åt.
    const tokens = new Set(fold(c.listing.title).split(" ").filter((t) => t.length >= 2 || /\d/.test(t)));
    const anchor = [...tokens].sort((a, b) => b.length - a.length)[0] ?? "";
    const bucket = buckets.get(anchor) ?? [];
    const isDuplicate = bucket.some((o) => similar(tokens, o.tokens) && samePrice(c.listing.priceSek, o.c.listing.priceSek));
    if (isDuplicate) {
      stats.duplicates++;
      continue;
    }
    bucket.push({ c, tokens });
    buckets.set(anchor, bucket);
    kept.push(c);
  }
  stats.duplicates += list.length - byKey.size;
  return kept;
}

function similar(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared) >= 0.8;
}

function samePrice(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= Math.max(a, b) * 0.05;
}

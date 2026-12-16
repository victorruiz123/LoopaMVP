/**
 * Hela köpsökningen i ett anrop: köpprofil → alla marknadsplatser → sållning → AI-rangordning →
 * bildgranskning → slutval med motivering.
 *
 * TRE REGLER SOM STYR FLÖDET
 *  1. En sökning dör aldrig på AI. Faller ett AI-steg, eller är budgettaket nått, går flödet vidare med
 *     kodens egen rangordning och säger det öppet i `degraded`. Köparen får hellre en sämre lista som
 *     är märkt som det än ett felmeddelande.
 *  2. Hellre "inget bra ännu" än fyllnad. Finns ingen kandidat som bildgranskningen eller texten stöder
 *     lämnas listan tom och `nothingGoodYet` sätts. Bevakningen (senare) fyller på när något dyker upp.
 *  3. Pris, plats och länk kommer ur annonsen, aldrig ur modellens svar.
 *
 * Alla beroenden (modell, källor, bildhämtning) kan bytas ut, så hela flödet testas utan nyckel och
 * utan nätverk.
 */

import { BudgetExceeded } from "./budget.js";
import { prefilter, type Candidate, type PrefilterStats } from "./prefilter.js";
import { ALL_SOURCES, runSources } from "./sources/index.js";
import type { BuySpec, Listing, SourceAdapter, SourceReport } from "./types.js";
import { fetchListingImage, type ImageFetcher } from "./ai/images.js";
import { geminiModel, type AiImage, type AiModel } from "./ai/model.js";
import {
  buildProfile,
  chooseFinal,
  fallbackSpec,
  rerank,
  reviewListing,
  type Condition,
  type FinalItem,
  type Review,
  type Verdict,
} from "./ai/stages.js";

export class HittaInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HittaInputError";
  }
}

export interface HittaInput {
  text: string;
  images?: AiImage[];
  minPriceSek?: number | null;
  maxPriceSek?: number | null;
  regions?: string[];
}

export interface HittaDeps {
  ai?: AiModel;
  sources?: SourceAdapter[];
  fetchImage?: ImageFetcher;
  now?: number;
  signal?: AbortSignal;
  /** Anropas när ett steg är klart, så att en sida kan visa framsteg. */
  onStep?: (step: StepInfo) => void;
}

export type StepId = "profil" | "kallor" | "sallning" | "textrangordning" | "bildgranskning" | "slutval";

export interface StepInfo {
  id: StepId;
  ok: boolean;
  ms: number;
  note: string | null;
  costSek: number;
}

export interface HittaPick {
  rank: number;
  listing: Listing;
  motivation: string;
  caveat: string | null;
  /** true om motiveringen skrevs av AI; false om den är kodens egen sammanställning av fakta. */
  aiMotivation: boolean;
  verdict: Verdict | null;
  identified: string | null;
  condition: Condition | null;
  conditionNote: string | null;
  redFlags: string[];
  textScore: number | null;
  matched: string[];
}

export interface HittaResult {
  spec: BuySpec;
  wanted: string;
  /** Satt (och inget söktes) om önskemålet var för vagt. */
  clarification: string | null;
  sources: SourceReport[];
  stats: PrefilterStats | null;
  totalListings: number;
  reviewed: number;
  picks: HittaPick[];
  nothingGoodYet: boolean;
  summary: string;
  steps: StepInfo[];
  /** Det som inte kunde göras fullt ut, på svenska och avsett för köparen. */
  degraded: string[];
  costSek: number;
  ms: number;
}

const intEnv = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

const VERDICT_RANK: Record<Verdict, number> = { ratt: 0, troligen: 1, osakert: 3, fel: 9 };

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function why(err: unknown): string {
  if (err instanceof BudgetExceeded) return "testbudgeten för AI är slut";
  const m = err instanceof Error ? err.message : String(err);
  if (/GEMINI_API_KEY/.test(m)) return "ingen AI-nyckel är inställd";
  return m.replace(/\s+/g, " ").slice(0, 120);
}

const price = (p: number | null) => (p === null ? "pris saknas" : `${p} kr`);

/** Kodens egen motivering när AI inte kunde skriva en: bara fakta ur annonsen och sållningen. */
function factMotivation(c: Candidate, review: Review | null): string {
  const l = c.listing;
  const parts = [`${price(l.priceSek)} hos ${l.source}`];
  if (c.matched.length) parts.push(`träffar på ${c.matched.slice(0, 4).join(", ")}`);
  if (review?.identified) parts.push(`bilderna visar: ${review.identified}`);
  return parts.join(" · ") + ".";
}

export async function hitta(input: HittaInput, deps: HittaDeps = {}): Promise<HittaResult> {
  const startedAt = Date.now();
  const text = (input.text ?? "").trim().slice(0, 1500);
  const referenceImages = (input.images ?? []).slice(0, 4);
  if (!text && referenceImages.length === 0) throw new HittaInputError("Beskriv vad du söker eller ladda upp en bild.");

  const minPriceSek = input.minPriceSek ?? null;
  const maxPriceSek = input.maxPriceSek ?? null;
  if (minPriceSek !== null && maxPriceSek !== null && minPriceSek > maxPriceSek) {
    throw new HittaInputError("Lägsta priset kan inte vara högre än högsta priset.");
  }
  const regions = input.regions ?? [];

  const ai = deps.ai ?? geminiModel();
  const fetchImage = deps.fetchImage ?? fetchListingImage;
  const steps: StepInfo[] = [];
  const degraded: string[] = [];
  let costSek = 0;

  const finish = (id: StepId, t0: number, ok: boolean, note: string | null, stepCost: number): void => {
    const step: StepInfo = { id, ok, ms: Date.now() - t0, note, costSek: stepCost };
    steps.push(step);
    costSek += stepCost;
    deps.onStep?.(step);
  };

  // 1. Köpprofil
  let spec = fallbackSpec({ text, minPriceSek, maxPriceSek, regions });
  let wanted = text;
  let clarification: string | null = null;
  {
    const t0 = Date.now();
    try {
      const p = await buildProfile({ text, referenceImages, minPriceSek, maxPriceSek, regions }, ai);
      spec = p.spec;
      wanted = p.wanted;
      clarification = p.clarification;
      finish("profil", t0, true, null, p.costSek);
    } catch (err) {
      finish("profil", t0, false, why(err), 0);
      degraded.push(`Din beskrivning tolkades inte av AI (${why(err)}), så sökningen använder dina egna ord.`);
    }
  }

  const searchable = spec.brands.length + spec.models.length + spec.keywords.length + (spec.searchPhrases?.length ?? 0) > 0 || spec.query.length > 0;
  if (!searchable) {
    return {
      spec, wanted, clarification: clarification ?? "Skriv några ord om vad du söker, så kan jag leta.",
      sources: [], stats: null, totalListings: 0, reviewed: 0, picks: [], nothingGoodYet: true,
      summary: "", steps, degraded, costSek, ms: Date.now() - startedAt,
    };
  }

  // 2. Alla marknadsplatser
  let listings: Listing[] = [];
  let sources: SourceReport[] = [];
  {
    const t0 = Date.now();
    const run = await runSources(spec, deps.sources ?? ALL_SOURCES);
    listings = run.listings;
    sources = run.reports;
    const ok = sources.filter((r) => r.status === "ok").length;
    finish("kallor", t0, ok > 0, `${ok} av ${sources.length} källor svarade, ${listings.length} annonser`, 0);
    if (ok === 0) degraded.push("Ingen marknadsplats svarade just nu. Försök igen om en stund.");
  }

  // 3. Sållning
  const { candidates, stats } = (() => {
    const t0 = Date.now();
    const r = prefilter(listings, spec, { limit: intEnv("HITTA_RERANK_LIMIT", 150), now: deps.now });
    finish("sallning", t0, true, `${r.stats.considered} → ${r.stats.kept}`, 0);
    return r;
  })();

  const base = {
    spec, wanted, clarification, sources, stats, totalListings: listings.length,
  };
  if (candidates.length === 0) {
    return {
      ...base, reviewed: 0, picks: [], nothingGoodYet: true,
      summary: listings.length === 0 ? "Inga annonser hittades just nu." : "Ingen av annonserna matchade ditt önskemål och din prisgräns.",
      steps, degraded, costSek, ms: Date.now() - startedAt,
    };
  }

  // 4. Textrangordning
  let textScores: Map<number, number> | null = null;
  {
    const t0 = Date.now();
    try {
      const r = await rerank(candidates, wanted, spec, ai);
      textScores = r.scores;
      finish("textrangordning", t0, true, `${r.scores.size} poängsatta`, r.costSek);
    } catch (err) {
      finish("textrangordning", t0, false, why(err), 0);
      degraded.push(`AI-rangordningen på texten hoppades över (${why(err)}). Listan är sorterad av koden.`);
    }
  }

  const ranked = candidates
    .map((c, i) => ({ c, n: i + 1, textScore: textScores ? (textScores.get(i + 1) ?? 0) : null }))
    .sort((a, b) => (b.textScore ?? 0) - (a.textScore ?? 0) || b.c.score - a.c.score);
  const reviewCount = intEnv("HITTA_REVIEW_COUNT", 20);
  const minText = 3;
  let toReview = ranked.filter((r) => r.textScore === null || r.textScore >= minText).slice(0, reviewCount);
  if (toReview.length === 0) toReview = ranked.slice(0, Math.min(5, ranked.length));

  // 5. Bildgranskning
  const reviews = new Map<number, Review>();
  const reviewOff = process.env.HITTA_IMAGE_REVIEW === "0";
  if (reviewOff) {
    degraded.push("Bildgranskningen är avstängd, så förslagen bygger på annonsernas text.");
  } else {
    const t0 = Date.now();
    let stepCost = 0;
    let failed = 0;
    let budgetOut = false;
    await mapLimit(toReview, intEnv("HITTA_REVIEW_CONCURRENCY", 8), async (item) => {
      if (budgetOut || deps.signal?.aborted) return;
      try {
        const r = await reviewListing(item.c, { wanted, spec, reference: referenceImages }, ai, fetchImage, deps.signal);
        stepCost += r.costSek;
        reviews.set(item.n, r.review);
      } catch (err) {
        failed++;
        if (err instanceof BudgetExceeded) budgetOut = true;
      }
    });
    finish("bildgranskning", t0, reviews.size > 0, `${reviews.size} av ${toReview.length} granskade`, stepCost);
    if (budgetOut) degraded.push("Testbudgeten för AI tog slut mitt i bildgranskningen. Bara en del av förslagen har granskats på bild.");
    else if (failed > 0) degraded.push(`${failed} av ${toReview.length} annonser kunde inte bildgranskas.`);
  }

  // 6. Slutval
  const finalItems: FinalItem[] = toReview
    .map((r) => ({ n: r.n, candidate: r.c, textScore: r.textScore, review: reviews.get(r.n) ?? null }))
    .filter((it) => it.review?.verdict !== "fel")
    .sort(
      (a, b) =>
        (a.review ? VERDICT_RANK[a.review.verdict] : 2) - (b.review ? VERDICT_RANK[b.review.verdict] : 2) ||
        (b.textScore ?? 0) - (a.textScore ?? 0) ||
        b.candidate.score - a.candidate.score,
    )
    .slice(0, 12);

  const toPick = (rank: number, it: FinalItem, motivation: string, caveat: string | null, aiMotivation: boolean): HittaPick => ({
    rank,
    listing: it.candidate.listing,
    motivation,
    caveat,
    aiMotivation,
    verdict: it.review?.verdict ?? null,
    identified: it.review?.identified || null,
    condition: it.review?.condition ?? null,
    conditionNote: it.review?.conditionNote || null,
    redFlags: it.review?.redFlags ?? [],
    textScore: it.textScore,
    matched: it.candidate.matched,
  });

  let picks: HittaPick[] = [];
  let summary = "";
  let nothingGoodYet = false;

  if (finalItems.length === 0) {
    nothingGoodYet = true;
    summary = "Ingen av kandidaterna höll måttet efter granskningen. Prova att bredda sökningen eller höja prisgränsen.";
  } else {
    const t0 = Date.now();
    try {
      const f = await chooseFinal(finalItems, wanted, spec, ai);
      const byN = new Map(finalItems.map((it) => [it.n, it]));
      picks = f.picks.map((p, i) => toPick(i + 1, byN.get(p.n)!, p.motivation, p.caveat, true));
      summary = f.summary;
      nothingGoodYet = f.nothingGoodYet;
      finish("slutval", t0, true, `${picks.length} valda`, f.costSek);
    } catch (err) {
      finish("slutval", t0, false, why(err), 0);
      degraded.push(`AI-motiveringen hoppades över (${why(err)}). Förslagen nedan är kodens egen rangordning.`);
      // Utan modellens omdöme visas bara det koden kan stå för: granskat som rätt eller troligen, eller — utan bildgranskning — bäst textträff.
      const usable = finalItems.filter((it) => (it.review ? it.review.verdict === "ratt" || it.review.verdict === "troligen" : true));
      picks = usable.slice(0, 5).map((it, i) => toPick(i + 1, it, factMotivation(it.candidate, it.review), null, false));
      nothingGoodYet = picks.length === 0;
      summary = picks.length ? "" : "Ingen kandidat kunde bekräftas.";
    }
  }

  return {
    ...base,
    reviewed: reviews.size,
    picks,
    nothingGoodYet,
    summary,
    steps,
    degraded,
    costSek,
    ms: Date.now() - startedAt,
  };
}

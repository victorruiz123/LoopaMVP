import type {
  ConditionResult,
  Damage,
  DamageType,
  FurnitureIdentity,
  PriceDamageLine,
  PriceEstimate,
  Severity,
} from "./types.js";
import { damageStands } from "./pipeline/grade.js";
import { kanVaraStol, prisForAntalStolar, styckprisForStol } from "./stolPris.js";
import { getJob, getJobSync, persist } from "./jobStore.js";
import { AiPrisFel, type AiPris } from "./serpapi/pris.js";
import { hamtaPris, type PrisSvar } from "./serpapi/prisminne.js";
import { SerpApiError } from "./serpapi/client.js";
import { kategoriPris } from "./serpapi/kategoripris.js";
import { publiceraBild } from "./serpapi/session.js";

const PRICE_ENGINE_URL = (process.env.PRICE_ENGINE_URL ?? "http://127.0.0.1:8000").replace(/\/+$/, "");
const PRICE_ENGINE_API_KEY = process.env.PRICE_ENGINE_API_KEY ?? null;
/** The corpus lives in memory on the Python side, so a warm query is fast; this only guards a hung socket. */
const PRICE_TIMEOUT_MS = Number(process.env.PRICE_ENGINE_TIMEOUT_MS ?? 45000);
/**
 * OFF by default, and measured before it was: sending a frame makes the engine classify the furniture
 * type from it, which is an external LLM call its client builds with no timeout and two retries. A text
 * -only query answers in well under a second; the same query with one frame attached had not returned
 * after three minutes, and the price step died on our own timeout instead.
 *
 * Nothing is lost by leaving it off. The engine's type system already derives the furniture type from
 * the model name itself — "Landskrona" resolves to soffa with the union of bäddsoffa/hörnsoffa kept as
 * candidates — which is the same answer the image would have supplied, without the dependency.
 *
 * Set PRICE_ENGINE_USE_IMAGE=1 to turn it back on once that call is bounded on the Python side.
 */
const SEND_COVER_IMAGE = process.env.PRICE_ENGINE_USE_IMAGE === "1";

/**
 * Condition damage type -> the price engine's own deduction category.
 *
 * Still PARTIAL, and for the same reason as before: the engine values a damage only through a category
 * in its table, and a wrong category is worse than none — it moves real money on a guess. What is
 * mapped here is a synonym of a row that already exists, nothing more.
 *
 * MÄTT, och skälet till att luckorna täpptes till: en NORDVIKEN-stol gav fyra fynd över nitton
 * körningar, varav TVÅ på S2 — `worn_material` på ryggstödet och `abrasion` på fotstödet. Båda saknade
 * kategori, gick som fritext, och kom tillbaka `no_valuation`: noll kronor. Samma stol dagen innan,
 * när inspektionen råkade skriva `scuff` om exakt samma ryggstöd, gav `repa_hard` grad 2 och 6 % i
 * avdrag. Skillnaden i pris låg alltså i vilket ORD modellen valde, inte i möbelns skick — och
 * `abrasion` mot `scuff` är inte två skador, det är två ord för nötning.
 *
 * Kvar utanför med flit: `pilling` och `fraying`. De är textilslitage, och tabellen har ingen rad för
 * det. Varje befintlig rad vore fel — `reva_hal` (14–30 %) tar betalt för ett hål som inte finns, och
 * `nedsutten` betyder tappad FORM, inte nött yta. De ska ha en egen mätt rad i tabellen, inte lånas in
 * i någon annans. `other` står utanför av samma skäl: en catch-all har ingen innebörd att mappa.
 */
const CATEGORY_BY_TYPE: Partial<Record<DamageType, string>> = {
  scratch: "repa_hard",
  scuff: "repa_hard",
  // Nötning är samma yta och samma rad som scuff — "Repa i trä/lack/metall".
  abrasion: "repa_hard",
  worn_material: "repa_hard",
  general_wear: "repa_hard",
  chip: "repa_hard",
  dent: "repa_hard",
  tear: "reva_hal",
  hole: "reva_hal",
  stain: "flack",
  discoloration: "missfargning",
  fading: "missfargning",
  // Rost och korrosion har ingen egen rad. `missfargning` är den närmaste MÄTTA raden och rätt
  // storleksordning för en rostfläck på ett stolsben: kosmetisk, 7 % synlig / 16 % framträdande.
  rust: "missfargning",
  corrosion: "missfargning",
  compressed_upholstery: "nedsutten",
  sagging: "nedsutten",
  // "Nedsutten / tappad form" är precis vad en deformation är.
  deformation: "nedsutten",
  peeling_flaking: "skinnflagning",
  loose_component: "stomskada",
  broken_component: "stomskada",
  crack: "stomskada",
  structural_damage: "stomskada",
  missing_part: "saknad_del",
};

/** Leather scratches are their own table row and cost several times what a scratch in wood does. */
const LEATHER_WORDS = /\b(skinn|läder|lader|leather)/i;

/**
 * S1-S4 -> the engine's 0/1/2 grade. S1 lands on 0, which is below its materiality threshold: the
 * finding is still listed and still lowers the CONDITION grade, it just does not move the price. That
 * is the engine's rule, not ours — "AI:n ser mer än köparen bryr sig om".
 */
const GRADE_BY_SEVERITY: Record<Severity, number> = { S1: 0, S2: 1, S3: 2, S4: 2 };

// NOT_RUN = aldrig granskad, inte underkänd. Fyndet ska värderas som det rapporterades — se
// damageStands, som är samma regel betyget använder.
const isPriceable = damageStands;

function categoryFor(d: Damage): string | undefined {
  const leather = LEATHER_WORDS.test(`${d.part} ${d.description}`);
  // En spricka i skinn är sprucket skinn, inte en skadad stomme. Villkoret sitter på TYPEN och inte
  // på kategorin: `structural_damage` i en skinnsoffas ram är fortfarande en stomskada, och en regel
  // som läste kategorin hade flyttat även den till skinnraden.
  if (d.type === "crack" && leather) return "skinnflagning";
  const category = CATEGORY_BY_TYPE[d.type];
  if (category === "repa_hard" && leather) return "repa_skinn";
  return category;
}

/**
 * Damage list -> the engine's `damages[]`. Two shapes on purpose, both documented by the engine:
 * a pre-mapped entry carries `matchedBy` and is passed through its `normalise` untouched, while an
 * unmapped one is handed over as raw text for its own matcher to interpret.
 */
export function mapDamagesForPricing(damages: Damage[]): Array<Record<string, unknown>> {
  return damages.filter(isPriceable).map((d) => {
    const location = [d.part, d.semanticLocation].filter(Boolean).join(", ") || null;
    const category = categoryFor(d);
    if (category) {
      return {
        category,
        grade: GRADE_BY_SEVERITY[d.severity],
        gradeAssumed: false,
        location,
        description: d.description,
        image: null,
        matchedBy: "condition-system",
      };
    }
    return { description: d.description, severity: GRADE_BY_SEVERITY[d.severity], location };
  });
}

/**
 * Kanonisk nyckel för EXAKT det prismotorn matas med.
 *
 * Ren funktion, för att spekulationen i run.ts måste kunna svara på frågan "blev det någon skillnad?"
 * utan att gissa. Jämförelsen sker på den MAPPADE listan — den prismotorn faktiskt får — och inte på
 * skadeobjekten: två olika `Damage` kan mappa till samma avdragspost (severity S3 och S4 blir båda
 * grad 2), och då är priset detsamma och spekulationen giltig. Objektidentitet hade sagt "ändrat" där
 * ingenting som påverkar priset ändrats.
 *
 * Sorteras, eftersom `mapDamagesForPricing` bevarar inmatningsordningen och verify kan flytta om ett
 * fynd utan att ändra vad som står i det.
 */
/**
 * Det spekulativa priset, buret från besiktningen fram till att säljaren valt modell.
 *
 * DET HÄR VAR FELET bakom "prissystemet är segt". Spekulationen fanns redan: prismotorn startades på
 * den preliminära skadelistan parallellt med granskningen (se pipeline/run.ts), och när den
 * verifierade listan gav samma prissignatur var det svaret EXAKT rätt. Men koden gjorde bara en sak
 * med den kunskapen — skrev "hit" i telemetrin och kastade svaret med `abort()`. Säljaren fick sedan
 * vänta ut ett nytt, identiskt anrop: 15 s median och 31 s p90 mätt över 109 sparade jobb. Priset var
 * alltså färdigräknat innan prisskärmen ens öppnades, och slängdes.
 *
 * Löftet sparas, inte talet. Är anropet klart går det ut direkt; är det inte klart väntar säljaren på
 * den TID SOM ÅTERSTÅR av ett anrop som redan löper, aldrig på ett nytt från noll.
 *
 * TVÅ villkor, och båda måste hålla. Signaturen säger att skadelistan är densamma som spekulationen
 * räknade på. Identiteten säger att säljaren valde den modell spekulationen gissade — den gissningen
 * är säljarens egen text från startsidan, och den som skriver "Ektorp" och sedan väljer "Landskrona"
 * ska inte få Ektorps pris.
 */
interface SpeculativePrice {
  identity: FurnitureIdentity;
  signature: string;
  promise: Promise<PriceEstimate | null>;
}

const speculativePrices = new Map<string, SpeculativePrice>();

export function stashSpeculativePrice(jobId: string, entry: SpeculativePrice): void {
  speculativePrices.set(jobId, entry);
}

/** Glöm spekulationen — listan ändrades, och då är dess svar fel svar. */
export function dropSpeculativePrice(jobId: string): void {
  speculativePrices.delete(jobId);
}

const sameText = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * Spekulationens pris om det gäller för just den här modellen och den här skadelistan, annars null.
 * Hämtas EN gång per jobb: den som frågar tar över svaret.
 */
export async function takeSpeculativePrice(
  jobId: string,
  identity: FurnitureIdentity,
  signature: string,
): Promise<PriceEstimate | null> {
  const stashed = speculativePrices.get(jobId);
  if (!stashed) return null;
  speculativePrices.delete(jobId);
  if (stashed.signature !== signature) return null;
  if (!sameText(stashed.identity.brand, identity.brand) || !sameText(stashed.identity.model, identity.model)) return null;
  const price = await stashed.promise;
  // Ett spekulativt anrop som föll ska inte bli säljarens svar — den seriella vägen tar över.
  return price && price.status !== "unavailable" ? price : null;
}

export function pricingSignature(damages: Damage[], canonicalCondition: string | null): string {
  const mapped = mapDamagesForPricing(damages)
    .map((entry) => JSON.stringify(entry, Object.keys(entry).sort()))
    .sort();
  return JSON.stringify({ condition: canonicalCondition, damages: mapped });
}

function unavailable(reason: string, startedAt: number): PriceEstimate {
  return {
    status: "unavailable",
    low: null,
    default: null,
    high: null,
    currency: "SEK",
    confidence: null,
    note: null,
    matchCount: 0,
    variant: null,
    variantMethod: null,
    damageDeduction: null,
    damageLines: [],
    unavailableReason: reason,
    requestedAt: new Date().toISOString(),
    latencyMs: Date.now() - startedAt,
  };
}

interface PriceEngineResponse {
  low: number | null;
  default: number | null;
  high: number | null;
  confidence: string;
  note: string;
  matchCount: number;
  query?: { variant?: string[] | null };
  variantMethod?: string | null;
  damage?: {
    items?: PriceDamageLine[];
    totalDeduction?: number;
    totalDeductionApplied?: number;
    error?: string;
  } | null;
}

/**
 * Asks the OLD price engine (the Python service, percentiles over a corpus of asking prices) what the
 * furniture is worth GIVEN the findings. It never detects anything — the damage list is ours, the
 * valuation is its.
 *
 * Since 2026-12-16 this is no longer the default path: `estimatePrice` asks Google's AI mode first
 * (see serpapi/pris.ts) and only comes here when PRICE_SOURCE=engine, or as a fallback when the AI
 * gave no usable price AND PRICE_ENGINE_URL is set on purpose.
 *
 * Never throws and never rejects: a price is an addition to the condition report, and an unreachable
 * pricing service must not cost the seller the inspection they already paid a Gemini call for. Every
 * failure comes back as a `PriceEstimate` that says so in plain Swedish.
 */
export async function estimateWithEngine(
  identity: FurnitureIdentity | null,
  damages: Damage[],
  canonicalCondition: string | null,
  coverImageBase64: string | null,
  /** Avbryter anropet i förtid — används när ett spekulativt pris visar sig vara på fel lista. */
  signal?: AbortSignal,
  /**
   * Möbeltypen säljaren valde. Bara till stolskontrollen nedan, och skickad hit av samma skäl som
   * `finalizeWithModel` läser den: modellsträngen bär inte alltid ordet. "Stefan" är en stol, men
   * ingenting i "IKEA Stefan" säger det — och står säljaren utan den uppgiften faller kontrollen
   * tillbaka på prismotorns `variant`, som kommer FÖRST i svaret vi just fått och inte alltid alls.
   */
  productType?: string | null,
): Promise<PriceEstimate | null> {
  if (!identity?.model?.trim()) return null;
  const startedAt = Date.now();

  const brand = identity.brand?.trim() || null;
  const model = identity.model.trim();
  const body: Record<string, unknown> = {
    name: model,
    brand,
    // The whole thing the seller typed. The engine builds its cell key from this, not from `name`,
    // and a furniture word that only exists in the brand field would be lost to it otherwise.
    attribute_text: [brand, model].filter(Boolean).join(" "),
    condition: canonicalCondition,
    damages: mapDamagesForPricing(damages),
    // Type classification only, and only when explicitly enabled — see SEND_COVER_IMAGE. The DINOv2
    // re-rank is a much heavier pass again and buys nothing here either way.
    image_base64: SEND_COVER_IMAGE ? coverImageBase64 : null,
    image_rerank: false,
  };

  let res: Response;
  try {
    res = await fetch(`${PRICE_ENGINE_URL}/price`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(PRICE_ENGINE_API_KEY ? { "x-api-key": PRICE_ENGINE_API_KEY } : {}),
      },
      body: JSON.stringify(body),
      // Två skäl att sluta vänta: vår egen tidsgräns, eller att svaret blivit inaktuellt.
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(PRICE_TIMEOUT_MS)]) : AbortSignal.timeout(PRICE_TIMEOUT_MS),
    });
  } catch (err) {
    const reason =
      err instanceof Error && err.name === "TimeoutError"
        ? `Prismotorn svarade inte inom ${Math.round(PRICE_TIMEOUT_MS / 1000)} s.`
        : err instanceof Error && err.name === "AbortError"
          ? "Prisförfrågan avbröts — skadelistan ändrades."
          : `Prismotorn gick inte att nå på ${PRICE_ENGINE_URL}. Är den igång?`;
    console.warn(`[condition-grading] price engine unreachable — ${reason}`);
    return unavailable(reason, startedAt);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    return unavailable(`Prismotorn svarade ${res.status}. ${detail.slice(0, 200)}`.trim(), startedAt);
  }

  let data: PriceEngineResponse;
  try {
    data = (await res.json()) as PriceEngineResponse;
  } catch {
    return unavailable("Prismotorns svar gick inte att tolka.", startedAt);
  }

  const damage = data.damage ?? null;
  // `totalDeductionApplied` is what actually scaled the price; it differs from `totalDeduction` when
  // the engine halved the deduction because its comparison set already carried damaged listings.
  const deduction = damage?.totalDeductionApplied ?? damage?.totalDeduction ?? null;

  const estimate: PriceEstimate = {
    status: data.default === null || data.default === undefined ? "no_data" : "ok",
    low: data.low ?? null,
    default: data.default ?? null,
    high: data.high ?? null,
    currency: "SEK",
    confidence: data.confidence ?? null,
    note: data.note ?? null,
    matchCount: data.matchCount ?? 0,
    variant: data.query?.variant ?? null,
    variantMethod: data.variantMethod ?? null,
    damageDeduction: typeof deduction === "number" ? deduction : null,
    damageLines: damage?.items ?? [],
    unavailableReason:
      data.default === null || data.default === undefined
        ? (data.note ?? "Hittade inga jämförbara annonser.")
        : null,
    requestedAt: new Date().toISOString(),
    latencyMs: Date.now() - startedAt,
    method: "engine",
  };

  /**
   * STOLAR PRISSÄTTS I BUNT I DATAN, och ska säljas styckvis här. Kontrollen ligger sist och bara
   * för stolar: den kostar ett Gemini-anrop, och för soffor och bord finns ingenting att hämta.
   * Faller den kommer motorns eget tal tillbaka orört — se stolPris.ts.
   */
  if (kanVaraStol({ brand, model }, estimate.variant, productType ?? null)) {
    return await styckprisForStol({ brand, model }, estimate);
  }
  return estimate;
}

/* ==========================================================================
   Priset ur Googles AI-läge (2026-12-16)
   ========================================================================== */

/**
 * Vem som sätter priset. AI-läget är förvalet; PRICE_SOURCE=engine ger den gamla prismotorn som förut.
 * Läses vid varje anrop (inte vid inläsning) så att testsidan och testerna kan byta utan omstart.
 */
export function priceSource(env: NodeJS.ProcessEnv = process.env): "ai" | "engine" {
  return env.PRICE_SOURCE?.trim().toLowerCase() === "engine" ? "engine" : "ai";
}

/**
 * Finns en gammal prismotor att falla tillbaka på? Bara när adressen är satt MED FLIT — förvalet
 * (127.0.0.1:8000) räknas inte, för det ger ett anrop mot en port ingen lyssnar på varje gång AI-läget
 * inte svarar.
 */
const engineConfigured = (env: NodeJS.ProcessEnv = process.env): boolean => !!env.PRICE_ENGINE_URL?.trim();

const CONFIDENCE_EN = { hög: "high", medel: "medium", låg: "low" } as const;

/** AI-lägets tre tal som den PriceEstimate resten av systemet redan läser. `nod`: priset kom ur nödfrågan (en uppskattning utan annonser) och märks så. */
export function estimateFromAi(ai: AiPris & { nod?: boolean }, startedAt: number): PriceEstimate {
  return {
    status: "ok",
    low: ai.low,
    default: ai.default,
    high: ai.high,
    currency: "SEK",
    // Samma ord som den gamla motorn använde (high/medium/low), så att etiketterna i webben räcker. Nödfrågan är alltid låg.
    confidence: ai.nod ? "low" : ai.confidence ? CONFIDENCE_EN[ai.confidence] : null,
    ...(ai.nod ? { basis: "nodfraga" as const } : {}),
    note: ai.reasoning.slice(0, 800) || null,
    // "Underlag" = hur många källor AI-läget angav. Inte annonser: vi vet inte hur många annonser det läst.
    matchCount: ai.sources.length,
    variant: null,
    variantMethod: null,
    // AI-läget fick skicket och anmärkningarna i frågan och prissatte med dem; det finns inget separat avdrag att visa.
    damageDeduction: null,
    damageLines: [],
    unavailableReason: null,
    requestedAt: new Date().toISOString(),
    latencyMs: Date.now() - startedAt,
    method: "ai",
    newPrice: ai.newPrice,
    sources: ai.sources,
  };
}

/**
 * Frågar Googles AI-läge om priset. Kostar en SerpApi-sökning och kastar aldrig: varje fel kommer
 * tillbaka som en PriceEstimate som säger vad som hände (`unavailable`), utom "hittade inget att
 * jämföra med" som är ett riktigt svar (`no_data`).
 */
export async function estimateWithAi(
  identity: FurnitureIdentity,
  damages: Damage[],
  canonicalCondition: string | null,
  productType: string | null,
  signal: AbortSignal | undefined,
  startedAt: number,
  /** Säljarens omslagsfoto (base64). Bifogas prisfrågan när det går att lägga ut på en adress SerpApi når: bildfrågor svarar när ren text inte gör det (se VARIANTER i serpapi/pris.ts). */
  coverImageBase64: string | null = null,
): Promise<PriceEstimate> {
  // Skadorna ingår inte i frågan: de har redan gett skicket (grade.ts), och fritext i frågan ger AI-läget mer att variera på utan att ge ett säkrare pris.
  const fraga = {
    brand: identity.brand?.trim() || null,
    model: identity.model.trim(),
    productType,
    condition: canonicalCondition,
  };
  const log = (rad: string) => console.info(`[pris] ${rad}`);
  const imageUrl = publiceraBild(coverImageBase64);
  try {
    // Tre rutnätsfrågor och median, sparat per modell (prisminne.ts): samma möbel ger samma tal. Ett oläsligt svar behöver ingen omkörning här — medianen tar de prov som gick att läsa.
    const ai: PrisSvar = await hamtaPris(fraga, { signal, log, imageUrl });
    return estimateFromAi(ai, startedAt);
  } catch (err) {
    if (err instanceof AiPrisFel) {
      console.warn(`[pris] AI-läget gav inget pris för ${identity.brand ?? ""} ${identity.model}: ${err.message}`);
      // NÖDFRÅGAN (2026-12-17: "AI:n ska ALLTID ge ett pris"). AI-läget svarade, men inte med något användbart pris för just den här modellen (inga annonser, oläsligt, tomt). En enda fråga till som
      // INTE får avstå: den ska uppskatta utifrån märkets prisnivå och liknande möbler. Priset märks som en grov uppskattning (basis "nodfraga", säkerhet låg). Nät- och takfel går inte hit:
      // då hade nödfrågan fallit av samma skäl.
      // AV som förval sedan 2026-12-18 (högst EN sökning per prisförslag): nödfrågan är en andra sökning. PRIS_NODFRAGA=1 sätter på den; utan den går priset vidare till reserverna (utgånget pris, kategoripris).
      if (!signal?.aborted && process.env.PRIS_NODFRAGA === "1") {
        try {
          const nod: PrisSvar = await hamtaPris(fraga, { signal, log, nod: true, imageUrl });
          return estimateFromAi({ ...nod, nod: true }, startedAt);
        } catch (nodFel) {
          console.warn(`[pris] nödfrågan gav inget heller: ${nodFel instanceof Error ? nodFel.message : String(nodFel)}`);
        }
      }
      const base = unavailable(err.message, startedAt);
      return err.kind === "okant" ? { ...base, status: "no_data", method: "ai" } : { ...base, method: "ai" };
    }
    const reason = err instanceof SerpApiError ? err.message : "Prisfrågan till Googles AI-läge gick inte att genomföra.";
    console.warn(`[pris] prisfrågan föll: ${err instanceof Error ? err.message : String(err)}`);
    return { ...unavailable(reason, startedAt), method: "ai" };
  }
}

/**
 * FÖRVÄRMNING (2026-12-17: "priset får inte ta lång tid"): startar prisfrågan för en modell i bakgrunden, så att rutnätet redan ligger i minnet (eller är på väg och delas, se igang i prisminne.ts)
 * när säljaren kommer till priset. Rutnätet gäller alla skick och beror inte på skadorna, så det går att räkna fram långt innan besiktningen är klar. Kostar upp till PRIS_PROVTAGNINGAR sökningar
 * första gången en modell prissätts, därefter noll. PRIS_FORVARM=0 stänger av. Kastar aldrig och väntar inte.
 */
export function forvarmaPris(identity: FurnitureIdentity | null, productType: string | null, coverImageBase64: string | null): void {
  try {
    if (!identity?.model?.trim() || priceSource() === "engine" || process.env.PRIS_FORVARM === "0") return;
    const fraga = { brand: identity.brand?.trim() || null, model: identity.model.trim(), productType, condition: null };
    void hamtaPris(fraga, { log: (rad) => console.info(`[pris] förvärmning: ${rad}`), imageUrl: publiceraBild(coverImageBase64) }).catch(() => undefined);
  } catch {
    /* förvärmningen får aldrig fälla något */
  }
}

/**
 * Sista utvägen: ett grovt pris för möbeltypen (serpapi/kategoripris.ts), märkt `basis: "kategori"` och säkerhet låg. Ger ALLTID ett pris.
 */
export function estimateFromKategori(productType: string | null, canonicalCondition: string | null, startedAt: number): PriceEstimate {
  const k = kategoriPris(productType, canonicalCondition);
  return {
    status: "ok",
    low: k.snabb,
    default: k.rekommenderat,
    high: k.hogt,
    currency: "SEK",
    confidence: "low",
    basis: "kategori",
    note: `Grov uppskattning för en ${k.typ} i ${k.skick.toLowerCase()}: vi hittade inga annonser för just den här modellen.`,
    matchCount: 0,
    variant: null,
    variantMethod: null,
    damageDeduction: null,
    damageLines: [],
    unavailableReason: null,
    requestedAt: new Date().toISOString(),
    latencyMs: Date.now() - startedAt,
    method: "ai",
    newPrice: null,
    sources: [],
  };
}

/**
 * Vad möbeln är värd, med de tre talen säljaren ser: snabb försäljning, rekommenderat och högt. GER ALLTID ETT PRIS när möbeln har ett modellnamn (2026-12-17: "AI:n ska ALLTID ge något pris").
 *
 * Kedjan: prisminnet → tre rutnätsfrågor till Googles AI-läge (estimateWithAi) → nödfrågan som inte får avstå (också i estimateWithAi) → den gamla prismotorn om en är uppsatt med flit
 * (PRICE_ENGINE_URL) → ett grovt pris för möbeltypen (estimateFromKategori). De två sista är säkerhet låg och märkta så. PRICE_SOURCE=engine börjar med den gamla motorn i stället, men slutar
 * ändå i samma sista utväg.
 *
 * Undantag: ett avbrutet anrop (spekulativt pris på fel lista) ger det avbrutna beskedet — ingen läser det, och en gissning vore bortkastad.
 * Kastar aldrig, av samma skäl som estimateWithEngine.
 */
export async function estimatePrice(
  identity: FurnitureIdentity | null,
  damages: Damage[],
  canonicalCondition: string | null,
  coverImageBase64: string | null,
  /** Avbryter anropet i förtid — används när ett spekulativt pris visar sig vara på fel lista. */
  signal?: AbortSignal,
  /** Möbeltypen säljaren valde. AI-läget får den i frågan; den gamla motorn använder den till stolskontrollen. */
  productType?: string | null,
): Promise<PriceEstimate | null> {
  if (!identity?.model?.trim()) return null;
  const startedAt = Date.now();
  if (priceSource() === "engine") {
    const e = await estimateWithEngine(identity, damages, canonicalCondition, coverImageBase64, signal, productType);
    if ((e && e.status === "ok") || signal?.aborted) return e;
    console.warn("[pris] gamla prismotorn gav inget pris — grovt pris för möbeltypen");
    return estimateFromKategori(productType ?? null, canonicalCondition, startedAt);
  }

  const ai = await estimateWithAi(identity, damages, canonicalCondition, productType ?? null, signal, startedAt, coverImageBase64);
  if (ai.status === "ok" || signal?.aborted) return ai;
  if (engineConfigured()) {
    console.warn("[pris] AI-läget gav inget pris — provar den gamla prismotorn");
    const old = await estimateWithEngine(identity, damages, canonicalCondition, coverImageBase64, signal, productType);
    if (old && old.status === "ok") return old;
  }
  console.warn(`[pris] inget pris ur AI-läget för ${identity.brand ?? ""} ${identity.model} — grovt pris för möbeltypen (${ai.unavailableReason ?? ai.status})`);
  return estimateFromKategori(productType ?? null, canonicalCondition, startedAt);
}

/**
 * Re-prices a finished job after the seller changed the findings. Called from the same places that
 * re-run `gradeCondition`, so the two halves of the report can never disagree about which damages
 * they were computed from.
 *
 * Keeps the previous estimate when the engine is unreachable: a stale price with a note beats blanking
 * out a number the seller was already looking at.
 */
export async function repriceResult(
  result: ConditionResult,
  coverImageBase64: string | null,
  /** Möbeltypen säljaren valde — se `estimatePrice`. Utan den tappar omräkningen styckpriset. */
  productType?: string | null,
): Promise<void> {
  if (!result.identity) return;
  const fresh = await estimatePrice(
    result.identity,
    result.damages,
    result.grade?.canonicalCondition ?? null,
    coverImageBase64,
    undefined,
    productType ?? null,
  );
  if (!fresh) return;
  // En omprissättning får aldrig byta ett riktigt pris mot en gissning: gav AI-läget den här gången bara en nödfråga eller ett grovt pris för möbeltypen, och säljaren redan har ett pris byggt på
  // annonser för modellen, står det kvar (det gäller skicket från förra gången, men är bättre underbyggt än en gissning).
  if ((fresh.basis === "kategori" || fresh.basis === "nodfraga") && result.price?.status === "ok" && !result.price.basis) {
    result.price = { ...result.price, note: `${result.price.note ?? ""} (Priset kunde inte räknas om just nu.)`.trim() };
    return;
  }
  if (fresh.status === "unavailable" && result.price && result.price.status === "ok") {
    result.price = { ...result.price, note: `${result.price.note ?? ""} (Priset kunde inte uppdateras: ${fresh.unavailableReason})`.trim() };
    return;
  }
  result.price = fresh;
}

/**
 * Priset för det antal stolar säljaren sa att de säljer.
 *
 * VARFÖR EN EGEN SYNKNING och inte ett steg i prisvägen: de två uppgifterna landar i vilken ordning
 * som helst. Priset räknas i bakgrunden efter modellvalet; antalet svarar säljaren i väntan under
 * tiden. Ibland är priset först, ibland svaret. Funktionen anropas från BÅDA hållen och gör
 * ingenting när den andra halvan saknas — den som kommer sist utlöser räkningen.
 *
 * `stolAntal` på priset är minnet, och gör anropet ofarligt att göra om: ett pris som redan gäller
 * det antalet rörs inte. Har säljaren ÄNDRAT sitt svar räknas priset om från motorn först — att
 * skala ett redan skalat tal hade multiplicerat två svar med varandra.
 *
 * Kastar aldrig, av samma skäl som resten av prisvägen: annonsen ska bli av även när ett tal blir
 * mindre exakt än det kunde ha varit.
 */
export async function synkaStolpris(jobId: string): Promise<void> {
  try {
    const job = getJobSync(jobId) ?? (await getJob(jobId));
    const antal = job?.sellerDisclosures?.chairCount ?? null;
    if (!job?.chairLike || !antal || !job.result?.identity) return;

    const price = job.result.price;
    if (!price || price.status !== "ok") return;
    if (price.stolAntal === antal) return;

    // Ett ändrat svar: det tal som ligger gäller ett annat antal, och går inte att skala om utan att
    // först hämta hem motorns ojusterade pris igen.
    if (price.stolAntal != null) await repriceResult(job.result, null, job.selected?.productType ?? null);
    const bas = job.result.price;
    if (!bas || bas.status !== "ok" || bas.stolAntal != null) return;

    job.result.price = await prisForAntalStolar(job.result.identity, bas, antal);
    await persist(job);
  } catch (err) {
    console.warn(`[pris] antalet stolar kunde inte vägas in: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * PRISMINNET (2026-12-16): vad en modell är värd, framräknat EN gång och sedan hämtat ur minnet — så att samma möbel får samma pris, vem som än laddar upp den och hur många gånger.
 *
 * VARFÖR. Googles AI-läge svarar olika varje gång. Mätt samma dag: Bolia Zyl Puff gav rekommenderat 750–1 200 kr över sex körningar av samma fråga (variation 21 %), IKEA Poäng 250–350 kr (16 %),
 * Swedese Lamino 6 500–8 500 kr (10 %). Två säljare med samma möbel kunde alltså få priser som skilde 60 %, och samma säljare ett annat pris vid nästa uppladdning.
 *
 * VAD SOM JÄMNAR UT DET (i den här ordningen):
 *   1. EN FRÅGA FÖR ALLA FYRA SKICK (pris.ts, prisRutnatPrompt). Svaren blev nästan identiska mellan körningarna och alltid stigande med skicket; priset för "Okej skick" kan inte hamna över "Bra skick".
 *   2. TRE PROV OCH MEDIAN (PRIS_PROVTAGNINGAR, förval 3). Ett avvikande svar — AI-läget som en gång i fyra hittar inget nypris och schablonlandar lågt, eller tvärtom flyger iväg uppåt — får inte
 *      bli priset. Vid jämnt antal tas det LÄGRE mittvärdet (samma val som måttminnet; vi hellre ligger lågt än högt).
 *   3. MINNE PER MODELL. Medianen sparas under modellens nyckel (märke + modell, samma nyckel som måttminnet) och gäller PRISMINNE_DAGAR dagar (förval 14). Inom den tiden kostar nästa säljare med samma
 *      modell ingen sökning och får exakt samma tal. Det är också det som svarar på "känner den igen möbeln?": nyckeln är den IDENTIFIERADE modellen, inte bildernas pixlar. Samma modell ger samma
 *      pris oavsett vems foton som visade den, och en bildjämförelse hade varit osäkrare och inte behövts.
 *   4. EN PÅGÅENDE BERÄKNING PER MODELL. Den spekulativa prisfrågan och den slutliga (pricing.ts) för samma möbel, eller två säljare som laddar upp samma modell samtidigt, delar EN beräkning i stället för
 *      att köra sex sökningar och få två olika svar.
 *   5. PROVEN GÅR INTE FÖRLORADE VID OMRÄKNING. Mätt 2026-12-17 mot riktiga svar (Bolia Zyl Puff, fyra helt oberoende beräkningar à tre prov): medianerna blev 800, 1 000, 1 000 och 850 kr — ±11 %, lika
 *      mycket som ett enskilt prov. De tre samtidiga frågorna är delvis korrelerade (proven INOM en körning låg närmare varandra än proven MELLAN körningar), så fler prov i samma körning hjälper
 *      mindre än man tror. Därför ersätter en omräkning inte det gamla priset: de nya tre proven läggs till de gamla (högst PRIS_POOL, förval 9, och högst PRISMINNE_POOL_DAGAR, förval 60 dygn
 *      gamla) och medianen tas på alla. En enstaka avvikande körning kan då inte flytta priset, en bestående förändring gör det efter två omräkningar, och ju längre en modell lever desto jämnare blir den.
 *   6. DET GAMLA PRISET FÅR STÅ NÄR OMRÄKNINGEN MISSLYCKAS (taket nått, nätfel, oläsliga svar) i högst PRISMINNE_RESERV_DAGAR (förval 90) dygn. En säljare ska inte gå från "1 000 kr" till "inget pris"
 *      för att en tjänst hade en dålig minut. "Färskt" (prisprovet) har ingen sådan reserv: där ska felet synas.
 *
 * DET SOM INTE ÄR LÖST HÄR: nyckeln är den identifierade modellens NAMN. Heter samma möbel "Zyl" i en uppladdning och "Zyl Puff Ø50 cm" i nästa blir det två minnen och två priser. Namn slås
 * medvetet INTE ihop automatiskt (ett felaktigt samgående ger ett fel pris på en annan möbel; en onödig omräkning ger bara ett till prov), men `liknandeNycklar` loggar när en ny modell liknar en
 * som redan finns, så att det går att se hur ofta det händer innan man bestämmer sig.
 *
 * SKICKET väljer rad i rutnätet. Skadorna ingår inte i frågan: de har redan gett skicket (grade.ts), och fritext om en repa ger AI-läget något mer att variera på utan att ge ett säkrare pris.
 * UTFÖRANDET (färg, klädsel) ingår inte heller, av samma skäl: stavas det olika mellan två säljare blir det två minnen och två priser för samma möbel. Säljaren kan alltid flytta priset i reglaget.
 *
 * KOSTNAD: PRIS_PROVTAGNINGAR sökningar (ca 0,6 kr) första gången en modell prissätts under en period, därefter noll. Förut: en sökning varje uppladdning, ofta två.
 *
 * FILEN: EN RAD PER BERÄKNING, ALDRIG ÄNDRAD (samma val som mattminne.ts): `prisminne.jsonl`, senaste raden per nyckel gäller. Går att peka om med LOOPA_PRISMINNE_DIR (testerna, prisprovet).
 */

import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../jobStore.js";
import { modellNyckel } from "../mattminne.js";
import { SerpApiError } from "./client.js";
import {
  AiPrisFel,
  fragaAiRutnat,
  justeraRutnat,
  medianRutnat,
  prisRutnatPrompt,
  skickRad,
  type AiPris,
  type AiRutnat,
  type PrisFraga,
  type PrisKalla,
  type PrisRutnat,
  type Prisrad,
  type Sakerhet,
  type Skick,
} from "./pris.js";

const FIL = (): string => path.join(process.env.LOOPA_PRISMINNE_DIR?.trim() || path.join(DATA_DIR, "data"), "prisminne.jsonl");

/**
 * Hur många rutnätsfrågor som ställs för en ny modell (1–5). FÖRVAL 1 sedan 2026-12-18 (användaren: "vi har inte råd med tre sökningar, högst EN sökning per prisförslag"). Jämnheten mellan körningar
 * kommer från minnet (samma modell = samma pris i 14 dygn, utan ny sökning) och från att varje omräkning lägger sitt prov till de gamla (högst PRIS_POOL), inte från att medianen av tre prov i samma körning.
 * PRIS_PROVTAGNINGAR=3 ger de tre proven som förut.
 */
export const provtagningar = (): number => Math.min(5, Math.max(1, Math.round(Number(process.env.PRIS_PROVTAGNINGAR) || 1)));

/** Hur länge ett pris gäller, i dygn. Ett pris byggt på färre prov än provtagningen ville ha (högst tre) gäller bara ett dygn: det är för tunt för att få stå i veckor. Med ett prov per omräkning är ett prov hela provtagningen. */
export const giltighetDygn = (n: number): number => (n >= Math.min(3, provtagningar()) ? Math.max(0.01, Number(process.env.PRISMINNE_DAGAR) || 14) : 1);

const DAG = 86_400_000;

/**
 * Prisminnets nyckel: samma som måttminnets (`modellNyckel`) men med diakriter och nordiska specialbokstäver vikta först, så att "POÄNG", "Poäng" och "Poang" blir EN modell. Mätt 2026-12-17:
 * `modellNyckel` ensam gör "Poäng" till "poa ng" (kombinationstecknet efter NFKD blir ett mellanslag) men "Poang" till "poang" — samma möbel, två nycklar, två betalda beräkningar och två priser.
 * Googles texter skriver ofta utan prickar. Måttminnets nycklar rörs INTE: de kan redan ligga sparade, och en ändrad nyckel hade lämnat säljarnas rättade mått oåtkomliga.
 */
export function prisNyckel(brand: string | null | undefined, model: string | null | undefined): string | null {
  const vik = (s: string | null | undefined): string =>
    (s ?? "")
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .replace(/[øØ]/g, "o")
      .replace(/[æÆ]/g, "ae")
      .replace(/ß/g, "ss");
  return modellNyckel(vik(brand), vik(model));
}

/** Hur många prov som högst ligger bakom ett pris (gamla + nya). Aldrig färre än en ny provtagning; PRIS_POOL=3 stänger av ackumuleringen. */
export const poolStorlek = (): number => Math.max(provtagningar(), Math.min(15, Math.round(Number(process.env.PRIS_POOL) || 9)));

/** Hur gammalt ett prov får vara för att räknas med i en omräkning, i dygn. */
const poolDagar = (): number => Math.max(1, Number(process.env.PRISMINNE_POOL_DAGAR) || 60);

/** Hur länge ett UTGÅNGET pris får användas när omräkningen misslyckas, i dygn. */
const reservDagar = (): number => Math.max(1, Number(process.env.PRISMINNE_RESERV_DAGAR) || 90);

export interface PrisminnePost {
  at: string;
  key: string;
  brand: string | null;
  model: string;
  /** Antal prov bakom medianen: de läsbara svaren från den här beräkningen plus de äldre proven som fördes över (se punkt 5 ovan). */
  n: number;
  /** Medianen: det som gäller. */
  rutnat: PrisRutnat;
  /** Varje prov för sig, som de kom (äldst först). Står kvar så att variationen går att granska i efterhand. */
  prov: PrisRutnat[];
  /** När varje prov togs, i samma ordning som `prov`. Saknas på poster från före ackumuleringen: då gäller postens egen tid för alla. */
  provAt?: string[];
  /** Nödfrågan (se prisRutnatPrompt): ETT prov som fick tillkomma utan annonser att stödja sig på. Gäller ett dygn och förs aldrig över till en senare omräkning. */
  nod?: boolean;
  newPrice: number | null;
  confidence: Sakerhet | null;
  reasoning: string;
  sources: PrisKalla[];
  /** Första provets råa svar, till granskning. */
  answer: string;
}

/** Svaret säljflödet och prisprovet läser: samma form som `AiPris` (så att resten av systemet inte ändras), plus vad som behövs för att visa var talet kom ifrån. */
export interface PrisSvar extends AiPris {
  /** "minne" = ur minnet (kostade inga sökningar), "ny" = nyss framräknat. */
  fran: "minne" | "ny";
  /** När priset räknades fram. */
  sparad: string;
  /** Antal prov bakom medianen. */
  n: number;
  /** Provens värden för det valda skicket, i den ordning de kom: visar hur mycket AI-läget varierade. */
  prov: Prisrad[];
  skick: Skick;
  /** Hela rutnätet, med spannet justerat (se justeraSpann). */
  rutnat: PrisRutnat;
  /** Sant när priset kom ur nödfrågan: en uppskattning utan annonser att stödja sig på. */
  nod?: boolean;
}

// --- Minnet i processen och på disk ------------------------------------------------------------------------------------------------------------------------------------------

const minne = new Map<string, PrisminnePost>();
let inlast: string | null = null;
const igang = new Map<string, Promise<PrisminnePost>>();

/** Läser filen en gång per fil och process. Senaste raden per nyckel gäller; en rad som inte går att läsa hoppas över (en trasig rad får inte ta med sig resten av minnet). */
async function laddaMinne(): Promise<void> {
  const fil = FIL();
  if (inlast === fil) return;
  minne.clear();
  try {
    for (const rad of (await readFile(fil, "utf8")).split("\n")) {
      if (!rad.trim()) continue;
      try {
        const p = JSON.parse(rad) as PrisminnePost;
        if (p && typeof p.key === "string" && p.rutnat && Array.isArray(p.prov)) minne.set(p.key, p);
      } catch {
        /* hoppa över */
      }
    }
  } catch {
    /* ingen fil än */
  }
  inlast = fil;
}

async function spara(post: PrisminnePost): Promise<void> {
  minne.set(post.key, post);
  try {
    await mkdir(path.dirname(FIL()), { recursive: true });
    await appendFile(FIL(), `${JSON.stringify(post)}\n`, "utf8");
  } catch (err) {
    // Misslyckas skrivningen gäller priset ändå i den här processen; det går bara förlorat vid omstart. Att fälla prisfrågan för det vore sämre.
    console.warn(`[prisminne] kunde inte spara: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const giltig = (p: PrisminnePost, nu: number): boolean => nu - Date.parse(p.at) < giltighetDygn(p.n) * 86_400_000;

/** Bara för test. */
export function nollstallPrisminne(): void {
  minne.clear();
  igang.clear();
  inlast = null;
}

// --- Beräkningen ----------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * Ställer rutnätsfrågorna parallellt och gör en post av dem som gick att läsa. En fråga som faller (nät, tak, oläsligt) tar inte med sig de andra: medianen räknas på de som blev något, och blir det
 * färre än önskat gäller posten kortare tid (giltighetDygn). Inget läsbart prov alls är ett FEL — "hittade inget att jämföra med" om AI-läget sa det, annars det första felet.
 */
interface PostOpts {
  log?: (rad: string) => void;
  nu: number;
  tidigare?: PrisminnePost;
  nod?: boolean;
  imageUrl?: string | null;
  /** Anropas med den förfinade posten när de provsvar som inte hunnits med i den första kommit in (se beraknaPost). */
  efterSlutligt?: (post: PrisminnePost) => Promise<void>;
}

/** Hur länge vi väntar in de andra proven efter att det FÖRSTA blivit läsbart (ms). Priset ska fram direkt: resten förfinar minnet i bakgrunden. PRIS_MARGINAL_MS=100000 väntar in alla, som förut. */
const marginalMs = (): number => Math.max(0, Number(process.env.PRIS_MARGINAL_MS ?? 2500));
/** Längsta tid ett enskilt prov får ta (ms). Mätt 2026-12-17: ett prov som hängde i 90 s höll hela priset i 103 s. */
const provMaxMs = (): number => Math.max(5000, Number(process.env.PRIS_PROV_MAX_MS) || 30_000);

/** Ett rutnätsprov med eget tak: tar det för lång tid räknas det som fallet (och betalas ändå, sökningen är redan gjord). */
function provMedTak(q: Pick<PrisFraga, "brand" | "model" | "productType">, opts: PostOpts): Promise<AiRutnat> {
  return new Promise<AiRutnat>((ok, nej) => {
    const timer = setTimeout(() => nej(new SerpApiError(`Ett prisprov tog längre än ${Math.round(provMaxMs() / 1000)} s och räknas inte med.`)), provMaxMs());
    fragaAiRutnat(q, opts).then(
      (v) => {
        clearTimeout(timer);
        ok(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        nej(e);
      },
    );
  });
}

/**
 * Ger de prov som är klara när det FÖRSTA läsbara provet fått `marginal` ms på sig att få sällskap, eller när alla är klara. Är inget läsbart väntar den tills alla fallit (och då är alla med i svaret).
 */
function vantaTidigt<T>(fragor: Array<Promise<T>>, marginal: number): Promise<Array<PromiseSettledResult<T>>> {
  return new Promise((klar) => {
    const res: Array<PromiseSettledResult<T> | undefined> = new Array(fragor.length).fill(undefined);
    let kvar = fragor.length;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slut = (): void => {
      if (timer) clearTimeout(timer);
      klar(res.filter((r): r is PromiseSettledResult<T> => !!r));
    };
    fragor.forEach((p, i) => {
      p.then(
        (value) => {
          res[i] = { status: "fulfilled", value };
          if (!timer) timer = setTimeout(slut, marginal);
          if (--kvar === 0) slut();
        },
        (reason: unknown) => {
          res[i] = { status: "rejected", reason };
          if (--kvar === 0) slut();
        },
      );
    });
  });
}

/**
 * Ställer rutnätsfrågorna parallellt, men väntar bara på det FÖRSTA läsbara provet plus en kort marginal (PRIS_MARGINAL_MS): säljaren ska inte vänta på det långsammaste provet. De prov som kommer in
 * senare läggs till posten i bakgrunden (efterSlutligt) och gör minnet jämnare till nästa gång. Ett prov som tar över PRIS_PROV_MAX_MS räknas som fallet.
 * Nödfrågan är ETT prov: den ställs när de tre vanliga redan misslyckats, och fler av samma slag hade bara kostat mer.
 */
async function beraknaPost(key: string | null, q: Pick<PrisFraga, "brand" | "model" | "productType">, opts: PostOpts): Promise<PrisminnePost> {
  const antal = opts.nod ? 1 : provtagningar();
  // Varför ett prov föll bort syns i loggen: "2 av 3 prov blev läsbara" säger inte om det var nätet, taket eller ett svar som inte gick att läsa.
  const fragor = Array.from({ length: antal }, () =>
    provMedTak(q, opts).catch((e: unknown) => {
      opts.log?.(`ett prov föll bort: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
      throw e;
    }),
  );
  const alla = Promise.allSettled(fragor);
  const tidiga = await vantaTidigt(fragor, opts.nod ? 0 : marginalMs());
  const post = byggPostUrProv(key, q, opts, tidiga, antal);
  const efter = opts.efterSlutligt;
  if (efter && tidiga.length < antal) {
    const hadeOk = tidiga.filter((r) => r.status === "fulfilled").length;
    void alla
      .then(async (a) => {
        if (a.filter((r) => r.status === "fulfilled").length > hadeOk) {
          const forfinad = byggPostUrProv(key, q, { ...opts, log: undefined }, a, antal);
          opts.log?.(`prisminnet förfinat: ${forfinad.n} prov bakom priset`);
          await efter(forfinad);
        }
      })
      .catch(() => undefined);
  }
  return post;
}

/** Gör posten av de prov som gick att läsa (ren, utom loggen). Inget läsbart prov alls är ett FEL. */
function byggPostUrProv(
  key: string | null,
  q: Pick<PrisFraga, "brand" | "model" | "productType">,
  opts: PostOpts,
  lopande: Array<PromiseSettledResult<AiRutnat>>,
  antalFragor: number,
): PrisminnePost {
  const ok = lopande.filter((r): r is PromiseFulfilledResult<AiRutnat> => r.status === "fulfilled").map((r) => r.value);
  if (!ok.length) {
    const fel = lopande.map((r) => (r as PromiseRejectedResult).reason as unknown);
    const okant = fel.find((e): e is AiPrisFel => e instanceof AiPrisFel && e.kind === "okant");
    if (okant && fel.every((e) => e instanceof AiPrisFel)) throw okant;
    // Ett nät- eller takfel går före ett oläsligt svar: det säger vad som faktiskt gick fel, och är det enda som går att göra något åt.
    throw fel.find((e) => e instanceof SerpApiError) ?? fel[0];
  }
  const nypriser = ok.map((o) => o.newPrice).filter((v): v is number => v !== null).sort((a, b) => a - b);
  // Den lägsta säkerheten som något prov angav: ett prov som sa "låg" är en uppskattning, och posten ska inte låta säkrare än sitt svagaste prov.
  const ordning: Sakerhet[] = ["låg", "medel", "hög"];
  const sakerheter = ok.map((o) => o.confidence).filter((v): v is Sakerhet => v !== null);

  // De äldre proven som fortfarande räknas: inte äldre än poolDagar, och så många att nya + gamla ryms i poolStorlek. De nya går alltid först i kön.
  const nuIso = new Date(opts.nu).toISOString();
  const nya = ok.map((o) => o.rutnat);
  const gamla: Array<{ rutnat: PrisRutnat; at: string }> = [];
  // Ett nödpris förs aldrig över, och en nödfråga ackumulerar inget: ett prov utan annonser bakom sig ska inte väga in i ett pris som annars bygger på dem.
  if (opts.tidigare && !opts.tidigare.nod && !opts.nod) {
    const t = opts.tidigare;
    t.prov.forEach((rutnat, i) => {
      const at = t.provAt?.[i] ?? t.at;
      if (opts.nu - Date.parse(at) < poolDagar() * DAG) gamla.push({ rutnat, at });
    });
  }
  const behallna = gamla.slice(Math.max(0, gamla.length - Math.max(0, poolStorlek() - nya.length)));
  const prov = [...behallna.map((g) => g.rutnat), ...nya];

  const post: PrisminnePost = {
    at: nuIso,
    key: key ?? `anonym:${q.model}`,
    brand: q.brand ?? null,
    model: q.model,
    n: prov.length,
    rutnat: medianRutnat(prov),
    prov,
    provAt: [...behallna.map((g) => g.at), ...nya.map(() => nuIso)],
    newPrice: nypriser.length ? nypriser[Math.ceil(nypriser.length / 2) - 1] : (opts.tidigare?.newPrice ?? null),
    // Nödfrågan är en uppskattning utan annonser bakom sig: aldrig mer säker än "låg", vad den än själv påstår.
    confidence: opts.nod ? "låg" : sakerheter.length ? ordning[Math.min(...sakerheter.map((s) => ordning.indexOf(s)))] : (opts.tidigare?.confidence ?? null),
    reasoning: ok[0].reasoning,
    sources: ok[0].sources,
    answer: ok[0].answer,
    ...(opts.nod ? { nod: true } : {}),
  };
  opts.log?.(
    `prisminnet: ${ok.length} av ${antalFragor} nya prov blev läsbara${behallna.length ? ` (+${behallna.length} äldre, ${prov.length} totalt)` : ""}, Bra skick ${post.rutnat["Bra skick"].snabb}/${post.rutnat["Bra skick"].rekommenderat}/${post.rutnat["Bra skick"].hogt} kr`,
  );
  return post;
}

/**
 * Nycklar i minnet som SER UT att vara samma möbel som `key` fast med ett annat namn: den ena nyckelns ord ryms helt i den andras ("bolia zyl" i "bolia zyl puff ø50 cm"). Bara till logg —
 * se "DET SOM INTE ÄR LÖST" ovan. Ren funktion.
 */
export function liknandeNycklar(key: string, alla: Iterable<string>): string[] {
  const a = new Set(key.split(" "));
  const ut: string[] = [];
  for (const k of alla) {
    if (k === key) continue;
    const b = new Set(k.split(" "));
    const [liten, stor] = a.size <= b.size ? [a, b] : [b, a];
    if (liten.size >= 2 && [...liten].every((ord) => stor.has(ord))) ut.push(k);
    if (ut.length >= 3) break;
  }
  return ut;
}

function tillSvar(post: PrisminnePost, skick: Skick, fran: PrisSvar["fran"], prompt: string, latencyMs: number): PrisSvar {
  // Spannet justeras när priset LÄSES, inte när det sparas: minnet håller AI-lägets rena tal.
  const rutnat = justeraRutnat(post.rutnat);
  const rad = rutnat[skick];
  return {
    low: rad.snabb,
    default: rad.rekommenderat,
    high: rad.hogt,
    newPrice: post.newPrice,
    confidence: post.confidence,
    reasoning: post.reasoning,
    answer: post.answer,
    sources: post.sources,
    parse: "rad",
    latencyMs,
    searchId: null,
    googleUrl: null,
    prompt,
    fran,
    sparad: post.at,
    n: post.n,
    prov: post.prov.map((r) => r[skick]),
    skick,
    rutnat,
    ...(post.nod ? { nod: true } : {}),
  };
}

/**
 * Priset för en möbel i ett skick: ur minnet när modellen redan prissatts inom giltighetstiden, annars framräknat (tre rutnätsfrågor, median) och sparat. Kastar SerpApiError eller AiPrisFel när det
 * inte gick att få något läsbart svar alls — anroparen ska inte gissa något tal då.
 *
 * `farskt: true` hoppar över minnet och räknar om (prisprovets "Hämta färskt"); det nya priset ersätter det gamla för alla som frågar efteråt.
 */
export async function hamtaPris(
  q: Pick<PrisFraga, "brand" | "model" | "productType" | "condition">,
  opts: { signal?: AbortSignal; log?: (rad: string) => void; farskt?: boolean; nu?: number; nod?: boolean; imageUrl?: string | null } = {},
): Promise<PrisSvar> {
  const t0 = Date.now();
  const nu = opts.nu ?? t0;
  const skick = skickRad(q.condition);
  const key = prisNyckel(q.brand, q.model);
  const prompt = prisRutnatPrompt(q, { nod: opts.nod });

  // Utan nyckel (märke saknas) finns inget minne att slå i, men medianen av flera prov jämnar ändå ut.
  // `tidigare` är en post som gått ut: dess prov förs över till omräkningen, och den får stå som reserv om omräkningen misslyckas. "Färskt" ignorerar den helt.
  let tidigare: PrisminnePost | undefined;
  if (key && !opts.farskt) {
    await laddaMinne();
    const sparad = minne.get(key);
    if (sparad && giltig(sparad, nu)) {
      opts.log?.(`pris ur minnet för "${key}" (${sparad.n} prov, ${sparad.at.slice(0, 16).replace("T", " ")})`);
      return tillSvar(sparad, skick, "minne", prompt, Date.now() - t0);
    }
    tidigare = sparad;
    if (!sparad) {
      const liknande = liknandeNycklar(key, minne.keys());
      if (liknande.length) opts.log?.(`ny modell "${key}" liknar sådant som redan finns i minnet (${liknande.map((k) => `"${k}"`).join(", ")}): samma möbel under två namn får två priser`);
    }
  }

  if (opts.signal?.aborted) throw new SerpApiError("Prisfrågan avbröts.");
  // Beräkningen får INTE bindas till en enskild anropares avbrott: den delas (igang), och sökningarna är redan betalda när de startat. Den spekulativa prisfrågan avbryts när identiteten visar sig
  // vara fel; då kör beräkningen klart och sparas i stället för att kastas — nästa som frågar efter just den modellen får den gratis. Anroparen släpps ur direkt (medAvbrott).
  let beraknas: Promise<PrisminnePost> | undefined = key && !opts.farskt ? igang.get(key) : undefined;
  if (!beraknas) {
    const egen = beraknaPost(key, q, {
      log: opts.log,
      nu,
      tidigare,
      nod: opts.nod,
      imageUrl: opts.imageUrl,
      efterSlutligt: async (forfinad) => {
        if (key) {
          await laddaMinne();
          await spara(forfinad);
        }
      },
    }).then(async (post) => {
      if (key) {
        await laddaMinne();
        await spara(post);
      }
      return post;
    });
    beraknas = egen;
    if (key) {
      igang.set(key, egen);
      const sluta = () => {
        if (igang.get(key) === egen) igang.delete(key);
      };
      egen.then(sluta, sluta);
    }
  }
  try {
    return tillSvar(await medAvbrott(beraknas, opts.signal), skick, "ny", prompt, Date.now() - t0);
  } catch (err) {
    // Omräkningen misslyckades: det utgångna priset får stå en tid hellre än att säljaren står utan pris. Inte när anroparen själv avbröt, och inte för "färskt".
    if (tidigare && !opts.signal?.aborted && nu - Date.parse(tidigare.at) < reservDagar() * DAG) {
      opts.log?.(`omräkningen för "${key}" misslyckades (${err instanceof Error ? err.message : String(err)}): använder priset från ${tidigare.at.slice(0, 10)}`);
      return tillSvar(tidigare, skick, "minne", prompt, Date.now() - t0);
    }
    throw err;
  }
}

/** Låter en anropare lämna en delad beräkning när dess egen signal avbryts, utan att beräkningen i sig påverkas. */
function medAvbrott<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((ok, nej) => {
    const stopp = () => nej(new SerpApiError("Prisfrågan avbröts."));
    signal.addEventListener("abort", stopp, { once: true });
    p.then(ok, nej).finally(() => signal.removeEventListener("abort", stopp));
  });
}

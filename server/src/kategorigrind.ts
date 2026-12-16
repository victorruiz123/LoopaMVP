/**
 * KATEGORIGRINDEN (2026-12-09) — en bild på fel SORTS möbel får aldrig bli ett modellkort.
 *
 * Fältprov: kortet för Soffadirekt Stockholm (en soffa) visade en fåtölj. Märke OCH modell stämde — Soffadirekt säljer en Stockholm i flera kategorier, och butikens sida, titel och bildnamn nämner
 * modellen oavsett vilken av dem bilden visar. Märke och modell är alltså inte nog; kategorin måste avgöras av en egen kontroll, och den kontrollen måste sitta där ALLA bilder passerar, inte bara
 * i en av vägarna dit. Orsaker som hittades:
 *   1. Det jämförande valets instruktion sa ordagrant "en soffa (inte en soffa, ett bord …)" när möbeln var en soffa: förbudslistan nämnde den egna kategorin.
 *   2. Kedjan (referensbild.ts, 2026-11-09) tog bort fotokontrollen ur steg C; den gamla vägen hade den, den nya litade enbart på valet. Steg A/L och bildtestets Googlerader hade bara textregler.
 *   3. Textreglerna (adressens sökväg, titeln) ser bara det sidan SÄGER. En sida om "Stockholm" nämner modellen även när den första bilden är fåtöljen i samma serie.
 *
 * Tre försvar, i ordning efter pris. Bara det sista är ett omdöme om själva bilden, och det är det som avgör:
 *   1. TEXTEN (gratis): bildens filnamn, sidans titel och adress. Säger de entydigt en ANNAN kategori ("stockholm-fatolj.jpg" för en soffa) är bilden bortsorterad innan den ens hämtas.
 *   2. BILDEN (ett litet anrop, cachat på bildens innehåll): ett FRISTÅENDE omdöme om huvudmotivet — inte det jämförande valets, som har märke, titlar och jämförelsen att fundera på. Motivet jämförs
 *      direkt, i kod, med kandidatens kategori; ett fritt resonemang kan inte godkänna en fåtölj som soffa.
 *   3. OSÄKERT = INGEN BILD, om inte texten bekräftar kategorin. Går bildkontrollen inte att göra (tidsgräns, belastning) godkänns bilden bara när dess egen text säger rätt kategori. Annars hellre ett
 *      ärligt "ingen bild" än en gissning: "Ingen bild hellre än fel bild" gäller kategorin lika mycket som modellen.
 *
 * Kategorin som krävs kommer från kandidaten (säljarens egen bild avgör den, se pipeline/identify.ts). Är den okänd finns inget att jämföra med och grinden släpper igenom, men det loggas.
 */

import { bedomReferensbild, familjerI, motsagerTyp, motsagerUndertyp, typfamilj, typnamn, undertypFamilj, type Referensbedomning, type Typfamilj, type Undertyp } from "./candidateType.js";

const log = (...a: unknown[]) => console.log("[kategori]", ...a);

/**
 * Vad bilden ska visa: kategorin (alltid när den är känd) och, när kandidaten har en, undertypen ("barstol"). `bort`: namn som inte räknas som bevis i en text — märket och modellen.
 *
 * SAMMA ORD I NAMNET OCH KATEGORIN: märket "Soffadirekt" innehåller "soffa", så varje titel med butiksnamnet ("Stockholm fåtölj | Soffadirekt") lästes som en soffatext och motsade aldrig en soffa
 * — textreglerna var blinda just i fältprovets fall. Modellnamn har samma fälla ("Bordeaux" innehåller "bord", "Stolpe" innehåller "stol"). Namnen plockas därför bort ur texten innan kategorin läses.
 */
export interface Kategorikrav {
  fam: Typfamilj | null;
  undertyp: Undertyp | null;
  bort?: string[];
}

/** Kravet för en kandidat. Undertypen bär sin egen familj, så att en barstol utan produkttyp ändå ger "stol". */
export function kravFran(c: { brand?: string | null; model?: string | null; productType?: string | null; undertyp?: Undertyp | null }): Kategorikrav {
  const undertyp = c.undertyp ?? null;
  return { fam: typfamilj(c.productType) ?? (undertyp ? undertypFamilj(undertyp) : null), undertyp, bort: [c.brand, c.model].filter((x): x is string => !!x) };
}

/** Kravet ur ett färdigt val-sammanhang (ValjCtx), som redan bär kategorin: familjen, och undertypens familj när den saknas. */
export function kravUrCtx(c: { brand?: string | null; model?: string | null; fam?: Typfamilj | null; undertyp?: Undertyp | null }): Kategorikrav {
  const undertyp = c.undertyp ?? null;
  return { fam: c.fam ?? (undertyp ? undertypFamilj(undertyp) : null), undertyp, bort: [c.brand, c.model].filter((x): x is string => !!x) };
}

const ren = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

/** Ett namn eller en adress till de ord som ska bort: ett värdnamn ("www.soffadirekt.se") ger sina etiketter utan toppdomänen ("soffadirekt"), annars namnet självt. */
function namnord(n: string): string[] {
  const t = n.trim();
  if (!t) return [];
  let host: string | null = null;
  if (/^https?:\/\//i.test(t)) {
    try {
      host = new URL(t).hostname;
    } catch {
      return [];
    }
  } else if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(t)) host = t;
  if (!host) return [ren(t)];
  const etiketter = host.toLowerCase().split(".").filter((e) => e && e !== "www");
  // Toppdomänen ("se", "com", "co.uk") är inget namn.
  while (etiketter.length > 1 && (etiketter.at(-1)!.length <= 3 || etiketter.at(-1) === "info")) etiketter.pop();
  return etiketter.map(ren);
}

/** Texten med namnen (märke, modell, sajt) borttagna, normaliserad. Namn under tre tecken tas inte bort (de skulle klippa sönder vanliga ord). Ren funktion. */
export function utanNamn(text: string, namn: Array<string | null | undefined> = []): string {
  let t = ` ${ren(text)} `;
  for (const n of namn) {
    if (!n) continue;
    for (const ord of namnord(n)) if (ord.length >= 3) t = t.split(ord).join(" ");
  }
  return t;
}

/** Grinden är PÅ som förval; LOOPA_KATEGORIGRIND=0 stänger av den (nödbroms: den stänger vid osäkerhet, så en Gemini som ligger nere eller strular ger "ingen bild" i stället för en gissning). */
export const grindPa = (): boolean => process.env.LOOPA_KATEGORIGRIND !== "0";

export type Dom = "ratt" | "fel" | "okant";

/**
 * Vad texterna (filnamn, titel, adress) säger om kategorin. "fel": de nämner en annan kategori och inte den rätta. "ratt": de nämner den rätta (och inte en undertyp som motsäger). "okant": de säger inget
 * eller flera ("Soffor, fåtöljer och bord"): då avgör bilden. Ren funktion.
 */
export function textDom(krav: Kategorikrav, texter: Array<string | null | undefined>, bort: Array<string | null | undefined> = []): Dom {
  if (!krav.fam) return "okant";
  // Namnen (märke, modell, och sajten texten kommer från) är inget bevis om kategori: se Kategorikrav.
  const t = utanNamn(texter.filter((x): x is string => !!x).join(" \n "), [...(krav.bort ?? []), ...bort]);
  if (!t.trim()) return "okant";
  if (motsagerTyp(t, krav.fam) || (krav.undertyp && motsagerUndertyp(t, krav.undertyp))) return "fel";
  // Bekräftar gör bara en text som säger EN kategori och det är den rätta: "Soffor, fåtöljer och bord" säger ingenting om vad bilden visar.
  const f = familjerI(t);
  return f.size === 1 && f.has(krav.fam) ? "ratt" : "okant";
}

/** Bildens filnamn utan ändelse, avkodat ("stockholm-fatolj-front.jpg" → "stockholm-fatolj-front"). Tom när adressen inte går att läsa. */
export function filnamnUr(url: string): string {
  try {
    const sista = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    let namn = sista;
    try {
      namn = decodeURIComponent(sista);
    } catch {
      /* trasig kodning: texten som den är */
    }
    return namn.replace(/\.[a-z0-9]{2,5}$/i, "");
  } catch {
    return "";
  }
}

// --- Bildens egen bedömning -------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Högst så många samtidiga bildbedömningar (24 samtidiga gav övergående tidsgränsfel vid fyra förslag, mätt 2026-11-07). Köas med direktöverlämning, så att taket aldrig överskrids. */
const MAX_SAMTIDIGA = 8;
let aktiva = 0;
const ko: Array<() => void> = [];
async function medPlats<T>(fn: () => Promise<T>): Promise<T> {
  if (aktiva >= MAX_SAMTIDIGA) await new Promise<void>((klar) => ko.push(klar));
  else aktiva++;
  try {
    return await fn();
  } finally {
    const nasta = ko.shift();
    if (nasta) nasta();
    else aktiva--;
  }
}

const OKANT: Referensbedomning = { typ: null, katalog: null, undertyp: null, motiv: null };

/** Bildens huvudmotiv mot kravet: "fel" när det är en annan kategori (eller inget foto av hela möbeln), "ratt" när det är rätt, "okant" när bedömningen inte gick att göra. */
export async function bildDom(lokal: string, krav: Kategorikrav): Promise<{ dom: Dom; motiv: string | null }> {
  if (!krav.fam) return { dom: "okant", motiv: null };
  const fam = krav.fam;
  const b = await medPlats(() => bedomReferensbild(lokal, fam, krav.undertyp).catch(() => OKANT));
  const motiv = b.motiv ?? null;
  // Motivet är det direkta beviset: en fåtölj på bilden är fel för en soffa, hur väl resten stämmer.
  if (motiv && motiv !== fam) return { dom: "fel", motiv };
  if (b.typ === false || b.undertyp === false) return { dom: "fel", motiv };
  if (b.typ === true) return { dom: "ratt", motiv: motiv ?? fam };
  return { dom: "okant", motiv };
}

export interface Grindsvar {
  ok: boolean;
  skal: string;
}

/**
 * Får den hämtade bilden (`/api/kandidatbild/<sha1>.jpg`) bli kortets bild? `texter`: bildens egna ord (filnamn, sidans titel) — de används bara för att bekräfta när bildkontrollen inte gick att göra.
 * Bildens eget omdöme går alltid före texten: ser bilden ut som rätt kategori spelar det ingen roll att filnamnet var slarvigt, och tvärtom. Kastar aldrig.
 */
export async function grindBild(lokal: string, krav: Kategorikrav, texter: Array<string | null | undefined> = [], bort: Array<string | null | undefined> = []): Promise<Grindsvar> {
  if (!krav.fam) return { ok: true, skal: "kategorin är okänd: ingen kontroll" };
  if (!grindPa()) return { ok: true, skal: "kategorigrinden är avstängd (LOOPA_KATEGORIGRIND=0)" };
  const mal = krav.undertyp ? `${typnamn(krav.fam)} (${krav.undertyp})` : typnamn(krav.fam);
  const b = await bildDom(lokal, krav).catch(() => ({ dom: "okant" as Dom, motiv: null }));
  if (b.dom === "ratt") return { ok: true, skal: `bilden visar ${mal}` };
  if (b.dom === "fel") return { ok: false, skal: `bilden visar ${b.motiv && b.motiv !== krav.fam ? (b.motiv === "annat" ? "något annat än möbeln" : b.motiv) : "inte hela möbeln som ett foto"}, vi söker ${mal}` };
  // Osäkert: bara en text som bekräftar kategorin kan rädda bilden.
  if (textDom(krav, texter, bort) === "ratt") return { ok: true, skal: `bilden gick inte att bedöma, men texten säger ${mal}` };
  return { ok: false, skal: `bilden gick inte att bedöma och inget i texten bekräftar ${mal}` };
}

/** Loggar ett avvisande (ett ställe för formen, så att samma rad går att söka på i loggen). */
export function loggaAvvisad(vem: string, vad: string, skal: string): void {
  log(`${vem}: ${vad} avvisad — ${skal}`);
}

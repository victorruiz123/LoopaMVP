/**
 * PRISSÄTTNING MED GOOGLES AI-LÄGE (2026-12-16).
 *
 * Förut kom prisförslaget ur en egen motor (Price_engine, percentiler över en korpus av utropspriser). Här frågar vi i stället Googles AI-läge via SerpApi — en ren textfråga, ingen bild —
 * vad möbeln går för begagnad i Sverige just nu, och ber om TRE tal:
 *
 *   snabb          priset för en riktigt snabb försäljning (grönt, till vänster i reglaget)
 *   rekommenderat  ett rättvist pris, medvetet i den LÄGRE delen av det rimliga, för vi utgår från att möbeln ska säljas snabbt
 *   högt           priset som maximerar intäkten, med risk för lång tid (rött, till höger)
 *
 * Talen kommer på en sista rad i ett fast format (PRIS: snabb=…; rekommenderat=…; högt=…; nypris=…; säkerhet=…) som läses här. Allt annat i svaret är motiveringen och visas som den är.
 *
 * VAD DET HÄR ÄR OCH INTE ÄR. Det är AI-lägets bedömning utifrån annonser och sidor det hittar — inte en uppslagning i en egen databas och inte "riktiga försäljningspriser". Det syns i texten
 * säljaren ser (se web/src/screens/PriceScreen.tsx). Ett svar som inte går att läsa eller som är orimligt blir ETT FEL, aldrig ett gissat tal: hellre inget förslag (säljaren sätter då priset
 * själv, ManuellPrisplan) än ett förslag som ser säkert ut utan att vara det.
 *
 * KOSTNAD: en sökning per fråga (ca 0,2 kr), räknad mot dygnstaket i session.ts. Inga uppföljningsfrågor, inga bildsökningar.
 */

import { SerpApiError, serpApiSearch, type SerpApiJson, type SerpApiParams } from "./client.js";
import { NO_ANSWER, answerText } from "./render.js";
import { chargeSearch } from "./session.js";

// --- Frågan --------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface PrisFraga {
  brand: string | null;
  model: string;
  /** Möbeltyp om den är känd ("soffa", "stol", …). Hjälper AI-läget välja rätt produkt när namnet är tvetydigt. */
  productType?: string | null;
  /** Utförande säljaren eller identifieringen angett — färg, klädsel, material ("grått tyg", "ek"). */
  variant?: string[] | string | null;
  /** Skickets namn ur besiktningen: "Nyskick", "Mycket bra skick", "Bra skick", "Okej skick". */
  condition?: string | null;
  /** Skadorna, redan i ord ("Armstöd: repa i lacken (tydlig)"). */
  damages?: string[];
  /** Antal exemplar säljaren har. Priserna ska ändå gälla EN möbel; antalet bara nämns för sammanhanget. */
  antal?: number | null;
  /** Fritext som säljaren eller testsidan vill lägga till ("mått 180×90", "köpt 2021"). */
  extra?: string | null;
}

const clean = (s: string | null | undefined, max = 160): string => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Skickets ord, så som en köpare läser dem. */
function skickText(condition: string | null | undefined): string {
  const c = clean(condition, 60);
  if (!c) return "okänt skick";
  return c;
}

/**
 * Frågan till AI-läget. Svenska, kort och med ett strikt slutformat. Rubriken säger att talen gäller ETT exemplar i det beskrivna skicket, och att de ska vara PÅ FINDANDE för just den här modellen:
 * utan det blandar AI-läget gärna ihop modellen med liknande (en Lamino med en annan trästol) eller redovisar ett setpris.
 */
export function prisPrompt(q: PrisFraga): string {
  const namn = [clean(q.brand, 80), clean(q.model, 120)].filter(Boolean).join(" ");
  const variant = (Array.isArray(q.variant) ? q.variant : q.variant ? [q.variant] : []).map((v) => clean(v, 60)).filter(Boolean);
  const skador = (q.damages ?? []).map((d) => clean(d, 200)).filter(Boolean).slice(0, 12);
  const rader = [
    `Möbel: ${namn}${q.productType ? ` (${clean(q.productType, 40)})` : ""}`,
    variant.length ? `Utförande: ${variant.join(", ")}` : null,
    `Skick: ${skickText(q.condition)}`,
    skador.length ? `Kända anmärkningar:\n${skador.map((d) => `- ${d}`).join("\n")}` : "Kända anmärkningar: inga som säljaren eller besiktningen hittat",
    q.antal && q.antal > 1 ? `Säljaren har ${q.antal} st. Priserna nedan gäller ändå ETT exemplar.` : null,
    clean(q.extra, 300) ? `Övrigt: ${clean(q.extra, 300)}` : null,
  ].filter((r): r is string => !!r);

  return [
    "Du är en erfaren värderare av begagnade möbler och kan den svenska andrahandsmarknaden (Blocket, Tradera, Facebook Marketplace, Sellpy, Vinted och liknande).",
    "",
    ...rader,
    "",
    "Jag ska sälja den här möbeln begagnad i Sverige och vill ha ett prisförslag på tre nivåer, i svenska kronor, för ETT exemplar i det skick som beskrivs:",
    "VIKTIGAST: säljaren vill sälja SNABBT och billigt hellre än dyrt. Alla tre priserna ska vara låga. Tänk dig MEDIANEN av vad exemplar av samma modell, storlek och skick faktiskt har SÅLTS för i Sverige (slutpriser, inte utgångspriser). Rekommenderat ska ligga UNDER den medianen, aldrig på eller över.",
    "- snabb: ett riktigt lågt pris som ger en försäljning inom några dagar, ungefär 40 % under rekommenderat (ungefär halva medianen). Köparen ska tycka att det är ett fynd. Det får vara riktigt lågt.",
    "- rekommenderat: ett pris UNDER medianen, ungefär 20–30 % under den, så att möbeln brukar bli såld inom en vecka. Hellre ett pris som känns lite för lågt än lite för högt. Det ska ligga närmare snabb än högt.",
    "- högt: det högsta pris där möbeln fortfarande går att sälja inom några veckor, ungefär medianen och aldrig över den. Högst ungefär 30 % över rekommenderat. Inget drömpris.",
    "Räkneexempel (bara för resonemanget): är medianen 6 500 kr blir högt ca 6 500 kr, rekommenderat ca 5 000 kr och snabb ca 3 000 kr. Priserna för en begagnad möbel kan vara betydligt lägre än nypriset och än annonserna du ser: använd gärna hela den låga delen av skalan.",
    "",
    "Så här går du till väga:",
    "- Utgå i första hand från vad just den här modellen i samma storlek annonseras för begagnad i Sverige. Hittar du inga sådana annonser, uppskatta ändå: utgå från nypriset (räkna med vanlig kampanjrabatt) och från vad liknande möbler av samma märke, typ och storlek går för begagnade.",
    "- Du ska alltid ge en uppskattning när möbeln finns att köpa ny eller begagnad. Brist på exakta annonser är inget skäl att avstå; sätt i stället säkerhet=låg. Svara bara PRIS: okänt om du inte alls kan avgöra vilken möbel det är.",
    "- Annonspriser är utgångspriser: det som faktiskt betalas ligger ofta 10–20 % lägre. Räkna medianen på det som SÅLTS, inte på annonspriserna och aldrig på de dyraste annonserna. Är du osäker, välj det lägre priset.",
    "- Priserna gäller en möbel. Är annonserna du hittar setpriser (till exempel 4 stolar), dela på antalet.",
    "- Frakt ingår inte. Räkna med att köparen hämtar.",
    "- Skicket och anmärkningarna ska påverka priserna: sämre skick ger lägre priser.",
    "- Skriv snabb < rekommenderat < högt, avrunda till jämna tiotal (jämna hundratal över 2 000 kr).",
    "- nypris: skriv det om du hittar det hos tillverkaren eller en återförsäljare, annars okänt.",
    "- säkerhet: hög = flera annonser för just den här modellen; medel = få annonser eller bara närliggande modeller; låg = en uppskattning utifrån nypriset.",
    "",
    "Svara med två till fyra korta meningar som motiverar priserna (vad liknande exemplar annonseras för, och hur skicket påverkar). Avsluta inte med frågor eller erbjudanden om mer hjälp. Sista raden ska vara EXAKT på det här formatet, med tre heltal, utan annan text på raden:",
    "PRIS: snabb=<heltal>; rekommenderat=<heltal>; högt=<heltal>; nypris=<heltal eller okänt>; säkerhet=<hög, medel eller låg>",
  ].join("\n");
}

// --- Svaret --------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export type Sakerhet = "hög" | "medel" | "låg";

export interface TolkatPris {
  snabb: number;
  rekommenderat: number;
  hogt: number;
  nypris: number | null;
  sakerhet: Sakerhet | null;
  /** "rad" = sista raden i det avtalade formatet; "los" = talen hittades med sina etiketter någon annanstans i svaret. */
  hur: "rad" | "los";
}

/** Ett tal ur en bit text: "1 200", "1.200", "1 200 kr", "ca 1200:-". Null om inget tal står först. */
function talUr(bit: string): number | null {
  const m = /^\s*(?:ca\.?|cirka|omkring|~)?\s*(\d{1,3}(?:[ .  ]\d{3})+|\d+)/i.exec(bit);
  if (!m) return null;
  const n = Number(m[1].replace(/[ .  ]/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** Talet efter en etikett ("snabb=1200", "Snabb försäljning: 1 200 kr"). Första träffen. */
function efter(text: string, etikett: RegExp): number | null {
  const re = new RegExp(`(?:${etikett.source})[^\\d\\n]{0,40}?[=:]\\s*`, "i");
  const m = re.exec(text);
  return m ? talUr(text.slice(m.index + m[0].length)) : null;
}

const SNABB = /snabb\w*/;
const REK = /rekommenderat\w*|rek\b/;
const HOGT = /h(?:ö|o)gt|h(?:ö|o)g\b|maxim\w*/;

/** Raden med "PRIS:" — den sista, eftersom motiveringen kan nämna ordet tidigare. Markdownstjärnor och punktmarkörer läses förbi. */
function prisRad(svar: string): string | null {
  const rader = svar.split(/\r?\n/).map((r) => r.replace(/[*_`>#]/g, "").replace(/^\s*[-•]\s*/, "").trim());
  for (let i = rader.length - 1; i >= 0; i--) if (/^PRIS\s*:/i.test(rader[i])) return rader[i];
  return null;
}

/** Sa AI-läget uttryckligen att det inte kan sätta något pris? Både "PRIS: okänt" och "PRIS: snabb=okänt; rekommenderat=okänt; …" räknas. */
export function arOkant(svar: string): boolean {
  const rad = prisRad(svar);
  return !!rad && /^PRIS\s*:\s*(?:okänt|okant|saknas|inget|snabb\s*=\s*(?:okänt|okant|saknas))/i.test(rad);
}

/** Rundar till något en säljare skulle skriva: tiotal under 2 000 kr, annars hundratal. */
export function rundaPris(v: number): number {
  return v >= 2000 ? Math.round(v / 100) * 100 : Math.max(10, Math.round(v / 10) * 10);
}

/** Tre tal ur en bit text (en prisrad, eller hela svaret): snabb, rekommenderat, högt. Null om något saknas, är noll, ligger i fel ordning eller spannet är orimligt brett. */
function lasTriple(text: string): { snabb: number; rekommenderat: number; hogt: number } | null {
  const snabb = efter(text, SNABB);
  const rek = efter(text, REK);
  const hogt = efter(text, HOGT);
  if (snabb === null || rek === null || hogt === null) return null;
  if (snabb <= 0 || rek <= 0 || hogt <= 0) return null;
  if (!(snabb <= rek && rek <= hogt)) return null;
  if (hogt > snabb * 6) return null;
  return { snabb: rundaPris(snabb), rekommenderat: rundaPris(rek), hogt: rundaPris(hogt) };
}

const lasSakerhet = (text: string): Sakerhet | null => {
  const s = /s(?:ä|a)kerhet\s*[=:]\s*(h(?:ö|o)g|medel|l(?:å|a)g)/i.exec(text)?.[1]?.toLowerCase() ?? null;
  return s === null ? null : s.startsWith("h") ? "hög" : s.startsWith("m") ? "medel" : "låg";
};

const lasNypris = (text: string): number | null => {
  const ny = efter(text, /nypris\w*/);
  return ny && ny > 0 ? ny : null;
};

/**
 * Läser tre priser ur svaret. Ren funktion: ingen sökning, inget nät.
 *
 * Först sista raden i det avtalade formatet, sedan etiketterna var som helst i texten (AI-läget skriver ibland "**Snabb försäljning:** 1 200 kr" i stället för raden). Talen måste vara
 * rimliga tillsammans: alla över 0, snabb ≤ rekommenderat ≤ högt, och högt högst sex gånger snabb — ett spann bredare än så är en blandning av olika möbler, inte ett pris. Annars null.
 * `PRIS: okänt` är ett ärligt "vet inte" och ger också null.
 */
export function tolkaPris(svar: string): TolkatPris | null {
  const rad = prisRad(svar);
  if (arOkant(svar)) return null;

  const las = (text: string, hur: TolkatPris["hur"]): TolkatPris | null => {
    const t = lasTriple(text);
    return t ? { ...t, nypris: lasNypris(text), sakerhet: lasSakerhet(text), hur } : null;
  };

  if (rad) {
    const r = las(rad, "rad");
    if (r) return r;
  }
  // Lös läsning ur hela texten, men inte om AI-läget uttryckligen sagt okänt på raden.
  return las(svar.replace(/[*_`]/g, ""), "los");
}

// --- Rutnätet: alla fyra skick i EN fråga ----------------------------------------------------------------------------------------------------------------------------------------

/**
 * VARFÖR ETT RUTNÄT (mätt 2026-12-16). Samma fråga om ETT skick gav rekommenderat 750–1 200 kr för Bolia Zyl Puff över sex körningar (variation 21 %), 250–350 för IKEA Poäng (16 %) och 6 500–8 500
 * för Swedese Lamino (10 %). När samma fråga bad om alla fyra skick på en gång blev svaren nästan identiska mellan körningarna (Bra skick: 850, 850, 850, 1 050 kr) och alltid stigande med skicket.
 * Ett rutnät är dessutom CACHEBART per modell: skicket väljer rad, och priset för "Mycket bra skick" och "Okej skick" kommer från samma svar som "Bra skick" och kan inte hamna i fel ordning.
 */
export const PRIS_SKICK = ["Nyskick", "Mycket bra skick", "Bra skick", "Okej skick"] as const;
export type Skick = (typeof PRIS_SKICK)[number];
export interface Prisrad {
  snabb: number;
  rekommenderat: number;
  hogt: number;
}
export type PrisRutnat = Record<Skick, Prisrad>;

// --- Spannet säljaren ser (2026-12-17) ---------------------------------------------------------------------------------------------------------------------------------------------

const andelUr = (env: string | undefined, forval: number, min: number, max: number): number => {
  const n = Number(env);
  return Number.isFinite(n) && n >= min && n <= max && env?.trim() ? n : forval;
};

/** "Snabb" ligger högst så här stor andel av rekommenderat (förval 70 %, alltså minst 30 % lägre). Användaren ville ha ett tydligare avstånd mellan rekommenderat och snabb försäljning. */
export const snabbAndel = (): number => andelUr(process.env.PRIS_SNABB_ANDEL, 0.7, 0.4, 0.95);
/** "Högt" ligger högst så här stor andel av rekommenderat (förval 140 %). Det är också taket säljaren får sätta startpriset på (se priceLimits.ts): vi vill att möblerna ska säljas. */
export const hogtAndel = (): number => andelUr(process.env.PRIS_HOGT_ANDEL, 1.4, 1.05, 2);

/**
 * Gör spannet kring rekommenderat tydligt: snabb högst `snabbAndel` av rekommenderat, högt högst `hogtAndel`. Bara NERÅT för de två ytterkanterna — AI-lägets egna tal behålls när de redan ligger
 * innanför. Görs vid LÄSNING och inte när priset sparas, så att minnet håller AI-lägets rena tal och andelarna går att ändra utan att räkna om (och betala) något. Ren funktion; bevarar ordningen
 * mellan skicken: båda uttrycken är växande i rekommenderat, och rundaPris också.
 */
export function justeraSpann(rad: Prisrad): Prisrad {
  const rek = rad.rekommenderat;
  return {
    snabb: Math.min(rad.snabb, rek, rundaPris(rek * snabbAndel())),
    rekommenderat: rek,
    hogt: Math.max(rek, Math.min(rad.hogt, rundaPris(rek * hogtAndel()))),
  };
}

export function justeraRutnat(r: PrisRutnat): PrisRutnat {
  const ut = {} as PrisRutnat;
  for (const skick of PRIS_SKICK) ut[skick] = justeraSpann(r[skick]);
  return ut;
}

/** Skickets namn (besiktningens "canonicalCondition" eller fri text) till en rad i rutnätet. Okänt eller utan skick läses som "Bra skick": mitt i skalan, aldrig det bästa. */
export function skickRad(condition: string | null | undefined): Skick {
  const c = (condition ?? "").toLowerCase();
  if (/nyskick|som ny\b/.test(c)) return "Nyskick";
  if (/mycket bra/.test(c)) return "Mycket bra skick";
  if (/okej|ok skick|dåligt|slitet|nött/.test(c)) return "Okej skick";
  return "Bra skick";
}

/**
 * Frågan för rutnätet: möbeln, inget skick (alla fyra efterfrågas) och fyra prisrader i fast format. Skadorna ingår inte — de ligger redan i skicket de gav.
 *
 * `nod: true` är NÖDFRÅGAN (2026-12-17: "AI:n ska ALLTID ge ett pris"). Den ställs bara när den vanliga frågan inte gav något läsbart pris, och den får inte avstå: hittar AI-läget inte just den här
 * modellen ska det uppskatta utifrån märkets prisnivå och vad liknande möbler av samma typ går för. Svaret sparas som ett tunt pris (ett prov, ett dygn) och är alltid säkerhet=låg.
 */
export function prisRutnatPrompt(q: Pick<PrisFraga, "brand" | "model" | "productType">, opts: { nod?: boolean } = {}): string {
  const namn = [clean(q.brand, 80), clean(q.model, 120)].filter(Boolean).join(" ");
  const typ = clean(q.productType, 40) || "möbel";
  return [
    "Du är en erfaren värderare av begagnade möbler och kan den svenska andrahandsmarknaden (Blocket, Tradera, Facebook Marketplace, Sellpy, Vinted och liknande).",
    "",
    `Möbel: ${namn}${q.productType ? ` (${clean(q.productType, 40)})` : ""}`,
    "",
    "Jag ska sälja den här möbeln begagnad i Sverige och vill ha ett prisförslag på tre nivåer, i svenska kronor, för ETT exemplar, och det för vart och ett av fyra skick:",
    "- Nyskick: aldrig eller knappt använd.",
    "- Mycket bra skick: små tecken på användning.",
    "- Bra skick: normalt slitage, inga större skador.",
    "- Okej skick: tydligt slitage eller mindre skador.",
    "",
    "De tre nivåerna är:",
    "VIKTIGAST: säljaren vill sälja SNABBT och billigt hellre än dyrt. Alla tre priserna ska vara låga. Tänk dig MEDIANEN av vad exemplar av samma modell, storlek och skick faktiskt har SÅLTS för i Sverige (slutpriser, inte utgångspriser). Rekommenderat ska ligga UNDER den medianen, aldrig på eller över.",
    "- snabb: ett riktigt lågt pris som ger en försäljning inom några dagar, ungefär 40 % under rekommenderat (ungefär halva medianen). Köparen ska tycka att det är ett fynd. Det får vara riktigt lågt.",
    "- rekommenderat: ett pris UNDER medianen, ungefär 20–30 % under den, så att möbeln brukar bli såld inom en vecka. Hellre ett pris som känns lite för lågt än lite för högt. Det ska ligga närmare snabb än högt.",
    "- högt: det högsta pris där möbeln fortfarande går att sälja inom några veckor, ungefär medianen och aldrig över den. Högst ungefär 30 % över rekommenderat. Inget drömpris.",
    "Räkneexempel (bara för resonemanget): är medianen 6 500 kr blir högt ca 6 500 kr, rekommenderat ca 5 000 kr och snabb ca 3 000 kr. Priserna för en begagnad möbel kan vara betydligt lägre än nypriset och än annonserna du ser: använd gärna hela den låga delen av skalan.",
    "",
    "Så här går du till väga:",
    "- Utgå i första hand från vad just den här modellen i samma storlek annonseras för begagnad i Sverige. Hittar du inga sådana annonser, uppskatta ändå: utgå från nypriset (räkna med vanlig kampanjrabatt) och från vad liknande möbler av samma märke, typ och storlek går för begagnade.",
    opts.nod
      ? `- VIKTIGT: du MÅSTE ange priser, även om du inte hittar just den här modellen. Hittar du den inte: uppskatta utifrån märkets vanliga prisnivå och vad liknande ${typ} av det här slaget går för begagnade i Sverige. Svara ALDRIG okänt. Sätt säkerhet=låg.`
      : "- Du ska alltid ge en uppskattning när möbeln finns att köpa ny eller begagnad. Brist på exakta annonser är inget skäl att avstå; sätt i stället säkerhet=låg. Svara bara PRIS: okänt om du inte alls kan avgöra vilken möbel det är.",
    "- Annonspriser är utgångspriser: det som faktiskt betalas ligger ofta 10–20 % lägre. Räkna medianen på det som SÅLTS, inte på annonspriserna och aldrig på de dyraste annonserna. Är du osäker, välj det lägre priset.",
    "- Priserna gäller en möbel. Är annonserna du hittar setpriser (till exempel 4 stolar), dela på antalet.",
    "- Frakt ingår inte. Räkna med att köparen hämtar.",
    "- Sämre skick ger lägre priser: för varje nivå ska snabb, rekommenderat och högt vara lika höga eller lägre än raden ovanför.",
    "- Skriv snabb < rekommenderat < högt, avrunda till jämna tiotal (jämna hundratal över 2 000 kr).",
    "- nypris: skriv det om du hittar det hos tillverkaren eller en återförsäljare, annars okänt.",
    "- säkerhet: hög = flera annonser för just den här modellen; medel = få annonser eller bara närliggande modeller; låg = en uppskattning utifrån nypriset.",
    "",
    "Svara med två till fyra korta meningar som motiverar priserna (vad liknande exemplar annonseras för). Avsluta inte med frågor eller erbjudanden om mer hjälp. Avsluta med exakt dessa fem rader, utan annan text på raderna:",
    "PRIS Nyskick: snabb=<heltal>; rekommenderat=<heltal>; högt=<heltal>",
    "PRIS Mycket bra skick: snabb=<heltal>; rekommenderat=<heltal>; högt=<heltal>",
    "PRIS Bra skick: snabb=<heltal>; rekommenderat=<heltal>; högt=<heltal>",
    "PRIS Okej skick: snabb=<heltal>; rekommenderat=<heltal>; högt=<heltal>",
    "ÖVRIGT: nypris=<heltal eller okänt>; säkerhet=<hög, medel eller låg>",
  ].join("\n");
}

export interface TolkatRutnat {
  rutnat: PrisRutnat;
  nypris: number | null;
  sakerhet: Sakerhet | null;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Läser de fyra prisraderna. Alla fyra måste vara giltiga var för sig (samma regler som en enskild prisrad) och tillsammans: snabb, rekommenderat och högt får inte stiga när skicket blir sämre.
 * Annars null — ett rutnät som säger att "Okej skick" är värt mer än "Nyskick" är ett svar som inte går att lita på i någon av raderna. Ren funktion.
 */
export function tolkaRutnat(svar: string): TolkatRutnat | null {
  if (arOkant(svar)) return null;
  const rader = svar.split(/\r?\n/).map((r) => r.replace(/[*_`>#]/g, "").replace(/^\s*[-•]\s*/, "").trim());
  const rutnat = {} as PrisRutnat;
  for (const skick of PRIS_SKICK) {
    const rad = [...rader].reverse().find((r) => new RegExp(`^PRIS\\s+${escapeRe(skick)}\\s*:`, "i").test(r));
    const t = rad ? lasTriple(rad) : null;
    if (!t) return null;
    rutnat[skick] = t;
  }
  for (let i = 1; i < PRIS_SKICK.length; i++) {
    const bättre = rutnat[PRIS_SKICK[i - 1]];
    const sämre = rutnat[PRIS_SKICK[i]];
    if (sämre.snabb > bättre.snabb || sämre.rekommenderat > bättre.rekommenderat || sämre.hogt > bättre.hogt) return null;
  }
  const ovrigt = [...rader].reverse().find((r) => /^(?:ÖVRIGT|OVRIGT)\s*:/i.test(r)) ?? svar;
  return { rutnat, nypris: lasNypris(ovrigt), sakerhet: lasSakerhet(ovrigt) };
}

/**
 * Median av flera rutnät, fält för fält och rad för rad. Vid jämnt antal tas det LÄGRE av de två mittersta: samma val som måttminnet gör (ett tal någon faktiskt gav) och det som passar vår
 * linje, att hellre ligga lågt än högt. Medianen av tal som var för sig är ordnade (snabb ≤ rekommenderat ≤ högt, bättre skick ≥ sämre) är själv ordnad, så resultatet är giltigt utan efterkontroll.
 */
export function medianRutnat(rutnat: PrisRutnat[]): PrisRutnat {
  const med = (v: number[]): number => {
    const s = [...v].sort((a, b) => a - b);
    return s[Math.ceil(s.length / 2) - 1];
  };
  const ut = {} as PrisRutnat;
  for (const skick of PRIS_SKICK) {
    ut[skick] = {
      snabb: rundaPris(med(rutnat.map((r) => r[skick].snabb))),
      rekommenderat: rundaPris(med(rutnat.map((r) => r[skick].rekommenderat))),
      hogt: rundaPris(med(rutnat.map((r) => r[skick].hogt))),
    };
  }
  return ut;
}

// --- Anropet -------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface PrisKalla {
  title: string;
  url: string | null;
  source: string | null;
}

export interface AiPris {
  low: number;
  default: number;
  high: number;
  newPrice: number | null;
  confidence: Sakerhet | null;
  /** AI-lägets motivering, utan prisraden och utan källistan. */
  reasoning: string;
  /** Hela svaret som AI-läget gav (för granskning på testsidan). */
  answer: string;
  sources: PrisKalla[];
  /** Fanns talen på sista raden eller bara löst i texten? */
  parse: TolkatPris["hur"];
  latencyMs: number;
  searchId: string | null;
  googleUrl: string | null;
  prompt: string;
}

/** Felet när svaret kom men inte gick att lita på — skilt från SerpApiError (nätet, nyckeln, taket) så att anroparen kan säga vilket. */
export class AiPrisFel extends Error {
  /** Svaret AI-läget gav, om något. Visas på testsidan så att man ser VAD det sa. */
  answer: string | null;
  /** okant = AI-läget sa uttryckligen att det inte hittade något att jämföra med (ett riktigt svar); annars gick svaret inte att använda. */
  kind: "okant" | "oanvandbart";
  constructor(message: string, answer: string | null = null, kind: "okant" | "oanvandbart" = "oanvandbart") {
    super(message);
    this.name = "AiPrisFel";
    this.answer = answer;
    this.kind = kind;
  }
}

/** Källorna i svaret, med adress när SerpApi angav en. Högst tio, utan dubbletter. */
export function kallorUr(resp: SerpApiJson): PrisKalla[] {
  const refs = Array.isArray(resp?.references) ? (resp.references as Array<Record<string, unknown>>) : [];
  const ut: PrisKalla[] = [];
  const sedda = new Set<string>();
  for (const r of refs) {
    const title = typeof r?.title === "string" ? r.title.replace(/\s+/g, " ").trim() : "";
    const link = typeof r?.link === "string" && /^https?:\/\//i.test(r.link) ? r.link : null;
    if (!title && !link) continue;
    const key = link ?? title;
    if (sedda.has(key)) continue;
    sedda.add(key);
    ut.push({ title: title || (link as string), url: link, source: typeof r?.source === "string" && r.source.trim() ? r.source.trim() : null });
    if (ut.length >= 10) break;
  }
  return ut;
}

/** Motiveringen: svaret utan prisraden. */
function motivering(svar: string): string {
  return svar
    .split(/\r?\n/)
    .filter((r) => !/^[\s*_`>#-]*(?:PRIS|ÖVRIGT|OVRIGT)\b[^:\n]{0,30}:/i.test(r))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * SerpApi lämnar kvar Googles markeringar i texten ("[Start på markering] … [Slut på markering]", mätt 2026-12-16) och AI-läget tackar gärna av med "berätta mer så hjälper jag dig". Båda tas bort före
 * läsningen och före visningen: markeringarna är inget säljaren ska se, och en avslutande fråga är inte en del av motiveringen.
 */
export function rensaSvar(svar: string): string {
  const text = svar
    .replace(/\s*\[(?:Start|Slut) på markering\]\s*/gi, " ")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ");
  // En avslutande erbjudan-eller-fråga-rad ("Om du vill finjustera priset, berätta:") och punktlistan under den tas bort, var den än står. Prisraden rörs aldrig.
  const AVTACKNING = /finjustera|berätta (?:gärna )?(?:mer|för mig)|vill du att jag|om du vill kan jag/i;
  const ut: string[] = [];
  let hoppar = false;
  for (const rad of text.split(/\r?\n/)) {
    if (/^[\s*_`>#-]*PRIS\s*:/i.test(rad)) {
      hoppar = false;
      ut.push(rad);
    } else if (AVTACKNING.test(rad)) {
      hoppar = true;
    } else if (hoppar && (rad.trim() === "" || /^\s*[-•*]/.test(rad))) {
      continue;
    } else {
      hoppar = false;
      ut.push(rad);
    }
  }
  return ut.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const TIDSGRANS_MS = (): number => Number(process.env.SERPAPI_PRIS_TIMEOUT_MS) || 30_000;

interface Svar {
  /** Vilken språk/region-kombination som gav svaret ("sv/se" eller "en/us"). */
  variant: string;
  resp: SerpApiJson;
  answer: string;
  latencyMs: number;
  searchId: string | null;
  googleUrl: string | null;
}

/**
 * EN sökning mot AI-läget med en färdig fråga, och svaret rensat. Räknas mot dygnstaket FÖRE anropet, så ett nekat anrop kostar ingenting. Kastar SerpApiError (nyckel, tak, nät, tidsgräns) eller
 * AiPrisFel när AI-läget inte svarade alls. Läsningen av priserna ur svaret görs av anroparen.
 */
async function fragaAiLagetEnGang(prompt: string, opts: { signal?: AbortSignal; log?: (rad: string) => void }, v: { hl: string; gl: string; bild?: string }): Promise<Svar> {
  const params: SerpApiParams = {
    engine: "google_ai_mode",
    q: prompt,
    hl: v.hl,
    gl: v.gl,
    // Med ett foto bifogat är det en bildfråga, som identifieringen: den vägen svarade hela tiden när ren text inte gjorde det (se VARIANTER).
    ...(v.bild ? { image_url: v.bild } : {}),
    // Ett färskt svar varje gång. SerpApi cachar identiska sökningar i en timme, och ett cachat pris är inget nytt prov (tre prov av samma fråga hade blivit ETT svar tre gånger);
    // SERPAPI_NO_CACHE=0 släpper det (billigare, men då syns inte variationen).
    no_cache: process.env.SERPAPI_NO_CACHE === "0" ? undefined : true,
  };
  if (opts.signal?.aborted) throw new SerpApiError("Prisfrågan avbröts.");
  chargeSearch();
  const t0 = Date.now();
  let resp: SerpApiJson;
  try {
    const sok = serpApiSearch(params, { timeoutMs: TIDSGRANS_MS() });
    resp = opts.signal
      ? await Promise.race([
          sok,
          new Promise<never>((_, nej) => opts.signal!.addEventListener("abort", () => nej(new SerpApiError("Prisfrågan avbröts.")), { once: true })),
        ])
      : await sok;
  } catch (err) {
    opts.log?.(`prisfrågan föll efter ${Date.now() - t0} ms: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
  const latencyMs = Date.now() - t0;
  const answer = rensaSvar(answerText(resp));
  const meta = (resp.search_metadata ?? {}) as Record<string, unknown>;
  if (!answer || NO_ANSWER.test(answer)) throw new AiPrisFel("Googles AI-läge hade inget svar på prisfrågan.", answer || null);
  return {
    variant: `${v.bild ? "bild+" : ""}${v.hl}/${v.gl}`,
    resp,
    answer,
    latencyMs,
    searchId: typeof meta.id === "string" ? meta.id : null,
    googleUrl: typeof meta.google_url === "string" ? meta.google_url : null,
  };
}

/**
 * Hur prisfrågan ställs, i ordning, tills en ger svar.
 *
 * MÄTT 2026-12-17: Googles AI-läge svarade på ren text från Sverige (hl=sv, gl=se) på förmiddagen men gav sedan på varje fråga en sida med "Något gick fel och ett AI-svar genererades inte" (SerpApi
 * svarar "Success" med tomt innehåll på ca 1,5 s). Det gällde också helt ovidkommande frågor ("Vad är huvudstaden i Frankrike?"), så det låg inte i vår fråga. Läget var detsamma med hl=en/gl=se
 * och hl=sv/gl=us. Det som fungerade:
 *   1. "bild": samma fråga med säljarens foto bifogat (image_url), hl=sv/gl=se. En bildfråga som identifieringen, och den vägen svarade hela tiden. 5 s, prisrutnät och säkerhet=hög.
 *   2. "sv/se": ren text, som förut (svarar när Googles fel är över).
 *   3. "en/us": ren text med hl=en/gl=us. Gav ett fullständigt rutnät, men tog 15–120 s, så den är sista utvägen.
 * Ger en variant ett TOMT svar provas nästa, och den som fungerade kommer först under PRIS_RESERV_MIN minuter (förval 60), så att vi inte betalar en tom sökning per fråga i onödan. Variant 1 finns bara
 * när fotot kan läggas ut på en adress SerpApi når (publiceraBild). PRIS_RESERVSPRAK=0 stänger av alternativen: då gäller bara ren text med sv/se, som förut.
 */
interface Variant {
  id: "bild" | "sv/se" | "en/us";
  hl: string;
  gl: string;
}
const VARIANTER: readonly Variant[] = [
  { id: "bild", hl: "sv", gl: "se" },
  { id: "sv/se", hl: "sv", gl: "se" },
  { id: "en/us", hl: "en", gl: "us" },
];
// Favorit per slag av fråga (med eller utan foto): det som sist fungerade när det inte var första valet.
const favoriter: { bild: { id: Variant["id"]; sedan: number } | null; text: { id: Variant["id"]; sedan: number } | null } = { bild: null, text: null };
const reservMs = (): number => (Number(process.env.PRIS_RESERV_MIN) > 0 ? Number(process.env.PRIS_RESERV_MIN) : 60) * 60_000;
export function aterstallPrisVariant(): void {
  favoriter.bild = null;
  favoriter.text = null;
}

async function fragaAiLaget(prompt: string, opts: { signal?: AbortSignal; log?: (rad: string) => void; imageUrl?: string | null }): Promise<Svar> {
  if (process.env.PRIS_RESERVSPRAK === "0") return fragaAiLagetEnGang(prompt, opts, VARIANTER[1]);
  const slag = opts.imageUrl ? "bild" : "text";
  const kandidater = VARIANTER.filter((v) => v.id !== "bild" || opts.imageUrl);
  const fav = favoriter[slag];
  const favId = fav && Date.now() - fav.sedan < reservMs() ? fav.id : null;
  const ordning = favId ? [...kandidater].sort((a, b) => Number(b.id === favId) - Number(a.id === favId)) : kandidater;
  let sistaFel: unknown = null;
  // HÖGST EN SÖKNING per fråga som förval (PRIS_MAX_SOKNINGAR, 2026-12-18): ett tomt svar provar inte nästa variant i samma fråga (varje försök är en betald sökning). I stället flyttas favoriten, så att
  // NÄSTA fråga börjar med nästa variant och en trasig variant inte fäller varje pris.
  const maxSok = Math.max(1, Math.round(Number(process.env.PRIS_MAX_SOKNINGAR) || 1));
  const forsok = ordning.slice(0, maxSok);
  for (const v of forsok) {
    if (opts.signal?.aborted) throw new SerpApiError("Prisfrågan avbröts.");
    try {
      const svar = await fragaAiLagetEnGang(prompt, opts, { hl: v.hl, gl: v.gl, bild: v.id === "bild" ? (opts.imageUrl ?? undefined) : undefined });
      if (v.id === kandidater[0].id) {
        if (favoriter[slag]) opts.log?.(`${v.id} svarar igen`);
        favoriter[slag] = null;
      } else if (favoriter[slag]?.id !== v.id) {
        favoriter[slag] = { id: v.id, sedan: Date.now() };
        opts.log?.(`AI-läget svarade först med ${v.id} (${kandidater[0].id} gav tomt svar): ${v.id} först de närmaste ${Math.round(reservMs() / 60_000)} minuterna`);
      }
      return svar;
    } catch (err) {
      // Bara ett TOMT svar byter variant. Ett fel från SerpApi (nyckel, tak, nät, tidsgräns) hjälper det inte mot.
      if (!(err instanceof AiPrisFel)) throw err;
      sistaFel = err;
      opts.log?.(`tomt svar med ${v.id}`);
    }
  }
  if (forsok.length < ordning.length) {
    const nasta = ordning[forsok.length];
    favoriter[slag] = { id: nasta.id, sedan: Date.now() };
    opts.log?.(`ingen ny sökning i samma fråga (PRIS_MAX_SOKNINGAR=${maxSok}): ${nasta.id} först nästa gång`);
  }
  throw sistaFel;
}

const felFranSvar = (answer: string): AiPrisFel => {
  const okant = arOkant(answer);
  return new AiPrisFel(
    okant ? "AI-läget hittade inga jämförbara annonser för modellen och gav inget pris." : "AI-läget svarade, men svaret gick inte att läsa som rimliga priser.",
    answer,
    okant ? "okant" : "oanvandbart",
  );
};

/**
 * EN fråga till AI-läget om priset för ETT skick. Kostar en sökning. Kastar SerpApiError eller AiPrisFel; anroparen ska inte gissa något tal vid fel.
 *
 * Det här är den ENKLA vägen — varje körning är ett eget, brusigt prov. Säljflödet använder den inte (se prisminne.ts: tre rutnätsfrågor, median, sparat per modell); den finns för jämförelsen på
 * prisprovet och som byggsten i testerna.
 */
export async function fragaAiPris(q: PrisFraga, opts: { signal?: AbortSignal; log?: (rad: string) => void } = {}): Promise<AiPris> {
  const prompt = prisPrompt(q);
  const { resp, answer, latencyMs, searchId, googleUrl } = await fragaAiLaget(prompt, opts);
  const tolkat = tolkaPris(answer);
  if (!tolkat) throw felFranSvar(answer);
  opts.log?.(`pris ${tolkat.snabb}/${tolkat.rekommenderat}/${tolkat.hogt} kr på ${Math.round(latencyMs / 100) / 10} s (${tolkat.hur})`);
  return {
    low: tolkat.snabb,
    default: tolkat.rekommenderat,
    high: tolkat.hogt,
    newPrice: tolkat.nypris,
    confidence: tolkat.sakerhet,
    reasoning: motivering(answer),
    answer,
    sources: kallorUr(resp),
    parse: tolkat.hur,
    latencyMs,
    searchId,
    googleUrl,
    prompt,
  };
}

export interface AiRutnat {
  rutnat: PrisRutnat;
  newPrice: number | null;
  confidence: Sakerhet | null;
  reasoning: string;
  answer: string;
  sources: PrisKalla[];
  latencyMs: number;
  searchId: string | null;
  googleUrl: string | null;
  prompt: string;
}

/** EN rutnätsfråga: priserna för alla fyra skick i ett svar. Kostar en sökning. Samma fel som `fragaAiPris`. */
export async function fragaAiRutnat(
  q: Pick<PrisFraga, "brand" | "model" | "productType">,
  opts: { signal?: AbortSignal; log?: (rad: string) => void; nod?: boolean; imageUrl?: string | null } = {},
): Promise<AiRutnat> {
  const prompt = prisRutnatPrompt(q, { nod: opts.nod });
  const { resp, answer, latencyMs, searchId, googleUrl } = await fragaAiLaget(prompt, opts);
  const t = tolkaRutnat(answer);
  if (!t) throw felFranSvar(answer);
  const bra = t.rutnat["Bra skick"];
  opts.log?.(`rutnät: Bra skick ${bra.snabb}/${bra.rekommenderat}/${bra.hogt} kr på ${Math.round(latencyMs / 100) / 10} s`);
  return { rutnat: t.rutnat, newPrice: t.nypris, confidence: t.sakerhet, reasoning: motivering(answer), answer, sources: kallorUr(resp), latencyMs, searchId, googleUrl, prompt };
}

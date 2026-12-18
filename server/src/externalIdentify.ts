/**
 * Identifiering som görs UTANFÖR servern — appens webbvy mot Googles AI-läge — och skickas hit som text.
 *
 * PROTOTYP (2026-10-27), bakom ett per-jobb-flagga (`externalIdentify` vid uppladdningen). Webbklienten sätter den bara när den körs i appskalet
 * (`window.loopaApp`); den vanliga webben berörs inte. Se scripts/loopa-app-prototype/.
 *
 * VAD SERVERN GÖR MED SVARET:
 *   1. Ett Gemini-anrop UTAN sökning för över AI-lägets fritext till ett schema (modell, säkerhet, alternativ, mått, material, källor). Det är ENDAST en översättning:
 *      prompten förbjuder allt som inte står i svaret.
 *   2. Kandidaterna blir vanliga `ModelCandidate`-rader (primär + alternativ), så väljarskärmen fungerar oförändrad. Referensbilder hämtas som vanligt ur källorna.
 *   3. Måtten och materialen sparas på jobbet och används när säljaren väljer den modellen: de går då genom specsökningens VANLIGA verifiering (vi hämtar källsidorna
 *      och märker varje rad bekräftad/citerad/obekräftad) — ingen ny forskning, inget sökande anrop. AI-lägets påståenden tas aldrig för sanna utan den kontrollen.
 */

import { gallandeLankar, type Produkt } from "./kallkontroll.js";
import { SPEC_SCHEMA } from "./research/schema.js";
import { runInteraction } from "./research/geminiInteractions.js";
import { RESEARCH_MODEL, type ThinkingLevel } from "./research/config.js";
import { getJob, getJobSync } from "./jobStore.js";
import { createHash } from "node:crypto";
import { rostaTyp } from "./candidateType.js";
import { enModellPerForslag } from "./forslag.js";
import { basnamn, delaStorlek } from "./storlek.js";

const STRUCTURE_SCHEMA = {
  ...SPEC_SCHEMA,
  properties: {
    ...SPEC_SCHEMA.properties,
    alternatives: {
      type: "array",
      description:
        "Alla övriga förslag i svarets ordning, högst fem (förslag 1 är identity.model). Samma modell i en annan STORLEK (\"Zyl Puff Ø70 cm\" och \"Zyl Puff Ø50 cm\") är ett eget förslag var, med storleken i modellfältet. " +
        "Ett förslag som är SAMMA modell som ett tidigare i en annan möbeltyp, som \"NORDVIKEN barstol\" och sedan \"NORDVIKEN matstol\", hoppas över.",
      items: {
        type: "object",
        properties: {
          model: { type: "string" },
          why: { type: ["string", "null"], description: "Svarets motivering för just det här förslaget (VARFÖR), kort." },
          confidence: { type: "string", enum: ["high", "medium", "low"], description: "Svarets SÄKERHET för förslaget: hög→high, medel→medium, låg eller saknas→low." },
          confidencePct: { type: ["integer", "null"], description: "Procenttalet (0–100) som svaret själv anger som säkerhet för just det här förslaget. Anger svaret ingen procent: null. Hitta aldrig på ett tal." },
          sourceUrl: { type: ["string", "null"], description: "Svarets SIDA för förslaget, bara om adressen står i listan 'Länkar på sidan'; annars null." },
        },
        required: ["model", "why", "confidence", "confidencePct", "sourceUrl"],
      },
    },
    confidenceReason: { type: ["string", "null"], description: "Varför AI-läget var säkert eller osäkert, med dess egna ord (kort)." },
    confidencePct: { type: ["integer", "null"], description: "Procenttalet (0–100) som svaret själv anger som säkerhet för FÖRSLAG 1 (identity.model). Anger svaret ingen procent: null. Hitta aldrig på ett tal." },
  },
  required: [...SPEC_SCHEMA.required, "alternatives", "confidenceReason", "confidencePct"],
};

// SYSTEM i delar, så att identifieringen utan måttavsnitt (se oversattning nedan) kan få samma regler för förslagen utan reglerna för fält den inte har. Hela SYSTEM är ordagrant som förut.
const SYS_INTRO = `Du för över ett svar från en AI-sökning om en möbel till ett schema. Skriv ENDAST det svaret säger: inget du själv vet, ingen gissning, ingen uppskattning.`;
const SYS_FORSLAG = `- Svaret rangordnar upp till tre förslag (numrerade 1–3, eller märkta FÖRSLAG 1–3), det mest sannolika först. identity.model är förslag 1 utan märket och utan produkttyp ("Impulse", inte "Sits Impulse Armchair"); samma sak för alternatives[].model. Modellfältet är modellens NAMN och, när rubriken anger en, dess STORLEK: det rubriken börjar med, utan märke, produkttyp och tyg- eller färgord, men MED det som skiljer storlekar av samma modell åt. Storleken står sist och skrivs så: antal sitsar som "3-sits", diameter som "Ø70 cm", andra mått som "140x200 cm", och ett storleksord (Bred, Smal, Stor, Liten, Large) i parentes, "Impulse (Bred)". Exempel: "2. Stockholm 3-sits soffa Velvet Edition" → "Stockholm 3-sits"; "3. Stockholm Premium 3-sitssoffa" → "Stockholm Premium 3-sits"; "1. Zyl Puff Ø70 cm" → "Zyl Puff Ø70 cm"; "2. Zyl Puff Ø50 cm" → "Zyl Puff Ø50 cm"; "3. Sits Impulse Bred fåtölj" → "Impulse (Bred)". Anger rubriken ingen storlek skriver du ingen. Skriv aldrig en storlek rubriken inte har, och byt aldrig storlek. Ett namnord som skiljer två förslag åt ("Premium" i "Stockholm Premium" bredvid "Stockholm") hör till namnet. identity.category är möbeltypen svaret nämner, på svenska (t.ex. "fåtölj"); nämner svaret ingen typ lämnas den tom. Skriver svaret två modellnamn på samma förslag ("Stockholm / Stockholm Premium") skrivs båda i modellfältet, åtskilda av " / ", exakt som svaret skriver dem: välj aldrig bort det ena och slå aldrig ihop dem till ett nytt namn.`;
const SYS_SAKERHET = `- Säkerhet: identity.confidence och alternatives[].confidence är svarets egen säkerhet för just det förslaget. Anges den i procent: 75 % eller mer → high, 40–74 % → medium, under 40 % → low. Anges den i ord: "mycket hög"/"hög" → high, "medel"/"måttlig"/"ganska säker" → medium, annars low. Anges ingen: low. confidenceReason är svarets motivering för förslag 1 (dess egna ord, kort). confidencePct (förslag 1: fältet på översta nivån; övriga: alternatives[].confidencePct) är procenttalet svaret anger för just det förslaget, som heltal 0–100 ("85 %" → 85); anger svaret ingen procent är det null. Räkna aldrig om ord till procent och hitta aldrig på ett tal.`;
const SYS_MATT = `- Mått och material tas bara ur avsnittet "MÅTT OCH MATERIAL FÖR FÖRSLAG 1" — och bara om det avsnittet gäller samma modell som förslag 1. Nämner det en annan modell, eller saknas avsnittet, lämnas mått och material tomma. 'okänt' lämnas ut helt. Mått anges som tal i svarets enhet. Kanonisk type i snake_case (overall_width, overall_depth, overall_height, seat_height, seat_depth, arm_height, arm_width …).`;
const SYS_KALLA = `- sourceUrl på ett mått eller material är en av länkarna som listas under "Länkar på sidan" OM svaret tydligt hänför uppgiften dit; annars null. Hitta aldrig på adresser.`;
const SYS_OVRIGT = `- sourcesUsed = länkarna svaret stöder sig på. variants och otherFacts: tomma om svaret inte nämner dem. missing = det svaret säger att det inte vet.`;
const SYS_ALTERNATIV = `- alternatives = de övriga förslagen i svarets ordning, med deras egen säkerhet, motivering och sida. Samma modell i en annan STORLEK ("Zyl Puff Ø70 cm" och "Zyl Puff Ø50 cm", "Djursholm 3-sits" och "Djursholm 4-sits", "Impulse (Bred)" och "Impulse (Smal)") är ett EGET förslag var: ta med varje storlek svaret listar, med storleken i modellfältet. Samma modell som en annan möbeltyp utan egen storleksbeteckning (svaret kan lista "NORDVIKEN barstol" som förslag 1 och "NORDVIKEN matstol" som förslag 3: det är en modell) är inte ett eget förslag: hoppa över den och ta nästa förslag med ett annat modellnamn i stället. Har varianten ett EGET modellnamn och en egen rubrik med egen länk i svaret ("Stockholm" och "Stockholm Premium" är två förslag, inte ett), är det två modeller: ta med båda. Förslag som svaret märker utgångna eller äldre modeller är förslag som alla andra: ta med dem. sourceUrl bara om adressen står under "Länkar på sidan"; en länktext utan adress ("Sits Impulse Collection") är ingen adress. Ändra aldrig ordningen och lägg inte till förslag som svaret inte har.`;

const SYSTEM = [SYS_INTRO, SYS_FORSLAG, SYS_SAKERHET, SYS_MATT, SYS_KALLA, SYS_OVRIGT, SYS_ALTERNATIV].join("\n");
const SYSTEM_IDENTITET = [SYS_INTRO, SYS_FORSLAG, SYS_SAKERHET, SYS_ALTERNATIV].join("\n");

/** Bara det korten byggs av: förslag 1 (identity), de övriga förslagen och motiveringen. Se oversattning. */
const IDENTITET_SCHEMA = {
  type: "object",
  properties: {
    identity: SPEC_SCHEMA.properties.identity,
    alternatives: STRUCTURE_SCHEMA.properties.alternatives,
    confidenceReason: STRUCTURE_SCHEMA.properties.confidenceReason,
    confidencePct: STRUCTURE_SCHEMA.properties.confidencePct,
  },
  required: ["identity", "alternatives", "confidenceReason", "confidencePct"],
};

/**
 * Vilket schema översättningen av identifieringssvaret får.
 *
 * Identifieringsfrågan ber inte om mått sedan 2026-11-02 (måttfrågan ställs efter valet, SPEC_PROMPT), så svaret har inget avsnitt "MÅTT OCH MATERIAL FÖR FÖRSLAG 1" och mått, material,
 * nypris och källor blir alltid tomma. De skrevs ändå ut — mätt 2026-11-25 (server/data/research-traces, nio körningar, 10–20 s per översättning): en tredjedel av svaret
 * (sourcesUsed, summary, productPages, missing) är fält som ingen läser, för specen ersätts av måttsvaret efter valet (expectExternalSpecs) och används annars bara när den har mått eller
 * material (specHasFacts). Svaret skrivs ut token för token, så det är tid säljaren väntar på korten.
 *
 * Finns avsnittet (ett äldre appskal som frågar mått för förslag 1 i samma svar) gäller hela schemat som förut. Ren funktion.
 */
export function oversattning(answer: string): { system: string; schema: object; helSpec: boolean } {
  const helSpec = /MÅTT OCH MATERIAL/i.test(answer);
  return helSpec ? { system: SYSTEM, schema: STRUCTURE_SCHEMA, helSpec } : { system: SYSTEM_IDENTITET, schema: IDENTITET_SCHEMA, helSpec };
}

/** Specen ett identifieringssvar utan måttavsnitt hade fått: samma form som förut, med de fält som alltid blev tomma tomma. */
const TOM_SPEC = { variants: [], dimensions: [], materials: [], otherFacts: [], retailPriceSek: null, retailPriceSourceUrl: null, conflicts: [], missing: [], productPages: [], sourcesUsed: [], summary: null };

export interface ExternalAlternative {
  model: string;
  why: string | null;
  confidence: "high" | "medium" | "low";
  /** Procenttalet svaret själv anger för förslaget (0–100). Saknas när svaret inte anger någon procent. */
  confidencePct?: number;
  sourceUrl: string | null;
}

export interface ExternalStructured {
  spec: Record<string, unknown>;
  model: string;
  confidence: "high" | "medium" | "low";
  confidenceReason: string | null;
  /** Procenttalet svaret anger för förslag 1, om något. */
  confidencePct: number | null;
  alternatives: ExternalAlternative[];
  /** Namn ur svaret som inte fick ett eget kort (fler än fyra): deras sidor och bilder får ändå inte lånas av ett kort vars namn ingår i deras. */
  avvisade: string[];
  costUsd: number;
}

const PRODUCT_TYPE_WORDS = /\s*[(\-–,]?\s*\b(arm\s?chairs?|easy\s?chairs?|chairs?|sofas?|couch(?:es)?|loveseats?|fåtölj(?:er|en)?|soffa(?:n|or)?|stol(?:en|ar)?)\b\)?\s*$/i;

/**
 * Modellnamnet så som märket själv skriver det: utan märket först och utan produkttyp sist ("Sits Brandon Armchair" → "Brandon").
 * AI-lägets svar lägger ofta på typen ("Stella Armchair"), och då hittar ingen sida modellen: bildjakten kräver att sidans titel nämner namnet, och Sits egen sida heter
 * "Stella furniture collection". Blir namnet tomt efter rensningen (modellen heter faktiskt "Chair") behålls det ursprungliga.
 */
export function cleanModelName(name: string, brand: string): string {
  let s = name.replace(/\s+/g, " ").trim();
  const b = brand.trim();
  if (b && s.toLowerCase().startsWith(b.toLowerCase() + " ")) s = s.slice(b.length).trim();
  // En parentes är en kommentar och inte en del av namnet: "Impulse (med breda armstöd)" blev en bildsökning på hela uttrycket och därmed en tom ruta för just den modellen.
  // Blir namnet tomt (det bestod bara av en parentes) behålls det ursprungliga, som alltid.
  // UNDANTAG (2026-12-12): en parentes som är en STORLEK ("Impulse (Bred)", "Zyl Puff (Ø70 cm)") hör till namnet, och storleken skrivs på ett enda sätt ("3-sitssoffa" → "3-sits"). Den lyfts ut
  // innan produkttypen rensas, så att "Djursholm soffa 3-sits" och "Djursholm 3-sits soffa" båda blir "Djursholm 3-sits". Se storlek.ts.
  const { bas, storlek } = delaStorlek(s);
  if (bas) s = bas;
  let prev = "";
  while (prev !== s) {
    prev = s;
    s = s.replace(PRODUCT_TYPE_WORDS, "").trim();
  }
  s = [s, ...storlek].join(" ").trim();
  return s || name.trim();
}

/**
 * Möbeltypen ur de ord svaret redan använder ("Brandon Armchair", "Fåtölj (Armchair), standardbredd"), för när MÖBELTYP saknas. Bildjakten behöver typen: utan den
 * ger "Brandon" bilden av Brandon-SOFFAN, och säljaren kan inte skilja fåtöljerna åt på en rad soffbilder. Okänt ger null, aldrig en gissning.
 */
export function inferProductType(...texts: Array<string | null | undefined>): string | null {
  const t = texts.filter(Boolean).join(" ").toLowerCase();
  if (/arm\s?chair|easy\s?chair|fåtölj/.test(t)) return "fåtölj";
  if (/\bsofa|soffa|couch|loveseat/.test(t)) return "soffa";
  if (/chair\b|stol/.test(t)) return "stol";
  return null;
}

/**
 * Möbeltypen för alla förslag: det strukturerade svarets egen (identity.category), annars ur orden som redan står (modellnamnet, varianten), annars ur svarets inledning ("Fåtöljen på bilderna …").
 * Svarets källistor längre ner nämner ofta andra produkter ("ÄPPLARYD sofa with chaise"), så bara de första tecknen får avgöra. Okänt ger null.
 */
export function pickCategory(category: unknown, rawModel: string, variant: unknown, answer: string, links: string[] = []): string | null {
  if (typeof category === "string" && category.trim()) return category.trim();
  return inferProductType(rawModel, typeof variant === "string" ? variant : null) ?? inferProductType(answer.slice(0, 500)) ?? rostaTyp(`${answer.slice(0, 8000)} ${links.join(" ")}`);
}

/** En motivering som får plats på ett val-kort: hela meningar tills gränsen, annars ett ordgränssnitt med "…". Hela svaret finns kvar på jobbet. */
export function clipReason(text: string | null | undefined, max = 220): string | null {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (end >= 60) return cut.slice(0, end + 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > 40 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, "") + "…";
}

/** Procenttal ur strukturerarens svar: ett heltal 0–100, annars inget. Fältet utelämnas helt när talet saknas, så att kort utan procent ser ut som förut. */
export function heltalProcent(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d{1,3}(?:[.,]\d+)?\s*%?\s*$/.test(v) ? Number(v.replace(",", ".").replace("%", "")) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : null;
}
const medProcent = (v: unknown): { confidencePct?: number } => {
  const n = heltalProcent(v);
  return n === null ? {} : { confidencePct: n };
};

/**
 * ALLA förslag, ETT NAMN PER KORT (forslag.ts, enModellPerForslag): förslag 1 och alternativen ur strukturerarens svar. Modellnamnen rensas (se cleanModelName) ett i taget, tomma namn bort, samma modell
 * som ett tidigare förslag bort, högst fyra kort totalt, svarets ordning orörd. Står två namn på samma förslag ("Stockholm / Stockholm Premium") blir de två kort, det andra direkt efter det första.
 * En länk behålls bara om den står bland sidans länkar — strukturerarens fria text blir aldrig en adress vi går till. `primaryConfidence` gäller förslag 1 och de namn som delar rad med det.
 */
export function forslagLista(
  primary: string,
  primaryConfidence: "high" | "medium" | "low",
  raw: unknown,
  links: string[],
  brand = "",
  answer = "",
  primaryPct: number | null = null,
): { model: string; alternatives: ExternalAlternative[]; avvisade: string[]; pctEtt?: number } {
  const rader: ExternalAlternative[] = [{ model: primary, why: null, confidence: primaryConfidence, ...medProcent(primaryPct), sourceUrl: null }];
  if (Array.isArray(raw)) {
    for (const a of raw as Array<Record<string, unknown>>) {
      if (typeof a?.model !== "string") continue;
      const url = typeof a.sourceUrl === "string" ? a.sourceUrl.trim().replace(/[.,;:!?)\]}>"'*_]+$/, "") : "";
      rader.push({
        model: a.model,
        why: typeof a.why === "string" ? clipReason(a.why) : null,
        confidence: a.confidence === "high" || a.confidence === "medium" ? a.confidence : "low",
        ...medProcent(a.confidencePct),
        sourceUrl: url && links.includes(url) ? url : null,
      });
    }
  }
  const { rader: ut, kapade } = enModellPerForslag(rader, (n) => cleanModelName(n, brand), answer, links, 3);
  return { model: ut[0]?.model ?? "", alternatives: ut.slice(1), avvisade: kapade, pctEtt: ut[0]?.confidencePct };
}

/** Förslag 2–4: se forslagLista. Behållen för anropare som redan har förslag 1. */
export function parseAlternatives(raw: unknown, primary: string, links: string[], brand = "", answer = ""): ExternalAlternative[] {
  return forslagLista(primary, "low", raw, links, brand, answer).alternatives;
}

/** Adresser som står i löptext slutar ofta på ett skiljetecken som hör till meningen ("…/brandon/,"). */
export function cleanExternalLinks(links: string[]): string[] {
  const out = links
    .map((l) => l.trim().replace(/[.,;:!?)\]}>"'*_]+$/, ""))
    .filter((l) => /^https?:\/\//i.test(l) && !/google\.[a-z.]+\/(search|url)|gstatic|googleusercontent/i.test(l));
  return [...new Set(out)].slice(0, 60);
}

const slug = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "");

/**
 * Den länk som handlar om just den här modellen: adressen nämner modellnamnet (helst på märkets egen sida), annars märkets egen sida, annars ingen.
 * Rena bildfiler och PDF-filer väljs sist: sidan vi kan läsa väger tyngre än en katalog vi inte tolkar.
 */
export function pickModelPage(links: string[], model: string, brand: string, produkt?: Produkt | null): string | null {
  // Namnet utan storlek: en produktsida heter "zyl-puff", inte "zyl-puff-o70-cm" (storlek.ts).
  const m = slug(basnamn(model));
  const b = slug(brand);
  // Fel möbel räknas inte ens: "djursholm-fatolj-beige" innehåller modellnamnet och vann annars över soffan (kallkontroll.ts).
  links = produkt ? gallandeLankar(links, produkt) : links;
  if (!links.length) return null;
  const score = (u: string) => {
    let host = "";
    let rest = u;
    try {
      const x = new URL(u);
      host = slug(x.hostname);
      // Avkodad: "skaft%C3%B6" ska räknas som Skaftö.
      try {
        rest = decodeURIComponent(x.pathname + x.search);
      } catch {
        rest = x.pathname + x.search;
      }
    } catch {
      /* ogiltig adress: poäng 0 */
    }
    const path = slug(rest);
    let s = 0;
    if (m && path.includes(m)) s += 4;
    if (b && host.includes(b)) s += 3;
    if (/\.(pdf|jpe?g|png|webp)(\?|$)/i.test(u)) s -= 2;
    return s;
  };
  const best = [...links].sort((a, z) => score(z) - score(a))[0];
  return score(best) >= 3 ? best : null;
}

/**
 * AI-lägets svar anger sällan en länk per mått; det som står är en källista i botten. En uppgift utan både länk och citat kastas av specsökningens verifiering,
 * och en uppgift med bara citat hämtas aldrig mot någon sida — så en uppgift utan egen länk får modellens sida. Det är ett PÅSTÅENDE om var uppgiften står, inget mer:
 * vår egen sidhämtning bekräftar det bara om värdet faktiskt står där, annars blir raden obekräftad.
 * Citatet tas bort samtidigt: det är AI-lägets ord ("bredd: 99 (standard)"), inte ett utdrag ur sidan, och skulle annars visas som ett sidcitat.
 */
export function attributeSources(spec: Record<string, unknown>, model: string, brand: string, links: string[], produkt?: Produkt | null): Record<string, unknown> {
  const page = pickModelPage(links, model, brand, produkt);
  if (!page) return spec;
  const fill = (rows: unknown): unknown =>
    Array.isArray(rows)
      ? rows.map((r) => {
          const row = r as { sourceUrl?: unknown };
          const hasUrl = typeof row.sourceUrl === "string" && row.sourceUrl.trim();
          return hasUrl ? r : { ...(r as object), sourceUrl: page, quote: null };
        })
      : rows;
  const used = Array.isArray(spec.sourcesUsed) ? (spec.sourcesUsed as Array<{ url?: unknown }>) : [];
  const sourcesUsed = used.some((s) => s.url === page) ? used : [...used, { url: page, title: null, kind: "other" }];
  return { ...spec, dimensions: fill(spec.dimensions), materials: fill(spec.materials), sourcesUsed };
}

export async function structureExternalAnswer(
  answer: string,
  links: string[],
  brand: string,
  /** Bara för mätning (scripts/bench-oversattning.ts): tvinga hela schemat eller en annan tänkenivå. Driften anger inget. */
  matning: { helSpec?: boolean; thinkingLevel?: ThinkingLevel } = {},
): Promise<ExternalStructured & { latencyMs: number; anvandning: { inputTokens: number; outputTokens: number; thoughtTokens: number } }> {
  const clean = cleanExternalLinks(links);
  const val = matning.helSpec ? { system: SYSTEM, schema: STRUCTURE_SCHEMA, helSpec: true } : oversattning(answer);
  const kor = () =>
    runInteraction({
      purpose: "identify",
      label: "external",
      model: RESEARCH_MODEL,
      systemInstruction: val.system,
      prompt: `Märke: ${brand}\n\nSvaret att föra över:\n${answer.slice(0, 30_000)}\n\nLänkar på sidan:\n${clean.join("\n") || "(inga)"}`,
      images: [],
      schema: val.schema,
      thinkingLevel: matning.thinkingLevel ?? "low",
      timeoutMs: 90_000,
      tools: [],
      maxOutputTokens: 16_000,
    });
  // Översättningen tar oftast omkring 5 s, men Gemini har väntat 14 s innan något alls svarat (2026-12-14). Då skickas ett likadant anrop till (några öre), och det första svaret gäller.
  const out = await medOmsandning(kor, matning.thinkingLevel || matning.helSpec ? 0 : Number(process.env.LOOPA_OVERSATT_OMSANDNING_MS ?? 7_000) || 0);
  const j: Record<string, unknown> = { ...(val.helSpec ? {} : TOM_SPEC), ...((out.json ?? {}) as Record<string, unknown>) };
  const id = (j.identity ?? {}) as Record<string, unknown>;
  const rawModel = typeof id.model === "string" ? id.model : "";
  const conf = id.confidence === "high" || id.confidence === "medium" ? id.confidence : "low";
  // ETT namn per kort: "Stockholm / Stockholm Premium" blir två kort, Stockholm först och Premium direkt efter (forslag.ts).
  const procentEtt = heltalProcent(j.confidencePct);
  const lista = forslagLista(rawModel, conf, j.alternatives, clean, brand, answer, procentEtt);
  const model = lista.model;
  if (!model) throw new Error("AI-lägets svar innehöll ingen modell");
  // Alla förslag gäller samma fotograferade möbel, så typen är gemensam. Den rensade bort-ordet ("Armchair") är ofta det enda stället typen står.
  const category = pickCategory(id.category, rawModel, id.variant, answer, clean);
  j.identity = { ...id, model, category };
  const alternatives = lista.alternatives;
  const { alternatives: _a, confidenceReason: _c, confidencePct: _p, ...spec } = j;
  void _a;
  void _c;
  void _p;
  return {
    spec: attributeSources({ ...spec, productPages: Array.isArray(spec.productPages) ? spec.productPages : [] }, model, brand, clean),
    model,
    confidence: conf,
    confidenceReason: typeof j.confidenceReason === "string" ? clipReason(j.confidenceReason) : null,
    // Förslag 1 kan ha bytt namn eller delats (forslagLista): procenten följer med raden, inte med ursprungsnamnet.
    confidencePct: lista.pctEtt ?? null,
    alternatives,
    avvisade: lista.avvisade,
    costUsd: out.trace.estimatedCostUsd,
    latencyMs: out.trace.latencyMs,
    anvandning: { inputTokens: out.trace.usage.inputTokens, outputTokens: out.trace.usage.outputTokens, thoughtTokens: out.trace.usage.thoughtTokens },
  };
}

/** Har anropet inte svarat inom `efterMs` startas ett likadant till, och det första som lyckas gäller. 0 = av. Ren utöver `kor`. */
export async function medOmsandning<T>(kor: () => Promise<T>, efterMs: number): Promise<T> {
  const forsta = kor();
  if (!(efterMs > 0)) return forsta;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sen = new Promise<"sen">((r) => {
    timer = setTimeout(() => r("sen"), efterMs);
  });
  const vad = await Promise.race([forsta.then(() => "klar" as const, () => "klar" as const), sen]);
  clearTimeout(timer);
  if (vad === "klar") return forsta;
  console.warn(`[identify] korttolkningen har inte svarat på ${Math.round(efterMs / 1000)} s: skickar den en gång till`);
  const andra = kor();
  return new Promise<T>((klar, fel) => {
    let kvar = 2;
    for (const p of [forsta, andra]) p.then(klar, (err) => void (--kvar === 0 && fel(err)));
  });
}

// --- Översättningen i förväg ---------------------------------------------------------------------------------------------------------------------------------------------------------
//
// Webben ställer AI-frågan redan när omslagsfotot tas, innan jobbet finns. Svaret översätts då direkt, så att korten är nästan klara när säljaren tryckt fortsätt. Resultatet hålls i minnet
// tills jobbet hämtar det (samma svar, länkar och märke), högst en kvart.

type Oversatt = Awaited<ReturnType<typeof structureExternalAnswer>>;
const FORBERETT_TTL_MS = 15 * 60_000;
const forberedda = new Map<string, { p: Promise<Oversatt>; t: number }>();
const forberedelseNyckel = (answer: string, links: string[], brand: string): string => createHash("sha1").update(JSON.stringify([brand.trim(), answer, links])).digest("hex");

export function forberedOversattning(answer: string, links: string[], brand: string): void {
  const nu = Date.now();
  for (const [k, v] of forberedda) if (nu - v.t > FORBERETT_TTL_MS) forberedda.delete(k);
  const nyckel = forberedelseNyckel(answer, links, brand);
  if (forberedda.has(nyckel) || answer.trim().length < 40) return;
  const p = structureExternalAnswer(answer, links, brand.trim());
  p.catch((err) => {
    forberedda.delete(nyckel);
    console.warn(`[identify] översättningen i förväg föll, görs om med jobbet: ${err instanceof Error ? err.message.slice(0, 120) : err}`);
  });
  forberedda.set(nyckel, { p, t: nu });
}

/** Den påbörjade översättningen för just det här svaret, eller null. Lämnas ut en gång. */
export function tagForberedd(answer: string, links: string[], brand: string): Promise<Oversatt> | null {
  const nyckel = forberedelseNyckel(answer, links, brand);
  const f = forberedda.get(nyckel);
  if (!f) return null;
  forberedda.delete(nyckel);
  return f.p;
}

const SPEC_SYSTEM = `Du för över ett svar från en AI-sökning om EN möbels exakta variant, mått, material och nypris till ett schema. Skriv ENDAST det svaret säger: inget du själv vet. Svaret får innehålla uppskattningar (märkta "uppskattat", "troligen" eller liknande): de förs över som de är, men du lägger aldrig till några egna.
- Svaret gäller modellen som anges i meddelandet och EN variant av den, den som svaret själv valde (raden "Variant:" eller motsvarande). identity.model och identity.brand är den modellen och det märket; identity.variant är variantens beteckning ur svaret, kort och utan märke, modellnamn och möbeltyp ("Vit stomme, grå sits"; "Standard komfort, fast klädsel, tyg Caleido Light Grey"), null om svaret inte väljer någon. identity.category är möbeltypen på svenska om svaret nämner den, annars tom. identity.confidence: low.
- variants är ALLTID en tom lista. Varianten är redan vald och alla värden gäller den. Räknar svaret ändå upp flera utföranden, tyger eller färger som möjligheter tas bara det svaret valde, resten lämnas ut. Inga appliesTo: alltid null.
- Mått: ett värde per mått, för den valda varianten. Kanonisk type i snake_case (overall_width, overall_depth, overall_height, seat_height, seat_depth, arm_height, arm_width …), tal i svarets enhet, spann i value och valueMax. 'okänt' och 'saknas' lämnas ut helt.
- Material: EN rad per del (Stomme, Klädsel, Ben …), det konkreta materialet för den valda varianten ("Massiv bok, vitlackad"; "Polyester, grå"), aldrig en uppräkning av alternativ. Märker svaret uppgiften som uppskattad skrivs "uppskattat" i detail, annars null. 'okänt' lämnas ut helt.
- Nypris: retailPriceSek är svarets nypris för varianten som ett tal i kronor ("1 295 kr" → 1295, "ca 10 390 kr" → 10390; anges ett spann, till exempel mellan två år, tas det HÖGRE och spannet skrivs i otherFacts med etiketten "Nyprisspann"). Anges ett pris i annan valuta eller ett begagnatpris (Tradera, Blocket, andrahand) är retailPriceSek null. retailPriceSourceUrl är länken priset hänförs till, bara om den står under "Länkar på sidan"; annars null. Anger svaret vilket år priset gällde (en utgången modell) skrivs det i otherFacts med etiketten "Nyprisets år".
- sourceUrl på ett mått eller material är en av länkarna som listas under "Länkar på sidan" OM svaret tydligt hänför uppgiften dit; annars null. Hitta aldrig på adresser.
- sourcesUsed = länkarna svaret stöder sig på. otherFacts: tomma om svaret inte nämner några. missing = det svaret säger att det inte vet.`;

const firstBy = <T>(rows: unknown, key: (r: T) => string): T[] => {
  const seen = new Set<string>();
  return (Array.isArray(rows) ? (rows as T[]) : []).filter((r) => {
    const k = key(r);
    return !seen.has(k) && seen.add(k);
  });
};

/**
 * Specen för EN variant, vad strukturerarens svar än blev. Frågan till AI-läget ber om en enda vald variant, men svaret kan ändå räkna upp tygval ("valbart i hundratals
 * tyger") eller flera utföranden, och en rad per alternativ gav (2026-11-02, Sits Impulse) en materialruta som beskrev möjligheter i stället för säljarens möbel och en
 * variantfråga om saker AI-läget redan avgjort. Här: inga varianter, ett mått per typ och ett material per del (den första raden, i svarets ordning), inga appliesTo.
 * Nyprisets källa: anges ingen länk för priset används modellens egen sida (som för mått), annars första länken som inte är en begagnatsajt. Ett pris utan någon länk lämnas,
 * och specsteget kastar det då — ett nypris utan källa visas aldrig som belagt. Ren funktion.
 */
export function singleVariantSpec(spec: Record<string, unknown>, model: string, brand: string, links: string[], produkt?: Produkt | null): Record<string, unknown> {
  const dimensions = firstBy<{ type?: unknown }>(spec.dimensions, (d) => String(d?.type ?? "")).map((d) => ({ ...d, appliesTo: null }));
  const materials = firstBy<{ component?: unknown }>(spec.materials, (m) => String(m?.component ?? "").toLowerCase()).map((m) => ({ ...m, appliesTo: null }));
  const price = typeof spec.retailPriceSek === "number" && Number.isFinite(spec.retailPriceSek) ? spec.retailPriceSek : null;
  // Aldrig en begagnatsajt som nyprisets källa, inte ens när adressen nämner modellen (pickModelPage räknar bara på adressen).
  const marketplace = /tradera|blocket|facebook|ebay|vinted|pinterest|second.?hand|begagnat/i;
  // Bara sidor som gäller RÄTT möbel: ett nypris länkat till fåtöljen är fåtöljens pris. Ingen länk är bättre än fel länk.
  const sidor = (produkt ? gallandeLankar(links, produkt) : links).filter((l) => !marketplace.test(l));
  const own = typeof spec.retailPriceSourceUrl === "string" && sidor.includes(spec.retailPriceSourceUrl.trim()) ? spec.retailPriceSourceUrl.trim() : null;
  const priceUrl = price === null ? null : own ?? pickModelPage(sidor, model, brand, produkt) ?? sidor.find((l) => !/\.(pdf|jpe?g|png|webp)(\?|$)/i.test(l)) ?? null;
  const used = Array.isArray(spec.sourcesUsed) ? (spec.sourcesUsed as Array<{ url?: unknown }>) : [];
  const sourcesUsed = priceUrl && !used.some((s) => s.url === priceUrl) ? [...used, { url: priceUrl, title: null, kind: "other" }] : used;
  return { ...spec, variants: [], dimensions, materials, retailPriceSek: price, retailPriceSourceUrl: priceUrl, sourcesUsed };
}

/**
 * Variant, mått, material och nypris ur AI-lägets svar på frågan som ställs EFTER att säljaren valt modell, för modellen de valde. Översättning, inget mer — se SPEC_SYSTEM.
 */
/**
 * Mått som AI-läget SJÄLVT märkt som uppskattade i sitt svar ("Bredd 202 (uppskattat)").
 *
 * De når aldrig måttlistan på vanlig väg: strukturerarens regel är att bara föra över det svaret säger, uppgiften har varken länk eller citat, och specsökningens
 * verifiering kastar en uppgift utan båda. Resultatet var ett kort utan bredd, fast svaret hade en — märkt som uppskattad. Här tas just de raderna ur
 * svarets egen text, i kod, och bärs vidare som `estimatedDimensions`. De blir aldrig belagda: de fyller bara ett grundmått som annars saknas,
 * märkta `estimated` och skrivna med "ca" (grundmatt.ts), och viker för varje källa.
 *
 * Bara grundmått (bredd, djup, höjd, längd, sitthöjd) och bara rader som uttryckligen säger "uppskattat". Ett mått utan den märkningen är ett påstående
 * som strukturerar- och verifieringsstegen redan hanterar.
 */
const UPPSKATTAT_MATT = /(?<![\p{L}])(sitthöjd|sitshöjd|bredd|djup|höjd|längd)\s*(?:[:=]\s*)?(?:ca\.?\s*|cirka\s*|~\s*)?(\d{2,3}(?:[.,]\d)?)\s*(?:cm)?\s*\(\s*(?:uppskattat|uppskattad|uppskattade|troligen|ca)\b[^)]*\)/giu;
const MATT_TYP: Record<string, string> = { bredd: "overall_width", djup: "overall_depth", höjd: "overall_height", längd: "length", sitthöjd: "seat_height", sitshöjd: "seat_height" };

export function uppskattadeMattUrSvar(answer: string): Array<{ type: string; value: number }> {
  const ut: Array<{ type: string; value: number }> = [];
  for (const m of String(answer).matchAll(UPPSKATTAT_MATT)) {
    const type = MATT_TYP[m[1].toLowerCase()];
    const value = Number(m[2].replace(",", "."));
    if (!type || !Number.isFinite(value) || value < 5 || value > 400 || ut.some((u) => u.type === type)) continue;
    ut.push({ type, value: Math.round(value) });
  }
  return ut;
}

export async function structureExternalSpecs(answer: string, links: string[], brand: string, model: string, produkt?: Produkt | null): Promise<{ spec: Record<string, unknown>; costUsd: number }> {
  const clean = cleanExternalLinks(links);
  const out = await runInteraction({
    purpose: "specs",
    label: "external-specs",
    model: RESEARCH_MODEL,
    systemInstruction: SPEC_SYSTEM,
    prompt: `Märke: ${brand}\nModell: ${model}\n\nSvaret att föra över:\n${answer.slice(0, 30_000)}\n\nLänkar på sidan:\n${clean.join("\n") || "(inga)"}`,
    images: [],
    schema: SPEC_SCHEMA,
    thinkingLevel: "low",
    timeoutMs: 90_000,
    tools: [],
    maxOutputTokens: 16_000,
  });
  const j = (out.json ?? {}) as Record<string, unknown>;
  // Anroparens typ först; saknas den används svarets egen ("soffa"). Utan någon av dem görs ingen typkontroll.
  const svarKategori = (j.identity as { category?: unknown } | undefined)?.category;
  const gallerFor: Produkt = { ...produkt, productType: produkt?.productType ?? (typeof svarKategori === "string" ? svarKategori : null), brand, model };
  const spec = attributeSources(singleVariantSpec({ ...j, productPages: Array.isArray(j.productPages) ? j.productPages : [] }, model, brand, clean, gallerFor), model, brand, clean, gallerFor);
  const uppskattade = uppskattadeMattUrSvar(answer);
  return { spec: uppskattade.length ? { ...spec, estimatedDimensions: uppskattade } : spec, costUsd: out.trace.estimatedCostUsd };
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * Identifieringens spec (som saknar mått, eftersom de frågades senare) och måttsvarets spec till EN: identiteten (variant, typ) från den första, allt annat från den andra där den
 * har något, annars den förstas. Källor och motsägelser läggs ihop utan dubbletter. Ren funktion, så den går att pröva utan anrop.
 */
export function mergeExternalSpec(base: Record<string, unknown>, add: Record<string, unknown>): Record<string, unknown> {
  const pick = (key: string): unknown[] => (list(add[key]).length ? list(add[key]) : list(base[key]));
  const union = (key: string, by?: (x: unknown) => string): unknown[] => {
    const seen = new Set<string>();
    return [...list(base[key]), ...list(add[key])].filter((x) => {
      const k = by ? by(x) : JSON.stringify(x);
      return !seen.has(k) && seen.add(k);
    });
  };
  return {
    ...base,
    ...add,
    identity: { ...((add.identity as object) ?? {}), ...((base.identity as object) ?? {}) },
    variants: pick("variants"),
    dimensions: pick("dimensions"),
    materials: pick("materials"),
    otherFacts: union("otherFacts"),
    conflicts: union("conflicts"),
    missing: union("missing"),
    productPages: union("productPages"),
    sourcesUsed: union("sourcesUsed", (x) => String((x as { url?: unknown })?.url ?? "")),
  };
}

/** Har specen något att bygga en annons på — minst ett mått eller ett material? En tom spec får aldrig ersätta Loopas egen specsökning. */
export function specHasFacts(spec: Record<string, unknown> | null | undefined): boolean {
  return !!spec && (list(spec.dimensions).length > 0 || list(spec.materials).length > 0);
}

/**
 * Specsteget väntar på att AI-lägets svar (variant, mått, material, nypris) ska landa, högst `ms`. Returnerar när det kom, när det gav upp, eller när tiden är ute.
 * Frågan ställs först när säljaren valt modell, och AI-läget söker då upp varianten och nypriset: taket ska rymma det, och efter det går specsteget sin egen väg (en betald sökning). */
export async function waitForExternalSpecs(jobId: string, ms = 120_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const ext = (getJobSync(jobId) ?? (await getJob(jobId)))?.externalFacts;
    if (!ext?.specPending) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  console.warn(`[identify] ${jobId.slice(0, 8)} måttsvaret från AI-läget kom inte inom ${Math.round(ms / 1000)} s — specsteget går vidare utan`);
}

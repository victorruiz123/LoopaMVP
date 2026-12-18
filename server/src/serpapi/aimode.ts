/**
 * Flödet mot Googles AI-läge via SerpApi — en port av appskalets main.js (scripts/loopa-app-prototype/, där frågorna bor) (prepare, identify, askSpecs, findImages), steg för steg:
 *
 *   prepare   omslagsbilden läggs ut på en kortlivad adress (appskalet lade in den i AI-lägets ruta)
 *   identify  fråga 1 = PROMPT (+ bilden) och inget mer: AI-läget väljer själv de fyra förslag det tror mest på, och vi ber aldrig om fler i efterhand (2026-12-12); bildsökningarna startar så fort
 *             modellerna är namngivna, medan servern översätter svaret till kort
 *   askSpecs  fråga efter valet = SPEC_PROMPT i samma samtal, två försök om AI-läget inte svarar
 *   findImages  reserv för kort som inte fick någon bild ur svaret: en bildsökning per sådan modell (SerpApis google_images), alla parallellt
 *
 * FRÅGORNA är de från main.js, ord för ord (prompts.ts är genererad ur den filen); bara med LOOPA_AIMODE_BILDTEST=1 läggs en bildbegäran efter identifieringsfrågan. Servern efter detta (strukturering, kort, specsteg, kontroller) är SAMMA kod som för appskalet:
 * webben anropar den som förut, bara bryggen under (web/src/lib/serpApiBridge.ts) pratar med de här funktionerna i stället för med Electron.
 */

import fs from "node:fs";
import path from "node:path";
import { SerpApiError, http, serpApiSearch, withoutKey, type SerpApiJson, type SerpApiParams } from "./client.js";
import { serperBilder, serperKey } from "./serper.js";
import { PROMPT, SPEC_PROMPT, countProposals, proposalNames, undertypUr } from "./prompts.js";
import { typfamilj } from "../candidateType.js";
import { utforandeForKandidat } from "../variantgrind.js";
import { basnamn } from "../storlek.js";
import { referensKedjaPa } from "../referensbild.js";
import { BILDTEST_TILLAGG, bilderISvaret, bildtestPa } from "./bildtest.js";
import { medMarknadslank } from "./lankfraga.js";
import { forberedGoogleBilder, forvarmGoogleBilder } from "./bildrader.js";
import { lankarForModell, lankarUrSvaret, losLankbilder, rensaLankar } from "../lankbilder.js";
import { forslagskallor, type Forslagskalla } from "../forslagskallor.js";
import { typFranBytes, undertypFranTyp } from "../candidateType.js";
import type { Undertyp } from "../candidateType.js";
import { NO_ANSWER, answerText, collectLinks, imageRows, lankarUrSida, referenceSection } from "./render.js";
import {
  MAX_AI_CALLS_PER_SESSION,
  MAX_IMAGE_CALLS_PER_SESSION,
  chargeOwnerSession,
  chargeSearch,
  createSession,
  endSession,
  getImage,
  publicBase,
  storeImage,
  type ImageRowsGroup,
  type Session,
} from "./session.js";

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), "[serpapi]", ...a);

/**
 * AI-LÄGET får INGEN `location` som förval (mätt 2026-11-07, Sits-fåtölj, samma foto och samma fråga, direkt mot SerpApi): med `location=Stockholm, Sweden` (som SerpApi kodar till en uule) kom
 * Impulse i 0 av 7 körningar och källorna var ofta brittiska; utan `location` (bara hl=sv, med eller utan gl=se) kom Impulse i 4 av 4, som på webben. Landet sätts i stället med `gl=se`.
 * SERPAPI_AI_LOCATION sätter en plats ändå (för att mäta om); utan den skickas ingen.
 */
const AI_LOCATION = (): string | undefined => process.env.SERPAPI_AI_LOCATION?.trim() || undefined;

/** Plats för bildsökningarna (google_images): Sverige (Stockholm) som förval; SERPAPI_LOCATION åsidosätter, SERPAPI_LOCATION=none skickar ingen plats. */
const LOCATION = (): string | undefined => {
  const v = process.env.SERPAPI_LOCATION?.trim();
  if (v?.toLowerCase() === "none") return undefined;
  return v || "Stockholm, Sweden";
};

// --- Loggen: varje sökning och dess svar sparas, så att man kan granska vad AI-läget faktiskt sade (motsvarar skalets "Visa Googles vy") -----------------------------------------------

/**
 * Sparas bara när det är påbett: LOOPA_SERPAPI_LOG_DIR (en katalog) eller LOOPA_SERPAPI_LOG=1 (server/data/serpapi-log). Ett svar är 10–70 kB och ett samtal har ett tiotal, så i drift fyller det
 * disken utan att någon läser det; konsolraderna `[serpapi]`, `[referens]` och `[bild]` räcker för felsökning. Lokalt slår start-serpapi.cmd på det.
 */
const logDir = (): string | null => {
  const dir = process.env.LOOPA_SERPAPI_LOG_DIR?.trim();
  if (dir) return dir;
  return process.env.LOOPA_SERPAPI_LOG === "1" ? path.join(process.cwd(), "data", "serpapi-log") : null;
};

function saveCall(s: Session, label: string, params: SerpApiParams, resp: SerpApiJson | null, error?: string): void {
  try {
    const base = logDir();
    if (!base) return;
    const dir = path.join(base, s.id);
    fs.mkdirSync(dir, { recursive: true });
    const n = String(fs.readdirSync(dir).length + 1).padStart(2, "0");
    // Svaret sparas som det kom (utan nyckeln: den finns inte i svaret) och parametrarna utan nyckeln.
    fs.writeFileSync(path.join(dir, `${n}-${label.replace(/\W+/g, "-")}.json`), JSON.stringify({ at: new Date().toISOString(), params: withoutKey(params), error: error ?? null, response: resp }, null, 2));
  } catch {
    /* loggen får aldrig fälla ett anrop */
  }
}

// --- Frågorna till AI-läget ----------------------------------------------------------------------------------------------------------------------------------------------------------

interface Asked {
  text: string;
  links: string[];
  sources: string;
  /** Adresserna bakom svarets länktexter, ur den råa sidan. Hålls isär från samtalets länkar: de är till för modellkortens sidor och bilder, inte för måttfrågan. */
  sidlankar: string[];
  /** Källorna svaret anger per förslag (forslagskallor.ts). */
  kallor: Forslagskalla[];
}

/** Adresserna bakom svarets länktexter (render.ts lankarUrSida). En extra hämtning av sidan SerpApi redan sparat: ingen ny sökning. Faller den blir det inga länkar, aldrig ett fel. */
async function lankarFranSidan(url: unknown, svar: string): Promise<string[]> {
  if (typeof url !== "string" || !url) return [];
  const t0 = Date.now();
  try {
    const res = await http.fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ut = lankarUrSida((await res.text()).slice(0, 8_000_000), svar);
    log(`${ut.length} länkar ur den råa sidan på ${Date.now() - t0} ms`);
    return ut;
  } catch (err) {
    log(`den råa sidan gick inte att läsa för länkar: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
    return [];
  }
}

/**
 * EN fråga till AI-läget och svaret som ren text. Första frågan bär bilden (`image_url`); varje fråga därefter fortsätter samtalet med token från förra svaret. Samma kontroller som skalets
 * `ask`: AI-lägets eget "Det verkar inte finnas något svar" och ett svar under 200 tecken är inget svar.
 */
async function ask(s: Session, text: string, o: { label: string; continues: boolean; sidlankar?: boolean }): Promise<Asked> {
  if (s.aiCalls >= MAX_AI_CALLS_PER_SESSION) throw new SerpApiError(`Taket för frågor till AI-läget per samtal (${MAX_AI_CALLS_PER_SESSION}) är nått.`);
  if (o.continues && !s.token) throw new SerpApiError("AI-läget gav ingen token att fortsätta samtalet med (subsequent_request_token saknas i förra svaret).");
  if (!o.continues && !s.imageUrl) throw new SerpApiError("bilderna är inte iläggda (prepare saknas)");
  const params: SerpApiParams = {
    engine: "google_ai_mode",
    q: text,
    hl: "sv",
    gl: "se",
    location: AI_LOCATION(),
    continuable: true,
    // Ett färskt svar varje gång, som när skalet frågar Google: SerpApi cachar identiska sökningar i en timme, och ett cachat svar är inte en ny körning.
    no_cache: process.env.SERPAPI_NO_CACHE === "0" ? undefined : true,
    ...(o.continues ? { subsequent_request_token: s.token, ...(process.env.SERPAPI_FOLLOWUP_IMAGE === "1" ? { image_url: s.imageUrl } : {}) } : { image_url: s.imageUrl }),
  };
  chargeSearch();
  s.aiCalls += 1;
  const t0 = Date.now();
  let resp: SerpApiJson;
  try {
    resp = await serpApiSearch(params);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    s.turns.push({ label: o.label, question: text, answer: "", searchId: null, googleUrl: null, ms: Date.now() - t0, continued: o.continues, withImage: !o.continues, error: msg });
    saveCall(s, o.label, params, null, msg);
    throw err;
  }
  const ms = Date.now() - t0;
  const answer = answerText(resp);
  const meta = (resp.search_metadata ?? {}) as Record<string, unknown>;
  s.turns.push({
    label: o.label,
    question: text,
    answer,
    searchId: typeof meta.id === "string" ? meta.id : null,
    googleUrl: typeof meta.google_url === "string" ? meta.google_url : null,
    ms,
    continued: o.continues,
    withImage: !o.continues,
    ...(bildtestPa() ? { bilder: bilderISvaret(resp), falt: Object.keys(resp), raHtml: typeof meta.raw_html_file === "string" ? meta.raw_html_file : null } : {}),
  });
  saveCall(s, o.label, params, resp);
  // Token för nästa fråga sparas bara när SerpApi gav en: ett svar utan token (ett misslyckat svar) ska inte bryta samtalet för det som redan finns.
  if (typeof resp.subsequent_request_token === "string" && resp.subsequent_request_token) s.token = resp.subsequent_request_token;
  log(`${o.label}: ${answer.length} tecken på ${Math.round(ms / 1000)} s${s.token ? "" : " (ingen token)"}`);
  if (NO_ANSWER.test(answer)) throw new Error("Googles AI-läge hade inget svar på frågan");
  if (answer.length < 200) throw new Error("inget svar från AI-läget inom tiden");
  const links = collectLinks(resp, answer);
  for (const l of links) if (!s.links.includes(l)) s.links.push(l);
  const sidlankar = o.sidlankar ? await lankarFranSidan(meta.raw_html_file, answer) : [];
  return { text: answer, links, sources: referenceSection(resp), sidlankar, kallor: forslagskallor(resp) };
}

/** Frågorna går i tur och ordning per samtal: en uppföljning bygger på förra svarets token. */
function enqueue<T>(s: Session, fn: () => Promise<T>): Promise<T> {
  const run = s.queue.catch(() => undefined).then(fn);
  s.queue = run.catch(() => undefined);
  return run;
}

const withSources = (a: Asked): string => (a.sources ? `${a.text}\n\n${a.sources}` : a.text);

// --- Etapp 1a: prepare ------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * Går bilden att hämta utifrån? Upp till fem försök med tre sekunders mellanrum: en tunnel som tappar kontakten en kort stund (cloudflared omregistrerar sig på 15–20 s, mätt 2026-11-09, då en
 * uppladdning föll mitt i glappet) ska inte fälla ett flöde som hade gått igenom en stund senare. Med en stabil adress lyckas första försöket och kontrollen kostar ett anrop.
 */
async function reachable(url: string): Promise<boolean> {
  for (let försök = 1; försök <= 5; försök++) {
    const ok = await http
      .fetch(url, { method: "GET", signal: AbortSignal.timeout(8_000) })
      .then((r) => r.ok && /^image\//i.test(r.headers.get("content-type") ?? ""))
      .catch(() => false);
    if (ok) return true;
    if (försök < 5) await http.sleep(3_000);
  }
  return false;
}

/**
 * Lägger ut omslagsbilden och kontrollerar att SerpApi kan nå den. Kontrollen hämtar adressen som en utomstående gör (via serverns publika adress): den kostar ingen sökning och sparar en
 * betald fråga som annars hade gett ett svar utan bild — det vore en gissning som ser ut som en identifiering.
 */
export async function prepare(owner: string, images: string[]): Promise<{ sid: string; imageUrl: string }> {
  // Bara riktiga bildtyper: filen läggs ut på en öppen adress och skickas med den typ som står här. En påhittad typ (text/html) hade blivit en sida på vår domän.
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.*)$/s.exec(images[0] ?? "");
  if (!m) throw new Error("bilderna saknas eller har fel format");
  const base = publicBase();
  if (!base) throw new SerpApiError("SerpApi måste kunna hämta bilden från en publik adress. Sätt SERPAPI_PUBLIC_URL i server/.env till serverns adress utifrån (till exempel en tunnel) och starta om servern.");
  chargeOwnerSession(owner);
  const s = createSession(owner);
  const name = storeImage(Buffer.from(m[2], "base64"), m[1]);
  s.imageName = name;
  s.imageUrl = `${base}/api/serpapi/img/${name}`;
  if (process.env.SERPAPI_SKIP_REACHABILITY !== "1" && !(await reachable(s.imageUrl))) {
    // Bilden ska inte ligga kvar på en adress ingen kan nå, och samtalet inte räknas som ett pågående.
    endSession(s.id);
    throw new SerpApiError(`Bilden går inte att nå utifrån på ${base}. SerpApi hämtar den därifrån; kontrollera SERPAPI_PUBLIC_URL (tunneln måste peka på den här servern).`);
  }
  log(`prepare: bilden ligger på ${base}/api/serpapi/img/… (${Math.round(Buffer.byteLength(m[2], "base64") / 1024)} kB), samtal ${s.id.slice(0, 8)}`);
  return { sid: s.id, imageUrl: s.imageUrl };
}

// --- Bildsökningarna ------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface ImageQuery {
  model: string;
  productType: string | null;
  undertyp?: string | null;
  /** "3-sits": med i sökfrågan, så att träffarna visar rätt utförande (variantgrind.ts prövar dem sedan). */
  utforande?: string | null;
  retry?: boolean;
}

/**
 * Sökningen gäller modellen, inte dess storlek (storlek.ts): "Zyl Puff Ø70 cm" och "Zyl Puff Ø50 cm" är samma bilder och delar EN bildsökning, och sidornas titlar heter "Zyl Puff". Antalet sitsar
 * (soffor) går ändå med i frågan via `utforande`, så att träffarna visar rätt utförande.
 */
const imgKey = (brand: string, q: ImageQuery): string =>
  [brand, basnamn(q.model), q.utforande ?? "", q.undertyp || q.productType || "", q.retry ? "retry" : ""].join("|").toLowerCase().replace(/[^\p{L}\p{N}|]+/gu, "");

type BildRader = ReturnType<typeof imageRows>;

/**
 * BILDSÖKNINGEN ÄR BARA GOOGLE (2026-12-18, på säljarens krav): Bing är borttaget. Bings träffar (sajter utan koppling till tillverkaren, 3D-modellsajter, andra möbler) gav fel bilder, och reserven tog över redan efter 20 s
 * när SerpApi var långsamt. Nu väntas Googles svar ut (högst 60 s, googleBildSok). Ger Google inga rader blir kortet tomt med länk: ingen bild hellre än fel bild.
 */
/** Googles bildsök. Kastar aldrig: faller den lämnas en tom lista (som skalet gör vid captcha). */
async function googleBildSok(s: Session, q: ImageQuery, text: string): Promise<BildRader> {
  const params: SerpApiParams = { engine: "google_images", q: text, hl: "sv", gl: "se", location: LOCATION() };
  const t0 = Date.now();
  try {
    if (s.imageCalls >= MAX_IMAGE_CALLS_PER_SESSION) throw new SerpApiError(`Taket för bildsökningar per samtal (${MAX_IMAGE_CALLS_PER_SESSION}) är nått.`);
    s.imageCalls += 1;
    // Serper först när nyckeln finns (1 s mot SerpApis 10–85 s, mätt 2026-12-18). Faller den eller ger inga rader tar SerpApi över som reserv.
    if (serperKey()) {
      try {
        const sr = await serperBilder(text, { timeoutMs: 20_000 });
        const srRows = imageRows(sr);
        if (srRows.length) {
          saveCall(s, `bildsok-serper-${q.model}${q.retry ? "-retry" : ""}`, { engine: "serper_images", q: text }, { rows: srRows.length, images_results: (sr.images_results ?? []).slice(0, 40) });
          log(`bildsök (Serper) "${text}": ${srRows.length} miniatyrer på ${Date.now() - t0} ms`);
          return srRows;
        }
        log(`bildsök (Serper) "${text}": inga rader, provar SerpApi`);
      } catch (err) {
        log(`bildsök (Serper) "${text}" föll, provar SerpApi:`, String(err instanceof Error ? err.message : err).slice(0, 100));
      }
    }
    chargeSearch();
    const resp = await serpApiSearch(params, { timeoutMs: 60_000 });
    const rows = imageRows(resp);
    saveCall(s, `bildsok-${q.model}${q.retry ? "-retry" : ""}`, params, { search_metadata: resp.search_metadata, rows: rows.length, images_results: (resp.images_results ?? []).slice(0, 40) });
    log(`bildsök "${text}": ${rows.length} miniatyrer på ${Date.now() - t0} ms`);
    return rows;
  } catch (err) {
    log(`bildsök "${text}" föll:`, String(err instanceof Error ? err.message : err).slice(0, 100));
    saveCall(s, `bildsok-${q.model}-fel`, params, null, String(err instanceof Error ? err.message : err));
    return [];
  }
}

/** EN modells bildsökning. Frågan är skalets: märke, modell, undertyp eller typ, och vid andra försöket "produktbild". Faller sökningen lämnas modellen utan rader, som skalet gör vid captcha. Bara Google, se ovan. */
async function searchOne(s: Session, brand: string, q: ImageQuery): Promise<ImageRowsGroup> {
  // Kedjan (referensbild.ts): "produktbild framifrån" i frågan ger katalogliknande träffar (din observation 2026-11-09; mätt på 10 modeller var förstabilden ändå fel typ/märke/begagnat i 7, därför väljer reglerna
  // och det jämförande valet och inte förstabilden). Utan kedjan gäller skalets fråga: bara vid andra försöket "produktbild".
  // Sorten läggs inte till en gång till när namnet redan säger den ("Zyl Puff puff").
  const sort = q.undertyp && q.productType && undertypFranTyp(q.productType) === q.undertyp ? q.productType : q.undertyp || q.productType || "";
  const sorten = sort && basnamn(q.model).toLowerCase().includes(sort.toLowerCase()) ? "" : sort;
  const text = [brand, basnamn(q.model), q.utforande ?? "", sorten, referensKedjaPa() ? "produktbild framifrån" : q.retry ? "produktbild" : ""].join(" ").replace(/\s+/g, " ").trim();
  return { model: q.model, rows: await googleBildSok(s, q, text) };
}

function searchCached(s: Session, brand: string, q: ImageQuery): Promise<ImageRowsGroup> {
  const k = imgKey(brand, q);
  let p = s.imgCache.get(k);
  if (!p) {
    p = searchOne(s, brand, q);
    s.imgCache.set(k, p);
  }
  // Raderna delas av alla storlekar av samma modell, men varje korts grupp bär ITS namn: identify.ts hittar gruppen på kortets namn.
  return p.then((g) => (g.model === q.model ? g : { ...g, model: q.model }));
}

/** Ord som följer ett modellnamn utan att vara en del av det: "Impulse Fåtölj", "Brandon Sofa", "Stella Armchairs". */
const TYPORD = /^(?:fåtölj|soffa|stol|bord|säng|armchair|sofa|couch|chair|bed|table)\p{L}*$/iu;

/**
 * Är namnet ETT ord i svaret? Namnläsningen (proposalNames) tar bara rubrikens FÖRSTA ord: "Zyl" för "Zyl Puff Ø70 cm", "Stockholm" för "Stockholm Premium". En bildsökning på det ordet har ett annat
 * namn än kortets och används aldrig, men kostar en sökning. Fortsätter namnet var som helst i svaret med ett till ord med stor bokstav (som inte är en möbeltyp) är det troligen längre än ett ord:
 * då väntar vi på kortens namn. Ren funktion.
 */
export function arEttOrdsNamn(answer: string, name: string): boolean {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of String(answer).matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${esc}[ \\t]+(\\p{Lu}[\\p{L}\\p{N}-]*)`, "gu"))) if (!TYPORD.test(m[1])) return false;
  return true;
}

/**
 * Bildsökningarna börjar nu, medan serverns tolkning pågår (som skalets prefetchImages). Bara för namn som är ETT ord (arEttOrdsNamn): ett namn som "Zyl Puff" läses av namnläsningen som "Zyl", och en
 * sökning på det är betald men oanvändbar. Sökningarna för de längre namnen görs när korten är klara; storlekar av samma modell delar då EN sökning (imgKey).
 */
function prefetchImages(s: Session, brand: string, furnitureType: string | null, answer: string, lankar: string[], kallor: Forslagskalla[] = []): void {
  const namn = proposalNames(answer, brand);
  // ALLA förslag startar sin bildsökning i samma ögonblick som AI-svaret finns (2026-12-16, säljarens krav: bilderna ska hämtas i bakgrunden medan säljaren fortfarande fotograferar). Förut hoppades varje namn
  // som såg ut som mer än ett ord över ("Valen Pre-made Xl"), och de sökningarna startade först efter jobbet, översättningen och kortsparandet — över en minut senare. Namnet byggs i stället ut till hela rubriken
  // (utvidgaNamn), så att sökningen får samma nyckel (imgKey) som kortets egen och findImages sedan hittar den färdig.
  const sedda = new Set<string>();
  for (const kort of namn) {
    const name = utvidgaNamn(answer, kort);
    if (sedda.has(name.toLowerCase())) continue;
    sedda.add(name.toLowerCase());
    const utforande = typfamilj(furnitureType) === "soffa" ? utforandeForKandidat(answer, name, namn) : null;
    const q: ImageQuery = { model: name, productType: furnitureType || null, undertyp: undertypUr(answer, name), utforande };
    void sokOmGratisInteRacker(s, brand, q, lankar, kallor.filter((k) => k.rubrik.toLowerCase().includes(kort.toLowerCase())).flatMap((k) => k.lankar));
  }
}

/**
 * Hela namnet ur rubriken. Namnläsningen (proposalNames) tar bara FÖRSTA ordet ("Valen" för "Valen Pre-made Xl"); fortsätter namnet med ett ord med stor bokstav som inte är en möbeltyp byggs det ut med det, högst tre ord.
 * Ren funktion.
 */
export function utvidgaNamn(answer: string, name: string): string {
  let namn = name;
  for (let i = 0; i < 3; i++) {
    const esc = namn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`(?<![\\p{L}\\p{N}])${esc}[ \\t]+(\\p{Lu}[\\p{L}\\p{N}-]*)`, "u").exec(String(answer));
    // Inte en möbeltyp ("Fåtölj"), inte ett mått ("Ø70", ur Ø70 cm) och inte en etikett i svarets rad ("Aktuell", "Status"): de är inte en del av namnet.
    if (!m || TYPORD.test(m[1]) || STORLEKSORD.test(m[1]) || ETIKETTSORD.test(m[1])) break;
    namn = `${namn} ${m[1]}`;
  }
  return namn;
}
const STORLEKSORD = /^[Øø]\d/;
const ETIKETTSORD = /^(?:aktuell\S*|utgången|utgånget|status\S*|säkerhet\S*|sannolikhet\S*|stark|trolig|möjlig|hög|medel|låg|modell|variant|färg|pris|nypris|länk\S*|källa|beskrivning\S*|material|mått|likhet\S*|skillnad\S*)$/iu;

/** Bara för test (finns kvar så att testerna inte behöver ändras): ingen motor att nollställa sedan Bing togs bort. */
export function resetBildmotorForTests(): void {}

/** Så länge får den gratis bilden ur svarets egna länkar på sig innan en betald bildsökning startar. */
const GRATIS_MS = () => Number(process.env.LOOPA_GRATISBILD_MS ?? 4_000) || 0;

/**
 * GRATIS FÖRST (2026-12-14, säljarens krav: inga onödiga sökningar, men snabbt). Har svaret en länk för modellen prövas den sidans bild (lankbilder.ts, samma regler som kortens bild) i högst GRATIS_MS.
 * Ger den ingen bild, eller finns ingen länk, söker vi som förut — sökningen tar 14 s i median, så den ska starta medan svaret översätts och inte efteråt. Skulle kortets bild ändå saknas
 * (andra värden än här) begär webben den av findImages, så ett fel här kostar tid men aldrig en bild.
 */
async function sokOmGratisInteRacker(s: Session, brand: string, q: ImageQuery, lankar: string[], citerade: string[] = []): Promise<void> {
  try {
    if (referensKedjaPa() && GRATIS_MS() > 0) {
      const c = { brand, model: q.model, productType: q.productType, undertyp: (q.undertyp ?? null) as Undertyp | null, utforande: q.utforande ?? null, sourceUrl: null, citerade };
      const { produkt, marknad } = lankarForModell(c, lankar);
      if (produkt.length + marknad.length > 0) {
        const traff = (await losLankbilder("forhand", [c], lankar, GRATIS_MS())).get(q.model);
        if (traff) return log(`bild ur svarets länk för ${q.model}: ingen bildsökning`);
      }
    }
  } catch {
    /* det gratis försöket får aldrig stoppa sökningen */
  }
  if (!s.imgCache.has(imgKey(brand, q))) log(`bildsök i förväg: "${[brand, q.model, q.utforande ?? "", q.undertyp || q.productType || ""].join(" ").replace(/\s+/g, " ").trim()}"`);
  await searchCached(s, brand, q);
}

export async function findImages(s: Session, brand: string, queries: ImageQuery[]): Promise<ImageRowsGroup[]> {
  // Bildtestet: inga bildsökningar, så att uppladdningen kostar en enda sökning.
  if (bildtestPa()) return queries.map((q) => ({ model: q.model, rows: [] }));
  return Promise.all(queries.map((q) => searchCached(s, brand, q)));
}

// --- Etapp 1b: identify -----------------------------------------------------------------------------------------------------------------------------------------------------------------

export async function identify(
  s: Session,
  brand: string,
  typ: string | null,
  o: { typUrBild?: boolean } = {},
): Promise<{ answer: string; links: string[]; furnitureType?: string | null; forslagLankar?: Forslagskalla[] }> {
  return enqueue(s, async () => {
    // Frågan ställd redan vid omslagsfotot, innan jobbet finns: möbeltypen läses då här, ur samma bild.
    let furnitureType = typ;
    if (!furnitureType && o.typUrBild && s.imageName) {
      const im = getImage(s.imageName);
      if (im) furnitureType = await typFranBytes(im.buf, im.mime).catch(() => null);
    }
    log(`identify: märke ${brand}, typ ${furnitureType || "okänd"}`);
    if (!s.imageUrl) throw new Error("bilderna är inte iläggda (prepare saknas)");
    const fraga = medMarknadslank(bildtestPa() ? `${PROMPT(brand, furnitureType)} ${BILDTEST_TILLAGG}` : PROMPT(brand, furnitureType));
    const first = await ask(s, fraga, { label: "identifiering", continues: false, sidlankar: !bildtestPa() });
    if (bildtestPa()) {
      const turn = s.turns.at(-1);
      const answer = withSources(first);
      // Googles bildrader ur den råa sidan sparas för jobbet (nyckel = svarstexten). Se bildrader.ts.
      const antal = await forberedGoogleBilder(answer, turn?.raHtml ?? null);
      if (turn) turn.googleBilder = antal;
      // Kortbildernas original hämtas medan servern översätter svaret till kort, i stället för efteråt. Valet blir detsamma; se forvarmGoogleBilder.
      if (antal > 0) forvarmGoogleBilder(answer, brand, furnitureType, proposalNames(first.text, brand));
      log(`BILDTEST: ${antal} bilder i Googles bildrader, ${turn?.bilder?.length ?? 0} i den tolkade datan. Inga uppföljningar eller bildsökningar.`);
      return { answer, links: s.links.slice(0, 60) };
    }
    // EN fråga, och svaret är förslagen (2026-12-12, på säljarens krav): AI-läget väljer själv de fyra det tror mest på, och vi ber aldrig om fler modeller i efterhand. Förut kom en uppföljning
    // ("Ge 1 förslag till … andra än …") när färre än fyra namn lästes ut, men namnläsningen tar bara FÖRSTA ordet av en rubrik ("Zyl" för "Zyl Puff Ø70 cm", "Zyl Puff Ø50 cm", "Zyl Puff Ø90 cm"),
    // så fyra riktiga förslag räknades som två, och en onödig fråga tvingade fram en modell AI-läget inte trodde på. Färre än fyra förslag är ett ärligt svar och blir färre kort.
    const answer = withSources(first);
    log(`identifiering klar: ${first.text.length} tecken, ${countProposals(first.text, brand)} förslag: ${proposalNames(first.text, brand).join(", ")}`);
    const links = [...new Set([...first.sidlankar, ...s.links])].slice(0, 60);
    prefetchImages(s, brand, furnitureType, first.text, rensaLankar([...links, ...lankarUrSvaret(answer)]), first.kallor);
    return { answer, links, furnitureType, forslagLankar: first.kallor };
  });
}

// --- Etapp 2: askSpecs ------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Frågan efter valet, i samma samtal. Två försök om AI-läget inte svarar (skalet mätte att det händer ibland). */
export async function askSpecs(s: Session, brand: string, model: string, furnitureType: string | null): Promise<{ answer: string; links: string[] }> {
  return enqueue(s, async () => {
    if (bildtestPa()) throw new Error("måttfrågan är avstängd i bildtestet");
    if (!s.token) throw new Error("inget samtal att fortsätta på");
    let got: Asked | null = null;
    for (let försök = 1; försök <= 2 && !got; försök++) {
      try {
        got = await ask(s, SPEC_PROMPT(brand, model, furnitureType), { label: "mått", continues: true });
      } catch (err) {
        log(`måttfrågan gav inget svar (försök ${försök}):`, String(err instanceof Error ? err.message : err).slice(0, 120));
      }
    }
    if (!got) throw new Error("måttfrågan gav inget svar");
    log(`mått klara: ${got.text.length} tecken`);
    return { answer: withSources(got), links: s.links.slice(0, 60) };
  });
}

/** Samtalet hittills, för granskning i appen (frågorna som skickats och svaren). */
export function transcript(s: Session) {
  return {
    sid: s.id,
    imageUrl: s.imageUrl,
    aiCalls: s.aiCalls,
    imageCalls: s.imageCalls,
    turns: s.turns.map((t) => ({ label: t.label, question: t.question, answer: t.answer, searchId: t.searchId, googleUrl: t.googleUrl, ms: t.ms, continued: t.continued, withImage: t.withImage, error: t.error ?? null, bilder: t.bilder, falt: t.falt, googleBilder: t.googleBilder })),
  };
}

export { getImage, createSession };

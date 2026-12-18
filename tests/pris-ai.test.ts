// ─── Priset ur Googles AI-läge (2026-12-16) ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// Prissättningen frågar AI-läget via SerpApi om tre priser (snabb, rekommenderat, högt) i stället för att fråga den gamla Python-motorn. Här prövas: att svaret läses rätt och att allt orimligt
// blir ett FEL och aldrig ett gissat tal; att en fråga kostar exakt en sökning (och ingen när taket är nått); att nyckeln aldrig syns; att resten av systemet får samma PriceEstimate som förut;
// och att testsidan (/pristest) är låst. Inget går ut på nätet: SerpApi är en låtsas via `http`-objektet.
//
// JÄMN PRISSÄTTNING (samma dag): AI-läget svarar olika varje gång, så säljflödet frågar om alla fyra skick i EN fråga, tre gånger, tar medianen och sparar den per modell (prisminne.ts). Här prövas
// rutnätet, medianen, minnet (träff, giltighetstid, omstart, "färskt"), en delad beräkning för samtidiga frågor, och att ett eller två oläsliga prov av tre inte fäller priset.

import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const KEY = "test-nyckel-som-aldrig-far-synas-5c1d";
process.env.SERPAPI_API_KEY = KEY;
process.env.SERPAPI_NO_CACHE = "";
delete process.env.PRICE_SOURCE;
delete process.env.PRICE_ENGINE_URL;

const pris = await import("../server/src/serpapi/pris.js");
const { http: net, SerpApiError } = await import("../server/src/serpapi/client.js");
const session = await import("../server/src/serpapi/session.js");
const pricing = await import("../server/src/pricing.js");
const test_ = await import("../server/src/serpapi/pristest.js");
const minne = await import("../server/src/serpapi/prisminne.js");
const { kategoriPris } = await import("../server/src/serpapi/kategoripris.js");
const limits = await import("../server/src/priceLimits.js");
const { begransaPlan, makePriceLadder } = await import("../server/src/priceLadder.js");

const { tolkaPris, prisPrompt, fragaAiPris, AiPrisFel, rundaPris } = pris;
const { hamtaPris, nollstallPrisminne } = minne;

// --- Läsningen av svaret ----------------------------------------------------------------------------------------------------------------------------------------------------------

const MOTIV = "Liknande exemplar annonseras för 1 500–2 400 kr. Skicket drar ner något.";

test("prisraden i avtalat format läses: tre tal, nypris och säkerhet", () => {
  const t = tolkaPris(`${MOTIV}\nPRIS: snabb=1200; rekommenderat=1700; högt=2500; nypris=3495; säkerhet=medel`);
  assert.deepEqual(t, { snabb: 1200, rekommenderat: 1700, hogt: 2500, nypris: 3495, sakerhet: "medel", hur: "rad" });
});

test("prisraden tål markdown, tusentalsavgränsare, kr och okänt nypris", () => {
  const a = tolkaPris(`${MOTIV}\n**PRIS:** snabb=1 200 kr; rekommenderat=1.700; högt=2 500 kr; nypris=okänt; säkerhet=hög`);
  assert.deepEqual(a, { snabb: 1200, rekommenderat: 1700, hogt: 2500, nypris: null, sakerhet: "hög", hur: "rad" });
});

test("sista prisraden gäller när motiveringen nämner ordet PRIS tidigare", () => {
  const t = tolkaPris("PRIS: snabb=1; rekommenderat=2; högt=3 är ett exempel på formatet.\nMer text.\nPRIS: snabb=900; rekommenderat=1200; högt=1800; nypris=okänt; säkerhet=låg");
  assert.equal(t?.rekommenderat, 1200);
  assert.equal(t?.sakerhet, "låg");
});

test("talen läses löst ur texten när prisraden saknas, och det markeras", () => {
  const t = tolkaPris("**Snabb försäljning:** 900 kr\n**Rekommenderat pris:** 1 300 kr\n**Högt pris:** 1 900 kr\n");
  assert.deepEqual(t && { s: t.snabb, r: t.rekommenderat, h: t.hogt, hur: t.hur }, { s: 900, r: 1300, h: 1900, hur: "los" });
});

test("ett svar utan tre tal, i fel ordning eller med ett orimligt spann är INGET pris", () => {
  assert.equal(tolkaPris("Jag vet inte vad den kostar."), null);
  assert.equal(tolkaPris("PRIS: snabb=1200; rekommenderat=1700"), null, "ett tal saknas");
  assert.equal(tolkaPris("PRIS: snabb=2000; rekommenderat=1500; högt=2500"), null, "rekommenderat under snabb");
  assert.equal(tolkaPris("PRIS: snabb=1000; rekommenderat=2000; högt=1500"), null, "högt under rekommenderat");
  assert.equal(tolkaPris("PRIS: snabb=100; rekommenderat=300; högt=1500"), null, "mer än sex gånger spann är en blandning av olika möbler");
  assert.equal(tolkaPris("PRIS: snabb=0; rekommenderat=500; högt=900"), null, "noll är inget pris");
});

test("PRIS: okänt är ett ärligt svar och ger inget pris, inte ett gissat", () => {
  assert.equal(tolkaPris("Jag hittar inga annonser.\nPRIS: okänt"), null);
  // Inte ens om motiveringen av en slump har etiketter med tal: raden säger okänt.
  assert.equal(tolkaPris("Snabb: 500 kr, rekommenderat: 800 kr, högt: 1 200 kr i en gammal annons.\nPRIS: okänt"), null);
});

test("priserna avrundas som en säljare skriver dem: tiotal under 2 000 kr, hundratal över", () => {
  assert.equal(rundaPris(1234), 1230);
  assert.equal(rundaPris(1999), 2000);
  assert.equal(rundaPris(2340), 2300);
  assert.equal(rundaPris(3), 10);
});

test("rensaSvar tar bort Googles markeringar och AI-lägets avtackning, men aldrig prisraden", () => {
  const rent = pris.rensaSvar(
    "[Start på markering] IKEA Poäng ligger kring 300–700 kr [Slut på markering] . Marginalen uppåt är snäv.\n\nOm du vill finjustera priset, berätta:\n\n- Stad eller region\n- Om fotpall ingår\nPRIS: snabb=250; rekommenderat=400; högt=700; nypris=1495; säkerhet=medel",
  );
  assert.equal(rent, "IKEA Poäng ligger kring 300–700 kr. Marginalen uppåt är snäv.\n\nPRIS: snabb=250; rekommenderat=400; högt=700; nypris=1495; säkerhet=medel");
  assert.equal(tolkaPris(rent)?.rekommenderat, 400);
  assert.equal(pris.rensaSvar("Bara en mening.\nPRIS: okänt"), "Bara en mening.\nPRIS: okänt");
});

// --- Frågan --------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test("frågan bär möbeln, skicket, skadorna och formatet — och säger att priserna gäller ETT exemplar och lutar åt snabb försäljning", () => {
  const q = prisPrompt({
    brand: "Swedese",
    model: "Lamino",
    productType: "fåtölj",
    variant: ["ek", "grått tyg"],
    condition: "Bra skick",
    damages: ["Armstöd: repa i lacken (tydlig)"],
    antal: 4,
    extra: "köpt 2019",
  });
  for (const del of ["Swedese Lamino", "(fåtölj)", "Utförande: ek, grått tyg", "Skick: Bra skick", "- Armstöd: repa i lacken (tydlig)", "Säljaren har 4 st", "ETT exemplar", "köpt 2019"]) {
    assert.ok(q.includes(del), `frågan saknar "${del}"`);
  }
  assert.match(q, /snabb: /);
  assert.match(q, /rekommenderat: ett pris UNDER medianen/);
  assert.match(q, /säljaren vill sälja SNABBT[\s\S]*MEDIANEN av vad exemplar[\s\S]*SÅLTS för/);
  assert.match(q, /högt: .*ungefär medianen och aldrig över den/);
  assert.match(q, /snabb: .*40 % under rekommenderat/);
  assert.match(q, /Annonspriser är utgångspriser.*10–20 % lägre/);
  assert.match(q, /högt: /);
  assert.match(q, /PRIS: snabb=<heltal>; rekommenderat=<heltal>; högt=<heltal>; nypris=/);
  assert.doesNotMatch(prisPrompt({ brand: null, model: "Poäng" }), /Utförande|Säljaren har/);
});

test("REGRESSION Bolia Zyl Puff (2026-12-16): frågan får inte tillåta AI-läget att avstå — den ska be om en uppskattning utifrån nypris och liknande möbler", () => {
  const q = prisPrompt({ brand: "Bolia", model: "Zyl Puff Ø50 cm", productType: "annat", condition: "Bra skick", variant: ["Grå"] });
  // Den första frågan sa "exakt den här modellen (inte liknande modeller)" och "Gissa inte", och AI-läget svarade att det inte fanns några annonser för exakt Ø50 cm. Googles eget svar på en
  // vanlig fråga om samma puff gav ett pris, för att det uppskattade ur nypriset. Frågan ska därför be om det, och bara släppa en omöjlig möbel till "okänt".
  assert.doesNotMatch(q, /Gissa inte/i);
  assert.doesNotMatch(q, /inte liknande modeller/i);
  assert.match(q, /uppskatta ändå/i);
  assert.match(q, /nypriset/i);
  assert.match(q, /liknande möbler/i);
  assert.match(q, /säkerhet=låg/);
  assert.match(q, /PRIS: okänt om du inte alls kan avgöra vilken möbel det är/);
});

test("PRIS: snabb=okänt; … läses som ett ärligt 'vet inte' (okänt), inte som ett oläsligt svar", () => {
  const svar = "Det går inte att avgöra något pris.\n\nPRIS: snabb=okänt; rekommenderat=okänt; högt=okänt; nypris=okänt; säkerhet=låg";
  assert.equal(tolkaPris(svar), null);
  assert.equal(pris.arOkant(svar), true);
  assert.equal(pris.arOkant("PRIS: okänt"), true);
  assert.equal(pris.arOkant("PRIS: snabb=100; rekommenderat=200; högt=300"), false);
  assert.equal(pris.arOkant("Ingen prisrad här."), false);
});

// --- Anropet -------------------------------------------------------------------------------------------------------------------------------------------------------------------------

let calls: Array<Record<string, string>> = [];
let onAi: (params: Record<string, string>) => { status?: number; body: unknown } = () => ({ body: {} });

const aiBody = (text: string, refs: unknown[] = []) => ({
  search_metadata: { id: "abc123", status: "Success", google_url: "https://www.google.com/search?udm=50&q=x" },
  reconstructed_markdown: text,
  references: refs,
});

const TEMP_ROT = await mkdtemp(path.join(os.tmpdir(), "loopa-prisminne-test-"));
after(() => rm(TEMP_ROT, { recursive: true, force: true }));
let minneDir = TEMP_ROT;
let minneNr = 0;

beforeEach(async () => {
  // Ett eget, tomt prisminne per test: ingenting får ligga kvar från ett annat test, och inget test rör riktiga data.
  minneDir = await mkdtemp(path.join(TEMP_ROT, `t${++minneNr}-`));
  process.env.LOOPA_PRISMINNE_DIR = minneDir;
  // De äldre testerna prövar mekanismerna (tre prov och median, varianter vid tomt svar, nödfrågan). Sedan 2026-12-18 är förvalen EN sökning per prisförslag (PRIS_PROVTAGNINGAR=1, PRIS_MAX_SOKNINGAR=1,
  // nödfrågan av): mekanismerna finns kvar bakom de här variablerna och låses därför till de gamla värdena här. De nya förvalen prövas av testerna "EN SÖKNING" sist i filen, som tar bort variablerna.
  process.env.PRIS_PROVTAGNINGAR = "3";
  process.env.PRIS_MAX_SOKNINGAR = "3";
  process.env.PRIS_NODFRAGA = "1";
  delete process.env.PRISMINNE_DAGAR;
  delete process.env.PRIS_POOL;
  delete process.env.PRISMINNE_POOL_DAGAR;
  delete process.env.PRISMINNE_RESERV_DAGAR;
  // Reservspråket (en/us när sv/se ger tomt svar) är AV i alla prov utom de som prövar det: annars dubblas antalet anrop varje gång ett prov använder ett tomt svar.
  process.env.PRIS_RESERVSPRAK = "0";
  delete process.env.PRIS_RESERV_MIN;
  pris.aterstallPrisVariant();
  nollstallPrisminne();
  session.resetForTests();
  calls = [];
  process.env.SERPAPI_DAILY_CAP = "100";
  delete process.env.PRICE_SOURCE;
  delete process.env.PRICE_ENGINE_URL;
  net.sleep = async () => undefined;
  net.fetch = (async (input: unknown) => {
    const params = Object.fromEntries(new URL(String(input)).searchParams.entries());
    calls.push(params);
    const r = onAi(params);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  }) as typeof fetch;
});

const GOTT = `${MOTIV}\nPRIS: snabb=1200; rekommenderat=1700; högt=2500; nypris=3495; säkerhet=medel`;
const KALLOR = [
  { title: "Lamino fåtölj - Blocket", link: "https://www.blocket.se/annons/1", source: "Blocket" },
  { title: "Lamino - Tradera", link: "https://www.tradera.com/item/2", source: "Tradera" },
  { title: "Lamino - Tradera", link: "https://www.tradera.com/item/2", source: "Tradera" },
];

test("EN fråga = EN sökning, en ren textfråga till AI-läget utan bild, och talen kommer ut med källor och motivering", async () => {
  onAi = () => ({ body: aiBody(GOTT, KALLOR) });
  const r = await fragaAiPris({ brand: "Swedese", model: "Lamino", condition: "Bra skick" });
  assert.equal(calls.length, 1);
  const p = calls[0];
  assert.equal(p.engine, "google_ai_mode");
  assert.equal(p.hl, "sv");
  assert.equal(p.gl, "se");
  assert.equal(p.image_url, undefined, "priset frågas utan bild");
  assert.equal(p.subsequent_request_token, undefined, "ett eget samtal, ingen uppföljning");
  assert.equal(p.no_cache, "true", "ett färskt svar varje gång");
  assert.match(p.q, /Swedese Lamino/);
  assert.equal(session.searchesToday(), 1, "räknas mot dygnstaket");
  assert.deepEqual([r.low, r.default, r.high, r.newPrice, r.confidence, r.parse], [1200, 1700, 2500, 3495, "medel", "rad"]);
  assert.ok(r.reasoning.includes("Liknande exemplar") && !/PRIS:/.test(r.reasoning), "motiveringen är svaret utan prisraden");
  assert.equal(r.sources.length, 2, "samma källa två gånger räknas en gång");
  assert.deepEqual(r.sources[0], { title: "Lamino fåtölj - Blocket", url: "https://www.blocket.se/annons/1", source: "Blocket" });
  assert.equal(r.searchId, "abc123");
});

test("ett svar som inte går att läsa blir ett fel med svaret bifogat — inget gissat pris", async () => {
  onAi = () => ({ body: aiBody("Det här är en fin fåtölj som många gillar. Hör av dig om du vill veta mer om den modellen och dess historia i Sverige.") });
  await assert.rejects(
    () => fragaAiPris({ brand: "Swedese", model: "Lamino" }),
    (e: unknown) => e instanceof AiPrisFel && e.kind === "oanvandbart" && /Det här är en fin fåtölj/.test(e.answer ?? ""),
  );
});

test("PRIS: okänt är ett eget fel (inga jämförbara annonser), och Googles eget 'inget svar' likaså", async () => {
  onAi = () => ({ body: aiBody("Jag hittar inga annonser för just den här modellen i Sverige, den verkar ovanlig.\nPRIS: okänt") });
  await assert.rejects(() => fragaAiPris({ brand: null, model: "Xyz" }), (e: unknown) => e instanceof AiPrisFel && e.kind === "okant");
  onAi = () => ({ body: aiBody("Det verkar inte finnas något svar för den här sökningen") });
  await assert.rejects(() => fragaAiPris({ brand: null, model: "Xyz" }), (e: unknown) => e instanceof AiPrisFel);
});

test("taket: när dygnstaket är nått går ingen fråga iväg och inget kostas", async () => {
  process.env.SERPAPI_DAILY_CAP = "1";
  onAi = () => ({ body: aiBody(GOTT) });
  await fragaAiPris({ brand: null, model: "Lamino" });
  await assert.rejects(() => fragaAiPris({ brand: null, model: "Lamino" }), (e: unknown) => e instanceof SerpApiError && /Dygnstaket/.test(e.message));
  assert.equal(calls.length, 1);
});

test("nätfel och SerpApi-fel kastas som SerpApiError, och nyckeln finns aldrig i meddelandet", async () => {
  onAi = () => ({ status: 401, body: { error: "Invalid API key" } });
  let fel: unknown;
  try {
    await fragaAiPris({ brand: null, model: "Lamino" });
  } catch (e) {
    fel = e;
  }
  assert.ok(fel instanceof SerpApiError);
  assert.ok(!String((fel as Error).message).includes(KEY));
  assert.ok(!JSON.stringify((fel as Error & { answer?: unknown }) ?? "").includes(KEY));
});

// --- Rutnätet: alla fyra skick i en fråga ---------------------------------------------------------------------------------------------------------------------------------

const FAKTOR: Record<string, number> = { Nyskick: 1.35, "Mycket bra skick": 1.15, "Bra skick": 1, "Okej skick": 0.7 };
/** Raden för ett skick när "rekommenderat" för Bra skick är `bra`. Samma uträkning som `rutnatSvar`, så att testerna kan jämföra mot förväntade tal utan att skriva ut tolv tal för hand. */
const radFor = (bra: number, skick: string) => {
  const r = rundaPris(bra * FAKTOR[skick]);
  return { snabb: rundaPris(r * 0.75), rekommenderat: r, hogt: rundaPris(r * 1.5) };
};
/** Ett AI-svar med motivering, fyra prisrader och övrigt-raden, som prisfrågan ber om. */
const rutnatSvar = (bra: number, ovrigt = "nypris=3495; säkerhet=medel") =>
  [
    MOTIV,
    ...Object.keys(FAKTOR).map((skick) => {
      const r = radFor(bra, skick);
      return `PRIS ${skick}: snabb=${r.snabb}; rekommenderat=${r.rekommenderat}; högt=${r.hogt}`;
    }),
    `ÖVRIGT: ${ovrigt}`,
  ].join("\n");
const OLASLIGT = "En lång text utan någon prisrad alls, bara allmänna ord om en puff och dess historia genom åren i Sverige och världen.";
const DAG = 86_400_000;
const lamino = { brand: "Swedese", model: "Lamino", productType: "fåtölj", condition: "Bra skick" };

test("rutnätet läses: fyra rader, nypris och säkerhet — och bara när alla fyra rader är läsbara och stiger med skicket", () => {
  const t = pris.tolkaRutnat(rutnatSvar(1600));
  assert.ok(t);
  assert.deepEqual(t.rutnat["Bra skick"], radFor(1600, "Bra skick"));
  assert.deepEqual(t.rutnat["Okej skick"], radFor(1600, "Okej skick"));
  assert.equal(t.nypris, 3495);
  assert.equal(t.sakerhet, "medel");

  // Markdown runt raderna och tusentalsavgränsare går bra.
  const md = rutnatSvar(1600).replace("PRIS Bra skick:", "**PRIS Bra skick:**").replace(/rekommenderat=1600/, "rekommenderat=1 600 kr");
  assert.equal(pris.tolkaRutnat(md)?.rutnat["Bra skick"].rekommenderat, 1600);

  // En rad saknas, ett skick värderas HÖGRE när det blir sämre, eller AI-läget sa okänt: inget rutnät, aldrig ett halvt.
  assert.equal(pris.tolkaRutnat(rutnatSvar(1600).replace(/^PRIS Okej skick:.*$/m, "")), null, "en rad saknas");
  assert.equal(pris.tolkaRutnat(rutnatSvar(1600).replace(/^PRIS Okej skick:.*$/m, "PRIS Okej skick: snabb=2000; rekommenderat=3000; högt=4000")), null, "sämre skick värderas högre");
  assert.equal(pris.tolkaRutnat("Vet inte.\nPRIS: okänt"), null);
  assert.equal(pris.tolkaRutnat(rutnatSvar(1600).replace(/^PRIS Bra skick:.*$/m, "PRIS Bra skick: snabb=2000; rekommenderat=1500; högt=2500")), null, "en rad i fel ordning fäller hela rutnätet");
});

test("medianen av flera rutnät tar mittvärdet per tal, och det LÄGRE av de två mittersta vid jämnt antal", () => {
  const g = (bra: number) => pris.tolkaRutnat(rutnatSvar(bra))!.rutnat;
  assert.equal(pris.medianRutnat([g(850), g(850), g(1400)])["Bra skick"].rekommenderat, 850, "ett avvikande prov uppåt får inte bli priset");
  assert.equal(pris.medianRutnat([g(300), g(850), g(900)])["Bra skick"].rekommenderat, 850, "ett avvikande prov nedåt inte heller");
  assert.equal(pris.medianRutnat([g(850), g(1400)])["Bra skick"].rekommenderat, 850, "jämnt antal: lägre mittvärdet, i linje med att hellre ligga lågt");
  assert.equal(pris.medianRutnat([g(850)])["Bra skick"].rekommenderat, 850);
  // Resultatet är ordnat utan efterkontroll: snabb ≤ rekommenderat ≤ högt och bättre skick ≥ sämre.
  const m = pris.medianRutnat([g(700), g(900), g(1300)]);
  for (const skick of Object.keys(FAKTOR)) assert.ok(m[skick as keyof typeof m].snabb <= m[skick as keyof typeof m].rekommenderat && m[skick as keyof typeof m].rekommenderat <= m[skick as keyof typeof m].hogt);
  assert.ok(m["Nyskick"].rekommenderat >= m["Mycket bra skick"].rekommenderat && m["Mycket bra skick"].rekommenderat >= m["Bra skick"].rekommenderat && m["Bra skick"].rekommenderat >= m["Okej skick"].rekommenderat);
});

test("skickets namn väljer rad: okänt eller utan skick blir Bra skick, aldrig det bästa", () => {
  assert.equal(pris.skickRad("Nyskick"), "Nyskick");
  assert.equal(pris.skickRad("Mycket bra skick"), "Mycket bra skick");
  assert.equal(pris.skickRad("Bra skick"), "Bra skick");
  assert.equal(pris.skickRad("Okej skick"), "Okej skick");
  assert.equal(pris.skickRad(null), "Bra skick");
  assert.equal(pris.skickRad("något helt annat"), "Bra skick");
});

test("rutnätsfrågan: alla fyra skick, fem prisrader, uppskatta ändå — och varken skador eller utförande", () => {
  const q = pris.prisRutnatPrompt({ brand: "Bolia", model: "Zyl Puff Ø50 cm", productType: "annat" });
  for (const del of ["Bolia Zyl Puff Ø50 cm", "(annat)", "PRIS Nyskick:", "PRIS Mycket bra skick:", "PRIS Bra skick:", "PRIS Okej skick:", "ÖVRIGT: nypris=", "uppskatta ändå", "nypriset", "säkerhet=låg", "ETT exemplar"]) {
    assert.ok(q.includes(del), `frågan saknar "${del}"`);
  }
  assert.doesNotMatch(q, /Gissa inte/i, "samma lärdom som Zyl Puff: frågan får inte tillåta AI-läget att avstå");
  assert.doesNotMatch(q, /Utförande|Skador|Säljaren har/, "skadorna ligger redan i skicket, och färg/klädsel hålls utanför nyckeln");
});

test("EN rutnätsfråga = EN sökning", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600), KALLOR) });
  const r = await pris.fragaAiRutnat({ brand: "Swedese", model: "Lamino" });
  assert.equal(calls.length, 1);
  assert.equal(session.searchesToday(), 1);
  assert.equal(calls[0].engine, "google_ai_mode");
  assert.equal(calls[0].no_cache, "true", "tre prov av samma fråga ska vara tre svar, inte ett cachat svar tre gånger");
  assert.deepEqual(r.rutnat["Bra skick"], radFor(1600, "Bra skick"));
  assert.equal(r.sources.length, 2);
});

// --- Prisminnet ---------------------------------------------------------------------------------------------------------------------------------------------------------------------

test("prisminnet: en ny modell kostar tre sökningar och medianen gäller; samma modell igen kostar NOLL och ger exakt samma tal", async () => {
  const bra = [850, 850, 1400];
  let n = 0;
  onAi = () => ({ body: aiBody(rutnatSvar(bra[n++ % 3]), KALLOR) });
  const a = await hamtaPris(lamino);
  assert.equal(calls.length, 3, "tre prov");
  assert.equal(session.searchesToday(), 3);
  assert.deepEqual([a.fran, a.n], ["ny", 3]);
  assert.equal(a.default, radFor(850, "Bra skick").rekommenderat, "medianen, inte medelvärdet och inte det avvikande provet");
  assert.deepEqual(a.prov.map((p) => p.rekommenderat).sort((x, y) => x - y), [850, 850, 1400].map((v) => radFor(v, "Bra skick").rekommenderat).sort((x, y) => x - y), "proven sparas så att variationen går att se");

  const b = await hamtaPris(lamino);
  assert.equal(calls.length, 3, "ur minnet: ingen sökning");
  assert.equal(b.fran, "minne");
  assert.deepEqual([b.low, b.default, b.high], [a.low, a.default, a.high]);

  // Skicket väljer rad ur SAMMA minne: en annan säljare med samma modell i sämre skick får sin rad utan en ny sökning, och raden är lägre.
  const c = await hamtaPris({ ...lamino, condition: "Okej skick" });
  assert.equal(calls.length, 3);
  assert.ok(c.default < b.default, "sämre skick, lägre pris");
  assert.equal(c.skick, "Okej skick");
});

test("SNABBT (2026-12-17): priset kommer när det första provet är läsbart plus en kort marginal — ett prov som hänger håller inte upp det, och dess svar förfinar minnet i bakgrunden", async () => {
  process.env.PRIS_MARGINAL_MS = "30";
  try {
    const bra = [850, 900, 1400];
    let nr = 0;
    let slapp: () => void = () => undefined;
    const grind = new Promise<void>((ok) => {
      slapp = ok;
    });
    net.fetch = (async (input: unknown) => {
      calls.push(Object.fromEntries(new URL(String(input)).searchParams.entries()));
      const mitt = nr++;
      if (mitt === 2) await grind; // det tredje provet hänger tills testet släpper det
      return new Response(JSON.stringify(aiBody(rutnatSvar(bra[mitt]), KALLOR)), { status: 200 });
    }) as typeof fetch;

    const loggar: string[] = [];
    const t0 = Date.now();
    const a = await hamtaPris(lamino, { log: (r) => loggar.push(r) });
    assert.ok(Date.now() - t0 < 2000, "priset väntade på det hängande provet");
    assert.deepEqual([a.fran, a.n], ["ny", 2], "priset byggs på de två prov som hunnit, inte på det som hänger");
    assert.equal(calls.length, 3, "alla tre proven ställdes direkt, parallellt");

    slapp();
    for (let i = 0; i < 100 && !loggar.some((r) => r.includes("förfinat")); i++) await new Promise((ok) => setTimeout(ok, 10));
    assert.ok(loggar.some((r) => r.includes("förfinat: 3 prov")), "det sena provet läggs till i bakgrunden");

    nollstallPrisminne(); // som en ny process: bara filen kvar
    const b = await hamtaPris(lamino);
    assert.deepEqual([b.fran, b.n], ["minne", 3], "minnet har det förfinade priset med alla tre proven");
    assert.equal(calls.length, 3, "ingen ny sökning");
  } finally {
    delete process.env.PRIS_MARGINAL_MS;
  }
});

test("prisminnet: märke och modell avgör, inte stavning av versaler eller att märket också står i modellnamnet", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const a = await hamtaPris({ brand: "IKEA", model: "POÄNG", productType: null, condition: "Bra skick" });
  const b = await hamtaPris({ brand: "ikea", model: "IKEA Poäng", productType: "fåtölj", condition: "Bra skick" });
  assert.equal(calls.length, 3);
  assert.equal(b.fran, "minne");
  assert.equal(b.default, a.default);
});

test("prisminnet: samma möbel med och utan prickar och ringar ger EN nyckel (Poäng = POÄNG = Poang, Ø = O), men olika möbler fortfarande olika", async () => {
  const k = minne.prisNyckel;
  assert.equal(k("IKEA", "Poäng"), "ikea poang");
  assert.equal(k("ikea", "POANG"), "ikea poang");
  assert.equal(k("IKEA", "IKEA Poäng"), "ikea poang");
  assert.equal(k("Bolia", "Zyl Puff Ø50 cm"), k("Bolia", "Zyl Puff O50 cm"));
  assert.equal(k("Hjort Knudsen", "Genova"), k("Hjort Knudsén", "genova"));
  assert.notEqual(k("IKEA", "Poäng"), k("IKEA", "Poäng barnfåtölj"), "olika modeller slås inte ihop");
  assert.equal(k(null, "Poäng"), null, "märke krävs fortfarande");

  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  await hamtaPris({ brand: "IKEA", model: "Poäng", productType: null, condition: "Bra skick" });
  const b = await hamtaPris({ brand: "Ikea", model: "POANG", productType: null, condition: "Bra skick" });
  assert.equal(b.fran, "minne");
  assert.equal(calls.length, 3, "en beräkning för båda stavningarna");
});

test("prisminnet: det överlever en omstart (läses ur filen), och en trasig rad i filen tar inte med sig resten", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const a = await hamtaPris(lamino);
  await appendFile(path.join(minneDir, "prisminne.jsonl"), "{trasig rad utan slut\nnull\n", "utf8");
  nollstallPrisminne(); // som en ny process: minnet i RAM borta, filen kvar
  const b = await hamtaPris(lamino);
  assert.equal(calls.length, 3, "inga nya sökningar efter omstarten");
  assert.equal(b.fran, "minne");
  assert.equal(b.default, a.default);
  assert.equal((await readFile(path.join(minneDir, "prisminne.jsonl"), "utf8")).split("\n").filter((r) => r.startsWith('{"at"')).length, 1, "en rad per beräkning");
});

test("prisminnet: ett pris gäller 14 dygn och räknas sedan om; PRISMINNE_DAGAR ändrar det", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const t0 = Date.now();
  await hamtaPris(lamino, { nu: t0 });
  assert.equal(calls.length, 3);
  await hamtaPris(lamino, { nu: t0 + 13 * DAG });
  assert.equal(calls.length, 3, "dag 13: fortfarande giltigt");
  await hamtaPris(lamino, { nu: t0 + 15 * DAG });
  assert.equal(calls.length, 6, "dag 15: räknas om");

  process.env.PRISMINNE_DAGAR = "2";
  nollstallPrisminne();
  calls = [];
  await hamtaPris({ ...lamino, model: "Annan" }, { nu: t0 });
  await hamtaPris({ ...lamino, model: "Annan" }, { nu: t0 + 1 * DAG });
  assert.equal(calls.length, 3, "dag 1 av 2: giltigt");
  await hamtaPris({ ...lamino, model: "Annan" }, { nu: t0 + 3 * DAG });
  assert.equal(calls.length, 6, "dag 3 av 2: omräknat");
});

test("prisminnet: 'färskt' hoppar över minnet och det nya priset ersätter det gamla för alla som frågar efteråt", async () => {
  let bra = 1000;
  onAi = () => ({ body: aiBody(rutnatSvar(bra)) });
  const a = await hamtaPris(lamino);
  bra = 2000;
  assert.equal((await hamtaPris(lamino)).default, a.default, "utan 'färskt' ger minnet det gamla");
  const f = await hamtaPris(lamino, { farskt: true });
  assert.equal(calls.length, 6, "tre nya sökningar");
  assert.equal(f.fran, "ny");
  assert.equal(f.default, radFor(2000, "Bra skick").rekommenderat);
  const efter = await hamtaPris(lamino);
  assert.equal(efter.fran, "minne");
  assert.equal(efter.default, f.default, "det färska priset gäller nu");
  assert.equal(calls.length, 6);
});

test("prisminnet: en omräkning ERSÄTTER inte priset utan lägger sina prov till de gamla — en enstaka avvikande körning flyttar det inte, en bestående förändring gör det", async () => {
  let bra = 1000;
  onAi = () => ({ body: aiBody(rutnatSvar(bra)) });
  const t0 = Date.now();
  const a = await hamtaPris(lamino, { nu: t0 });
  assert.equal(a.default, 1000);

  bra = 1300; // marknaden (eller slumpen) ger tre prov på 1 300 mot de gamla tre på 1 000
  const b = await hamtaPris(lamino, { nu: t0 + 15 * DAG });
  assert.equal(calls.length, 6);
  assert.equal(b.n, 6, "sex prov bakom medianen");
  assert.equal(b.prov.length, 6);
  assert.equal(b.default, 1000, "tre mot tre: det LÄGRE av de två mittersta, så priset ligger kvar i stället för att hoppa 30 %");

  const c = await hamtaPris(lamino, { nu: t0 + 30 * DAG });
  assert.equal(c.n, 9);
  assert.equal(c.default, 1300, "förändringen består: efter nästa omräkning är de nya proven i majoritet");

  const d = await hamtaPris(lamino, { nu: t0 + 45 * DAG });
  assert.equal(d.n, 9, "aldrig fler än PRIS_POOL (9): de äldsta faller bort");
  assert.equal(calls.length, 12, "varje omräkning kostar tre sökningar, oavsett hur många prov som finns sedan tidigare");
  const rader = (await readFile(path.join(minneDir, "prisminne.jsonl"), "utf8")).split("\n").filter(Boolean).map((r) => JSON.parse(r));
  assert.equal(rader.length, 4, "en rad per beräkning, ingen skrivs om");
  assert.equal(rader[3].provAt.length, 9, "varje prov bär sin tid");
});

test("prisminnet: prov äldre än 60 dygn räknas inte med, och PRIS_POOL=3 stänger av ackumuleringen", async () => {
  let bra = 1000;
  onAi = () => ({ body: aiBody(rutnatSvar(bra)) });
  const t0 = Date.now();
  await hamtaPris(lamino, { nu: t0 });
  bra = 1500;
  const gammal = await hamtaPris(lamino, { nu: t0 + 100 * DAG });
  assert.equal(gammal.n, 3, "100 dygn gamla prov är inte längre ett underlag");
  assert.equal(gammal.default, 1500);

  process.env.PRIS_POOL = "3";
  nollstallPrisminne();
  calls = [];
  const annan = { ...lamino, model: "Annan" };
  bra = 1000;
  await hamtaPris(annan, { nu: t0 });
  bra = 1300;
  const av = await hamtaPris(annan, { nu: t0 + 15 * DAG });
  assert.deepEqual([av.n, av.default], [3, 1300], "med PRIS_POOL=3 ersätter en omräkning priset som förut");
});

test("prisminnet: poster från före ackumuleringen (utan provAt) förs över med postens egen tid", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1000)) });
  const t0 = Date.now();
  await hamtaPris(lamino, { nu: t0 });
  const fil = path.join(minneDir, "prisminne.jsonl");
  const gammalRad = JSON.parse((await readFile(fil, "utf8")).trim());
  delete gammalRad.provAt;
  await rm(fil);
  await appendFile(fil, `${JSON.stringify(gammalRad)}\n`, "utf8");
  nollstallPrisminne();
  onAi = () => ({ body: aiBody(rutnatSvar(1300)) });
  const b = await hamtaPris(lamino, { nu: t0 + 15 * DAG });
  assert.equal(b.n, 6, "de tre gamla proven räknas med trots att de saknar egen tid");
  assert.equal(b.default, 1000);
});

test("prisminnet: misslyckas omräkningen står det utgångna priset kvar (högst 90 dygn), och 'färskt' får ingen sådan reserv", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const t0 = Date.now();
  const a = await hamtaPris(lamino, { nu: t0 });

  onAi = () => ({ status: 401, body: { error: "Invalid API key" } });
  const logg: string[] = [];
  const b = await hamtaPris(lamino, { nu: t0 + 20 * DAG, log: (r) => logg.push(r) });
  assert.equal(b.fran, "minne", "säljaren får det gamla priset i stället för inget pris");
  assert.deepEqual([b.low, b.default, b.high], [a.low, a.default, a.high]);
  assert.equal(b.sparad, a.sparad, "och det syns att det är det gamla");
  assert.ok(logg.some((r) => /misslyckades/.test(r)), "reservvägen loggas");
  assert.ok(logg.some((r) => /ett prov föll bort/.test(r)), "varför varje prov föll bort loggas");

  await assert.rejects(hamtaPris(lamino, { nu: t0 + 100 * DAG }), SerpApiError, "över 90 dygn är för gammalt för att stå kvar");
  await assert.rejects(hamtaPris(lamino, { nu: t0 + 20 * DAG, farskt: true }), SerpApiError, "'färskt' ska visa felet, inte gömma det bakom ett gammalt pris");

  // Går omräkningen bra igen därefter är det den som gäller.
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  assert.equal((await hamtaPris(lamino, { nu: t0 + 21 * DAG })).fran, "ny");
});

test("prisminnet: en anropare som själv avbryter får inget reservpris — avbrottet är avbrottet", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const t0 = Date.now();
  await hamtaPris(lamino, { nu: t0 });
  const stopp = new AbortController();
  const p = hamtaPris(lamino, { nu: t0 + 20 * DAG, signal: stopp.signal });
  stopp.abort();
  await assert.rejects(p, (e: unknown) => e instanceof SerpApiError && /avbröts/.test(e.message));
});

test("liknandeNycklar: samma möbel under två namn märks i loggen, men slås inte ihop (ett felaktigt samgående vore ett fel pris)", async () => {
  assert.deepEqual(minne.liknandeNycklar("bolia zyl puff ø50 cm", ["bolia zyl", "bolia zyl puff ø50 cm", "ikea poäng", "bolia", "bolia zyl puff ø60 cm"]), ["bolia zyl"]);
  assert.deepEqual(minne.liknandeNycklar("ikea poäng", ["swedese lamino"]), []);

  onAi = () => ({ body: aiBody(rutnatSvar(900)) });
  const logg: string[] = [];
  await hamtaPris({ brand: "Bolia", model: "Zyl", productType: "puff", condition: "Bra skick" }, { log: (r) => logg.push(r) });
  assert.ok(!logg.some((r) => /liknar/.test(r)), "första modellen har inget att likna");
  const b = await hamtaPris({ brand: "Bolia", model: "Zyl Puff Ø50 cm", productType: "puff", condition: "Bra skick" }, { log: (r) => logg.push(r) });
  assert.ok(logg.some((r) => /liknar/.test(r) && /bolia zyl"/.test(r)), "dubbletten loggas");
  assert.equal(b.fran, "ny", "men namnen slås inte ihop: den nya modellen prissätts för sig");
  assert.equal(calls.length, 6);
});

test("samtidiga frågor om samma modell delar EN beräkning: tre sökningar, inte sex, och samma tal (spekulativt pris + slutligt pris)", async () => {
  let n = 0;
  onAi = () => ({ body: aiBody(rutnatSvar([900, 1100, 1300][n++ % 3])) });
  const [a, b] = await Promise.all([hamtaPris(lamino), hamtaPris(lamino)]);
  assert.equal(calls.length, 3);
  assert.deepEqual([a.low, a.default, a.high], [b.low, b.default, b.high]);
  // Det gäller också när den ena frågar om ett annat skick.
  n = 0;
  calls = [];
  const annan = { ...lamino, model: "Annan" };
  const [c, d] = await Promise.all([hamtaPris(annan), hamtaPris({ ...annan, condition: "Nyskick" })]);
  assert.equal(calls.length, 3);
  assert.ok(d.default > c.default);
});

test("en anropare som avbryter (spekulativt pris på fel lista) släpps ur direkt, men beräkningen körs klart och sparas för nästa", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const stopp = new AbortController();
  const avbruten = hamtaPris(lamino, { signal: stopp.signal });
  const andra = hamtaPris(lamino);
  stopp.abort();
  await assert.rejects(avbruten, (e: unknown) => e instanceof SerpApiError && /avbröts/.test(e.message));
  const svar = await andra;
  assert.equal(svar.fran, "ny", "den andra anroparen fick sitt pris trots att den första avbröt");
  assert.equal(calls.length, 3);
  assert.equal((await hamtaPris(lamino)).fran, "minne");
  assert.equal(calls.length, 3, "och nästa fråga är gratis");

  const redan = new AbortController();
  redan.abort();
  calls = [];
  await assert.rejects(hamtaPris({ ...lamino, model: "Annan" }, { signal: redan.signal }), SerpApiError);
  assert.equal(calls.length, 0, "ett redan avbrutet anrop kostar ingen sökning");
});

test("ett prov som inte går att läsa fäller inte priset: medianen tas på de som gick, och ett tunnare pris gäller bara ett dygn", async () => {
  let n = 0;
  onAi = () => ({ body: aiBody(++n === 1 ? OLASLIGT : rutnatSvar(1600)) });
  const t0 = Date.now();
  const a = await hamtaPris(lamino, { nu: t0 });
  assert.equal(calls.length, 3, "ingen omkörning: medianen klarar sig utan det tredje provet");
  assert.deepEqual([a.n, a.fran], [2, "ny"]);
  assert.equal(a.default, radFor(1600, "Bra skick").rekommenderat);
  await hamtaPris(lamino, { nu: t0 + 3_600_000 });
  assert.equal(calls.length, 3, "efter en timme: fortfarande giltigt");
  await hamtaPris(lamino, { nu: t0 + 25 * 3_600_000 });
  assert.equal(calls.length, 6, "efter 25 timmar: räknas om, för att två prov är för tunt för att stå i veckor");
});

test("inget läsbart prov alls är ett FEL, aldrig ett gissat tal, och inget sparas — nästa fråga försöker igen", async () => {
  onAi = () => ({ body: aiBody(OLASLIGT) });
  await assert.rejects(hamtaPris(lamino), (e: unknown) => e instanceof AiPrisFel && e.kind === "oanvandbart" && /allmänna ord/.test(e.answer ?? ""));
  assert.equal(calls.length, 3);
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const b = await hamtaPris(lamino);
  assert.equal(b.fran, "ny", "ett misslyckande lämnar inget i minnet");
  assert.equal(calls.length, 6);
});

test("sa AI-läget okänt i alla prov är det ett eget fel (hittade inget att jämföra med), och inget sparas", async () => {
  onAi = () => ({ body: aiBody("Jag kan inte avgöra vilken möbel det här är.\nPRIS: okänt") });
  await assert.rejects(hamtaPris({ brand: "Qwzx", model: "Flurb 9000", productType: null, condition: null }), (e: unknown) => e instanceof AiPrisFel && e.kind === "okant");
  assert.equal(calls.length, 3, "en gång per prov, inte fler");
});

test("taket mitt i en beräkning: de prov som hann före taket räknas, resten nekas, och tar taket slut helt blir det ett SerpApiError", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  process.env.SERPAPI_DAILY_CAP = "2";
  const a = await hamtaPris(lamino);
  assert.equal(calls.length, 2);
  assert.equal(a.n, 2, "två av tre prov hann");

  session.resetForTests();
  process.env.SERPAPI_DAILY_CAP = "1";
  session.chargeSearch(); // taket redan nått
  calls = [];
  await assert.rejects(hamtaPris({ ...lamino, model: "Annan" }), (e: unknown) => e instanceof SerpApiError && /Dygnstaket/.test(e.message));
  assert.equal(calls.length, 0);
});

test("nätfel i alla prov: SerpApiError (inte oläsligt), och nyckeln syns aldrig", async () => {
  onAi = () => ({ status: 401, body: { error: "Invalid API key" } });
  let fel: unknown;
  try {
    await hamtaPris(lamino);
  } catch (e) {
    fel = e;
  }
  assert.ok(fel instanceof SerpApiError);
  assert.ok(!String((fel as Error).message).includes(KEY));
});

test("utan märke finns ingen nyckel och inget minne — men medianen av flera prov jämnar ändå ut", async () => {
  let n = 0;
  onAi = () => ({ body: aiBody(rutnatSvar([850, 850, 1400][n++ % 3])) });
  const q = { brand: null, model: "Zyl Puff", productType: "annat", condition: "Bra skick" };
  const a = await hamtaPris(q);
  assert.equal(a.default, radFor(850, "Bra skick").rekommenderat);
  await hamtaPris(q);
  assert.equal(calls.length, 6, "inget minne utan märke: en ny beräkning varje gång");
});

// --- Kopplingen till resten av systemet ---------------------------------------------------------------------------------------------------------------------------

const identity = { brand: "Swedese", model: "Lamino" } as never;

test("estimatePrice ger samma PriceEstimate som förut: tre rutnätsfrågor, skicket väljer rad, skadorna ligger i skicket och inte i frågan", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600), KALLOR) });
  const damages = [
    { id: "d1", type: "scratch", part: "armstöd", semanticLocation: "vänster", severity: "S3", impact: "cosmetic", description: "Repa i lacken", confidence: 90, verification: "CONFIRMED", verificationReason: "", evidence: [], recaptureRequested: false, sellerAction: null, sellerAdded: false },
  ] as never;
  const p = await pricing.estimatePrice(identity, damages, "Bra skick", null, undefined, "fåtölj");
  assert.ok(p);
  assert.equal(p.status, "ok");
  assert.equal(p.method, "ai");
  const rad = pris.justeraSpann(radFor(1600, "Bra skick"));
  assert.deepEqual([p.low, p.default, p.high, p.newPrice, p.confidence, p.matchCount], [rad.snabb, rad.rekommenderat, rad.hogt, 3495, "medium", 2]);
  assert.equal(p.damageDeduction, null);
  assert.deepEqual(p.damageLines, []);
  assert.ok(p.low! <= p.default! && p.default! <= p.high!);
  assert.equal(calls.length, 3);
  assert.match(calls[0].q, /Swedese Lamino/);
  assert.match(calls[0].q, /\(fåtölj\)/);
  assert.match(calls[0].q, /PRIS Okej skick:/, "alla fyra skick efterfrågas");
  assert.doesNotMatch(calls[0].q, /Repa i lacken/, "skadorna ger skicket (grade.ts); fritext i frågan ger bara mer att variera på");

  // Det sämre skicket är en annan rad i samma minne: ingen ny sökning, ett lägre pris.
  const sam = await pricing.estimatePrice(identity, [], "Okej skick", null, undefined, "fåtölj");
  assert.equal(calls.length, 3);
  assert.equal(sam?.default, radFor(1600, "Okej skick").rekommenderat);
});

test("samma möbel två gånger ger EXAKT samma pris, också när AI-läget svarar olika varje gång", async () => {
  let n = 0;
  onAi = () => ({ body: aiBody(rutnatSvar([700, 900, 1300, 750, 1600, 800][n++ % 6])) });
  const a = await pricing.estimatePrice(identity, [], "Bra skick", null);
  const b = await pricing.estimatePrice(identity, [], "Bra skick", null);
  assert.deepEqual([a?.low, a?.default, a?.high], [b?.low, b?.default, b?.high]);
  assert.equal(calls.length, 3, "den andra kostade ingenting");
});

test("en stol prissätts per styck av AI-läget själv: ingen Gemini-kontroll av buntpris går ut", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1700, "nypris=okänt; säkerhet=hög")) });
  const p = await pricing.estimatePrice({ brand: "Carl Hansen", model: "CH24 stol" } as never, [], "Bra skick", null, undefined, "stol");
  assert.equal(p?.status, "ok");
  assert.equal(p?.styckDivisor, undefined);
  assert.equal(p?.default, 1700);
  assert.equal(p?.confidence, "high");
});

test("estimateWithAi (steget före reservkedjan): unavailable med orsaken, no_data när det inte fanns något att jämföra med — och aldrig ett undantag", async () => {
  const fraga = (): Promise<import("../server/src/types.js").PriceEstimate> => pricing.estimateWithAi(identity, [], "Bra skick", null, undefined, Date.now());
  onAi = () => ({ status: 500, body: { error: "serverfel" } });
  const a = await fraga();
  assert.equal(a.status, "unavailable");
  assert.equal(a.low, null);
  assert.ok(a.unavailableReason);
  assert.ok(!calls.some(arNodFraga), "nätfel: ingen nödfråga, den hade fallit av samma skäl");

  calls = [];
  const okant = "Jag hittar inga annonser för modellen alls, den verkar vara mycket ovanlig i Sverige.\nPRIS: okänt";
  onAi = () => ({ body: aiBody(okant) });
  const b = await fraga();
  assert.equal(b.status, "no_data");
  assert.equal(b.default, null);
  assert.equal(calls.length, 4, "tre vanliga prov och sedan EN nödfråga, som också fick svaret okänt");

  calls = [];
  onAi = () => ({ body: aiBody(OLASLIGT) });
  const c = await fraga();
  assert.equal(c.status, "unavailable", "oläsligt i alla prov, också i nödfrågan: estimateWithAi säger det som det är (estimatePrice tar över)");
  assert.equal(calls.length, 4);
});

// --- AI:n ska ALLTID ge ett pris (2026-12-17) --------------------------------------------------------------------------------------------------------------------------------

const arNodFraga = (p: Record<string, string>): boolean => /VIKTIGT: du MÅSTE ange priser/.test(p.q);

test("ALLTID ETT PRIS, steg 1: svarar AI-läget okänt på de tre vanliga frågorna får nödfrågan, som inte får avstå, ge priset — märkt som en grov uppskattning", async () => {
  onAi = (p) => ({ body: aiBody(arNodFraga(p) ? rutnatSvar(1000, "nypris=okänt; säkerhet=hög") : "Hittar inget.\nPRIS: okänt") });
  const p = await pricing.estimatePrice(identity, [], "Bra skick", null, undefined, "fåtölj");
  assert.equal(p?.status, "ok");
  assert.equal(p?.basis, "nodfraga");
  assert.equal(p?.confidence, "low", "nödfrågan är aldrig säkrare än låg, vad AI-läget än påstår (här sa det 'hög')");
  assert.equal(p?.default, 1000);
  assert.equal(calls.length, 4, "tre vanliga + en nödfråga");
  assert.match(calls[3].q, /liknande fåtölj/, "nödfrågan bär möbeltypen");
  assert.doesNotMatch(calls[3].q, /Svara bara PRIS: okänt/);

  // Nödpriset sparas som ett tunt pris: samma modell igen samma dygn kostar ingenting och ger samma tal.
  const igen = await pricing.estimatePrice(identity, [], "Bra skick", null, undefined, "fåtölj");
  assert.equal(calls.length, 4);
  assert.deepEqual([igen?.default, igen?.basis], [1000, "nodfraga"]);
});

test("ALLTID ETT PRIS, steg 2: går inte heller nödfrågan att läsa blir det ett grovt pris för möbeltypen — status ok, säkerhet låg, och aldrig sparat", async () => {
  onAi = () => ({ body: aiBody(OLASLIGT) });
  const p = await pricing.estimatePrice(identity, [], "Bra skick", null, undefined, "fåtölj");
  assert.equal(p?.status, "ok");
  assert.deepEqual([p?.basis, p?.confidence, p?.method, p?.matchCount], ["kategori", "low", "ai", 0]);
  assert.equal(p?.default, kategoriPris("fåtölj", "Bra skick").rekommenderat);
  assert.ok(p!.low! < p!.default! && p!.default! < p!.high!);
  assert.match(p?.note ?? "", /fåtölj/);

  // Ingenting av det sparades: nästa gång försöks det riktiga igen.
  calls = [];
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const riktig = await pricing.estimatePrice(identity, [], "Bra skick", null, undefined, "fåtölj");
  assert.equal(riktig?.basis, undefined);
  assert.equal(calls.length, 3);
});

test("ALLTID ETT PRIS, steg 3: AI-läget onåbart (nyckel, nät, dygnstak) ger också ett pris, och kostar ingen nödfråga", async () => {
  onAi = () => ({ status: 500, body: { error: "serverfel" } });
  const a = await pricing.estimatePrice(identity, [], "Okej skick", null, undefined, "soffa");
  assert.deepEqual([a?.status, a?.basis, a?.confidence], ["ok", "kategori", "low"]);
  assert.equal(a?.default, kategoriPris("soffa", "Okej skick").rekommenderat);
  assert.ok(!calls.some(arNodFraga), "ingen nödfråga ovanpå de tre som föll (klienten försöker varje fråga två gånger vid serverfel, därav fler anrop än prov)");

  session.resetForTests();
  process.env.SERPAPI_DAILY_CAP = "1";
  session.chargeSearch();
  calls = [];
  const b = await pricing.estimatePrice({ brand: "Qwzx", model: "Flurb 9000" } as never, [], null, null);
  assert.deepEqual([b?.status, b?.basis], ["ok", "kategori"], "taket nått: ändå ett pris");
  assert.equal(calls.length, 0);
  assert.equal(b?.default, kategoriPris(null, null).rekommenderat, "okänd typ och okänt skick: 'annan', Bra skick");
});

test("kategoripriset: alla fem möbelfamiljer och okänd typ ger ett stigande spann, och sämre skick ger lägre pris", () => {
  for (const typ of ["fåtölj", "soffa", "matstol", "matbord", "säng", null, "något helt annat"]) {
    let tidigare = Infinity;
    for (const skick of pris.PRIS_SKICK) {
      const k = kategoriPris(typ, skick);
      assert.ok(k.snabb < k.rekommenderat && k.rekommenderat < k.hogt, `${typ}/${skick}: snabb < rekommenderat < högt`);
      assert.ok(k.rekommenderat <= tidigare, `${typ}: ${skick} ligger inte över skicket före`);
      tidigare = k.rekommenderat;
    }
  }
  assert.equal(kategoriPris("fåtölj", null).skick, "Bra skick");
  assert.equal(kategoriPris("soffa", "Okej skick").typ, "soffa");
  assert.equal(kategoriPris("", "Bra skick").typ, "möbel");
});

// --- Spannet och gränserna (2026-12-17) -----------------------------------------------------------------------------------------------------------------------------------

test("spannet kring rekommenderat: snabb högst 70 % och högt högst 140 %, bara nedåt, och ordningen mellan skicken består", () => {
  assert.deepEqual(pris.justeraSpann({ snabb: 1000, rekommenderat: 1100, hogt: 2400 }), { snabb: 770, rekommenderat: 1100, hogt: 1540 }, "AI-läget la snabb nära rekommenderat och högt långt över");
  const innanfor = { snabb: 500, rekommenderat: 1000, hogt: 1200 };
  assert.deepEqual(pris.justeraSpann(innanfor), innanfor, "tal som redan ligger innanför rörs inte — AI-läget får gå längre nedåt än 70 %");

  const t = pris.tolkaRutnat(rutnatSvar(1600));
  assert.ok(t);
  const g = pris.justeraRutnat(t.rutnat);
  for (const skick of pris.PRIS_SKICK) assert.ok(g[skick].snabb < g[skick].rekommenderat && g[skick].rekommenderat < g[skick].hogt, `${skick}: snabb < rekommenderat < högt`);
  for (let i = 1; i < pris.PRIS_SKICK.length; i++) {
    const [b, s] = [g[pris.PRIS_SKICK[i - 1]], g[pris.PRIS_SKICK[i]]];
    assert.ok(s.snabb <= b.snabb && s.rekommenderat <= b.rekommenderat && s.hogt <= b.hogt, "sämre skick ger aldrig ett högre tal");
  }
  assert.equal(g["Bra skick"].snabb, 1120);
  assert.equal(g["Bra skick"].hogt, 2200);
});

test("spannet justeras vid LÄSNING: minnet håller AI-lägets rena tal, så andelarna går att ändra utan att räkna om", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const a = await hamtaPris(lamino);
  assert.equal(a.low, 1120);
  const rader = (await readFile(path.join(minneDir, "prisminne.jsonl"), "utf8")).split("\n").filter(Boolean).map((r) => JSON.parse(r));
  assert.equal(rader[0].rutnat["Bra skick"].snabb, radFor(1600, "Bra skick").snabb, "på disk: AI-lägets eget tal (1 200), ojusterat");

  process.env.PRIS_SNABB_ANDEL = "0.5";
  try {
    const b = await hamtaPris(lamino);
    assert.equal(calls.length, 3, "ingen ny sökning");
    assert.equal(b.low, 800, "men ett annat spann ur samma minne");
  } finally {
    delete process.env.PRIS_SNABB_ANDEL;
  }
});

test("frågan ber om ett tydligt avstånd mellan snabb och rekommenderat och ett tak på högt", () => {
  const q = pris.prisRutnatPrompt({ brand: "Bolia", model: "Zyl", productType: "puff" });
  assert.match(q, /snabb: .*40 % under rekommenderat/);
  assert.match(q, /högt: .*30 % över rekommenderat/);
  assert.match(q, /Annonspriser är utgångspriser/);
  assert.match(q, /Svara bara PRIS: okänt om du inte alls kan avgöra/, "den vanliga frågan får fortfarande säga okänt om möbeln inte går att avgöra");
  const nod = pris.prisRutnatPrompt({ brand: "Bolia", model: "Zyl", productType: "puff" }, { nod: true });
  assert.match(nod, /MÅSTE ange priser/);
  assert.match(nod, /Svara ALDRIG okänt/);
  assert.match(nod, /liknande puff/);
  assert.doesNotMatch(nod, /Svara bara PRIS: okänt/);
});

test("gränserna: startpriset får inte ligga över taket, golvet inte under golvet, och båda ligger på reglagets steg", () => {
  assert.deepEqual(limits.prisGranser({ status: "ok", low: 560, default: 800, high: 1120 }), { startMax: 1120, floorMin: 340, step: 10 });
  assert.equal(limits.prisGranser({ status: "ok", low: 560, default: 800, high: 3000 })?.startMax, 1120, "ett för högt 'högt' kapas till 140 % av rekommenderat");
  assert.deepEqual(limits.prisGranser({ status: "ok", low: 150, default: 220, high: 308 }), { startMax: 310, floorMin: 150, step: 10 }, "en billig möbel: golvet är 150 kr, inte 60 % av snabb");
  assert.deepEqual(limits.prisGranser({ status: "ok", low: 7000, default: 10000, high: 14000 }), { startMax: 14000, floorMin: 4200, step: 50 });
  const udda = limits.prisGranser({ status: "ok", low: 5030, default: 7010, high: 9800 })!;
  assert.equal(udda.startMax % udda.step, 0, "taket ligger på reglagets steg: ett tal reglaget inte kan nå är ingen gräns");
  assert.equal(udda.floorMin % udda.step, 0);
  assert.ok(udda.startMax <= 9800, "och rundningen går nedåt, aldrig över det tillåtna");
  for (const p of [null, undefined, { status: "unavailable", low: null, default: null, high: null }, { status: "ok", low: null, default: null, high: null }, { status: "ok", low: 1, default: 0, high: 2 }]) {
    assert.equal(limits.prisGranser(p as never), null, "inget pris, inga gränser");
  }
  // Saknas low/high räknas de ur rekommenderat.
  assert.ok(limits.prisGranser({ status: "ok", low: null, default: 1000, high: null }));
  // Golvet kan aldrig hamna över taket.
  const trang = limits.prisGranser({ status: "ok", low: 100, default: 100, high: 100 })!;
  assert.ok(trang.floorMin <= trang.startMax);
});

test("kontrolleraPrisplan: för högt startpris och för lågt golv avvisas med en text till säljaren; allt innanför, och allt utan pris, släpps igenom", () => {
  const pris_ = { status: "ok", low: 560, default: 800, high: 1120 };
  assert.equal(limits.kontrolleraPrisplan(1120, 340, pris_), null, "exakt på gränserna är tillåtet");
  assert.equal(limits.kontrolleraPrisplan(800, 560, pris_), null);
  assert.match(limits.kontrolleraPrisplan(1130, 400, pris_) ?? "", /Högsta pris för den här möbeln är 1.120 kr.*säljas/);
  assert.match(limits.kontrolleraPrisplan(1000, 330, pris_) ?? "", /Lägsta pris för den här möbeln är 340 kr/);
  assert.match(limits.kontrolleraPrisplan(5000, 10, pris_) ?? "", /Högsta pris/, "båda fel: taket först, för det är det som är viktigast att hålla");
  assert.equal(limits.kontrolleraPrisplan(99999, 10, null), null, "utan pris finns inget att mäta mot (ManuellPrisplan)");
});

test("begransaPlan: en plan som inte startats flyttas in i det nya prisets gränser och behåller sin takt; en startad plan rörs inte", () => {
  const plan = makePriceLadder({ startPrice: 1500, floorPrice: 200, weeklyDropPct: 0.2 });
  assert.ok(!("error" in plan));
  const nyttPris = { status: "ok", low: 560, default: 800, high: 1120 };
  const ny = begransaPlan(plan, nyttPris);
  assert.deepEqual([ny?.startPrice, ny?.floorPrice, ny?.weeklyDropPct, ny?.currentPrice], [1120, 340, 0.2, 1120]);

  assert.equal(begransaPlan(plan, { status: "ok", low: 300, default: 2000, high: 3000 }), null, "redan innanför: ingenting att ändra");
  assert.equal(begransaPlan(plan, null), null, "inget pris: inget att mäta mot");
  assert.equal(begransaPlan({ ...plan, nextDropAt: new Date().toISOString() }, nyttPris), null, "klockan går: annonsen ligger redan ute");

  const hog = makePriceLadder({ startPrice: 1500, floorPrice: 1400 });
  assert.ok(!("error" in hog));
  const kapad = begransaPlan(hog, nyttPris);
  assert.deepEqual([kapad?.startPrice, kapad?.floorPrice], [1120, 1120], "golvet följer med ned när startpriset kapas under det");
});

test("en omprissättning byter aldrig ett riktigt pris mot en gissning", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  const riktig = await pricing.estimatePrice(identity, [], "Bra skick", null, undefined, "fåtölj");
  assert.ok(riktig && !riktig.basis);
  const result = { identity: { brand: "Swedese", model: "Lamino" }, damages: [], grade: { canonicalCondition: "Okej skick" }, price: riktig } as { price: import("../server/src/types.js").PriceEstimate };

  // Nu går AI-läget inte att nå (dygnstaket nått) och minnet är borta: omräkningen får bara ett grovt pris för möbeltypen att erbjuda.
  nollstallPrisminne();
  await rm(path.join(minneDir, "prisminne.jsonl"), { force: true });
  session.resetForTests();
  process.env.SERPAPI_DAILY_CAP = "1";
  session.chargeSearch();
  await pricing.repriceResult(result as never, null, "fåtölj");
  assert.equal(result.price.basis, undefined, "det riktiga priset står kvar");
  assert.equal(result.price.default, riktig.default);
  assert.match(result.price.note ?? "", /kunde inte räknas om/);
});

test("utan modell frågas inget alls", async () => {
  onAi = () => ({ body: aiBody(rutnatSvar(1600)) });
  assert.equal(await pricing.estimatePrice({ brand: "IKEA", model: " " } as never, [], null, null), null);
  assert.equal(await pricing.estimatePrice(null, [], null, null), null);
  assert.equal(calls.length, 0);
});

test("PRICE_SOURCE=engine hoppar över AI-läget helt; utan det är AI-läget förvalet", async () => {
  assert.equal(pricing.priceSource({}), "ai");
  assert.equal(pricing.priceSource({ PRICE_SOURCE: "engine" } as never), "engine");
  assert.equal(pricing.priceSource({ PRICE_SOURCE: " ENGINE " } as never), "engine");
  assert.equal(pricing.priceSource({ PRICE_SOURCE: "ai" } as never), "ai");
  onAi = () => ({ body: aiBody(GOTT) });
  process.env.PRICE_SOURCE = "engine";
  try {
    const p = await pricing.estimatePrice(identity, [], "Bra skick", null);
    assert.equal(calls.length, 0, "ingen SerpApi-sökning");
    // Ingen gammal motor går att nå här: kedjan slutar ändå i ett pris (grovt, märkt), aldrig i ett tomt svar.
    assert.deepEqual([p?.status, p?.basis], ["ok", "kategori"]);
  } finally {
    delete process.env.PRICE_SOURCE;
  }
});

test("AI-läget utan pris och en gammal motor uppsatt med flit: motorn provas, och dess pris används bara om det är ett riktigt pris", async () => {
  onAi = () => ({ status: 500, body: { error: "serverfel" } });
  const riktig = globalThis.fetch;
  process.env.PRICE_ENGINE_URL = "http://127.0.0.1:8000";
  try {
    // Motorn svarar med ett pris: det används och märks som motorns.
    globalThis.fetch = (async () => new Response(JSON.stringify({ low: 800, default: 1100, high: 1600, confidence: "high", note: "", matchCount: 12 }), { status: 200 })) as typeof fetch;
    const a = await pricing.estimatePrice(identity, [], "Bra skick", null);
    assert.deepEqual([a?.status, a?.method, a?.default, a?.matchCount], ["ok", "engine", 1100, 12]);
    // Motorn svarar utan pris: då gäller sista utvägen, ett grovt pris för möbeltypen — inte motorns tomma besked.
    globalThis.fetch = (async () => new Response(JSON.stringify({ low: null, default: null, high: null, confidence: "low", note: "inga träffar", matchCount: 0 }), { status: 200 })) as typeof fetch;
    const b = await pricing.estimatePrice(identity, [], "Bra skick", null);
    assert.deepEqual([b?.status, b?.method, b?.basis], ["ok", "ai", "kategori"]);
  } finally {
    globalThis.fetch = riktig;
    delete process.env.PRICE_ENGINE_URL;
  }
});

// --- Testsidan: låst --------------------------------------------------------------------------------------------------------------------------------------------------------------

test("arLokaltAnrop: bara loopback mot localhost, och aldrig med proxyhuvuden", () => {
  const req = (remote: string, headers: Record<string, string>) => ({ socket: { remoteAddress: remote }, headers }) as never;
  assert.equal(test_.arLokaltAnrop(req("127.0.0.1", { host: "localhost:8799" })), true);
  assert.equal(test_.arLokaltAnrop(req("::1", { host: "127.0.0.1:8799" })), true);
  assert.equal(test_.arLokaltAnrop(req("::ffff:127.0.0.1", { host: "localhost" })), true);
  assert.equal(test_.arLokaltAnrop(req("192.168.1.5", { host: "localhost:8799" })), false, "annan dator i nätet");
  assert.equal(test_.arLokaltAnrop(req("127.0.0.1", { host: "app.loopa.nu" })), false, "fel värdnamn");
  assert.equal(test_.arLokaltAnrop(req("127.0.0.1", { host: "localhost:8799", "x-forwarded-for": "1.2.3.4" })), false, "bakom en tunnel");
  assert.equal(test_.arLokaltAnrop(req("127.0.0.1", { host: "localhost:8799", "cf-connecting-ip": "1.2.3.4" })), false);
});

test("arSammaUrsprung: ingen Origin eller servern själv, aldrig en annan webbplats", () => {
  assert.equal(test_.arSammaUrsprung({ headers: { host: "localhost:8799" } } as never), true);
  assert.equal(test_.arSammaUrsprung({ headers: { host: "localhost:8799", origin: "http://localhost:8799" } } as never), true);
  assert.equal(test_.arSammaUrsprung({ headers: { host: "localhost:8799", origin: "https://ond.example" } } as never), false);
  assert.equal(test_.arSammaUrsprung({ headers: { host: "localhost:8799", origin: "null" } } as never), false);
});

test("fragaUrBody: modellen krävs, fälten rensas och skadorna blir en lista", () => {
  assert.equal(test_.fragaUrBody({ brand: "IKEA" }), null);
  const q = test_.fragaUrBody({ brand: " IKEA ", model: "Poäng", damages: "Sits: fläck (lätt)\n\n  \nBen: repa", antal: "3", condition: "Bra skick" });
  assert.deepEqual(q && [q.brand, q.model, q.damages, q.antal, q.condition], ["IKEA", "Poäng", ["Sits: fläck (lätt)", "Ben: repa"], 3, "Bra skick"]);
  assert.equal(test_.fragaUrBody({ model: "Poäng", antal: "1" })?.antal, null);
});

/** En riktig server på en ledig port, med bara prisprovets hanterare, för att pröva låsningen som en webbläsare möter den. */
async function medServer<T>(fn: (base: string) => Promise<T>): Promise<T> {
  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const read = async <B>(req: http.IncomingMessage): Promise<B> => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as B;
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!(await test_.handlePristest(url, req, res, send, read))) send(res, 404, { error: "annat" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

// Anropen till vår egen låtsasserver går via global fetch; SerpApi-anropen via `net.fetch`, som testet bytt ut. Därför behövs inget extra för att skilja dem åt.
const post = (base: string, body: unknown, headers: Record<string, string> = { "x-pristest": "1" }) =>
  globalThis.fetch(`${base}/api/pristest`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

test("testsidan: av utan LOOPA_PRISPROV=1 (404 på allt, ingen sökning)", async () => {
  delete process.env.LOOPA_PRISPROV;
  onAi = () => ({ body: aiBody(GOTT) });
  await medServer(async (base) => {
    assert.equal((await globalThis.fetch(`${base}/pristest`)).status, 404);
    assert.equal((await globalThis.fetch(`${base}/api/pristest/status`, { headers: { "x-pristest": "1" } })).status, 404);
    assert.equal((await post(base, { model: "Lamino" })).status, 404);
  });
  assert.equal(calls.length, 0);
});

test("testsidan: på med flaggan — sidan serveras, säljflödets väg kostar tre sökningar och sedan noll, 'färskt' räknar om, dryRun kostar ingenting, och fel anrop nekas", async () => {
  process.env.LOOPA_PRISPROV = "1";
  try {
    onAi = () => ({ body: aiBody(rutnatSvar(1600), KALLOR) });
    await medServer(async (base) => {
      const sida = await globalThis.fetch(`${base}/pristest`);
      assert.equal(sida.status, 200);
      assert.match(sida.headers.get("content-type") ?? "", /text\/html/);
      assert.equal(sida.headers.get("cache-control"), "no-store");
      assert.match(await sida.text(), /Prisprov/);

      assert.equal((await post(base, { model: "Lamino" }, {})).status, 403, "utan huvudet x-pristest");
      assert.equal((await post(base, { model: "Lamino" }, { "x-pristest": "1", origin: "https://ond.example" })).status, 403, "från en annan webbplats");
      assert.equal((await post(base, { model: "Lamino" }, { "x-pristest": "1", "x-forwarded-for": "9.9.9.9" })).status, 404, "bakom en proxy");
      assert.equal((await post(base, { brand: "IKEA" })).status, 400, "modellen saknas");
      assert.equal(calls.length, 0, "inget av det kostade en sökning");

      const torr = await (await post(base, { brand: "Swedese", model: "Lamino", dryRun: true })).json();
      assert.equal(torr.ok, true);
      assert.match(torr.prompt, /Swedese Lamino/);
      assert.match(torr.prompt, /PRIS Nyskick:/, "förvalet frågar om alla fyra skick");
      const torrEnkel = await (await post(base, { brand: "Swedese", model: "Lamino", dryRun: true, lage: "enkel" })).json();
      assert.match(torrEnkel.prompt, /PRIS: snabb=<heltal>/, "det enkla läget frågar om ett skick");
      assert.equal(calls.length, 0, "dryRun kostar ingenting");

      const ny = await (await post(base, { brand: "Swedese", model: "Lamino", condition: "Bra skick", damages: "Armstöd: repa (lätt)" })).json();
      assert.equal(ny.ok, true);
      const rad = pris.justeraSpann(radFor(1600, "Bra skick"));
      assert.deepEqual([ny.result.low, ny.result.default, ny.result.high], [rad.snabb, rad.rekommenderat, rad.hogt]);
      assert.deepEqual([ny.lage, ny.result.fran, ny.result.n, ny.sokningar, ny.searchesToday], ["salj", "ny", 3, 3, 3]);
      assert.equal(Object.keys(ny.result.rutnat).length, 4, "alla fyra skick följer med till visningen");
      assert.equal(ny.result.prov.length, 3, "och proven för det valda skicket");
      assert.ok(!JSON.stringify(ny).includes(KEY), "nyckeln finns aldrig i svaret");

      const minne2 = await (await post(base, { brand: "Swedese", model: "Lamino", condition: "Okej skick" })).json();
      assert.deepEqual([minne2.result.fran, minne2.sokningar, minne2.searchesToday], ["minne", 0, 3], "samma modell: ur minnet, en annan rad, ingen sökning");
      assert.equal(minne2.result.default, radFor(1600, "Okej skick").rekommenderat);

      const farskt = await (await post(base, { brand: "Swedese", model: "Lamino", condition: "Bra skick", farskt: true })).json();
      assert.deepEqual([farskt.result.fran, farskt.sokningar], ["ny", 3]);
    });
  } finally {
    delete process.env.LOOPA_PRISPROV;
  }
});

test("testsidan: det enkla läget är EN fråga för ETT skick och rör inte prisminnet", async () => {
  process.env.LOOPA_PRISPROV = "1";
  try {
    onAi = () => ({ body: aiBody(GOTT, KALLOR) });
    await medServer(async (base) => {
      const svar = await (await post(base, { brand: "Swedese", model: "Lamino", condition: "Bra skick", damages: "Armstöd: repa (lätt)", lage: "enkel" })).json();
      assert.equal(svar.ok, true);
      assert.deepEqual([svar.result.low, svar.result.default, svar.result.high], [1200, 1700, 2500]);
      assert.deepEqual([svar.lage, svar.sokningar, svar.searchesToday], ["enkel", 1, 1]);
      assert.match(calls[0].q, /Armstöd: repa \(lätt\)/, "det enkla läget tar med skadorna i frågan");
    });
    assert.equal(await readFile(path.join(minneDir, "prisminne.jsonl"), "utf8").catch(() => ""), "", "inget sparades");
  } finally {
    delete process.env.LOOPA_PRISPROV;
  }
});

test("testsidan: ett svar som inte går att läsa kommer tillbaka som ok:false med AI-lägets text, så att man ser vad det sa", async () => {
  process.env.LOOPA_PRISPROV = "1";
  try {
    onAi = () => ({ body: aiBody(OLASLIGT) });
    await medServer(async (base) => {
      const svar = await (await post(base, { model: "Lamino", brand: "Swedese" })).json();
      assert.equal(svar.ok, false);
      assert.equal(svar.kind, "oanvandbart");
      assert.match(svar.answer, /En lång text utan någon prisrad/);
    });
  } finally {
    delete process.env.LOOPA_PRISPROV;
  }
});

// --- Reservspråket: Googles AI-läge gav 2026-12-17 tomma svar på ren text från Sverige (hl=sv, gl=se), men svarade med hl=en, gl=us ----------------------------------------------------------

const TOMT = { search_metadata: { id: "tomt", status: "Success" } };
const arSvSe = (p: Record<string, string>) => p.hl === "sv" && p.gl === "se";

test("RESERVSPRÅK: tomt svar med sv/se provar en/us, och den som fungerade används först därefter (en sökning per fråga, inte två)", async () => {
  delete process.env.PRIS_RESERVSPRAK;
  onAi = (p) => (arSvSe(p) ? { body: TOMT } : { body: aiBody(GOTT, KALLOR) });
  const a = await fragaAiPris({ brand: "IKEA", model: "SÖDERHAMN", condition: "Bra skick" });
  assert.deepEqual([a.low, a.default, a.high], [1200, 1700, 2500]);
  assert.deepEqual(calls.map((c) => c.hl + "/" + c.gl), ["sv/se", "en/us"], "först sv/se (tomt), sedan en/us");
  assert.equal(session.searchesToday(), 2, "båda sökningarna räknas mot dygnstaket");

  await fragaAiPris({ brand: "IKEA", model: "SÖDERHAMN", condition: "Bra skick" });
  assert.deepEqual(calls.slice(2).map((c) => c.hl + "/" + c.gl), ["en/us"], "nästa fråga går direkt till den variant som fungerade");
  assert.ok(calls.every((c) => c.q === calls[0].q && c.engine === "google_ai_mode" && c.image_url === undefined), "samma fråga, ren text");
});

test("RESERVSPRÅK: kommer sv/se tillbaka (reserven ger tomt) går det tillbaka, och ett tomt svar från båda är ett fel som förut", async () => {
  delete process.env.PRIS_RESERVSPRAK;
  onAi = (p) => (arSvSe(p) ? { body: TOMT } : { body: aiBody(GOTT, KALLOR) });
  await fragaAiPris({ brand: "IKEA", model: "SÖDERHAMN", condition: "Bra skick" });
  calls = [];
  onAi = (p) => (arSvSe(p) ? { body: aiBody(GOTT, KALLOR) } : { body: TOMT });
  const r = await fragaAiPris({ brand: "IKEA", model: "SÖDERHAMN", condition: "Bra skick" });
  assert.equal(r.default, 1700);
  assert.deepEqual(calls.map((c) => c.hl + "/" + c.gl), ["en/us", "sv/se"], "reserven var tom, så sv/se provades");
  calls = [];
  await fragaAiPris({ brand: "IKEA", model: "SÖDERHAMN", condition: "Bra skick" });
  assert.deepEqual(calls.map((c) => c.hl + "/" + c.gl), ["sv/se"], "och blir förstahandsvalet igen");

  pris.aterstallPrisVariant();
  calls = [];
  onAi = () => ({ body: TOMT });
  await assert.rejects(fragaAiPris({ brand: "IKEA", model: "SÖDERHAMN", condition: "Bra skick" }), (e: Error) => e instanceof AiPrisFel);
  assert.equal(calls.length, 2, "båda varianterna provade, inte fler");
});

test("RESERVSPRÅK: ett fel från SerpApi (inte ett tomt svar) byter inte variant, och PRIS_RESERVSPRAK=0 stänger av reserven", async () => {
  delete process.env.PRIS_RESERVSPRAK;
  onAi = () => ({ status: 429, body: { error: "Your account has run out of searches." } });
  await assert.rejects(fragaAiPris({ brand: "IKEA", model: "SÖDERHAMN", condition: "Bra skick" }), (e: Error) => e instanceof SerpApiError);
  assert.ok(calls.length >= 1 && calls.every(arSvSe), "slut på sökningar hjälper inte en andra variant mot (klienten kan själv göra om ett 429, men aldrig med en/us)");

  calls = [];
  process.env.PRIS_RESERVSPRAK = "0";
  onAi = () => ({ body: TOMT });
  await assert.rejects(fragaAiPris({ brand: "IKEA", model: "SÖDERHAMN", condition: "Bra skick" }), (e: Error) => e instanceof AiPrisFel);
  assert.deepEqual(calls.map((c) => c.hl + "/" + c.gl), ["sv/se"]);
});

test("RESERVSPRÅK i hela kedjan: tre rutnätsprov med tomt sv/se ger ändå ett riktigt AI-pris (inget kategoripris), märkt med spannet", async () => {
  delete process.env.PRIS_RESERVSPRAK;
  const rader = (rek: number) => `${MOTIV}\nPRIS Nyskick: snabb=${rek * 1.1}; rekommenderat=${rek * 1.4}; högt=${rek * 1.9}\nPRIS Mycket bra skick: snabb=${rek * 0.9}; rekommenderat=${rek * 1.2}; högt=${rek * 1.6}\nPRIS Bra skick: snabb=${rek * 0.7}; rekommenderat=${rek}; högt=${rek * 1.4}\nPRIS Okej skick: snabb=${rek * 0.4}; rekommenderat=${rek * 0.6}; högt=${rek * 0.8}\nÖVRIGT: nypris=5195; säkerhet=medel`;
  onAi = (p) => (arSvSe(p) ? { body: TOMT } : { body: aiBody(rader(1700), KALLOR) });
  const p = await pricing.estimatePrice({ brand: "IKEA", model: "SÖDERHAMN sektion 3-sits" }, [], "Bra skick", null, undefined, "soffa");
  assert.equal(p?.status, "ok");
  assert.equal(p?.basis, undefined, "ett riktigt AI-pris, inte nödfråga eller kategori");
  assert.equal(p?.default, 1700);
  assert.ok(!calls.some(arNodFraga), "ingen nödfråga behövdes");
});

// --- Prisfrågan med foto bifogat (2026-12-17: ren text gav tomma svar, bildfrågor svarade) -----------------------------------------------------------------------------------------------------

const FOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]).toString("base64");
const BILD_URL = "https://tunnel.example/api/serpapi/img/abc.jpg";
const variantAv = (c: Record<string, string>) => (c.image_url ? "bild" : c.hl + "/" + c.gl);

test("FOTO: med en bild-adress ställs prisfrågan som en bildfråga först (image_url), och tomt svar faller tillbaka på ren text i ordning sv/se, en/us", async () => {
  delete process.env.PRIS_RESERVSPRAK;
  onAi = (p) => (p.image_url ? { body: TOMT } : arSvSe(p) ? { body: TOMT } : { body: aiBody(GOTT, KALLOR) });
  const r = await pris.fragaAiRutnat({ brand: "IKEA", model: "SÖDERHAMN", productType: "soffa" }, { imageUrl: BILD_URL }).catch((e: Error) => e);
  assert.ok(r instanceof Error, "GOTT är en enkel prisrad, inte ett rutnät: det räcker att se ordningen på anropen");
  assert.deepEqual(calls.map(variantAv), ["bild", "sv/se", "en/us"]);
  assert.equal(calls[0].image_url, BILD_URL);
  assert.equal(calls[1].image_url, undefined);
});

test("FOTO: bildvarianten som svarar blir förstahandsvalet för frågor med foto, utan att röra ordningen för frågor utan foto", async () => {
  delete process.env.PRIS_RESERVSPRAK;
  const GRID = `${MOTIV}\nPRIS Nyskick: snabb=2000; rekommenderat=2800; högt=3600\nPRIS Mycket bra skick: snabb=1600; rekommenderat=2300; högt=3000\nPRIS Bra skick: snabb=1200; rekommenderat=1700; högt=2400\nPRIS Okej skick: snabb=800; rekommenderat=1100; högt=1500\nÖVRIGT: nypris=4695; säkerhet=hög`;
  onAi = (p) => (p.image_url ? { body: aiBody(GRID, KALLOR) } : { body: TOMT });
  const a = await pris.fragaAiRutnat({ brand: "IKEA", model: "SÖDERHAMN", productType: "soffa" }, { imageUrl: BILD_URL });
  assert.equal(a.rutnat["Bra skick"].rekommenderat, 1700);
  assert.deepEqual(calls.map(variantAv), ["bild"], "bildfrågan svarade direkt: EN sökning");
  calls = [];
  await assert.rejects(pris.fragaAiRutnat({ brand: "IKEA", model: "SÖDERHAMN", productType: "soffa" }), (e: Error) => e instanceof AiPrisFel);
  assert.deepEqual(calls.map(variantAv), ["sv/se", "en/us"], "utan foto gäller ren text, som förut");
});

test("FOTO: publiceraBild lägger ut en riktig bild på den publika adressen och vägrar allt annat; priskedjan bifogar fotot", async () => {
  const fore = process.env.SERPAPI_PUBLIC_URL;
  try {
    delete process.env.SERPAPI_PUBLIC_URL;
    delete process.env.LOOPA_PUBLIC_URL;
    assert.equal(session.publiceraBild(FOTO), null, "ingen publik adress, ingen bild");
    process.env.SERPAPI_PUBLIC_URL = "https://tunnel.example";
    const url = session.publiceraBild(FOTO);
    assert.match(url ?? "", /^https:\/\/tunnel\.example\/api\/serpapi\/img\/[A-Za-z0-9_-]+\.jpe?g$/);
    assert.match(session.publiceraBild("data:image/jpeg;base64," + FOTO) ?? "", /\/api\/serpapi\/img\//, "data-URL-huvudet klaras");
    assert.equal(session.publiceraBild(Buffer.from("<html>inte en bild</html>".repeat(30)).toString("base64")), null, "en påhittad typ läggs inte ut");
    assert.equal(session.publiceraBild(Buffer.alloc(50, 1).toString("base64")), null, "för liten för att vara ett foto");
    assert.equal(session.publiceraBild(null), null);

    delete process.env.PRIS_RESERVSPRAK;
    const GRID = `${MOTIV}\nPRIS Nyskick: snabb=2000; rekommenderat=2800; högt=3600\nPRIS Mycket bra skick: snabb=1600; rekommenderat=2300; högt=3000\nPRIS Bra skick: snabb=1200; rekommenderat=1700; högt=2400\nPRIS Okej skick: snabb=800; rekommenderat=1100; högt=1500\nÖVRIGT: nypris=4695; säkerhet=hög`;
    onAi = (p) => (p.image_url ? { body: aiBody(GRID, KALLOR) } : { body: TOMT });
    const p = await pricing.estimatePrice({ brand: "IKEA", model: "SÖDERHAMN 3-sits" }, [], "Bra skick", FOTO, undefined, "soffa");
    assert.equal(p?.status, "ok");
    assert.equal(p?.basis, undefined, "ett riktigt AI-pris");
    assert.equal(p?.default, 1700);
    assert.ok(calls.length === 3 && calls.every((c) => c.image_url?.startsWith("https://tunnel.example/api/serpapi/img/")), "de tre proven bifogar fotot och inget gick till spillo på tom ren text");
  } finally {
    if (fore === undefined) delete process.env.SERPAPI_PUBLIC_URL;
    else process.env.SERPAPI_PUBLIC_URL = fore;
  }
});

// --- EN SÖKNING per prisförslag (2026-12-18) ----------------------------------------------------------------------------------------------------------------------------------

const standardvalen = (): void => {
  delete process.env.PRIS_PROVTAGNINGAR;
  delete process.env.PRIS_MAX_SOKNINGAR;
  delete process.env.PRIS_NODFRAGA;
};

test("EN SÖKNING: förvalen ger en sökning för en ny modell och noll för samma modell igen, med exakt samma tal; priset gäller 14 dygn, och en omräkning efteråt kostar en sökning och lägger sitt prov till det gamla", async () => {
  standardvalen();
  const bra = [850, 1000];
  let n = 0;
  onAi = () => ({ body: aiBody(rutnatSvar(bra[n++ % 2]), KALLOR) });
  const t0 = Date.parse("2026-12-18T10:00:00Z");
  const a = await hamtaPris(lamino, { nu: t0 });
  assert.equal(calls.length, 1, "EN sökning");
  assert.deepEqual([a.fran, a.n], ["ny", 1]);
  assert.equal(a.default, radFor(850, "Bra skick").rekommenderat);

  const b = await hamtaPris(lamino, { nu: t0 + 10 * DAG });
  assert.equal(calls.length, 1, "10 dygn senare: ur minnet, ingen sökning (ett prov är hela provtagningen, inte ett tunt pris på ett dygn)");
  assert.deepEqual([b.fran, b.low, b.default, b.high], ["minne", a.low, a.default, a.high], "exakt samma pris");

  const c = await hamtaPris(lamino, { nu: t0 + 15 * DAG });
  assert.equal(calls.length, 2, "efter 14 dygn räknas det om med EN sökning");
  assert.equal(c.n, 2, "det nya provet läggs till det gamla i stället för att ersätta det");
  assert.equal(c.default, radFor(850, "Bra skick").rekommenderat, "jämnt antal prov: det lägre mittvärdet, så en enstaka avvikelse flyttar inte priset uppåt");
  assert.equal(minne.giltighetDygn(1), 14);
  process.env.PRIS_PROVTAGNINGAR = "3";
  assert.equal(minne.giltighetDygn(1), 1, "med tre önskade prov är ett prov fortfarande ett tunt pris");
});

test("EN SÖKNING: ett tomt svar provar inte nästa variant i samma fråga (ingen andra betald sökning), men nästa fråga börjar med nästa variant", async () => {
  standardvalen();
  delete process.env.PRIS_RESERVSPRAK;
  onAi = (p) => (arSvSe(p) ? { body: TOMT } : { body: aiBody(GOTT, KALLOR) });
  await assert.rejects(() => fragaAiPris({ brand: "IKEA", model: "SÖDERHAMN", condition: "Bra skick" }), (e: unknown) => e instanceof AiPrisFel);
  assert.equal(calls.length, 1, "bara sv/se provades");
  const r = await fragaAiPris({ brand: "IKEA", model: "KIVIK", condition: "Bra skick" });
  assert.equal(r.default, 1700);
  assert.deepEqual(calls.map((c) => c.hl + "/" + c.gl), ["sv/se", "en/us"], "nästa fråga gick direkt till nästa variant: en sökning per fråga");
});

test("EN SÖKNING: svarar AI-läget okänt eller oläsligt kommer ingen nödfråga (en andra sökning); priset går vidare till reserverna, och PRIS_NODFRAGA=1 ger den tillbaka", async () => {
  standardvalen();
  const fraga = (): Promise<import("../server/src/types.js").PriceEstimate> => pricing.estimateWithAi(identity, [], "Bra skick", null, undefined, Date.now());
  onAi = () => ({ body: aiBody("Jag hittar inga annonser för modellen alls, den verkar vara mycket ovanlig i Sverige.\nPRIS: okänt") });
  const a = await fraga();
  assert.equal(a.status, "no_data");
  assert.equal(calls.length, 1, "EN sökning, ingen nödfråga");
  calls = [];
  onAi = () => ({ body: aiBody(OLASLIGT) });
  const b = await fraga();
  assert.equal(b.status, "unavailable");
  assert.equal(calls.length, 1);
  calls = [];
  process.env.PRIS_NODFRAGA = "1";
  nollstallPrisminne();
  await fraga();
  assert.equal(calls.length, 2, "med PRIS_NODFRAGA=1 kommer nödfrågan som förut");
});

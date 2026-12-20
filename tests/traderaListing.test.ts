// ─── publish.ts: annonstexten som går upp på Tradera ─────────────────────────
//
// Texten är det enda av Loopas arbete en KÖPARE någonsin ser. Den ska säga tre saker rakt ut — att
// annonsen är skriven av Loopa, vad AI:n hittade, och vilket skick den satte — och bära det en
// möbelannons behöver för att inte kräva en fråga i meddelandefunktionen: mått, specifikationer,
// varje skada och leveranssättet. Sist Loopa-ID:t, som är köparens väg till det publika kortet.
//
// Testet finns för att en annons som ligger uppe INTE går att rätta i efterhand utan att röras för
// hand, och för att bortfallet är tyst: en utelämnad skada ser ut som en felfri möbel.
//
// Publiceringen — anropet mot Tradera — testas inte här. Det är ett nätverksanrop; TEXTEN är vår.

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDescription, traderaAdBlocks } from "../server/src/integrations/tradera/publish.js";
import { renderAdHtml } from "../server/src/adContent.js";
import { buildBlocketDescription } from "../server/src/integrations/blocket/publish.js";
import { SHIPPING_INCLUDED_SEK, prisMedHemleverans } from "../server/src/hemleverans.js";
import { DEFAULT_WEEKLY_DROP, ladderRungs } from "../server/src/priceLadder.js";
import { publicCardFor } from "../server/src/publicCard.js";
import { loopaIdFor } from "../server/src/loopaId.js";
import type { ConditionJob, Damage, GeneratedListing } from "../server/src/types.js";

const JOB_ID = "8f1c2d3e-4a5b-6c7d-8e9f-0a1b2c3d4e5f";

function dmg(p: Partial<Damage> = {}): Damage {
  return {
    id: p.id ?? "d1",
    type: p.type ?? "scratch",
    part: p.part ?? "bordsskiva",
    semanticLocation: p.semanticLocation ?? "vänstra hörnet",
    severity: p.severity ?? "S2",
    impact: p.impact ?? "cosmetic",
    description: p.description ?? "En repa på cirka 4 cm.",
    confidence: 90,
    verification: "CONFIRMED",
    verificationReason: "",
    evidence: [],
    recaptureRequested: false,
    sellerAction: p.sellerAction ?? null,
    sellerAdded: false,
  };
}

const card: GeneratedListing = {
  identity: {
    brand: "IKEA",
    exactProduct: "STOCKHOLM",
    variant: "soffbord, valnöt",
    category: "soffbord",
    confidence: "high",
    uncertain: false,
    uncertaintyNote: null,
  },
  attributes: [
    { key: "width", label: "Bredd", value: "180 cm", sourceUrl: "https://www.ikea.com/se/sv/p/stockholm/" },
    { key: "depth", label: "Djup", value: "59 cm", sourceUrl: null },
    { key: "material", label: "Material", value: "Valnötsfaner & stål", sourceUrl: null },
  ],
  pricing: {
    retailPriceSek: 4995,
    suggestedPriceSek: 2400,
    priceRangeMinSek: 2000,
    priceRangeMaxSek: 2800,
    rationale: null,
  },
  listing: {
    title: "IKEA STOCKHOLM soffbord i valnöt",
    description: "Ett soffbord ur IKEA:s STOCKHOLM-serie.",
    conditionText: "Använt men helt.",
  },
  sources: [{ title: "ikea.com", url: "https://www.ikea.com/se/sv/p/stockholm/", qualityTier: 1 }],
  status: "full",
};

function job(p: { damages?: Damage[]; attributes?: GeneratedListing["attributes"] } = {}): ConditionJob {
  return {
    id: JOB_ID,
    createdAt: "2026-08-29T10:00:00.000Z",
    progress: { stage: "done", message: "" },
    error: null,
    productContext: null,
    identity: { brand: "IKEA", model: "STOCKHOLM" },
    result: {
      jobId: JOB_ID,
      createdAt: "2026-08-29T10:00:00.000Z",
      identity: { brand: "IKEA", model: "STOCKHOLM" },
      price: null,
      reviewPending: false,
      reviewed: false,
      listing: {
        status: "ok",
        unavailableReason: null,
        result: { ...card, attributes: p.attributes ?? card.attributes },
        latencyMs: 1200,
      },
      coverage: "INSPECTED_DAMAGE",
      coverageNote: null,
      grade: {
        grade: "B",
        canonicalCondition: "Mycket bra skick",
        label: "Gott begagnat skick",
        rationale: "Ett par ytliga repor, inget som påverkar funktionen.",
        reasons: [],
      },
      damages: p.damages ?? [dmg()],
      overallCondition: null,
      images: [
        { id: "img_0", viewLabel: "Framifrån", source: "video", width: 1280, height: 720, path: "img_0.jpg", capturedAt: "2026-08-29T09:59:00.000Z" },
        { id: "img_1", viewLabel: "Höger sida", source: "video", width: 1280, height: 720, path: "img_1.jpg", capturedAt: "2026-08-29T09:59:10.000Z" },
      ],
      coverImageId: "img_0",
      productImage: null,
      modelUsed: "test",
      tokensUsed: 0,
      costUsd: 0,
      geminiCallCount: 0,
      latencyMs: 0,
    },
  };
}

test("annonsen upprepar inte vem som säljer, men säger att det är en AI som tittat", () => {
  const html = buildDescription(job());
  // Annonsen ligger på Loopas eget konto, och kanalen visar säljarnamnet ovanför texten. Att säga
  // det en gång till med annonsens mest lästa rad var att lägga en rad mellan köparen och möbeln.
  assert.doesNotMatch(html, /Säljs av Loopa/);
  assert.doesNotMatch(html, /Annonsen är skriven av Loopa/);
  // Att en AI gjort granskningen står kvar — nere vid skicket, där siffran den kom fram till står.
  assert.match(html, /Loopas AI har granskat möbeln från 2 håll och hittade/);
});

/**
 * "2 vyer i två besiktningar" var våra ord för en filmad vinkel och en omkörning av granskningen.
 * En köpare läser "2 vyer" som att vi sett två bilder. Omkörningen står bara när den faktiskt
 * gjorts — `reviewed` — och ett påstående om två granskningar på ett jobb som bara granskats en
 * gång vore ett löfte om noggrannhet vi inte hållit.
 */
test("den andra besiktningen nämns bara när den gjorts", () => {
  assert.doesNotMatch(buildDescription(job()), /två gånger/);
  const granskad = job();
  granskad.result!.reviewed = true;
  assert.match(buildDescription(granskad), /granskat möbeln från 2 håll, två gånger, och hittade/);
});

/**
 * Ett skickord, inte två. Raden bar både `grade.label` och `canonicalCondition` — "Gott begagnat
 * skick — Mycket bra skick" — vilket läser som två olika bedömningar av samma möbel. Kvar står det
 * ord som enligt sin egen typ är skrivet för en köpare (types.ts: fyra publika skickord).
 */
test("skicket står med ETT skickord, och motiveringen under", () => {
  const html = buildDescription(job());
  assert.match(html, /Skick: Mycket bra skick/);
  assert.doesNotMatch(html, /Gott begagnat skick/, "betygets interna etikett ska inte stå bredvid det publika ordet");
  assert.match(html, /Ett par ytliga repor/, "motiveringen ska följa med, inte bara betyget");
});

test("annonsgeneratorns egen skicktext hålls utanför — den har inte sett besiktningen", () => {
  // Generatorn skriver sin conditionText ur bilderna ensamma och påstår med jämna mellanrum "utan
  // synliga skador" på en möbel där besiktningen räknat upp sex. Två skickpåståenden som säger emot
  // varandra i samma annons är värre än ett magert.
  const html = buildDescription(job());
  assert.doesNotMatch(html, /Använt men helt/);
});

test("varje skada står utskriven, numrerad som på annonsen", () => {
  const html = buildDescription(
    job({ damages: [dmg({ id: "a" }), dmg({ id: "b", type: "stain", part: "benet", description: "En fläck." })] }),
  );
  assert.match(html, /hittade 2 skador/);
  assert.match(html, /<ol>/, "numrerad lista — samma nummer som nålarna på kortet");
  assert.match(html, /Repa på bordsskiva, vänstra hörnet \(måttlig\)\. En repa på cirka 4 cm\./);
  assert.match(html, /Fläck på benet/);
});

test("en skada säljaren avvisat följer inte med till annonsen", () => {
  const html = buildDescription(
    job({ damages: [dmg({ id: "a" }), dmg({ id: "b", sellerAction: "rejected", description: "Avvisad av säljaren." })] }),
  );
  assert.match(html, /hittade 1 skada:/);
  // Antalet står på ETT ställe numera. Stod det kvar i en ingress också kunde de två räkna olika.
  assert.equal((html.match(/1 skada/g) ?? []).length, 1, "skadeantalet sägs en gång, inte två");
  assert.doesNotMatch(html, /Avvisad av säljaren/);
});

test("noll skador sägs som noll skador, inte genom att listan uteblir", () => {
  const html = buildDescription(job({ damages: [] }));
  assert.match(html, /Loopas AI har granskat möbeln från 2 håll och hittade inga synliga skador/);
});

/**
 * Pälsdjur och lukt: de två uppgifterna ingen bild kan bära, och de enda i annonsen som inte är
 * besiktningens ord.
 *
 * Testet finns för bortfallet är tyst i BÅDA riktningarna. Faller stycket bort läser annonsen som en
 * möbel utan lukt och utan katt i hemmet — och blir ett obesvarat fält däremot ett "nej" i text har
 * Loopa gjort ett påstående säljaren aldrig gjort.
 */
test("säljarens svar om pälsdjur och lukt står i annonsen, med säljaren som avsändare", () => {
  const html = buildDescription({
    ...job(),
    sellerDisclosures: { pets: true, smell: true, smellNote: "svag röklukt i dynorna", answeredAt: "2026-09-11T10:00:00.000Z" },
  });
  assert.match(html, /<strong>Från säljaren<\/strong>/);
  assert.match(html, /Det finns pälsdjur i hemmet där möbeln har stått/);
  // Säljarens egna ord, oomskrivna: en köpare skiljer på röklukt och källarlukt.
  assert.match(html, /Säljaren beskriver lukten: svag röklukt i dynorna/);
  assert.match(html, /kommer från säljaren och inte från besiktningen/);
});

test("nejen skrivs ut som nej — en tystnad om lukt är inte ett svar", () => {
  const html = buildDescription({
    ...job(),
    sellerDisclosures: { pets: false, smell: false, smellNote: null, answeredAt: "2026-09-11T10:00:00.000Z" },
  });
  assert.match(html, /Det finns inga pälsdjur i hemmet där möbeln har stått/);
  assert.match(html, /Säljaren känner ingen lukt från möbeln/);
});

test("ett obesvarat fält blir inget stycke — appen svarar inte åt säljaren", () => {
  const html = buildDescription(job());
  assert.doesNotMatch(html, /Från säljaren/);
  assert.doesNotMatch(html, /pälsdjur/i);
});

/**
 * Antalet stolar hör till samma stycke, för samma skäl som resten av det: det är säljarens uppgift
 * och inte besiktningens. Men det bär också priset ovanför — ett buntpris under ett foto av EN stol
 * läser som ett styckpris, och raden är det enda som säger att talet gäller alla sex.
 */
test("ett set om sex sägs vara ett set, och priset sägs gälla alla", () => {
  const html = buildDescription({
    ...job(),
    sellerDisclosures: { pets: false, smell: false, smellNote: null, chairCount: 6, answeredAt: "2026-09-11T10:00:00.000Z" },
  });
  assert.match(html, /Säljs som ett set om 6 stolar — priset gäller alla/);
});

test("en enda stol får ingen setrad — 'set om 1' är inget set", () => {
  const html = buildDescription({
    ...job(),
    sellerDisclosures: { pets: false, smell: false, smellNote: null, chairCount: 1, answeredAt: "2026-09-11T10:00:00.000Z" },
  });
  assert.match(html, /<strong>Från säljaren<\/strong>/);
  assert.doesNotMatch(html, /set om/);
});

test("lukt utan beskrivning erkänns ändå, och sägs vara obeskriven", () => {
  const html = buildDescription({
    ...job(),
    sellerDisclosures: { pets: false, smell: true, smellNote: null, answeredAt: "2026-09-11T10:00:00.000Z" },
  });
  assert.match(html, /Möbeln luktar något\. Säljaren har inte beskrivit lukten närmare/);
});

test("måtten står för sig, före övriga specifikationer", () => {
  const html = buildDescription(job());
  const matt = html.indexOf("<strong>Mått</strong>");
  const spec = html.indexOf("<strong>Specifikationer</strong>");
  assert.ok(matt > -1 && spec > matt, "måtten ska ligga före övriga specifikationer");
  assert.match(html, /Bredd: 180 cm/);
  assert.match(html, /Djup: 59 cm/);
  assert.match(html.slice(spec), /Material: Valnötsfaner &amp; stål/, "material är inte ett mått");
});

test("saknade mått sägs rakt ut i stället för att rubriken tyst uteblir", () => {
  const html = buildDescription(job({ attributes: [] }));
  assert.match(html, /Måtten kunde inte beläggas mot någon källa/);
});

// Leveransen är den enda uppgiften i texten som inte kommer ur besiktningen utan ur affären: köparen
// betalar inget extra, och en budfirma kör hem möbeln efter köpet. Faller det bort ser annonsen ut
// som vilken avhämtningsannons som helst, och köparen antar att de ska köra själva.
/**
 * ── Blocket-annonsen är samma annons ────────────────────────────────────────
 *
 * Kanalerna bar olika text och olika pris så länge Blocket var en väg för säljaren att sälja själv.
 * Den vägen är borta: annonsen läggs av en robot på ett Loopa-konto, Loopa kör hem möbeln, och då
 * ska löftena vara identiska. En köpare som ser samma möbel på två marknadsplatser till två priser
 * — eller med hemleverans på det ena stället och avhämtning på det andra — litar inte på någotdera.
 *
 * Testet ligger här därför att det är HÄR jobbfixturen bor, och därför att pariteten bara betyder
 * något som en jämförelse mellan de två.
 */
test("Blocket-annonsen: priset är möbeln, och texten säger hämtas eller fraktas (2026-12-20)", () => {
  const text = buildBlocketDescription(job(), undefined, { ort: "Solna" });
  assert.match(text, new RegExp(`Hämtas i Solna eller fraktas för ${SHIPPING_INCLUDED_SEK} kr\\.`));
  assert.match(text, /Du kan hämta möbeln själv i Solna/);
  assert.match(text, /Frakten ingår inte i priset\./);
  assert.doesNotMatch(text, /ingår i priset\.|inräknad|Avhämtning erbjuds inte/);
  // Utan känd ort: ingen gissad plats.
  assert.match(buildBlocketDescription(job()), /^Hämtas eller fraktas för/m);
});

test("texten skriver ut exakt den frakt publiceringen räknar med", () => {
  assert.match(buildBlocketDescription(job(), 700), /fraktas för 700 kr/);
  assert.doesNotMatch(buildBlocketDescription(job(), 700), /600 kr/);
});

test("en äldre Blocket-annons som inte ställts om behåller löftet att leveransen ingår", () => {
  const text = buildBlocketDescription(job(), 700, { iPris: true });
  assert.match(text, /Hemleverans ingår i priset\./);
  assert.match(text, /Hemleveransen kostar 700 kr och är redan inräknad/);
});

test("varken Blocket- eller Tradera-annonsen skriver ut att Loopa är säljaren", () => {
  assert.doesNotMatch(buildBlocketDescription(job()), /Säljs av Loopa/);
  assert.doesNotMatch(buildDescription(job()), /Säljs av Loopa/);
});

/**
 * Samma innehåll, olika form — plus EN uppgift som bara Tradera bär.
 *
 * Renderingen är fortfarande den enda formskillnaden: en textarea tar ingen HTML. Undantaget i
 * innehållet är länken till den köpfria sidan (/butik/info/<loopaId>), som ligger på Tradera och
 * ska prövas där ensam först. Den skalas därför bort ur HTML-texten innan jämförelsen — och att den
 * faktiskt bara står på den ena kanalen prövas av testet under det här, inte av det här.
 *
 * PARITETEN SOM BETYDER NÅGOT ÄR OFÖRÄNDRAD. Skälet den finns för är att en köpare som ser samma
 * möbel på två marknadsplatser inte ska mötas av två priser eller två leveranslöften; en länk till
 * vår egen besiktning är varken. Allt det testet skyddade skyddas fortfarande, tecken för tecken.
 */
const INFO_STYCKE = /<p>Se möbeln med alla bilder[^<]*<\/p>\n?/;

test("skillnaden mot Tradera-texten är renderingen, länken till infosidan och var frakten tas", () => {
  // Tradera tar sedan 2026-11-19 frakten i kassan och säger det i leveransstycket; Blocket har den i
  // priset. Med Traderas gamla leveransstycke ska texterna annars vara ordagrant lika.
  // Blocket nämner inte Loopa (adContent.ts `namnaLoopa`): ID-raden och uppslagsstycket står bara på
  // Tradera, och granskningsraden säger samma sak utan avsändare. Allt annat ska vara lika.
  const html = renderAdHtml(traderaAdBlocks(job(), undefined, false))
    .replace(INFO_STYCKE, "")
    .replace(/<p>(<strong>)?Loopa-ID:[\s\S]*$/, "")
    .replace(/Loopas AI har granskat möbeln från (.+?) och hittade/, "Granskningen av möbeln från $1 hittade");
  // Leveransstycket är det enda som skiljer: Blocket har sedan 2026-12-20 frakten utanför priset.
  const text = buildBlocketDescription(job(), undefined, { iPris: true });
  assert.ok(!text.includes("<"), "Blockets fält är ren text — ingen märkning ska följa med");
  /**
   * Normaliseringen förlåter exakt två saker, och båda ÄR renderingen: HTML-taggarna (som `<li>`,
   * där punkten ritas av webbläsaren) och den rena textens egna listmarkörer, "•" och "1." — som
   * måste skrivas ut därför att en textarea inte ritar några punkter åt oss. Allt annat ska vara
   * tecken för tecken lika; det är hela påståendet testet finns för.
   */
  const avskalad = (s: string) =>
    s
      // Taggen blir ett MELLANSLAG, inte ingenting: `</li><li>` skiljer två listrader utan ett enda
      // blanktecken, och en tom ersättning hade klistrat ihop dem till "180 cmDjup".
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/•\s*/g, "")
      // Bara numret som inleder en listrad — "4 cm" och "600 kr" står kvar orörda.
      .replace(/\b\d+\.\s(?=[A-ZÅÄÖ])/g, "")
      .replace(/\s+/g, " ")
      .trim();
  assert.equal(avskalad(text), avskalad(html), "samma ord om samma möbel, oavsett kanal");
});

test("en ny Tradera-annons säger att hemleveransen tillkommer i kassan, och vad den kostar", () => {
  const html = buildDescription(job());
  assert.match(html, new RegExp(`Hemleverans ${SHIPPING_INCLUDED_SEK} kr tillkommer i kassan\\.`));
  assert.match(html, /Priset gäller möbeln/);
  assert.doesNotMatch(html, /ingår i priset|inräknad i priset/, "ett pris utan frakt får inte säga att frakten ingår");
  assert.match(html, /budfirma kör möbeln hem till din dörr efter köpet/);
  assert.match(html, /Avhämtning erbjuds inte/);
});

test("äldre Blocket- och Tradera-annonser säger att leveransen ingår, och vad som händer efter köpet", () => {
  assert.match(buildBlocketDescription(job(), undefined, { iPris: true }), /Hemleverans ingår i priset\./);
  const html = renderAdHtml(traderaAdBlocks(job(), undefined, false));
  assert.match(html, /Hemleverans ingår i priset\./);
  assert.match(html, new RegExp(`Hemleveransen kostar ${SHIPPING_INCLUDED_SEK} kr och är redan inräknad`));
  assert.match(html, /ingenting tillkommer i kassan/);
  assert.match(html, /budfirma kör möbeln hem till din dörr efter köpet/);
  assert.match(html, /leveranstid via SMS/);
  // Avhämtningen stängs av sista meningen och behöver inget "Endast" i rubriken ovanför.
  assert.doesNotMatch(html, /Endast hemleverans/);
  assert.match(html, /Avhämtning erbjuds inte/);
  assert.doesNotMatch(html, /Hämtas hos säljaren/);
});

/**
 * Beskrivningen skrivs av annonsgeneratorn, som inte vet något om affären och gärna avslutar med
 * "Hämtas enligt överenskommelse". I en annons där Loopa kör hem möbeln och avhämtning inte erbjuds
 * är den meningen inte bara överflödig — den säger emot leveransstycket, och köparen får två svar.
 */
test("generatorns egna hämt- och fraktlöften faller ur beskrivningen", () => {
  const j = job();
  j.result!.listing!.result!.listing.description =
    "Fin ekstol med stoppad sits. Stolen är stabil och hel. Hämtas enligt överenskommelse. Kan skickas mot fraktkostnad.";
  const html = buildDescription(j);
  assert.match(html, /Fin ekstol med stoppad sits\. Stolen är stabil och hel\./);
  assert.doesNotMatch(html, /Hämtas enligt överenskommelse/);
  assert.doesNotMatch(html, /Kan skickas mot fraktkostnad/);
});

// "Fråga säljaren" är fel motpart när Loopa är säljaren: köparen skulle leta efter någon som inte
// finns. Måttraderna ska tilltala den som faktiskt kan svara.
test("måtten hänvisar till oss och inte till en säljare som inte finns", () => {
  const html = buildDescription(job());
  assert.doesNotMatch(html, /Fråga säljaren/);
});

/**
 * ID:t står i BÅDA kanalerna. Det är det köparen har kvar om länken inte går fram — och det enda
 * som står där även när servern inte vet sin egen adress.
 */
test("Loopa-ID:t står i Tradera-annonsen", () => {
  assert.match(buildDescription(job()), new RegExp(`Loopa-ID: ${loopaIdFor(JOB_ID)}`));
});

// Blocket nekade varje annons som nämnde Loopa (2026-11-19). Inte ett ord, inte ens ur en
// handskriven text eller generatorns beskrivning.
test("Blocket-annonsen nämner aldrig Loopa", () => {
  assert.doesNotMatch(buildBlocketDescription(job()), /loopa/i);
  const j = job();
  j.result!.listing!.result!.listing.description =
    "Fin ekstol med stoppad sits. Skickbedömd med Loopa: 6 vyer. Stolen är stabil och hel.";
  const text = buildBlocketDescription(j);
  assert.doesNotMatch(text, /loopa/i);
  assert.match(text, /Fin ekstol med stoppad sits\. Stolen är stabil och hel\./);
});

/**
 * EN länk per annons, och kanalen avgör vilken.
 *
 * Annonsen bar två stycken med var sin länk till samma uppgifter — uppslagsvägen via /c/ och den
 * köpfria sidan. Två länkar i rad som säger nästan samma sak tvingar läsaren att välja mellan dem
 * utan att ha något att välja på. Har annonsen en köpfri sida att peka på är den den bättre
 * destinationen; saknas den står uppslagsvägen kvar.
 */
test("annonsen bär en väg till besiktningen, inte två", () => {
  const before = process.env.LOOPA_PUBLIC_URL;
  process.env.LOOPA_PUBLIC_URL = "https://app.loopa.nu/";
  const html = buildDescription(job());
  assert.equal((html.match(/https:\/\//g) ?? []).length, 1, "Tradera-annonsen ska bära exakt en länk");
  assert.match(html, /\/butik\/info\//);
  assert.doesNotMatch(html, /Sök på Loopa-ID:t/, "uppslagsvägen behövs inte bredvid en direktlänk");

  const text = buildBlocketDescription(job());
  // Ingen väg till besiktningen på Blocket: den går via Loopa, och Blocket nekar annonser som nämner Loopa.
  assert.doesNotMatch(text, /loopa/i);
  if (before === undefined) delete process.env.LOOPA_PUBLIC_URL;
  else process.env.LOOPA_PUBLIC_URL = before;
});

/**
 * Den köpfria sidan — länken som gör besiktningen till en klick i stället för ett ID att skriva av.
 *
 * BARA TRADERA, och det är påståendet som ska gå sönder om någon sätter `infoPage: true` på
 * Blocket-vägen utan att mena det. Blocket-annonsen är ordagrant Traderas i allt annat (se
 * paritetstestet ovan), så just den här raden är den enda som skiljer dem — och en skillnad som
 * ingen prövar slutar vara ett beslut och blir en slump.
 */
test("länken till den köpfria sidan står i Tradera-annonsen och bara där", () => {
  const before = process.env.LOOPA_PUBLIC_URL;
  process.env.LOOPA_PUBLIC_URL = "https://app.loopa.nu/";
  const html = buildDescription(job());
  assert.match(html, new RegExp(`https://app.loopa.nu/butik/info/${loopaIdFor(JOB_ID)}`));
  // Sidan får inte läsas som ett andra ställe att köpa på — då är länken i någon annans annons ett
  // försök att ta affären därifrån.
  assert.match(html, /Sidan är bara information, köpet gör du här i annonsen/);
  assert.doesNotMatch(buildBlocketDescription(job()), /\/butik\/info\//);
  if (before === undefined) delete process.env.LOOPA_PUBLIC_URL;
  else process.env.LOOPA_PUBLIC_URL = before;
});

test("infolänken uteblir helt när servern inte vet sin adress", () => {
  const before = process.env.LOOPA_PUBLIC_URL;
  delete process.env.LOOPA_PUBLIC_URL;
  // Ingen adress, ingen mening om en sida: ett stycke som lovar en sida utan att kunna peka på den
  // är sämre än tystnad.
  assert.doesNotMatch(buildDescription(job()), /Se möbeln med alla bilder/);
  if (before === undefined) delete process.env.LOOPA_PUBLIC_URL;
  else process.env.LOOPA_PUBLIC_URL = before;
});

/**
 * Prövas på BLOCKET-texten, som är den kanal där /c/ numera står. Tradera-annonsen pekar på den
 * köpfria sidan i stället — redan publicerade Tradera-annonser bär /c/ inbakat och nås oförändrat,
 * se undantaget i butik/seo.ts.
 */
test("adressen till kortet skrivs ut bara när servern vet vilken den är", () => {
  const before = process.env.LOOPA_PUBLIC_URL;
  delete process.env.LOOPA_PUBLIC_URL;
  assert.doesNotMatch(buildBlocketDescription(job()), /https?:\/\/[^ ]*\/c\//);
  // Inte heller när servern vet adressen: Blocket-texten nämner inte Loopa.
  process.env.LOOPA_PUBLIC_URL = "https://app.loopa.nu/";
  assert.doesNotMatch(buildBlocketDescription(job()), /loopa/i);
  if (before === undefined) delete process.env.LOOPA_PUBLIC_URL;
  else process.env.LOOPA_PUBLIC_URL = before;
});

test("texten är HTML, och säljarens tecken kan inte bryta ut ur den", () => {
  const html = buildDescription(job({ damages: [dmg({ description: '<script>alert("x")</script> & mer' })] }));
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

// ─── Hemleveransen ───────────────────────────────────────────────────────────
//
// De 600 kronorna ligger i annonspriset, inte i Traderas fraktfält, och de får ALDRIG följa med ner
// när prisstegen sänker. Går de med kostar felet 600 kr per leverans i verkliga pengar, samtidigt som
// annonstexten fortsätter påstå att beloppet är inräknat. Ingen av dem syns i något gränssnitt.

test("annonspriset är möbeln plus frakten", () => {
  assert.equal(prisMedHemleverans(2400, SHIPPING_INCLUDED_SEK), 2400 + SHIPPING_INCLUDED_SEK);
  assert.equal(SHIPPING_INCLUDED_SEK, 600);
  assert.equal(prisMedHemleverans(2399.6, SHIPPING_INCLUDED_SEK), 2400 + SHIPPING_INCLUDED_SEK, "öretal avrundas, som hos Tradera");
  assert.equal(prisMedHemleverans(2400, 700), 3100, "soffans frakt");
});

test("den veckovisa sänkningen tar bara av möbeln — frakten står stilla hela vägen ner", () => {
  const rungs = ladderRungs(2400, 900, DEFAULT_WEEKLY_DROP);
  assert.ok(rungs.length > 3, "spannet ska ha flera steg att gå igenom");
  for (const rung of rungs) {
    assert.equal(prisMedHemleverans(rung, SHIPPING_INCLUDED_SEK) - rung, SHIPPING_INCLUDED_SEK, `steget ${rung} tappade frakt`);
  }
  // Golvet i annonsen är säljarens golv plus frakten — aldrig lägre.
  assert.equal(prisMedHemleverans(rungs.at(-1)!, SHIPPING_INCLUDED_SEK), 900 + SHIPPING_INCLUDED_SEK);
});

// ─── Det publika kortet ──────────────────────────────────────────────────────

test("det publika kortet bär skicket och skadorna — men aldrig bildrutorna eller ägaren", () => {
  const withOwner: ConditionJob = { ...job(), ownerId: "user-42" };
  const publicCard = publicCardFor(withOwner)!;
  assert.equal(publicCard.loopaId, loopaIdFor(JOB_ID));
  assert.equal(publicCard.grade?.grade, "B");
  assert.equal(publicCard.damages.length, 1);
  const serialized = JSON.stringify(publicCard);
  assert.doesNotMatch(serialized, /user-42/, "ägaren får aldrig följa med ut");
  assert.doesNotMatch(serialized, /"images"/, "säljarens egna bildrutor är inte publika");
  assert.doesNotMatch(serialized, /"evidence"/, "bevisbilderna är inte publika");
});

test("ett jobb utan färdig annons är inget publikt kort", () => {
  const unfinished = job();
  unfinished.result!.listing = { status: "unavailable", unavailableReason: "Ingen träff.", result: null, latencyMs: 10 };
  assert.equal(publicCardFor(unfinished), null);
});

// ─── Den handskrivna annonsen ────────────────────────────────────────────────
//
// Adminen kan skriva över HELA beskrivningen (se butik/overrides.ts). Då är den byggda texten inte
// längre ett underlag att fylla på — den ska inte synas alls. Testet finns för att motsatsen är tyst
// och dyr: en annons där Loopas leveransstycke står kvar under en handskriven text som säger något
// annat lovar två saker på samma sida, och köparen får gissa vilken som gäller.

test("en handskriven beskrivning går ut ordagrant, och ingenting byggs runt den", () => {
  const handskrivet: ConditionJob = { ...job(), adText: "Soffbordet är nytvättat.\n\nRinga oss på 08-123 456." };

  const html = buildDescription(handskrivet);
  assert.equal(
    html,
    "<p>Soffbordet är nytvättat.</p>\n<p>Ringa oss på 08-123 456.</p>",
    "tomrad ska skilja stycken, och inget annat ska tillkomma",
  );
  assert.doesNotMatch(html, /Hemleverans/, "leveransstycket är den byggda textens löfte, inte adminens");
  assert.doesNotMatch(html, /Loopa-ID/, "står inte ID:t i texten någon skrivit står det inte i annonsen");
  assert.doesNotMatch(html, /Skick:/, "skicket hör till den byggda texten");
});

test("samma handskrivna text går till Blocket som till Tradera — bara formen skiljer", () => {
  const handskrivet: ConditionJob = { ...job(), adText: "Soffbordet är nytvättat.\n\nRinga oss på 08-123 456." };
  assert.equal(buildBlocketDescription(handskrivet), "Soffbordet är nytvättat.\n\nRinga oss på 08-123 456.");
});

test("enkelt radbrott håller ihop stycket — det är en rad, inte ett nytt stycke", () => {
  const handskrivet: ConditionJob = { ...job(), adText: "Mått:\nBredd 180 cm" };
  assert.equal(buildDescription(handskrivet), "<p>Mått:<br>Bredd 180 cm</p>");
  assert.equal(buildBlocketDescription(handskrivet), "Mått:\nBredd 180 cm");
});

test("en tom handskriven text bygger annonsen som vanligt", () => {
  const tomt: ConditionJob = { ...job(), adText: "  \n " };
  assert.match(buildDescription(tomt), /Hemleverans \d+ kr tillkommer i kassan/);
});

test("adminens egna ord filtreras inte — leveranssållet gäller bara generatorns stycke", () => {
  const handskrivet: ConditionJob = { ...job(), adText: "Vi levererar hem till dörren. Hämtning går också bra." };
  assert.equal(
    buildBlocketDescription(handskrivet),
    "Vi levererar hem till dörren. Hämtning går också bra.",
    "en mening en människa skrivit får aldrig tas bort tyst",
  );
});

test("handskriven text escapas fortfarande på Tradera", () => {
  const handskrivet: ConditionJob = { ...job(), adText: 'Bord & stol <b>fint</b> "skick"' };
  assert.equal(buildDescription(handskrivet), "<p>Bord &amp; stol &lt;b&gt;fint&lt;/b&gt; &quot;skick&quot;</p>");
});

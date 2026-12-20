// Condition Grading engine — public contract.
// Kept deliberately independent: no imports from Visual Discovery / Pricing / matcher code.

export type DamageType =
  // surface damage
  | "scratch"
  | "scuff"
  | "abrasion"
  | "chip"
  | "dent"
  | "crack"
  | "tear"
  | "hole"
  // color / contamination
  | "stain"
  | "discoloration"
  | "fading"
  | "rust"
  | "corrosion"
  // material wear
  | "pilling"
  | "worn_material"
  | "fraying"
  | "compressed_upholstery"
  | "peeling_flaking"
  // shape / structure
  | "deformation"
  | "loose_component"
  | "broken_component"
  | "missing_part"
  | "sagging"
  | "structural_damage"
  // catch-all for a locally visible but non-specific worn patch
  | "general_wear"
  | "other";

export type Severity = "S1" | "S2" | "S3" | "S4";
export type Impact = "cosmetic" | "functional" | "structural";
/**
 * `NOT_RUN` betyder att andrabesiktningen aldrig kördes — inte att fyndet underkändes och inte att det
 * godkändes. Kortet är ett attest och får inte antyda en kontroll som inte gjorts.
 *
 * Fyndet STÅR ändå: det rapporterades av inspektionen och räknas i betyg och pris precis som förut.
 * Se effectiveVerification i grade.ts och isPriceable i pricing.ts — båda filtrerade tidigare på
 * `=== "CONFIRMED"` och hade tyst tömt både betyget och prisunderlaget på varje fynd.
 */
export type VerificationState = "CONFIRMED" | "REJECTED" | "UNCERTAIN" | "NOT_RUN";
export type CoverageState = "INSPECTED_CLEAR" | "INSPECTED_DAMAGE" | "NOT_SUFFICIENTLY_VISIBLE";
export type ConditionGrade = "A" | "B" | "C" | "D" | "E" | "F";

/**
 * One image sent into the inspection: a manually captured/uploaded photo.
 * `source: "video"` finns kvar för jobb skapade när appen filmade ett varv (lagrade jobb, fixturer);
 * nya klienter skickar alltid `"manual"`.
 */
export interface CapturedImage {
  id: string;
  /** client-assigned, for display only (e.g. "Framifrån", "Höger sida", "Närbild") — never used for grading logic */
  viewLabel: string | null;
  source: "video" | "manual";
  /**
   * Vad bilden är TILL FÖR, till skillnad från `viewLabel` som säger vad den visar.
   *
   * `"cover"` sätts av appen på den bild säljaren blir ombedd att komponera först i fotoguiden:
   * omslagsbilden, tagen i möbelns egen höjd och snett framifrån. Se `OMSLAGSSTATION` i webben.
   *
   * FÄLTET STYR NUMERA BARA ETT: vilken bild som blir annonsens ansikte (pipeline/cover.ts och
   * pipeline/bild/omslag.ts) — och bara om urklippet av den håller måttet. En komponerad bild som
   * modellen ändå klipper sönder ska inte bli annonsens ansikte bara för att den var efterfrågad.
   *
   * Omslagsbilden BESIKTIGAS som alla andra bilder. Den hölls tidigare utanför inspektionen
   * (`tillBedomning`), eftersom ett filmat varv redan täckte möbeln; med foton är den en av få
   * vinklar vi har. `prepareUploads` lägger den på index 0 — listan har en enda ordning, så
   * `image_index`, `coverImageIndex` och verify-etiketterna pekar alltid på samma bild.
   *
   * Odefinierat på allt annat, och på varje jobb skapat före fotoguiden.
   */
  role?: "cover";
  width: number;
  height: number;
  /** relative path under the job's data dir, e.g. "originals/img_0.jpg" */
  path: string;
  capturedAt: string;
}

/** A region of interest on one evidence image, normalized to [0,1] against that image's natural size. */
export interface EvidenceMark {
  kind: "box" | "line";
  /** box: x,y,w,h normalized 0-1. line: x1,y1,x2,y2 normalized 0-1 (box fields unused). */
  x: number;
  y: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
}

export interface DamageEvidence {
  imageId: string;
  mark: EvidenceMark;
  /** relative path to a high-res crop generated from the ORIGINAL image, if produced during verification */
  cropPath?: string;
}

/** One PHYSICAL defect — may carry multiple evidence entries if seen in more than one supplied image. */
export interface Damage {
  id: string;
  type: DamageType;
  part: string;
  /** finer-grained location within the part, used to tell two distinct defects on the same part apart */
  semanticLocation: string;
  severity: Severity;
  impact: Impact;
  description: string;
  /** 0-100 */
  confidence: number;
  verification: VerificationState;
  verificationReason: string;
  evidence: DamageEvidence[];
  recaptureRequested: boolean;
  /** seller review state, mutated via correction endpoints; null = untouched */
  sellerAction: "confirmed" | "rejected" | "corrected" | null;
  /** true if this entry was added manually by the seller rather than detected */
  sellerAdded: boolean;
}

export type WearLevel = "minimal" | "light" | "moderate" | "heavy" | "severe";
export type AffectedExtent = "isolated" | "moderate" | "widespread";

/** Holistic, non-localized visible-condition read, produced by the SAME main inspection call. */
export interface OverallCondition {
  overallWearLevel: WearLevel;
  affectedExtent: AffectedExtent;
  functionalityAffected: boolean;
  structuralIntegrityOk: boolean;
  clearlyUsedAppearance: boolean;
  observations: string[];
}

/** One row of the inspection sweep: the model must account for every part, damaged or not. */
export interface PartInspection {
  part: string;
  visible: boolean;
  defectsFound: number;
}

export type AnalysisStage = "queued" | "preparing" | "inspecting" | "verifying" | "grading" | "pricing" | "done" | "error";

export interface JobProgress {
  stage: AnalysisStage;
  message: string;
}

/** Vips' canonical public-facing condition strings — must match CLAUDE.md exactly. */
export type CanonicalCondition = "Nyskick" | "Mycket bra skick" | "Bra skick" | "Okej skick";

export interface GradeExplanation {
  grade: ConditionGrade;
  canonicalCondition: CanonicalCondition;
  /** Loopa's own richer label, e.g. "Gott begagnat skick" — shown big in the seller report */
  label: string;
  /** ONE short, seller-facing sentence (max ~2) explaining the grade. This is what the UI shows. */
  rationale: string;
  /** longer bullet trace, debug-only, never shown in the seller report */
  reasons: string[];
}

/** En modellkandidat ur identifieringen. Samma form som landningssidans SellerProductCandidate. */
export interface ModelCandidate {
  brand: string;
  model: string;
  variant: string | null;
  productType: string | null;
  /**
   * Undertypen kandidaten menar när samma namn är två olika möbler ("barstol": IKEA NORDVIKEN finns som matstol och som barstol), läst ur kandidatens egna ord (externalImages.ts,
   * undertypForKandidat). Styr sökfrågan till referensbilden, titelurvalet, bildkontrollen och registrets nyckel. Bara appjobb sätter den.
   */
  undertyp?: "barstol" | "puff" | null;
  /** Källsidorna AI-läget angav för just det här förslaget (forslagskallor.ts). */
  citerade?: string[];
  /** Utförandet kortets bild måste visa ("3-sits", "3-sits divan"), ur AI-lägets rubrik för förslaget (variantgrind.ts). Bara soffor. */
  utforande?: string | null;
  /** Säger AI-lägets svar att modellen är utgången (true), aktuell (false) eller inget (null)? Visas när ingen bild finns (forslag.ts). */
  discontinued?: boolean | null;
  confidence: "strong" | "likely" | "possible";
  /** Procenttalet AI-läget själv anger för förslaget (0–100). Saknas när svaret inte anger någon; webben visar då en uppskattning ur `confidence`, märkt som uppskattad. */
  confidencePct?: number | null;
  /** Kort text som skiljer kandidaterna åt, t.ex. "hög rygg, teakstomme". */
  distinguishingDetail: string | null;
  /**
   * Synliga detaljer i bilderna som talar FÖR just den här modellen, ur produktforskningen
   * (server/src/research). Saknas på kandidater från den gamla generatorvägen.
   */
  evidence?: string[];
  /**
   * Produktbild, hämtad ur den källa den grundade sökningen pekade ut.
   *
   * `undefined` = letar fortfarande, `null` = ingen bild hittades. Fylls i EFTER att kandidaterna
   * redan visats, så väljarskärmen dyker upp lika snabbt som förut och bilderna tonar in.
   */
  /** Produktsida modellen påstår sig ha sett. Verifieras genom hämtning, aldrig betrodd rakt av. */
  sourceUrl?: string | null;
  /**
   * Sidor modellen såg med en produktbild av just den här modellen (tillverkare, återförsäljare,
   * katalog — aldrig begagnatannonser). Går genom samma kontroll som alla andra sidor: hämtas, och
   * titeln eller adressen måste nämna modellen. En påhittad adress ger alltså ingen bild, inte fel bild.
   */
  productPages?: string[];
  imageUrl?: string | null;
  /** Sidan bilden kom från, så påståendet går att kontrollera. */
  imageSource?: string | null;
  /**
   * Måtten och materialet som stod på den sidan, lästa ur dess HTML.
   *
   * Hämtningen är redan gjord för bildens skull och sidan är redan kontrollerad mot modellnamnet, så
   * de här värdena kostar varken ett anrop eller en sekund. De fyller annonsens luckor när den
   * grundade sökningen kom tillbaka utan källor — mätt på 78 skarpa annonser hade 26 noll källor, och
   * 25 av dem saknade mått helt. Se specHarvest.ts.
   */
  pageSpecs?: ListingAttribute[] | null;
}

/**
 * Var identifieringen står.
 *
 * `needs_selection` är inte ett fel utan hela poängen: tvetydighet mellan VERKLIGA produkter lämnas
 * till säljaren i stället för att slås ut med fler modellanrop. Bryggan behandlade det tidigare som
 * ett misslyckande, så just det fall kandidatflödet finns för visade "Annonsen kunde inte skapas".
 */
export type IdentityStatus = "identifying" | "needs_selection" | "resolved" | "unavailable";

/**
 * Hur en identifiering slutade — det skärmen behöver för att säga rätt sak när listan är tom.
 *
 *   candidates   minst en modell att välja bland
 *   no_match     sökningen blev klar och bilderna stödde ingen modell (ett belagt svar, inget fel)
 *   timeout      tiden på 60 s räckte inte till ett försvarbart svar; inga kandidater gissades fram
 *   unavailable  tjänsten gick inte att nå (överbelastning, kvot, krediter)
 */
/** De uppgifter ett jobb består av. Beroenden: specar och annons kräver en bekräftad modell; priset kräver modell och skick. */
export type TaskName = "condition" | "identify" | "specs" | "price";
export type TaskStatus = "pending" | "running" | "completed" | "failed" | "cancelled";
export interface JobTask {
  status: TaskStatus;
  startedAt?: number;
  finishedAt?: number;
  /** Kort orsak när uppgiften föll eller avbröts. */
  note?: string | null;
}

export type IdentityResult = "candidates" | "no_match" | "timeout" | "unavailable";

/** What the seller typed before filming. The price engine needs a name to search the corpus for. */
export interface FurnitureIdentity {
  brand: string | null;
  model: string;
}

/** One damage as the price engine valued it — its category, not ours, and what it cost. */
export interface PriceDamageLine {
  category: string | null;
  grade: number | null;
  /** share of the undamaged base price, 0-1 */
  deduction: number;
  /** "table" | "estimated_repair" | "below_materiality" | "no_valuation" — how it was valued, or why it was not */
  source: string | null;
  description: string | null;
  location: string | null;
  count?: number;
}

/**
 * The price half of the report. Always present once an identity was given, even when there is no
 * number: `status` says which of the three cases this is, and the seller-facing text explains it.
 */
export interface PriceEstimate {
  /** ok = a range; no_data = engine ran but found nothing comparable; unavailable = engine not reached */
  status: "ok" | "no_data" | "unavailable";
  low: number | null;
  default: number | null;
  high: number | null;
  currency: "SEK";
  confidence: string | null;
  note: string | null;
  matchCount: number;
  variant: string[] | null;
  variantMethod: string | null;
  /** total deduction actually applied for the findings, as a share of the undamaged base */
  damageDeduction: number | null;
  /**
   * Vad ett buntpris delades med för att bli ett styckpris. Satt bara för stolar, och bara när
   * kontrollen faktiskt sänkte talet — se stolPris.ts för varför stolar behöver den.
   */
  styckDivisor?: number | null;
  /**
   * Hur många stolar talet gäller, när säljaren sagt det. Osatt = priset gäller en möbel.
   *
   * Skiljt från `styckDivisor` med flit: divisorn är en RÄTTELSE av datan — annonserna gällde en
   * bunt och talet skulle gälla en stol. Det här är motsatt riktning och ett annat slags uppgift:
   * säljaren säljer flera, och priset ska gälla dem alla. Att slå ihop dem hade gjort ett fel i
   * korpusen omöjligt att skilja från ett val säljaren gjort.
   */
  stolAntal?: number | null;
  /** Priset för EN stol, sparat innan bunten räknades. Utan det går buntens tal inte att läsa. */
  styckPris?: number | null;
  damageLines: PriceDamageLine[];
  unavailableReason: string | null;
  requestedAt: string;
  latencyMs: number;
  /**
   * Vem som satte talen: "ai" = Googles AI-läge via SerpApi (förvalet sedan 2026-12-16), "engine" = den
   * gamla prismotorn. Osatt på jobb som prissattes innan fältet fanns — de läses som "engine".
   */
  method?: "ai" | "engine";
  /** Nypriset AI-läget hittade, när det hittade ett. Bara method "ai". */
  newPrice?: number | null;
  /** Källorna AI-läget stödde sig på. Bara method "ai"; `matchCount` är hur många de är. */
  sources?: Array<{ title: string; url: string | null; source: string | null }>;
  /**
   * Vad priset vilar på när det INTE är det vanliga (annonser för just den här modellen): "nodfraga" = AI-läget uppskattade utan att hitta modellen, "kategori" = ett grovt pris för möbeltypen
   * (serpapi/kategoripris.ts) eftersom AI-läget inte gav något alls. Osatt = det vanliga. Båda är confidence "low" och säljaren får veta att det är en grov uppskattning.
   */
  basis?: "nodfraga" | "kategori";
}

/** En egenskap generatorn hittat och kunnat belägga — mått, material, färg, årsmodell. */
export interface ListingAttribute {
  key: string;
  label: string;
  value: string;
  sourceUrl?: string | null;
  /**
   * Vad raden är: ett mått, ett material (per komponent) eller en annan belagd uppgift. Satt av
   * produktforskningen (server/src/research); saknas på rader från generatorn och sidskörden.
   */
  kind?: "dimension" | "material" | "fact";
  /** Kanonisk måttyp (overall_width, seat_height, shade_diameter …) när `kind` är "dimension". */
  type?: string;
  /** Komponenten ("Stomme", "Klädsel") när `kind` är "material". */
  component?: string;
  /**
   * Sant BARA när vi själva hämtat källsidan och funnit både modellnamnet och värdet på den. En
   * adress räcker inte — se server/src/research/verify.ts. `verification` säger vilken nivå det blev.
   */
  verified?: boolean;
  verification?: "page_confirmed" | "cited" | "unverified";
  /**
   * Materialets sammansättning i procent, när källan anger den ("33 % bomull, 25 % lin …"). Ett
   * material utan procent har inget här. Satt av produktforskningen (productFacts.parseComposition).
   */
  composition?: Array<{ material: string; percent: number }>;
  /**
   * Säljaren har skrivit in värdet själv.
   *
   * ERSÄTTER BÅDE KÄLLAN OCH "UPPSKATTAT", och gör det med flit: ett rättat mått är varken belagt av
   * sidan det en gång hämtades från — den säger ju något annat nu — eller en gissning om möbeltypen.
   * Det är en uppgift från personen som stod bredvid möbeln med ett måttband, vilket är den bästa
   * källa ett mått kan ha och samtidigt en vi inte kan kontrollera. Kortet skriver ut den som vad
   * den är i stället för att tiga eller låna någon annans trovärdighet. Se handleListingEdit.
   */
  sellerEdited?: boolean;
  /**
   * Värdet kommer ur MÅTTMINNET: medianen av vad säljare av samma modell mätt upp.
   *
   * Står mellan det belagda och det uppskattade, och behandlas därefter. Det är inte en uppgift om
   * just den här möbeln — ingen har mätt den — men det är en mätning av modellen, gjord med måttband
   * av någon som stod bredvid en. Därför går det före en uppskattning för möbeltypen och viker för
   * varje källa, och därför skrivs det ut som vad det är i stället för att tiga. Se mattminne.ts.
   */
  fromSellers?: boolean;
  /**
   * Sant när värdet är UPPSKATTAT och inte en uppgift om just den här möbeln.
   *
   * Sätts bara för mått, och bara när ingen källa gav några: annonsgeneratorn fyller på med typiska
   * mått för möbeltypen hellre än att lämna annonsen utan ett enda tal (se
   * loopa-landing-page-main/functions/api/_shared/seller-typical-dimensions.ts). Ett uppskattat mått
   * räknas aldrig som belagt — det skrivs med "ca", håller statusen kvar på "delvis belagt" och
   * ersätts av det första riktiga måttet som dyker upp, till exempel ur sidskörden.
   */
  estimated?: boolean;
}

export interface ListingSource {
  title: string;
  url: string;
  qualityTier?: 1 | 2 | 3;
}

/**
 * Annonsgeneratorns svar, som det kommer ur loopa-landing-page-main. Bara de fält annonsen visar
 * är typade här — resten följer med orört i `raw` för den som vill gräva.
 */
export interface GeneratedListing {
  identity: {
    brand: string | null;
    exactProduct: string | null;
    variant: string | null;
    category: string | null;
    confidence: "high" | "medium" | "low";
    uncertain: boolean;
    uncertaintyNote: string | null;
  };
  attributes: ListingAttribute[];
  pricing: {
    retailPriceSek: number | null;
    suggestedPriceSek: number | null;
    priceRangeMinSek: number | null;
    priceRangeMaxSek: number | null;
    rationale: string | null;
    /** Sidan nypriset hänförs till (AI-lägets länk i appens testläge). Saknas när priset inte har någon källa. */
    retailPriceSourceUrl?: string | null;
  };
  listing: { title: string; description: string; conditionText: string };
  sources: ListingSource[];
  /** "full" | "partial" | "fallback" — hur mycket generatorn kunde belägga. */
  status?: string;
  missingFields?: string[];
  missingNotes?: string[];
  /**
   * Generatorns egna markeringar för steg som föll: "research_failed", "structure_failed",
   * "model_overloaded", "research_ungrounded". Inte till för säljaren att läsa — de är skillnaden
   * mellan "vi sökte och hittade inget" och "ingen sökning blev av", och det är en skillnad säljaren
   * måste få veta. Se runIdentify i pipeline/identify.ts.
   */
  warnings?: string[];
  /**
   * Produktforskningens kvitto (server/src/research): vilken modell som sökte, hur många sökningar
   * och sidhämtningar det blev, vad det kostade, och hur mycket som gick att bekräfta mot källsidor.
   * Saknas när annonsen gick den gamla vägen genom generatorn.
   */
  /**
   * Hur uppgifterna hänger ihop (server/src/research/productFacts.ts): vilken variant annonsen gäller,
   * om flera utföranden med olika mått väntar på ett val, vad som hållits tillbaka och varför, och
   * vilka motsägelser som hittades. Läses av specifikationsskärmen och kortet — aldrig för att
   * räkna ut en uppgift på nytt.
   */
  factCheck?: {
    variant: string | null;
    ambiguous: boolean;
    options: string[];
    needsResearch?: boolean;
    heldBack: Array<{ type: string; label: string; reason: "variant" | "contradiction"; values: string[] }>;
    issues: Array<{ code: string; severity: "info" | "warning"; message: string; keys?: string[] }>;
  };
  research?: {
    engine: "gemini3";
    model: string;
    latencyMs: number;
    searchQueries: number;
    fetchedPages: number;
    estimatedCostUsd: number;
    /** Svaret kom ur det verifierade faktaminnet — inget nytt Gemini-anrop gjordes. */
    fromCache?: boolean;
    /**
     * PRELIMINÄRT: ett första svar från snabbspåret medan det fulla anropet letar vidare. Annonsen är inte slutlig —
     * skärmen säger det och låter inte säljaren gå vidare förrän det fulla svaret ersatt den.
     */
    provisional?: boolean;
    /** Gemini-försök i körningen: 1 = inget omförsök; 2 = omförsök efter "too many tool calls" eller reservmodell. */
    attempts?: number;
    toolCalls?: number;
    stoppedBy?: "completed" | "time_budget" | "tool_budget" | "error";
    dimensions: number;
    verifiedDimensions: number;
    materials: number;
    verifiedMaterials: number;
    conflicts: string[];
    missing: string[];
    rejected: number;
    matchesPhotos: boolean | null;
  };
}

/** Annonsens halva av rapporten. Alltid satt när ett märke fanns, även när den inte gick att nå. */
export interface ListingResult {
  /** "pending" medan generatorn fortfarande kör — den startar samtidigt som besiktningen. */
  status: "pending" | "ok" | "unavailable";
  unavailableReason: string | null;
  result: GeneratedListing | null;
  /**
   * Generatorns egen stegtidtagning, vidarebefordrad i stället för slängd.
   *
   * `generate.ts` räknar redan ut det här och returnerar det; bryggan läste bara `result` och
   * `provenance`, så den enda siffra som gick att se utifrån var hela anropets längd. Med research och
   * strukturering isärhållna går det att säga VILKET steg som drog tiden i en enskild körning i stället
   * för att gissa ur budgetarna.
   */
  timings?: {
    researchMs: number;
    structureMs: number;
    researchRetried: boolean;
    structureRetried: boolean;
    /** Alla Gemini-anrop i körningen; `groundedCalls` är de som bar googleSearch. */
    geminiCalls: number;
    groundedCalls: number;
    totalServerMs: number;
  };
  /**
   * Fler försök kan ännu förbättra den här annonsen.
   *
   * Fas 2 publicerar FÖRSTA svaret direkt och fortsätter söka i bakgrunden — utan det här fältet vet
   * klienten inte skillnad på "det här är svaret" och "det här är svaret så här långt", och slutar
   * därför polla på det första. Mätt på ett skarpt jobb: säljaren fick "Kunde inte beläggas mot
   * källor" på skärmen medan servern en stund senare hade fem källor och alla fyra måtten sparade i
   * jobbet. Rätt svar fanns, det nådde bara aldrig fram.
   */
  improving?: boolean;
  /**
   * Var specifikationernas underlag kom ifrån.
   *
   * `reusedPrior` betyder att fas 2:s egen sökning gav noll och att identifieringens källor trädde in
   * i stället. Utan det här går det inte att skilja "hittade själv" från "ärvde", och då går det
   * heller inte att mäta om återanvändningen hjälper.
   */
  provenance?: {
    researchForm: "full" | "plain";
    researchFormHit: "full" | "plain" | "none";
    reusedPrior: boolean;
    priorSources: number;
    sources: number;
  } | null;
  latencyMs: number;
}

/**
 * Tillverkarens produktbild av modellen — annonsens omslag.
 *
 * Hämtas ur samma källor som kandidatbilderna (se candidateImages.ts): en produktsida vars titel
 * eller adress nämner modellen, och dess og:image. Sådana bilder är nästan undantagslöst möbeln
 * framifrån mot vit bakgrund, vilket är precis vad ett omslag ska vara.
 *
 * Den visar en NY exemplar av modellen, inte den som säljs — därför står den som omslag och aldrig
 * som underlag för skicket. Skadorna sitter kvar på renderingen i skickrapporten, där de hör hemma.
 */
export interface ProductImage {
  url: string;
  /** Sidan bilden hämtades från, så påståendet går att kontrollera. */
  sourceUrl: string | null;
}

/**
 * En bild i annonsens galleri: säljarens egen bildruta, urklippt och lagd på rent vitt.
 *
 * `fil` är sökvägen RELATIVT jobbets `cover/`-mapp, alltså "galleri/2.jpg". Relativ med flit: den
 * som läser posten ska inte kunna bygga en sökväg som pekar någon annanstans än i jobbets egen
 * mapp, och porten sätter ihop den med jobbmappen själv.
 *
 * Kvalitetsdomen står PER BILD och inte bara på omslaget. Att den fjärde vinkeln fick en mask som
 * tappade ett bordsben är inget skäl att undanhålla de tre som blev bra — den bilden faller ur den
 * publika listan för sig. Se `publikaGalleribilder` i pipeline/bild/omslag.ts, som är den enda
 * platsen den frågan besvaras.
 */
export interface GalleryBild {
  /** Sökväg relativt jobbets cover/-mapp, t.ex. "galleri/2.jpg". */
  fil: string;
  /** Bildrutan urklippet är gjort ur. */
  sourceImageId: string;
  qualityScore: number;
  needsReview: boolean;
}

/**
 * Omslaget: säljarens egen bildruta, urklippt och lagd på studiobakgrunden.
 *
 * Filen ligger som `cover/cover.jpg` i jobbmappen och serveras på /api/jobs/:id/cover — posten här
 * säger bara ATT den finns, och ur vilken bildruta. Se pipeline/bild/omslag.ts för hur den byggs och
 * varför den hellre uteblir än blir halv.
 */
export interface CoverCutout {
  /** Bildrutan urklippet är gjort ur — samma som `coverImageId` när det gick. */
  sourceImageId: string;
  /** Vad modellen kallade möbeln när den pekade ut den. Bara för loggen. */
  label: string | null;
  /**
   * Vem som räknade silhuetten. null = urklipp från före fältet fanns.
   *
   * FRITT STRÄNGFÄLT sedan produktbildssystemet kom (pipeline/bild/). Det var en union av två
   * leverantörsnamn, och unionen var själva problemet: varje ny modell krävde en typändring som
   * rörde både servern och webben, vilket är precis den friktion som gjorde att modellen aldrig
   * byttes trots att den var mätbart sämst. Nu står modellens namn ur registret här —
   * `birefnet-general`, `isnet-general-use`, `u2netp` — och de gamla värdena `pixian` och `u2net`
   * fortsätter läsa som de alltid gjort.
   *
   * Ett omslag som ser fel ut ska gå att härleda till sin modell, och en ombyggnad ska kunna ta om
   * bara den sämre sorten. Se scripts/bygg-produktbilder.ts, som filtrerar på just det här fältet.
   */
  provider: string | null;
  createdAt: string;
  /**
   * Kvalitetskontrollens dom, 0–1. Saknas på urklipp från före kontrollen fanns.
   *
   * Mätt på RESULTATET och inte frågad av modellen: en modell som pekat ut en matta i stället för en
   * soffa är precis lika säker som när den har rätt. Se pipeline/bild/kvalitet.ts för de sju måtten.
   */
  qualityScore?: number;
  /**
   * Sant när omslaget inte får publiceras av sig självt.
   *
   * Bilden är ändå byggd och sparad — en människa ska kunna öppna den bredvid originalet och avgöra.
   * Det enda fältet styr är om den går ut publikt utan att någon tittat. Frågan ställs på ETT ställe:
   * `harGodkantOmslag` i pipeline/bild/omslag.ts.
   */
  needsReview?: boolean;
  /** Kvalitetskontrollens koder, för att kunna sortera fram vad som gick fel över hela lagret. */
  anmarkningar?: string[];
  /**
   * Vilken botten omslaget står på: studiobakgrundens namn, eller null för rent vitt.
   *
   * Fältet finns för att bakgrunden är VÅR redigering av bilden, och ett kort som räknar upp varje
   * skråma ska kunna svara på vad det gjort med fotot. Det bär dessutom ombyggnaden: byts studion ut
   * går de omslag som står i den gamla att sortera fram, precis som `provider` bär modellbytet.
   *
   * Saknas fältet är omslaget byggt innan studion fanns, och står alltså mot vitt.
   */
  backdrop?: string | null;
  /**
   * Annonsens övriga bilder, omslaget först. Tom eller saknad på omslag byggda före galleriet.
   *
   * Första posten är samma bildruta som `sourceImageId` — dess fil är omslagets VITA version, medan
   * `cover/cover.jpg` är samma möbel i studion. Att båda finns är avsiktligt: den vita är reserven
   * om bakgrunden går förlorad, och den kostar ingen modelltid att spara.
   */
  gallery?: GalleryBild[];
}

export interface ConditionResult {
  jobId: string;
  createdAt: string;
  /** brand + model as the seller typed them; null when the scan was started without them */
  identity: FurnitureIdentity | null;
  /** null only when no identity was given — otherwise always set, possibly to a status that has no number */
  price: PriceEstimate | null;
  /**
   * true medan andrabesiktningen fortfarande kör. Resultatet är giltigt och visas — fynden står som
   * de rapporterades — men listan kan ännu ändras när granskningen landar.
   */
  reviewPending: boolean;
  /**
   * Om andrabesiktningen faktiskt kördes. Kortet är ett attest och ska kunna säga vad det bygger på —
   * en (1) besiktning eller två — i stället för att låta läsaren anta det starkare alternativet.
   */
  reviewed: boolean;
  /** modell, specifikationer och annonstext — null bara när inget märke angavs */
  listing: ListingResult | null;
  coverage: CoverageState;
  coverageNote: string | null;
  grade: GradeExplanation | null;
  damages: Damage[];
  overallCondition: OverallCondition | null;
  images: CapturedImage[];
  /**
   * Vilken bild som representerar möbeln — omslag på Tradera, miniatyr på startsidan, typunderlag
   * till prismotorn. Aldrig bara `images[0]`: bildrutorna ligger i filmningsordning och den första
   * är ofta kameran innan den exponerat. Se pipeline/cover.ts.
   */
  coverImageId: string | null;
  /**
   * Omslaget: tillverkarens produktbild av modellen, mot vit bakgrund och framifrån.
   *
   * Skild från `coverImageId`, som pekar ut en av säljarens EGNA bildrutor. Den bilden är fortfarande
   * det som representerar möbeln där skicket är poängen — miniatyr, Tradera, prismotorn. Omslaget är
   * det som representerar MODELLEN, och är null när ingen källa gick att belägga.
   */
  productImage: ProductImage | null;
  /**
   * Säljarens egen möbel, urklippt mot vitt — kortets omslag när den finns.
   *
   * Går före `productImage`: katalogbilden visar en ny exemplar av modellen, den här visar möbeln
   * som faktiskt säljs. Null betyder att urklippet inte gjordes eller inte dög, och då visar kortet
   * bildrutan som den är.
   */
  coverCutout: CoverCutout | null;
  modelUsed: string;
  tokensUsed: number;
  costUsd: number;
  geminiCallCount: number;
  latencyMs: number;
}

/**
 * En genomförd sänkning. `at` är när den faktiskt gick igenom hos Tradera, inte när den var planerad.
 */
export interface PriceDrop {
  at: string;
  from: number;
  to: number;
}

/**
 * En kanals kvitto på vilket pris den ligger på — i förhållande till stegen.
 *
 * Priset är MÖBELNS (`PriceLadder.currentPrice`); varje marknadsplats ska följa det. Det här är
 * kanalens bokföring: vilket möbelpris den senast BEKRÄFTATS ligga på, hur det kom dit, och vad som
 * hände senast servern försökte flytta den. Möbelkronor utan frakt — frakten läggs på vid gränsen
 * (hemleverans.ts), precis som vid publiceringen.
 *
 * Ligger `bekraftat` under stegens pris är kanalen UR FAS. Det är ett tillstånd panelen visar och
 * stegen försöker rätta vid varje varv (priceLadder.ts `synkaKanaler`), inte ett skäl att stoppa
 * sänkningen: butiken och de andra kanalerna ska inte vänta på den som släpar.
 */
export interface KanalPris {
  /** Möbelpriset kanalen bekräftats ligga på. */
  bekraftat: number;
  bekraftatAt: string;
  /**
   * Hur det bekräftades: satt vid publiceringen, flyttat genom Traderas API, av Blocket-roboten
   * (integrations/blocket/pris.ts), markerat av en admin som ändrat för hand — eller ANTAGET: en
   * annons publicerad innan fältet fanns räknas ligga på stegens pris den dag koden först såg den.
   * Antagandet håller för att stegen dittills bara flyttade priset när Tradera tagit emot det, och
   * stod helt stilla medan Blocket-annonsen låg uppe.
   */
  via: "publicering" | "api" | "robot" | "manuellt" | "antaget" | "omlaggning";
  /** Varför senaste försöket att flytta kanalen inte gick. Null när det gick, eller inte behövts. */
  fel: string | null;
  felAt: string | null;
  /** Misslyckanden i rad. Nollas när ett försök går. */
  forsok: number;
  /** Tidigast nästa försök. Ett avslag ska prövas igen inom veckan, men inte var kvart. */
  nastaForsokAt: string | null;
  /**
   * Servern kan inte flytta kanalen själv: Blocket utan robot i skarpt läge, Tradera utan nycklar.
   * Någon måste ändra annonsen för hand och markera det i panelen (adminAnnonser.ts
   * `AndringsPatch.kanalPris`). Nollas när priset bekräftas.
   */
  kraverManuell: boolean;
  /** När adminbrevet om det gick. Ett per gång kanalen hamnar ur fas, inte ett per varv. */
  larmatAt: string | null;
}

/**
 * Prisstegen: säljarens spann, och vandringen ner genom det.
 *
 * Prismotorn svarar med tre tal — säljs snabbt, förslag, säljs långsamt. Vilket av dem som är RÄTT
 * beror på något motorn inte kan veta: hur bråttom säljaren har. Stegen låter dem svara på det i
 * stället. De sätter ett startpris och ett golv, och annonsen går själv ner genom spannet med
 * `weeklyDropPct` i veckan tills den når golvet, där den stannar.
 *
 * `currentPrice` är MÖBELNS pris just nu — det butiken visar (butik/normalize.ts `priceOf`) och det
 * varje marknadsplats ska följa. Det flyttas av stegen själv, varje vecka, oavsett om Tradera eller
 * Blocket hann med: en kanal som ligger kvar på ett äldre pris är ett fel PÅ KANALEN, bokfört i
 * dess `KanalPris`, inte ett skäl att låta möbeln stå. Före 2026-10-02 var det tvärtom — priset
 * flyttades bara när Tradera sa ja, och inte alls medan Blocket-annonsen låg uppe.
 */
export interface PriceLadder {
  /** Vad annonsen läggs upp med. */
  startPrice: number;
  /** Golvet. Sänkningen stannar här och går aldrig under. */
  floorPrice: number;
  /** Andel av priset som faller varje vecka. 0.15 = 15 %. */
  weeklyDropPct: number;
  /** Möbelns pris nu, utan frakt. Före publiceringen är det startpriset. */
  currentPrice: number;
  /** När nästa sänkning ska ske. null innan annonsen är publicerad och när golvet är nått. */
  nextDropAt: string | null;
  drops: PriceDrop[];
  /** Sätts när golvet nåtts. Då är stegen färdig och priset ligger kvar. */
  floorReachedAt: string | null;
  /**
   * Kanaler som inte hunnit med, i klartext för säljaren: "Blocket ligger kvar på 2 400 kr." Null
   * när alla kanaler visar stegens pris. Detaljerna (varför, nästa försök) står per kanal i
   * `TraderaPublication.pris` / `BlocketPublication.pris`.
   */
  lastError: string | null;
  chosenAt: string;
  /**
   * Annonstypen sänkningen ska adressera: utropspris eller Köp Nu. Sätts vid publiceringen och läses
   * inte ur miljön vid sänkningen — TRADERA_LISTING_MODE kan ha ändrats sedan annonsen lades upp, och
   * då hade vi skrivit fel fält på en annons som redan ligger uppe.
   */
  listingMode: "auction" | "fixed" | null;
  /**
   * Veckans omläggning som inte är klar: annonsen är NERTAGEN på kanalen och ska upp igen med stegens
   * pris (priceLadder.ts `synkaKanaler`). Står kvar tills publiceringen gått igenom, och är det som
   * får varvet att försöka igen — kanalens egen publicering står då på "error" och räknas inte som
   * uppe. Saknas eller tom = ingenting är nere.
   */
  omlaggning?: Partial<Record<"tradera" | "blocket", KanalOmlaggning>> | null;
  /** De senaste omläggningarna, äldst först, kapade till 30. För panelen och felsökningen. */
  omlaggningar?: Array<{ at: string; kanal: "tradera" | "blocket"; fran: string | null; till: string | null; pris: number; gamlaKvar?: boolean }>;
}

/** En kanal vars annons tagits ner för veckans omläggning och väntar på att publiceras igen. */
export interface KanalOmlaggning {
  nedtagenAt: string;
  /** Adressen annonsen hade innan den togs ner. */
  tidigareUrl: string | null;
  /** Misslyckade publiceringar i rad sedan nedtagningen. */
  forsok: number;
  fel: string | null;
  nastaForsokAt: string | null;
  /** När brevet om att annonsen är nere gick. Ett per nedtagning. */
  larmatAt: string | null;
  /**
   * Sant = den gamla annonsen togs INTE ner, för att en köpare skrivit till den. Den ligger kvar i
   * `ConditionJob.kvarlamnadeAnnonser`, och möbeln är alltså ute även om den nya inte kommit upp än.
   */
  gamlaKvar?: boolean;
}

/**
 * En tidigare annons för möbeln som får ligga kvar vid veckans omläggning, för att en köpare skrivit
 * till den (frågor på Tradera, meddelanden på Blocket). Den nya läggs upp bredvid. Loopa räknar dem som
 * samma möbel: en försäljning på någon av dem säljer möbeln, och när möbeln säljs eller tas bort tas de
 * ner tillsammans med den aktuella annonsen (Tradera automatiskt; Blocket för hand, som alltid).
 */
export interface KvarlamnadAnnons {
  kanal: "tradera" | "blocket";
  /** Traderas annons-id. Null på Blocket, som adresseras med `url`. */
  itemId: number | null;
  url: string | null;
  /** Möbelpriset den var bekräftad på (utan hemleveransen) när den lämnades kvar. */
  pris: number | null;
  lamnadAt: string;
  /** Varför den ligger kvar, för panelen och loggen. */
  skal: string;
  /** Sätts när den tagits ner (möbeln såld eller borttagen). */
  nedtagenAt?: string | null;
}

/** En bit text i ett annonsstycke. Se adContent.ts, som bygger annonsen av sådana block. */
export interface AdRun {
  text: string;
  strong?: boolean;
}

export type AdBlock =
  | { kind: "paragraph"; runs: AdRun[] }
  | { kind: "list"; ordered: boolean; items: string[] };

/**
 * Var publiceringen till Tradera står. Sätts först när säljaren tryckt på knappen — ett jobb utan
 * `tradera` har aldrig publicerats och ska inte se ut som ett misslyckat försök.
 */
export interface TraderaPublication {
  /**
   * `pending` är det första läget: säljaren har tryckt "Sälj med Loopa", och annonsen ligger i
   * adminpanelens kö tills en admin godkänner den. Först då går den ut — i Butiken och på Tradera i
   * samma tryck. Ingenting publiceras på säljarens eget tryck längre.
   */
  status: "pending" | "publishing" | "published" | "error";
  /** Traderas kö-id. Finns bara i loggen och i felsökning — annonsen adresseras med itemId. */
  requestId: number | null;
  itemId: number | null;
  url: string | null;
  error: string | null;
  /** När säljaren tryckte. Kön i panelen sorteras på den. */
  startedAt: string;
  publishedAt: string | null;
  /**
   * Godkännandet. Sätts av panelen och står kvar genom publiceringen — det är det som säger att
   * möbeln FÅR ligga i butiken, oavsett om Tradera sedan tog emot annonsen eller inte.
   */
  approvedAt?: string | null;
  approvedBy?: string | null;
  /**
   * Annonstexten som den gick upp, i block (adContent.ts). Texten byggs en gång, vid publiceringen,
   * och ändras inte på Tradera efteråt — säljarens annonsvy visar därför de här blocken och inte en
   * nybyggd text, som kan ha glidit isär. Saknas på annonser publicerade innan fältet fanns.
   */
  adBlocks?: AdBlock[] | null;
  /** Rubriken som den gick upp. Redigeringen jämför mot den och `adBlocks`. Saknas på äldre annonser. */
  rubrik?: string | null;
  /**
   * Hemleveransen som är inbakad i annonspriset, i kronor. Prisstegen lägger på samma belopp vid varje
   * sänkning (hemleverans.ts `annonsensFrakt`). Saknas på annonser från före 2026-09-29 — de bär 600.
   */
  shippingSek?: number | null;
  /**
   * Sant = hemleveransen tas som Traderas fraktkostnad, och priset i annonsen är bara möbeln. Saknas
   * (eller falskt) på annonser publicerade före 2026-11-19, där frakten är inbakad i priset. Se
   * hemleverans.ts `traderaFraktSeparat`.
   */
  fraktSeparat?: boolean | null;
  /**
   * När Tradera nekade hemleveransen som fraktkostnad och annonsen lades upp med frakten i priset i
   * stället (tradera/publish.ts, reserven). Satt = ombytet (TRADERA_FRAKTBYTE) rör inte annonsen igen.
   */
  fraktReserv?: string | null;
  /** Vilket möbelpris Tradera-annonsen bekräftats ligga på, mot stegen. Saknas på äldre annonser. */
  pris?: KanalPris | null;
}

/**
 * Ett steg i Blocket-körningen. Sparas på jobbet därför att en publicering som gick fel bara går att
 * förstå i efterhand: robotens väg genom formuläret är inte synlig någonstans annars.
 *
 * Skärmbilder ligger INTE här. De hör hemma på disk — ett jobb-JSON med sex base64-bilder i blir
 * megabyte stort och läses vid varje statusfråga.
 */
export interface BlocketStep {
  name: string;
  status: "ok" | "warning" | "error" | "running";
  at: string;
  details?: Record<string, unknown>;
}

/**
 * Annonsen på Blocket.
 *
 * Skild från `TraderaPublication` på tre punkter, och alla tre följer av att det inte finns något
 * API: `dryRun` (körningen kan ha stannat före sista knappen med flit), `receiptUrl` (kvittosidan är
 * inte annonsen, och ibland är den allt vi får) och `steps` (utan dem går ett tyst felval inte att
 * spåra). Det finns inget `itemId`: Blocket ger oss aldrig något id, bara en adress.
 */
export interface BlocketPublication {
  status: "publishing" | "published" | "dry-run" | "error";
  /** Den publika adressen till annonsen. Null i torrkörning och vid fel. */
  url: string | null;
  /** Kvittosidan körningen landade på. Bevismaterial när `url` inte gick att härleda. */
  receiptUrl: string | null;
  /** Sant när körningen fyllde i allt men aldrig tryckte på sista knappen. Ingen annons finns då. */
  dryRun: boolean;
  error: string | null;
  startedAt: string;
  publishedAt: string | null;
  /** Körningens steg, senast först kapade till de sista 60. */
  steps: BlocketStep[];
  /**
   * Hemleveransens belopp i kronor. På en annons med `fraktUtanfor` står det bara i texten ("fraktas för
   * 600 kr"); på en äldre annons utan flaggan är det inbakat i priset. Se `TraderaPublication.shippingSek`.
   */
  shippingSek?: number | null;
  /**
   * Sant = priset är bara möbeln, och texten säger att möbeln hämtas eller fraktas för `shippingSek`
   * (sedan 2026-12-20). Saknas (eller falskt) på annonser publicerade före det: där är frakten inbakad i
   * priset och texten säger att hemleveransen ingår. Se hemleverans.ts `blocketFraktIPris`.
   */
  fraktUtanfor?: boolean;
  /** Omställningen av en äldre annons till frakt utanför priset (blocket/fraktombyte.ts). */
  fraktombyte?: BlocketFraktombyte | null;
  /** Vilket möbelpris Blocket-annonsen bekräftats ligga på, mot stegen. Saknas på äldre annonser. */
  pris?: KanalPris | null;
  /** Senaste prisändringsrobotens steg (integrations/blocket/pris.ts), de sista 30. */
  prisSteg?: BlocketStep[] | null;
  /** Senaste redigeringen av annonsen på Blocket (integrations/blocket/redigera.ts), stegvis. */
  redigeringSteg?: BlocketStep[] | null;
  /**
   * Det som står i annonsen på Blocket: rubrik, beskrivning, mått och märke som de gick upp eller
   * senast redigerades. Redigeringsroboten jämför mot det — står det redan så öppnas ingen webbläsare,
   * och rubrikvakten känner igen annonsen även när rubriken ändrats sedan. Saknas på äldre annonser.
   */
  innehall?: BlocketInnehall | null;
}

/** Se BlocketPublication.fraktombyte. */
export interface BlocketFraktombyte {
  /** När omställningen sparades på Blocket. Null = inte gjord än (bara fel bokförda). */
  at: string | null;
  /** Annonsens läge på Mina annonser efteråt: "Aktiv", "Granskas", "Nekad" … Null = inte läst. */
  lage: string | null;
  /** När läget senast lästes. */
  lastAt: string | null;
  fel: string | null;
  nastaForsokAt: string | null;
}

export interface BlocketInnehall {
  rubrik: string;
  beskrivning: string;
  hojd: number | null;
  bredd: number | null;
  djup: number | null;
  marke: string | null;
  postnummer: string;
}

/** Se ConditionJob.saleTerms. */
export interface SaleTerms {
  /** Loopas andel av möbelpriset: 0,2 som förval, 0 med en gratisförsäljning. */
  commissionRate: number;
  /** Krediten som användes, när en användes. Samma kredit står som `used` med den här möbeln. */
  referralCreditId: string | null;
  /**
   * Partnern annonsen kom via, när den kom via en (partner/partners.ts). Då är andelen 0 — partnerns
   * kunder säljer utan provision — och annonsen bär partnerns märkning i panelen. Saknas på äldre jobb.
   */
  partner?: string | null;
  /**
   * Massproductions-valet (massproductions.ts): pengar eller credits. Satt bara på möbler av märket
   * Massproductions, och då alltid. `credits` är beloppet som reserverades, när säljaren valde dem.
   */
  ersattning?: {
    typ: "pengar" | "credits";
    credits: number | null;
    mobelprisSek: number;
    /** Namnet säljaren skrev vid credits-valet. Går till Massproductions när möbeln är såld. */
    namn?: string | null;
  } | null;
  decidedAt: string;
}

/** En betald Tradera-order kopplad till annonsen. Se `ConditionJob.traderaOrdrar`. */
export interface TraderaOrderKoppling {
  /** Orderns id hos oss (butik/orders.ts). */
  orderId: string;
  /** Vårt ordernummer, "LO-XXXXXX". */
  reference: string;
  /** Traderas ordernummer. */
  ordernummer: string;
  itemId: number | null;
  betaldAt: string;
  kopare: { alias: string | null; namn: string | null; ort: string | null };
  /** Tradera-kontot som sålde: "Säljare" i orderspecifikationen. */
  saljare: {
    alias: string | null;
    namn: string | null;
    adress: string | null;
    postnummer: string | null;
    ort: string | null;
    email: string | null;
    telefon: string | null;
  };
}

export interface ConditionJob {
  id: string;
  createdAt: string;
  /**
   * Supabase-användaren som skapade jobbet — profilen annonsen sparas i.
   *
   * Sätts EN gång, när filmningen laddas upp, och läses bara av listningen. Pipelinen ser den aldrig.
   * Valfri: jobb från före inloggningen saknar den, och de ska fortsätta gå att öppna.
   */
  ownerId?: string | null;
  /**
   * Säljarens e-post, sparad på jobbet.
   *
   * VARFÖR DEN LIGGER HÄR och inte slås upp vid behov: när möbeln säljs står ingen inloggad. Ett
   * köp sker i köparens webbläsare, eller på Tradera medan säljaren sover, och `ownerId` är ett
   * Supabase-id som bara går att växla mot en adress med en servicenyckel vi inte har. Utan den här
   * raden kan vi alltså aldrig berätta för en säljare att deras möbel blivit såld.
   *
   * Skrivs när jobbet skapas och uppdateras när ägaren själv hämtar det — en säljare som byter
   * adress i Supabase ska nås på den nya.
   */
  ownerEmail?: string | null;
  /**
   * Köpen på Tradera som gäller den här annonsen, ett per betald order (oftast ett).
   *
   * Pekar på ordern (butik/orders.ts), där köparens fulla uppgifter står. Här bara det som behövs för
   * att se vem som köpte möbeln utan att öppna ordern — och Tradera-kontots säljaruppgifter, som är
   * de uppgifter Tradera själv har om säljaren i köpet.
   */
  traderaOrdrar?: TraderaOrderKoppling[];
  /**
   * Säljarens postnummer, sparat på jobbet när säljaren trycker "Sälj med Loopa".
   *
   * Blocket-annonsen läggs på det, och det läggs ut först när admin godkänner — då står säljaren inte
   * i anropet, och kontot går bara att läsa med en servicenyckel. Samma skäl som `ownerEmail` ovan.
   * Se integrations/blocket/saljare.ts.
   */
  sellerPostalCode?: string | null;
  /**
   * Försäljningens villkor: vilken andel Loopa tar, och om en gratisförsäljning använts.
   *
   * Sätts EN gång, när säljaren trycker "Sälj med Loopa", och ändras aldrig efter det — ett nytt tryck
   * efter ett avslag i granskningen återanvänder samma villkor. Saknas den (jobb från före
   * inbjudningarna) gäller förvalet i provision.ts. Utbetalningen läser andelen HÄRIFRÅN och räknar
   * med provision.ts; se butik/utbetalning.ts.
   */
  saleTerms?: SaleTerms | null;
  progress: JobProgress;
  result: ConditionResult | null;
  error: string | null;
  /** optional free-text product context (name/category) the caller may supply; grading must work without it */
  productContext: string | null;
  /** what the seller typed on the start screen — carried so a re-price after a correction has it */
  identity: FurnitureIdentity | null;
  /**
   * The curated frames, stored at CREATION time rather than only in the finished result.
   *
   * A run that dies upstream — Gemini 503/504 — used to take the walkaround with it: the files stayed
   * on disk but nothing recorded which they were, so the only way forward was to film again. They are
   * what a retry replays.
   */
  images?: CapturedImage[];
  /** Var modellidentifieringen står. Driver kandidatskärmen. */
  identityStatus?: IdentityStatus;
  /** Upp till fyra troliga modeller av märket, bäst först. */
  candidates?: ModelCandidate[];
  /**
   * Förslagen säljaren redan sett och tackat nej till.
   *
   * Sparas på jobbet och inte i webbläsaren av två skäl: det är den här listan sökningen får med sig
   * som förbudslista vid nästa "hitta nya", och en säljare som laddar om sidan mitt i valet ska inte
   * få tillbaka de fyra de nyss avfärdat.
   */
  rejectedCandidates?: ModelCandidate[];
  /** Hur många gånger säljaren bett om nya förslag. 0 (eller osatt) = den första omgången. */
  candidateRound?: number;
  /** Den säljaren valde, eller den identifieringen kunde avgöra själv. */
  selected?: ModelCandidate | null;
  /**
   * Omslagsbilden, buren på jobbet därför att den kan landa innan skickresultatet finns.
   *
   * Samma skäl som `pendingListing`: identifieringen och besiktningen kör parallellt, och den som
   * blir klar först får inte tappa sitt arbete för att den andra inte är framme. completeJob flyttar
   * in den i resultatet.
   */
  productImage?: ProductImage | null;
  /** Urklippet, buret på jobbet av samma skäl: det blir klart medan säljaren väljer modell. */
  coverCutout?: CoverCutout | null;
  /** Hur den senaste identifieringen slutade. Skärmen läser den när listan är tom: bilderna räckte inte, tiden räckte inte, eller tjänsten var nere. */
  identityResult?: IdentityResult;
  identityError?: string | null;
  /**
   * Kostnadsboken för omgången: varje betalt anrop med tokens, sökfrågor och uppskattad kostnad, mot taket (cost/ledger.ts). Det som visar
   * att omgången höll sig inom budgeten — eller att den gjorde det inte.
   */
  cost?: import("./cost/ledger.js").JobCost;
  /**
   * Den enskilda uppgiftens läge. De löper parallellt där deras indata tillåter det, och en som faller tar inte de andras resultat med sig.
   * Klienten visar det som finns när det finns (skicket före modellen, om det blir klart först). Se pipeline/tasks.ts.
   */
  tasks?: Partial<Record<TaskName, JobTask>>;
  /** Klientens nyckel för uppladdningen (rubriken `Idempotency-Key`): samma nyckel från samma ägare ger tillbaka samma jobb och startar inget nytt betalt arbete. */
  clientKey?: string;
  /**
   * PROTOTYP: identifieringen görs utanför servern (appens webbvy mot Googles AI-läge) och skickas hit via POST /api/jobs/:id/external-identification.
   * Servern startar då ingen egen modellsökning. Se externalIdentify.ts.
   */
  externalIdentify?: boolean;
  /** Möbeltypen ur säljarens omslagsbild, på svenska ("fåtölj"). Läses en gång (typFranFoto) och används i frågan till AI-läget och på kandidaterna. */
  furnitureType?: string | null;
  /**
   * AI-lägets variant, mått, material och nypris för modellen SÄLJAREN VALDE, översatta till specschemat. Frågan ställs först efter valet (expectExternalSpecs sätter raden
   * med `specPending` innan annonsen börjar byggas), och specsteget väntar in svaret (waitForExternalSpecs).
   */
  externalFacts?: { model: string; spec: Record<string, unknown>; links: string[]; at: number; /** Appens måttfråga är på väg (svaret kommer efter valet). Se waitForExternalSpecs. */ specPending?: boolean };
  /**
   * Appens bildsökning (Googles bildsök) är på väg: kandidaterna kan stå med `imageUrl: null` från serverns egen bildjakt TROTS att en bild strax kommer. Väljarskärmen slutar
   * inte vänta på bilder så länge den är satt (2026-11-02: två kort stod kvar med "Din bild" efter att bilderna landat).
   */
  externalImagesPending?: boolean;
  /**
   * Satt när omgången inte blev komplett (kostnadstaket nåddes, en uppgift föll): kortet levereras med det som finns och den här markeringen,
   * och får inte publiceras som om det vore färdigt. Se pipeline/tasks.ts.
   */
  incomplete?: { reason: string; at: number };
  /**
   * Kvitto på identifieringens körning: modell, omgångar, försök, sökfrågor, tid per steg, kostnad.
   * Utan det går det inte att säga VARFÖR en identifiering tog 200 s eller blev fel — det var precis
   * vad den första skarpa körningen saknade. Fullständiga spår ligger i server/data/research-traces/.
   */
  identityTrace?: import("./research/types.js").ResearchRunSummary | null;
  /**
   * Allt forskningen hittade om den valda produkten, ALLA varianter (se research/productFacts.ts).
   * Annonsens rader är en vy av det här för en variant. Bevaras så att ett variantval filtrerar i
   * stället för att söka om — mätt: omsökningen tog 108 s och tappade alla mått.
   */
  productFacts?: import("./research/types.js").ProductFacts | null;
  /** Mätningen av den senaste måttsökningen (tid, sökfrågor, kostnad, om den kom ur minnet). */
  specTrace?: import("./research/types.js").ResearchRunSummary | null;
  /** Grundat underlag från identifieringen, återanvänt av specifikationssteget. */
  identityResearch?: { researchText: string; sources: Array<{ title: string; url: string; qualityTier?: 1 | 2 | 3 }> } | null;
  /** När nuvarande fas började — för fasloggningen. */
  phaseStartedAt?: number;
  /** Annonsen när den blev klar före skickresultatet — flyttas in i resultatet när det finns. */
  pendingListing?: ListingResult | null;
  /**
   * Annonsen, när besiktningen föll men generatorn hann bli klar.
   *
   * De två grenarna är oberoende: annonsgeneratorn behöver bara bildrutorna och märket. Att låta ett
   * Gemini-avbrott i besiktningen kasta en färdig annons vore att slänga arbete som redan är
   * betalt och som säljaren fortfarande har nytta av.
   */
  listing?: ListingResult | null;
  /** Annonsen på Tradera, när säljaren valt att publicera den dit. */
  tradera?: TraderaPublication | null;
  /**
   * Annonsen på Blocket, när den lagts ut dit.
   *
   * Vid sidan av `tradera` och inte i stället för den: samma möbel ligger på båda kanalerna efter ett
   * tryck på "Godkänn och lägg ut", med SAMMA annons och SAMMA pris — möbeln plus hemleveransen.
   *
   * Priserna hålls lika av prisstegen: den sänker MÖBELNS pris varje vecka och flyttar sedan varje
   * kanal dit — Tradera genom API:t, Blocket genom prisroboten (integrations/blocket/pris.ts) eller
   * en människa. Fältet frös förut hela stegen (`ladderFrozenByBlocket`, borttagen 2026-10-02) för
   * att Blocket-annonsen inte gick att redigera i efterhand; nu bär `blocket.pris` i stället kvittot
   * på var Blocket står, och panelen säger till när det inte är i fas.
   */
  blocket?: BlocketPublication | null;
  /** Äldre annonser som ligger kvar bredvid `tradera`/`blocket` efter en omläggning. Se `KvarlamnadAnnons`. */
  kvarlamnadeAnnonser?: KvarlamnadAnnons[] | null;
  /**
   * När säljaren tog bort annonsen. Satt = möbeln finns inte längre någonstans utåt.
   *
   * Jobbet står kvar med sina uppgifter, och det är avsiktligt: adminpanelen ska kunna svara på vad
   * som hände med en möbel som låg uppe i en vecka och togs ner, och en raderad mapp gör den frågan
   * obesvarbar. Grinden som gör borttagningen verklig ligger i `listJobs` (jobStore.ts) — inget som
   * räknar upp lagret ser en borttagen annons.
   */
  removedAt?: string | null;
  /** Vem som tog bort den. Säljaren gör det ur sin profil; adminvägen finns för vår egen städning. */
  removedBy?: "seller" | "admin" | null;
  /**
   * Säljarens prisspann och den veckovisa sänkningen genom det. Saknas fältet är priset fast: ett
   * jobb från före stegen ska inte börja sjunka av sig självt.
   */
  priceLadder?: PriceLadder | null;
  /**
   * Senaste uppdateringen av marknadsplatserna efter att säljaren ändrat en annons som ligger ute.
   * Se integrations/annonsUppdatering.ts.
   */
  annonsUppdatering?: import("./integrations/annonsUppdatering.js").AnnonsUppdatering | null;
  /** Adminens provkörning av redigeringsrobotarna på den här annonsen. Se integrations/provRedigering.ts. */
  provRedigering?: import("./integrations/provRedigering.js").ProvRedigering | null;
  /**
   * Affären jobbet tillhör, när det är en skanning inuti ett affärsrum (Trygg affär).
   *
   * SATT = JOBBET ÄR PRIVAT. Ett affärsjobb får inte hamna i Butik och inte bli läsbart på
   * /c/LP-XXXX-XXXX: det är en besiktning beställd av en köpare för en enskild affär, inte en annons.
   * Två ställen läser fältet och det är inte en tillfällighet att det är just de två:
   *
   *   - butik/inventory.ts `syncFromJobs` — som annars skriver in VARJE jobb med betyg, pris och
   *     märke i butikslagret. En affärsskanning uppfyller alla tre.
   *   - publicCard.ts `publicCardFor` — som annars ger varje jobb med en annons ett publikt kort.
   *
   * Osatt betyder vanligt säljarjobb, vilket är allt som fanns före Trygg affär.
   */
  dealId?: string | null;
  /**
   * Partnern säljaren kom via när möbeln FILMADES (partner/partners.ts), satt vid skapandet ur
   * klientens partnercookie. Bara för panelens räkning; villkoren står i saleTerms.partner.
   */
  partnerVidFilmning?: string | null;
  /**
   * Jobbet är byggt på NÅGON ANNANS annonsbilder, inte på ett filmat varv (Trygg affär, köparens
   * analys).
   *
   * SATT = JOBBET ÄR PRIVAT, av samma skäl som `dealId` och genom samma två portar. Men märkningen
   * är en egen, för den betyder något annat: `dealId` säger "tillhör en affär", det här säger
   * "underlaget är inte vårt". Ett sådant jobb existerar innan någon affär gör det — köparen har
   * ännu inte skapat konto — och skulle utan markören hamna i Butik som en vara vi aldrig sett.
   *
   * Det påverkar också hur resultatet FÅR PRESENTERAS: kortet är detsamma, men det är byggt på
   * bilder säljaren valt, ofta just för att slitaget inte syns. Se PreliminaryFrame i klienten.
   */
  adDerived?: boolean;
  /**
   * Jobbet är ett RENT SKICKTEST (web/skicktest.html): bara besiktningen körs — ingen identifiering, inga
   * mått, ingen annonstext, inget pris och inget omslagsurklipp.
   *
   * SATT = JOBBET ÄR PRIVAT, genom samma två portar som `dealId` och `adDerived` (butik/normalize.ts och
   * publicCard.ts). Ett testjobb har varken modell eller annons och kan inte publiceras, men ska inte
   * heller kunna hamna i butiken eller bakom ett gissbart Loopa-ID.
   *
   * SÄTTS VID SKAPANDET och aldrig senare, av samma skäl som de andra två. Det styr också vad som får
   * köras efteråt: `regradeAndReprice` räknar om BETYGET när säljaren rättar en skada, men rör aldrig
   * priset för ett sådant jobb — det finns ingen modell att pris på.
   */
  conditionOnly?: boolean;
  /**
   * Säljarens svar på de två frågor bilderna inte kan besvara: pälsdjur i hemmet, och lukt.
   *
   * VARFÖR DE FRÅGAS ALLS. Besiktningen ser bara det som syns. En katt syns inte på en soffa, och
   * lukt syns aldrig — men båda är precis det en köpare skriver ett meddelande om, och det en
   * allergiker måste veta innan de köper. En annons som tiger om dem säger inte "nej", den säger
   * ingenting, och köparen får gissa.
   *
   * VARFÖR PÅ JOBBET och inte i annonsunderlaget: annonstexten byggs vid publiceringen (composeAd),
   * långt efter att generatorn kört. Svaren ställs medan annonsen byggs och behöver därför inte
   * hinna fram till generatorn — de läses där texten sätts samman.
   *
   * Osatt = jobbet är från före frågorna, eller säljaren hoppade över dem. Då står ingenting i
   * annonsen: ett tomt fält får aldrig bli ett "nej" i text.
   */
  sellerDisclosures?: SellerDisclosures | null;
  /**
   * Adminens egen annonstext — HELA beskrivningen som går ut, i stället för den byggda.
   *
   * ALDRIG SPARAD PÅ JOBBET. Fältet sätts bara på den grunda kopia `medRattelser` lämnar ifrån sig
   * (butik/overrides.ts), av exakt samma skäl som rubrik- och beskrivningsrättelsen ligger bredvid
   * jobbet och inte i det: annonsen byggs om vid varje publicering, och en text skriven in i
   * `job.json` hade försvunnit tyst vid nästa omräkning. Det lagrade värdet bor i
   * `overstyrningar.json`; det här är bara vägen in i `composeAd`, som är synkron och därför inte
   * kan slå upp rättelsen själv.
   *
   * Satt = annonsen är skriven av en människa och byggs inte alls (se composeAd). Osatt eller tom =
   * besiktningen skriver texten som vanligt.
   */
  adText?: string;
  /**
   * Möbeln är en stol, så frågan om ANTAL ska ställas.
   *
   * Avgörs vid modellvalet och sparas där (se finalizeWithModel), inte när frågorna ställs. Skälet
   * är ordningen: frågorna kommer i väntan direkt efter valet, och prismotorns möbeltyp — det
   * säkraste svaret på om det är en stol — finns först en bit in i den väntan. Kandidatens egen
   * `productType` finns däremot redan, och den räcker.
   *
   * Osatt = frågan ställdes aldrig, antingen för att möbeln inte är en stol eller för att jobbet är
   * från före frågan fanns. Ingen av dem får läsas som "en stol".
   */
  chairLike?: boolean;
  /**
   * Varianterna modellen finns i, hämtade i bakgrunden efter modellvalet (pipeline/varianter.ts).
   *
   * `undefined` = hämtningen pågår eller gjordes aldrig, `[]` = modellen är okänd eller frågan föll.
   * Ett enda namn betyder att modellen bara finns i ett utförande, och då ställs ingen fråga.
   */
  variantOptions?: string[] | null;
  /** Säljarens svar på variantfrågan — valt ur listan eller skrivet för hand. */
  variantChosen?: string | null;
}

/**
 * De två svaren, som säljaren gav dem.
 *
 * `smellNote` finns bara när `smell` är sant, och är säljarens egna ord. Den skrivs ut RÅ i annonsen
 * (escapad, inte omskriven): "luktar rök" och "luktar svagt av källare" är olika saker för en
 * köpare, och en modell som sammanfattar dem till "viss lukt" tar bort just det som skiljer.
 */
export interface SellerDisclosures {
  /** Pälsdjur i hemmet där möbeln stått. */
  pets: boolean;
  /** Om möbeln luktar något. */
  smell: boolean;
  /** Säljarens beskrivning av lukten. Bara när `smell` är sant. */
  smellNote?: string | null;
  /**
   * Hur många stolar som säljs tillsammans. Frågas BARA när möbeln är en stol (`chairLike`), och
   * är därför osatt för soffor, bord och för jobb från före frågan fanns.
   *
   * Till skillnad från de två andra svaren ändrar det här PRISET och inte bara annonstexten: en
   * säljare med sex stolar säljer sex, och styckpriset är då lika fel som buntpriset var för den
   * som säljer en. Se prisForAntalStolar i stolPris.ts.
   */
  chairCount?: number | null;
  answeredAt: string;
}

// ---- debug trace (never sent to the normal seller UI; see GET /api/jobs/:id/debug) ----

export interface CallMeta {
  purpose: string;
  tokensUsed: number;
  cached: boolean;
  modelUsed: string;
  latencyMs: number;
}

export interface DebugTrace {
  jobId: string;
  defectFamiliesChecked: DamageType[];
  rawDefects: Damage[];
  /** The model's own account of which parts it swept — a part missing here was never inspected. */
  partsInspected: PartInspection[];
  /** Post-verification, pre-dedup — exactly what dedupeDamages received. This is the freeze point a
   *  recorded test fixture replays from, so it has to be the full list, not just a count. */
  verifiedDefects: Damage[];
  verifiedIds: string[];
  rejectedByVerification: Damage[];
  confirmedFindings: Damage[];
  dedupBefore: number;
  dedupAfter: number;
  overallCondition: OverallCondition | null;
  gradeTrace: string[];
  geminiCalls: CallMeta[];
  totalLatencyMs: number;
}

// Mirrors experiments/condition-grading/server/src/types.ts.
// Kept as a plain duplicate (no shared package) since this whole engine is an isolated experiment.

export type DamageType =
  | "scratch" | "scuff" | "abrasion" | "chip" | "dent" | "crack" | "tear" | "hole"
  | "stain" | "discoloration" | "fading" | "rust" | "corrosion"
  | "pilling" | "worn_material" | "fraying" | "compressed_upholstery" | "peeling_flaking"
  | "deformation" | "loose_component" | "broken_component" | "missing_part" | "sagging" | "structural_damage"
  | "general_wear" | "other";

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
export type CanonicalCondition = "Nyskick" | "Mycket bra skick" | "Bra skick" | "Okej skick";
export type WearLevel = "minimal" | "light" | "moderate" | "heavy" | "severe";
export type AffectedExtent = "isolated" | "moderate" | "widespread";

export interface CapturedImage {
  id: string;
  viewLabel: string | null;
  source: "video" | "manual";
  width: number;
  height: number;
  path: string;
  capturedAt: string;
}

export interface EvidenceMark {
  kind: "box" | "line";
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
  cropPath?: string;
}

export interface Damage {
  id: string;
  type: DamageType;
  part: string;
  semanticLocation: string;
  severity: Severity;
  impact: Impact;
  description: string;
  confidence: number;
  verification: VerificationState;
  verificationReason: string;
  evidence: DamageEvidence[];
  recaptureRequested: boolean;
  sellerAction: "confirmed" | "rejected" | "corrected" | null;
  sellerAdded: boolean;
}

export interface OverallCondition {
  overallWearLevel: WearLevel;
  affectedExtent: AffectedExtent;
  functionalityAffected: boolean;
  structuralIntegrityOk: boolean;
  clearlyUsedAppearance: boolean;
  observations: string[];
}

export interface GradeExplanation {
  grade: ConditionGrade;
  canonicalCondition: CanonicalCondition;
  label: string;
  rationale: string;
  reasons: string[];
}

/** What the seller typed before filming — the price engine searches the corpus on this. */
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
  /** "table" | "estimated_repair" | "below_materiality" | "no_valuation" */
  source: string | null;
  description: string | null;
  location: string | null;
  count?: number;
}

export interface PriceEstimate {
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
  damageDeduction: number | null;
  damageLines: PriceDamageLine[];
  unavailableReason: string | null;
  requestedAt: string;
  latencyMs: number;
  /** Antal stolar talet gäller, när säljaren sagt att de säljs tillsammans. Osatt = en möbel. */
  stolAntal?: number | null;
  /** Priset för en enda stol, innan bunten räknades. Visas bredvid buntpriset så talet går att läsa. */
  styckPris?: number | null;
  /** Vem som satte talen: "ai" = Googles AI-läge (förvalet sedan 2026-12-16), "engine" = den gamla prismotorn. Osatt på äldre jobb = "engine". */
  method?: "ai" | "engine";
  /** Nypriset AI-läget hittade, när det hittade ett. Bara method "ai". */
  newPrice?: number | null;
  /** Källorna AI-läget stödde sig på. Bara method "ai"; `matchCount` är hur många de är. */
  sources?: Array<{ title: string; url: string | null; source: string | null }>;
  /** Vad priset vilar på när det inte är annonser för just modellen: "nodfraga" = en uppskattning utan träff på modellen, "kategori" = ett grovt pris för möbeltypen. Osatt = det vanliga. */
  basis?: "nodfraga" | "kategori";
}

/** En egenskap generatorn hittat och kunnat belägga — mått, material, färg, årsmodell. */
export interface ListingAttribute {
  key: string;
  label: string;
  value: string;
  /**
   * Vad raden ÄR — ett mått, ett material eller en annan uppgift — när servern avgjort det. Rader utan (äldre jobb, säljarens egna) klassas i
   * klienten av samma regler (lib/attributeKinds.ts), så skärmen behöver aldrig gissa på etiketten själv.
   */
  kind?: "dimension" | "material" | "fact";
  /** Kanonisk måttyp ("overall_width", "armrest_height") när `kind` är "dimension". */
  type?: string;
  sourceUrl?: string | null;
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
  /** Medianen av vad säljare av samma modell mätt upp. Går före en uppskattning, viker för varje källa. */
  fromSellers?: boolean;
  /** Uppskattat värde, inte belagt: typiska mått för möbeltypen när ingen källa gav några. Visas märkt. */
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
    /** Sidan nypriset hämtats från — bara när den gäller just den här möbeln (server/src/kallkontroll.ts). */
    retailPriceSourceUrl?: string | null;
  };
  listing: { title: string; description: string; conditionText: string };
  sources: ListingSource[];
  /** "full" | "partial" | "fallback" — hur mycket generatorn kunde belägga. */
  status?: string;
  missingFields?: string[];
  missingNotes?: string[];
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

/** En modellkandidat ur identifieringen. Samma form som landningssidans SellerProductCandidate. */
export interface ModelCandidate {
  brand: string;
  model: string;
  variant: string | null;
  productType: string | null;
  confidence: "strong" | "likely" | "possible";
  /** Procenttalet AI-läget själv anger för förslaget (0–100). Saknas när svaret inte anger någon: då visas en uppskattning ur `confidence`, märkt som uppskattad. */
  confidencePct?: number | null;
  /** Kort text som skiljer kandidaterna åt, t.ex. "hög rygg, teakstomme". */
  distinguishingDetail: string | null;
  /**
   * Produktbild, hämtad ur den källa den grundade sökningen pekade ut.
   *
   * `undefined` = letar fortfarande, `null` = ingen bild hittades. Fylls i EFTER att kandidaterna
   * redan visats, så väljarskärmen dyker upp lika snabbt som förut och bilderna tonar in.
   */
  /** Produktsida modellen påstår sig ha sett. Verifieras genom hämtning, aldrig betrodd rakt av. */
  sourceUrl?: string | null;
  imageUrl?: string | null;
  /** Sidan bilden kom från, så påståendet går att kontrollera. */
  imageSource?: string | null;
  /** AI-läget säger att modellen är utgången (true) eller aktuell (false). Visas när ingen bild finns. */
  discontinued?: boolean | null;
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
 * Tillverkarens produktbild av modellen — annonsens omslag.
 *
 * Möbeln framifrån mot vit bakgrund, hämtad ur en produktsida som nämner modellen vid namn. Den visar
 * en NY exemplar av modellen, inte den som säljs: därför är den omslag och aldrig underlag för
 * skicket, som har sin egen bild i renderingen och i skickrapporten.
 */
export interface ProductImage {
  url: string;
  /** Sidan bilden hämtades från, så påståendet går att kontrollera. */
  sourceUrl: string | null;
}

/**
 * Kortets omslag: möbeln som faktiskt säljs.
 *
 * `cutout` = säljarens egen bildruta med rummet bortklippt och möbeln lagd på vitt (server:
 * pipeline/cutout.ts). `photo` = samma bildruta som den togs, när urklippet inte gick att göra —
 * bara för säljaren själv, aldrig på det publika kortet.
 *
 * Adressen skiljer sig åt mellan de två kortvyerna: säljarens hämtar på jobbet, det publika på
 * Loopa-ID:t. Därför bär omslaget sin egen url i stället för att byggas ihop i vyn.
 */
export interface CardCover {
  url: string;
  kind: "cutout" | "photo";
  /**
   * Vilken botten omslaget står på: studiobakgrundens namn, eller null för rent vitt.
   *
   * Finns för bildtexten, som ska kunna säga vad vi gjort med bilden utan att gissa. Annonser
   * byggda före studion har ett omslag mot vitt och ska då säga "bakgrunden borttagen" — samma text
   * som förut — medan de som står i studion ska säga det. Utan fältet hade vyn fått anta det ena
   * eller det andra, och antagandet varit fel på halva lagret.
   */
  backdrop?: string | null;
}

/** Att ett urklipp finns, och ur vilken bildruta. Bilden själv hämtas på /api/jobs/:id/cover. */
export interface CoverCutout {
  sourceImageId: string;
  label: string | null;
  /** Vem som räknade silhuetten: den köpta tjänsten eller den lokala modellen. null = före fältet fanns. */
  /** Modellens namn ur registret (server/src/pipeline/bild/modeller.ts). Gamla kort bär "pixian"/"u2net". */
  provider: string | null;
  /** Kvalitetskontrollens dom, 0–1. Saknas på urklipp från före kontrollen fanns. */
  qualityScore?: number;
  /** Sant när omslaget inte får publiceras utan att en människa tittat. */
  needsReview?: boolean;
  anmarkningar?: string[];
  createdAt: string;
}

export interface ConditionResult {
  jobId: string;
  createdAt: string;
  identity: FurnitureIdentity | null;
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
   * Omslaget: produktbilden av modellen, mot vit bakgrund och framifrån. null när ingen källa gick
   * att belägga — då får renderingen stå som kortets bild i stället.
   */
  productImage: ProductImage | null;
  /**
   * Urklippet av omslagsbildrutan: möbeln fri från rummet, mot vitt. null = det gjordes inte, eller
   * dög inte — då visar kortet bildrutan som den är.
   */
  coverCutout: CoverCutout | null;
  modelUsed: string;
  tokensUsed: number;
  costUsd: number;
  geminiCallCount: number;
  latencyMs: number;
}

export type AnalysisStage = "queued" | "preparing" | "inspecting" | "verifying" | "grading" | "pricing" | "done" | "error";

export interface JobProgress {
  stage: AnalysisStage;
  message: string;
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
 * En kanals kvitto på vilket möbelpris den ligger på, mot stegen. Spegel av server/src/types.ts.
 * Möbelkronor utan frakt — frakten läggs på vid gränsen, som vid publiceringen.
 */
export interface KanalPris {
  bekraftat: number;
  bekraftatAt: string;
  via: "publicering" | "api" | "robot" | "manuellt" | "antaget" | "omlaggning";
  fel: string | null;
  felAt: string | null;
  forsok: number;
  nastaForsokAt: string | null;
  /** Servern kan inte flytta kanalen själv — någon måste ändra för hand och markera det i panelen. */
  kraverManuell: boolean;
  larmatAt: string | null;
}

/** Var en marknadsplats står mot prisstegen, som panelen ritar den. Se server/src/priceLadder.ts. */
export interface KanalPrisLage {
  kanal: "tradera" | "blocket";
  namn: string;
  /** Möbelpriset kanalen ligger på enligt kvittot. */
  bekraftat: number;
  /** Möbelpriset den ska ligga på: stegens. */
  borVara: number;
  iFas: boolean;
  via: KanalPris["via"];
  fel: string | null;
  nastaForsokAt: string | null;
  kraverManuell: boolean;
  url: string | null;
  /** Hemleveransen annonsen bär. Annonspriset = möbelpriset + den här. */
  frakt: number;
}

/**
 * Prisstegen: säljarens spann, och vandringen ner genom det.
 *
 * Prismotorn svarar med tre tal — säljs snabbt, förslag, säljs långsamt. Vilket av dem som är RÄTT
 * beror på något motorn inte kan veta: hur bråttom säljaren har. Stegen låter dem svara på det i
 * stället. De sätter ett startpris och ett golv, och annonsen går själv ner genom spannet med
 * `weeklyDropPct` i veckan tills den når golvet, där den stannar.
 *
 * `currentPrice` är sanningen om vad som ligger uppe just nu, INTE en härledning ur startpris och
 * antal veckor: en sänkning som Tradera avvisade får inte se ut som om den gick igenom.
 */
export interface PriceLadder {
  /** Vad annonsen läggs upp med. */
  startPrice: number;
  /** Golvet. Sänkningen stannar här och går aldrig under. */
  floorPrice: number;
  /** Andel av priset som faller varje vecka. 0.15 = 15 %. */
  weeklyDropPct: number;
  /** Möbelns pris nu, utan frakt — det butiken visar och kanalerna ska följa. Före publiceringen startpriset. */
  currentPrice: number;
  /** När nästa sänkning ska ske. null innan annonsen är publicerad och när golvet är nått. */
  nextDropAt: string | null;
  drops: PriceDrop[];
  /** Sätts när golvet nåtts. Då är stegen färdig och priset ligger kvar. */
  floorReachedAt: string | null;
  /** Kanaler som inte hunnit med, i klartext: "Blocket ligger kvar på 2 400 kr." Null när alla är i fas. */
  lastError: string | null;
  chosenAt: string;
  /**
   * Annonstypen sänkningen ska adressera: utropspris eller Köp Nu. Sätts vid publiceringen och läses
   * inte ur miljön vid sänkningen — TRADERA_LISTING_MODE kan ha ändrats sedan annonsen lades upp, och
   * då hade vi skrivit fel fält på en annons som redan ligger uppe.
   */
  listingMode: "auction" | "fixed" | null;
}

/**
 * Var publiceringen till Tradera står. Saknas fältet har jobbet aldrig publicerats — det är inte
 * samma sak som ett misslyckat försök, och knappen ska se olika ut i de två fallen.
 */
export interface TraderaPublication {
  /** `pending` = säljaren har tryckt, Loopa har inte godkänt än. Ingenting ligger ute. */
  status: "pending" | "publishing" | "published" | "error";
  requestId: number | null;
  itemId: number | null;
  url: string | null;
  error: string | null;
  startedAt: string;
  publishedAt: string | null;
  approvedAt?: string | null;
  approvedBy?: string | null;
  /** Hemleveransen inbakad i annonspriset. Saknas på äldre annonser. */
  shippingSek?: number | null;
  /** Vilket möbelpris Tradera-annonsen bekräftats ligga på, mot stegen. Saknas på äldre annonser. */
  pris?: KanalPris | null;
}

/** Vad som KOMMER att publiceras. Visas i bekräftelsesteget så säljaren ser det innan de trycker. */
export interface TraderaPlan {
  title: string;
  /** Annonsens publika ID. Står i annonstexten och är köparens väg tillbaka till kortet. */
  loopaId: string;
  categoryId: number;
  categoryName: string;
  /** Vad KÖPAREN betalar: möbeln plus hemleveransen. Inget tillkommer i Traderas kassa. */
  price: number;
  /** Möbelns andel av priset — den prisstegen sänker. */
  itemPrice: number;
  /** Fraktens andel. Står stilla hela vägen ner; kommer från servern så beloppet bara finns på ett ställe. */
  shippingSek: number;
  priceSource: "seller" | "condition" | "listing";
  condition: string | null;
  imageCount: number;
  /** "fixed" = Endast Köp Nu till `price`. "auction" = utropspris `price`, inget Köp Nu. */
  mode: "auction" | "fixed";
  /** Bara satt för auktion — Traderas Köp Nu-annonser får sin längd av Tradera, inte av oss. */
  durationDays: number | null;
}

/** Svaret från GET/POST /api/jobs/:id/tradera. */
/** Var uppdateringen av marknadsplatserna står efter en ändring. Se server/src/integrations/annonsUppdatering.ts. */
export interface AnnonsUppdatering {
  begard: string;
  status: "vantar" | "pagar" | "klar";
  klar: string | null;
  kanaler: Partial<Record<"tradera" | "blocket" | "facebook", { status: string; detalj: string; at: string }>>;
}

export interface TraderaState {
  uppdatering?: AnnonsUppdatering | null;
  /** Sant när NÅGON kanal kan ta emot en beställning — inte Traderas eget läge. */
  configured: boolean;
  missingEnv: string[];
  /**
   * Kanalerna var för sig, med skälet när en inte kan köra. Valfritt: en äldre server skickar det
   * inte, och då gäller `configured` ensamt.
   */
  channels?: ChannelPlan[];
  /** Blockets utfall. Kvittot visar annonsen härifrån när bara Blocket kör. */
  blocket?: BlocketPublication | null;
  publication: TraderaPublication | null;
  plan: TraderaPlan | null;
  blockedReason: string | null;
  /** Säljarens prisspann, när det är satt. Driver både bekräftelsesteget och den publicerade vyn. */
  ladder: PriceLadder | null;
  /** Vad säljaren får och vad Loopa tar. Räknat på servern (server/src/provision.ts). Saknas i äldre svar. */
  villkor?: SaljVillkor;
  /** Siffrorna från Tradera och Blocket (server/src/kanalStatistik.ts). Saknas i äldre svar. */
  statistik?: KanalStatistik;
}

export interface TraderaAnnonsSiffror {
  itemId: number;
  /** Den annons som gäller nu, och inte en som ligger kvar efter en omläggning. */
  aktuell: boolean;
  aktiv: boolean;
  /** Traderas eget ord: "Active", "Unsold", "Sold" … */
  status: string;
  visningar: number;
  bevakare: number;
  bud: number;
  prisSek: number | null;
  slutar: string | null;
  typ: string | null;
  url: string | null;
  /** Köparkonversationer i Tradera-inkorgen. Null = gick inte att läsa. */
  konversationer: number | null;
}

export interface TraderaSumma {
  visningar: number;
  bevakare: number;
  bud: number;
}

export interface BlocketDag {
  datum: string;
  klick: number;
  chattsvar: number;
  mejlsvar: number;
  favoriter: number;
  nyaFavoriter: number;
  klickStartsidan: number;
  klickMarknadsforing: number;
  klickTopplacering: number;
  klickRekommendation: number;
}

export interface BlocketAnnonsSiffror {
  adId: string;
  aktuell: boolean;
  url: string | null;
  status: string | null;
  dagarKvar: number | null;
  klick: number;
  kontakter: number;
  favoriter: number;
  klickOkadSynlighet: number | null;
  mejlnotiser: number | null;
  pushnotiser: number | null;
  besokare: number | null;
  besokFordelning: { enGang: number; tvaTillFem: number; flerAnFem: number } | null;
  /** Blockets egen historik, äldst först. */
  perDag: BlocketDag[];
}

/**
 * Hur annonsen går på marknadsplatserna (server/src/kanalStatistik.ts) — allt Tradera och Blocket
 * visar säljaren, läst av robotarna var tredje timme. `at` är när siffrorna lästes.
 */
export interface KanalStatistik {
  tradera: {
    at: string;
    annonser: TraderaAnnonsSiffror[];
    /** En punkt per dag, äldst först. */
    historik: Array<TraderaSumma & { at: string }>;
    /** Summan i slutet av gårdagen. Null när annonsen är ny i dag. */
    igar: (TraderaSumma & { at: string }) | null;
  } | null;
  blocket: {
    at: string;
    annonser: BlocketAnnonsSiffror[];
  } | null;
}

/** Loopas del av ett möbelpris, uträknad av servern. */
export interface Uppdelning {
  mobelprisSek: number;
  andel: number;
  loopaSek: number;
  saljarenSek: number;
  tak: boolean;
}

/**
 * Villkoren i "Sälj med Loopa".
 *
 * `last` = möbeln har redan tryckts iväg, och valet om gratisförsäljningen står fast. `gratis` finns
 * bara när säljaren har en kredit att använda och inget val ännu gjorts.
 */
export interface SaljVillkor {
  last: boolean;
  valdGratis: boolean;
  standard: Uppdelning | null;
  gratis: Uppdelning | null;
  krediter: number;
  forstaUtgang: string | null;
  /** Partnern säljaren kom via — då är `standard` redan 0 % och `gratis` null. Saknas från äldre servrar. */
  partner?: { slug: string; namn: string } | null;
  /**
   * Massproductions-erbjudandet (server/src/massproductions.ts): pengar eller credits. Satt bara när
   * märket är Massproductions. Beloppen är serverns — klienten räknar aldrig själv.
   */
  massproductions?: MassproductionsErbjudande | null;
}

export type ErsattningsTyp = "pengar" | "credits";

export interface MassproductionsErbjudande {
  /** Pengar: samma uppdelning som `standard` — möbelpriset minus Loopas del. */
  pengar: Uppdelning;
  /** Credits: 10 % över möbelpriset. */
  credits: number;
  /** Påslaget, 0,1. */
  paslag: number;
  /** Valet, när möbeln väl är överlämnad. Null innan. */
  valt: ErsattningsTyp | null;
}

/** GET /api/salj/credits. Se server/src/massproductions.ts, minaCredits. */
export interface MinaCredits {
  /** Credits på kontot — bara från sålda möbler. */
  saldo: number;
  /** Blir säljarens när möblerna säljs. Ingår inte i saldot. */
  vantar: number;
  poster: Array<{
    id: string;
    jobId: string;
    titel: string;
    mobelprisSek: number;
    credits: number;
    /** vantar: inte såld än · tillgodo: såld, på kontot · annullerad: returnerad. */
    status: "vantar" | "tillgodo" | "annullerad";
    skapad: string;
    saldAt: string | null;
    annulleradAt: string | null;
  }>;
}

/** GET /api/salj/inbjudan. */
export interface MinInbjudan {
  kod: string;
  /** Satt när servern har en bestämd bas (loopa.nu i drift, REFERRAL_LINK_BASE lokalt). */
  lank: string | null;
  tillgangliga: number;
  krediter: Array<{ id: string; status: "available" | "used" | "expired"; skapad: string; gar_ut: string; anvand: string | null }>;
  inbjudna: Array<{ email: string | null; registrerad: string | null; status: "registrerad" | "annons" }>;
}

/** Affiliate-länken och vad den gett. Belopp i öre. Se server/src/affiliate/regler.ts, oversikt. */
export interface MinAffiliate {
  kod: string;
  lank: string;
  registreringar: number;
  annonser: number;
  salda: number;
  vantandeOre: number;
  utbetaltOre: number;
}

export interface AffiliateProvision {
  id: string;
  affiliateUserId: string;
  sellerUserId: string;
  productId: string;
  salePriceOre: number;
  rate: number;
  amountOre: number;
  status: "pending" | "paid" | "cancelled";
  createdAt: string;
  paidAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

/** En affiliate i adminpanelen, med provisionerna. Se server/src/affiliate/regler.ts, adminOversikt. */
export interface AdminAffiliateRad {
  userId: string;
  email: string | null;
  kod: string | null;
  vantandeOre: number;
  utbetaltOre: number;
  /** Vem som kom via affiliatens länk, och när. Se server/src/affiliate/regler.ts, adminOversikt. */
  varvade: { userId: string; email: string | null; referredAt: string | null }[];
  provisioner: AffiliateProvision[];
}

/** En rad i adminpanelens utbetalningar. Se server/src/butik/utbetalning.ts. */
export interface UtbetalningsRad {
  productId: string;
  titel: string;
  kanal: "butik" | "tradera" | null;
  state: string;
  soldAt: string | null;
  sellerEmail: string | null;
  gratis: boolean;
  forslag: Uppdelning | null;
  utbetalning: {
    at: string;
    mobelprisSek: number;
    andel: number;
    loopaSek: number;
    saljarenSek: number;
    referralCreditId: string | null;
    av: string | null;
  } | null;
}

export interface ConditionJob {
  id: string;
  /**
   * Annonsens publika ID, LP-XXXX-XXXX. Sätts av servern i svaret, inte i jobbet: det är härlett
   * ur id:t. Saknas i äldre svar och i jobb klienten byggt själv.
   */
  loopaId?: string;
  createdAt: string;
  progress: JobProgress;
  result: ConditionResult | null;
  error: string | null;
  productContext: string | null;
  identity: FurnitureIdentity | null;
  /** bildrutorna jobbet skapades med — det ett omtag spelar upp igen */
  images?: CapturedImage[];
  /** Var modellidentifieringen står. Driver kandidatskärmen. */
  identityStatus?: IdentityStatus;
  /** Upp till fyra troliga modeller av märket, bäst först. */
  candidates?: ModelCandidate[];
  /** De förslag säljaren redan avfärdat med "hitta nya". Kommer aldrig tillbaka i `candidates`. */
  rejectedCandidates?: ModelCandidate[];
  /** Hur många gånger säljaren bett om nya förslag. 0 (eller osatt) = den första omgången. */
  candidateRound?: number;
  /** Den säljaren valde, eller den identifieringen kunde avgöra själv. */
  selected?: ModelCandidate | null;
  identityError?: string | null;
  /** Bildsökningen för modellkorten (SerpApi-flödet) är på väg: ett kort utan bild är då inte "ingen bild" än, och väljarskärmen väntar vidare. */
  externalImagesPending?: boolean;
  /** Serverns uppgifter (identify, specs, price, condition …) och var de står. `specs` kör medan annonsen byggs, och byggs om efter ett byte av modell. */
  tasks?: Partial<Record<string, { status: string }>>;
  /** Grundat underlag från identifieringen, återanvänt av specifikationssteget. */
  identityResearch?: { researchText: string; sources: Array<{ title: string; url: string; qualityTier?: 1 | 2 | 3 }> } | null;
  /** När nuvarande fas började — för fasloggningen. */
  phaseStartedAt?: number;
  /** Annonsen när den blev klar före skickresultatet — flyttas in i resultatet när det finns. */
  pendingListing?: ListingResult | null;
  /** Annonsen på Tradera, när säljaren valt att publicera den dit. */
  tradera?: TraderaPublication | null;
  /**
   * Säljarens prisspann och den veckovisa sänkningen genom det. Saknas fältet är priset fast: ett
   * jobb från före stegen ska inte börja sjunka av sig självt.
   */
  priceLadder?: PriceLadder | null;
  /** Supabase-användaren som skapade jobbet. Det är den profilen annonsen sparas i. */
  ownerId?: string | null;
  /**
   * Säljarens svar på de två frågorna bilderna inte kan besvara: pälsdjur och lukt.
   *
   * Läses för att veta om de redan är ställda. En omladdning mitt i väntan ska inte fråga om samma
   * sak en gång till.
   */
  sellerDisclosures?: SellerDisclosures | null;
  /**
   * Möbeln är en stol, så frågan om antal ska ställas med.
   *
   * Sätts på servern vid modellvalet, alltså innan väntan där frågorna ställs börjar. Osatt = ingen
   * stol, eller ett jobb från före frågan fanns — ingetdera får läsas som en stol.
   */
  chairLike?: boolean;
  /** Varianterna modellen finns i. undefined = hämtas fortfarande, [] = ingen fråga ska ställas. */
  variantOptions?: string[] | null;
  /** Säljarens svar på variantfrågan. */
  variantChosen?: string | null;
}

/** Svaren, som de ligger på jobbet. Se DisclosuresScreen och annonstexten på servern. */
export interface SellerDisclosures {
  pets: boolean;
  smell: boolean;
  smellNote?: string | null;
  /** Antal stolar som säljs tillsammans. Bara för stolar; det är talet priset räknas på. */
  chairCount?: number | null;
  answeredAt: string;
}

/**
 * Var försäljningen står för ett kort som lagts ut till salu.
 *
 * Saknas den (null) har möbeln aldrig lagts ut. Det är skillnaden mellan en sparad annons och en som
 * säljs just nu, och den skillnaden är hela skälet till att raden finns i profilen.
 */
export interface JobSale {
  status: "pending" | "publishing" | "published" | "error";
  /** Annonsen hos marknadsplatsen. Finns först när den gått upp. */
  url: string | null;
}

export interface JobSummary {
  id: string;
  /** Annonsens publika ID, LP-XXXX-XXXX. */
  loopaId: string;
  createdAt: string;
  progress: JobProgress;
  grade: GradeExplanation | null;
  identity: FurnitureIdentity | null;
  price: PriceEstimate | null;
  thumbnailImageId: string | null;
  /** Kortets omslag, samma produktbild som ligger överst på annonsen. Miniatyren faller tillbaka
      på `thumbnailImageId` när den saknas. */
  coverImageUrl: string | null;
  error: string | null;
  /** Om annonsgeneratorn hann bli klar — det är det som gör jobbet till en annons. */
  hasListing: boolean;
  /** Den genererade annonsrubriken, som den står på kortet. Bättre listrad än märke + modell. */
  listingTitle: string | null;
  /** Försäljningen, när säljaren lagt ut möbeln. null = sparad, men aldrig utlagd. */
  sale: JobSale | null;
  /**
   * Hur annonsen går: visningar, klick och köp. Null när mätningen inte kunde läsas.
   *
   * Samma siffror som adminpanelen ser. Säljaren får dem för att kunna skilja "ingen har sett den"
   * från "många har sett den och ingen köpt" — två lägen med rakt motsatta åtgärder.
   */
  statistik: AnnonsStatistik | null;
  /** Köpet, när möbeln sålts i Loopa Butik. Null för Tradera-affärer och osålda möbler. */
  order: JobOrder | null;
  /**
   * Möbelns läge i Loopa Butik. Null = aldrig inlagd där.
   *
   * Skilt från `sale`, som bara känner till Tradera. En möbel kan ligga i vår egen butik utan att
   * någonsin ha lagts ut på en marknadsplats, och det är två olika svar på "säljs den just nu".
   */
  shop: JobShopState | null;
}

/** Annonsens mätning, som den räknas i server/src/analys/store.ts. */
export interface AnnonsStatistik {
  visningar: number;
  unikaVisningar: number;
  listvisningar: number;
  klick: number;
  kassor: number;
  kop: number;
  /** Klick vidare till Tradera. Traderas EGNA visningar går inte att hämta — deras API ger dem inte. */
  utgaende: number;
  perHandelse: Record<string, number>;
  forsta: string | null;
  senaste: string | null;
}

/**
 * Köpet som säljaren får se det.
 *
 * MEDVETET SMALT. Säljaren är inte part i leveransen och ska inte se köparens adress eller e-post —
 * bara att affären rör sig, och vart den kommit. `senasteBesked` är sista publika raden ur orderns
 * historik, alltså samma mening köparen läser.
 */
export interface JobOrder {
  status: "paid" | "booking" | "scheduled" | "delivered" | "cancel_requested" | "return_requested" | "returned";
  reference: string;
  deliveryDate: string | null;
  deliveryWindow: string | null;
  senasteBesked: string | null;
}

/** Vad butiken vet om möbeln — läge, när den lades in, och när och var den såldes. */
export interface JobShopState {
  state: "draft" | "live" | "reserved" | "sold" | "delivered" | "returned";
  listedAt: string;
  soldAt: string | null;
  soldChannel: "butik" | "tradera" | null;
  /** Priset som gällde när den reserverades. Null tills någon lagt den i kassan. */
  priceSek: number | null;
  /** Kvittot på utbetalningen. Null tills Loopa betalat ut; saknas i äldre svar. */
  utbetalning?: { at: string; saljarenSek: number; loopaSek: number; andel: number } | null;
}

// ---- adminpanelen (GET /api/admin/users) ----

/** Ett konto som det står i adminpanelen: vem det är, och vad de har lagt upp. */
export interface AdminUser {
  id: string;
  email: string | null;
  name: string | null;
  avatarUrl: string | null;
  isAdmin: boolean;
  /** Allt kontot startat, inklusive det som föll. */
  jobCount: number;
  /** Så många av dem som blev annonser — de som går att öppna. */
  cardCount: number;
  totalValue: number;
  lastActivity: string | null;
  /** Telefonnumret ur profiltabellen (Vips registrering). Null när kontot inte lämnat något. */
  telefon: string | null;
  /** När kontot registrerades. Null när varken Supabase eller jobben kan säga det. */
  signedUpAt: string | null;
  /** true = datumet är kontots första jobb och inte registreringen. Panelen skriver ut skillnaden. */
  signupApproximate: boolean;
}

/**
 * Varifrån namnen kom, och därmed hur fullständig listan är.
 *
 * `service` = hela användarlistan ur Supabase. `profiles` = de profiler adminens egen token får läsa.
 * `jobs` = ingendera gick att nå, så bara konton som syns i jobben finns med. Panelen skriver ut
 * skillnaden i stället för att låta en ofullständig lista se komplett ut.
 */
export type AdminDirectory = "service" | "profiles" | "jobs";

/** Säljarens adress, från vår registrering eller ur Vips profil. Varje fält kan saknas för sig. */
export interface AdminKontoAdress {
  gatuadress: string | null;
  postnummer: string | null;
  ort: string | null;
  /** "hus" | "lagenhet". Våningen är bara en uppgift i det senare fallet. */
  boende: string | null;
  portkod: string | null;
  vaning: string | null;
}

/**
 * ETT konto, allt vi vet om det (GET /api/admin/users/:id).
 *
 * Slås upp för ett konto i taget och inte i listan: adressen och inloggningstiderna kostar ett eget
 * anrop till Supabase, och hör hemma på en sida någon valt att öppna. Se kontoDetalj på servern.
 */
/** Vad "Radera användare & innehåll" kommer att ta bort, och vad som stoppar. Se raderaKonto.ts. */
export interface RaderingsUnderlag {
  userId: string;
  email: string | null;
  namn: string | null;
  jobb: number;
  annonser: number;
  uteNu: number;
  bevakningar: number;
  efterlysningar: number;
  ordrar: number;
  affarer: number;
  omdomen: number;
  hinder: string[];
  forHand: string[];
}

export interface RaderingsResultat {
  raderat: Record<string, number>;
  forHand: string[];
  inloggning: { raderad: boolean; fel: string | null };
}

export interface AdminKontoDetalj extends AdminUser {
  adress: AdminKontoAdress | null;
  /** Användarnamnet i profilen — det namn kontot har i Vips. */
  anvandarnamn: string | null;
  /** Säljarens egen presentation, när den finns. */
  bio: string | null;
  /**
   * Varifrån adressen kom: "registrering" = ifylld hos oss, "profil" = hämtad ur Vips profiltabell.
   * Skillnaden hör hemma på skärmen — den ena är lämnad till oss, den andra till någon annan.
   */
  adressKalla: "registrering" | "profil" | null;
  senastInloggad: string | null;
  /** Null = e-postadressen är obekräftad, vilket är en upplysning och inte ett tomt fält. */
  epostBekraftad: string | null;
  inloggningssatt: string[];
  /** "auth" = läst ur kontot. "jobb" = Supabase svarade inte, och bara jobben talar. */
  kalla: "auth" | "jobb";
}

export interface AdminUsers {
  /** ALLA konton, nyast först och odaterade sist. Inget urval — se serverns listAccounts. */
  users: AdminUser[];
  directory: AdminDirectory;
  /** Antalet konton i listan. Samma som `users.length`; följer med för att vyn ska slippa räkna. */
  total: number;
}

// ---- adminpanelen: annonserna (GET /api/admin/annonser) ----

/**
 * Vad en annons har varit med om. Speglar server/src/analys/store.ts.
 *
 * `visningar` räknas på servern där produktsidan och kortet ändå hämtas; `listvisningar` är
 * exponeringar i ett rutnät och kommer från webbläsaren. De två blandas aldrig ihop — en möbel som
 * synts tusen gånger i en lista är inte en möbel tusen personer tittat på.
 */
export interface AnnonsStatistik {
  visningar: number;
  unikaVisningar: number;
  listvisningar: number;
  klick: number;
  kassor: number;
  kop: number;
  utgaende: number;
  perHandelse: Record<string, number>;
  forsta: string | null;
  senaste: string | null;
}

/** Ett steg i Blocket-robotens körning. Visas bara när något gick fel eller varnade. */
export interface BlocketStep {
  name: string;
  status: "ok" | "warning" | "error" | "running";
  at: string;
}

/**
 * Annonsen på Blocket.
 *
 * Två fält som Tradera-motsvarigheten inte har, och båda följer av att Blocket inte är ett API:
 * `dryRun` (roboten fyllde i allt men tryckte aldrig på sista knappen) och `receiptUrl` (kvittosidan
 * är inte annonsen, och ibland är den allt vi får). Det finns inget itemId: Blocket ger oss aldrig
 * något id, bara en adress.
 */
export interface BlocketPublication {
  status: "publishing" | "published" | "dry-run" | "error";
  url: string | null;
  receiptUrl: string | null;
  dryRun: boolean;
  error: string | null;
  startedAt: string;
  publishedAt: string | null;
  steps: BlocketStep[];
  /** Vilket möbelpris Blocket-annonsen bekräftats ligga på, mot stegen. Saknas på äldre annonser. */
  pris?: KanalPris | null;
  /** Senaste prisändringsrobotens steg. */
  prisSteg?: BlocketStep[] | null;
}

/** Vad ett tryck på knappen skulle göra, kanal för kanal. */
export interface ChannelPlan {
  channel: "tradera" | "blocket" | "facebook";
  configured: boolean;
  missingEnv: string[];
  ready: boolean;
  reason: string | null;
  alreadyRunning: boolean;
  dryRun: boolean;
}

export type AnnonsLage =
  | "misslyckad"
  | "pagaende"
  | "utan-annons"
  | "utkast"
  | "vantar"
  /** Vår egen annons (admin eller INTERN_EMAILS): tryckt på "Sälj med Loopa" men inte i kön. */
  | "intern"
  | "live"
  | "reserverad"
  | "sald"
  | "levererad"
  | "returnerad"
  /** Säljaren har tagit bort annonsen. Möbeln finns inte utåt längre — raden är historik. */
  | "borttagen";

/** Annonsgranskaren (server/src/granskning/). Speglar store.ts för hand. */
export interface AnnonsGranskning {
  loopaId: string;
  status: "pagar" | "klar" | "fel";
  beslut: "godkann" | "godkann_inte" | null;
  sammanfattning: string | null;
  problem: Array<{ omrade: "beskrivning" | "rubrik" | "kategori" | "bilder" | "postnummer" | "ovrigt"; vad: string; forslag: string }>;
  steg: Array<{ verktyg: string; argument: Record<string, unknown>; resultat: string; tid: string }>;
  fel: string | null;
  modell: string;
  tokens: number;
  startad: string;
  klar: string | null;
  startadAv: string;
}

export interface AdminAnnonsRad {
  id: string;
  jobId: string;
  ownerId: string | null;
  ownerEmail: string | null;
  createdAt: string;
  lage: AnnonsLage;
  state: "draft" | "live" | "reserved" | "sold" | "delivered" | "returned" | null;
  titel: string;
  brand: string | null;
  model: string | null;
  categorySlug: string | null;
  imageUrl: string | null;
  grade: string | null;
  /** Vad som fattas innan möbeln får ligga i butiken. Tom lista = ingenting. */
  saknas: string[];
  overstyrd: boolean;
  prisNu: number | null;
  prisStart: number | null;
  prisGolv: number | null;
  prisForslag: number | null;
  prisNy: number | null;
  sankningar: number;
  nextDropAt: string | null;
  /** Någon marknadsplats visar ett annat pris än stegens — se `prisKanaler` på detaljen. */
  prisUrFas: boolean;
  listedAt: string | null;
  soldAt: string | null;
  soldChannel: "butik" | "tradera" | null;
  dagarUppe: number | null;
  traderaStatus: "pending" | "publishing" | "published" | "error" | null;
  /** Blockets läge. Null = annonsen har aldrig lagts ut dit. */
  blocketStatus: BlocketPublication["status"] | null;
  traderaItemId: number | null;
  /** När säljaren tryckte "Sälj med Loopa". Null = aldrig. */
  begardAt: string | null;
  /** Facebook Marketplace-läget. Null = aldrig köad dit. */
  facebookMarketplaceStatus: FacebookPublicationStatus | null;
  /** Grupp-inlägg: publicerade av köade, t.ex. 8 / 11. */
  facebookGroupsPublished: number;
  facebookGroupsTotal: number;
  statistik: AnnonsStatistik;
  /** Klick delat med visningar + listvisningar. Null när ingen sett annonsen. */
  ctr: number | null;
  ordrar: number;
  /** AI-granskningens senaste besked. Null = aldrig granskad. */
  granskning?: { status: AnnonsGranskning["status"]; beslut: AnnonsGranskning["beslut"] } | null;
  /** Partnern möbeln kom via (vid filmningen eller vid "Sälj med Loopa"), som slug. Saknas från äldre servrar. */
  partner?: string | null;
  /** "Sälj med Loopa" är tryckt — villkoren är satta. Saknas från äldre servrar. */
  begard?: boolean;
}

export interface AnnonsOverstyrning {
  id: string;
  title?: string | null;
  description?: string | null;
  /**
   * Hela den publicerade beskrivningen, skriven för hand.
   *
   * Satt = annonsen byggs inte alls, texten går ut ordagrant på både Tradera och Blocket. Skilt från
   * `description`, som bara byter ut generatorns stycke om möbeln. Se butik/overrides.ts på servern.
   */
  adText?: string | null;
  brand?: string | null;
  model?: string | null;
  categorySlug?: string | null;
  color?: string | null;
  material?: string | null;
  widthMm?: number | null;
  depthMm?: number | null;
  heightMm?: number | null;
  seatHeightMm?: number | null;
  retailPriceSek?: number | null;
  imageUrl?: string | null;
  note?: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

/** En övergång i butikens huvudbok. Aldrig ändrad, bara tillagd. */
export interface AnnonsHandelse {
  id: string;
  productId: string;
  from: string | null;
  to: string;
  at: string;
  actor: { kind: string; userId?: string | null; job?: string; itemId?: number | null };
  note: string | null;
}

export interface AnnonsMatning {
  event: string;
  at: string;
  annons: string | null;
  props: Record<string, string | number | boolean>;
}

/** Butiksvaran som panelen visar den — samma projektion som rutnätet läser. */
export interface AnnonsProdukt {
  id: string;
  title: string;
  brand: string | null;
  model: string | null;
  categorySlug: string;
  color: string | null;
  material: string | null;
  dimensions: { widthMm: number | null; depthMm: number | null; heightMm: number | null; seatHeightMm: number | null; estimated: boolean };
  priceSek: number | null;
  retailPriceSek: number | null;
  imageUrl: string | null;
  state: string;
}

/** Spegel av BlocketPaket i server/src/integrations/blocket/publish.ts. */
export interface BlocketPaket {
  rubrik: string;
  rubrikHel: string;
  pris: number | null;
  prisMobel: number | null;
  frakt: number;
  kategori: { main: string; sub: string | null; product: string | null };
  skick: string | null;
  matt: { height: number | null; width: number | null; depth: number | null };
  marke: string | null;
  farg: string | null;
  material: string | null;
  postnummer: string | null;
  beskrivning: string;
  bilder: Array<{ id: string; etikett: string | null }>;
  maxBilder: number;
  saknas: string[];
}

/**
 * En tidigare annons för möbeln som fick ligga kvar vid veckans omläggning, för att en köpare skrivit
 * till den. Speglar server/src/types.ts. Tradera tas ner automatiskt när möbeln säljs; Blocket för hand.
 */
export interface KvarlamnadAnnons {
  kanal: "tradera" | "blocket";
  itemId: number | null;
  url: string | null;
  pris: number | null;
  lamnadAt: string;
  skal: string;
  nedtagenAt?: string | null;
}

export interface AdminAnnonsDetalj extends AdminAnnonsRad {
  overstyrdAvEmail: string | null;
  produkt: AnnonsProdukt | null;
  /** Vad besiktningen härledde, före rättelserna. Det panelen jämför mot. */
  harlett: AnnonsProdukt | null;
  overstyrning: AnnonsOverstyrning | null;
  annonstext: { title: string; description: string; conditionText: string } | null;
  /** Den byggda beskrivningen i sin helhet, som ren text. Det `adText` skrivs över, och återvänder till. */
  harleddBeskrivning: string | null;
  ladder: PriceLadder | null;
  /** Var varje marknadsplats står mot stegen. Tom när inget ligger uppe. */
  prisKanaler: KanalPrisLage[];
  /** Provkörningen av redigeringsrobotarna. Se server/src/integrations/provRedigering.ts. */
  prov: {
    forslag: { byte: { fran: string; till: string; fore: string; efter: string } | null; falt: string; blocket: boolean; facebook: boolean; tradera: boolean };
    senaste: ProvRedigering | null;
  } | null;
  /** Publiceringen mot Tradera i sin helhet: länken, felet, vem som godkände. */
  tradera: TraderaPublication | null;
  /** Publiceringen mot Blocket: länken, torrkörningsflaggan och robotens steg. */
  blocket: BlocketPublication | null;
  /** Äldre annonser som ligger kvar efter en omläggning, för att en köpare skrivit till dem. */
  kvarlamnadeAnnonser?: KvarlamnadAnnons[];
  /** Säljarens postnummer, det Blocket-annonsen läggs på, och var det kom ifrån. Null = saknas. */
  postnummer: string | null;
  postnummerKalla: "jobb" | "konto" | null;
  /** Annonsen färdig att lägga på Blocket för hand. Null = säljaren har inte tryckt "Sälj med Loopa". */
  blocketPaket: BlocketPaket | null;
  /** Vad "Godkänn och lägg ut" skulle göra just nu, kanal för kanal. Läst ur serverns miljö. */
  kanaler: ChannelPlan[];
  /** Facebook-kanalerna: Marketplace-posten och varje grupp-inlägg. */
  facebook: FacebookListingChannels;
  handelser: AnnonsHandelse[];
  matningar: AnnonsMatning[];
  ordrarRader: Array<{
    id: string;
    reference: string;
    status: string;
    priceSek: number;
    deliveryFeeSek: number;
    email: string | null;
    createdAt: string;
  }>;
  progress: { stage: string; pct?: number } | null;
  error: string | null;
  /** Annonsgranskarens senaste körning. Saknas från äldre servrar. */
  granskningDetalj?: AnnonsGranskning | null;
}

/** En partners siffror i panelen. Se server/src/adminAnnonser.ts, PartnerSummering. */
export interface PartnerSummering {
  slug: string;
  namn: string;
  /** Hela länken. Saknas från äldre servrar — då byggs den på loopa.nu. */
  lank?: string;
  /** 0 %-avtal. Falskt för en ren spårlänk. Saknas från äldre servrar (då var alla 0 %). */
  utanProvision?: boolean;
  besok: number;
  /** Möbler filmade via länken, annons eller ej. Saknas från äldre servrar. */
  filmade?: number;
  annonser: number;
  live: number;
  salda: number;
  saltVarde: number;
}

export interface AdminAnnonser {
  rader: AdminAnnonsRad[];
  /** Saknas från äldre servrar. */
  partners?: PartnerSummering[];
  summering: {
    antal: number;
    vantar: number;
    live: number;
    salda: number;
    utanAnnons: number;
    varde: number;
    visningar: number;
    klick: number;
    medianDagarTillSald: number | null;
  };
}

/** Ändringen panelen skickar. Utelämnat fält = rör inte; null = sätt till tomt. */
export interface AnnonsAndring {
  falt?: Record<string, string | number | null>;
  prisNu?: number;
  /** Säljarens postnummer, fem siffror i valfri form. Null tömmer det. */
  postnummer?: string | null;
  ladder?: { startPrice: number; floorPrice: number; weeklyDropPct?: number };
  /** "Ändrat för hand": kanalen har satts till stegens pris av en människa. Skriver kanalens kvitto. */
  kanalPris?: { kanal: "tradera" | "blocket" };
  /** `godkann` lägger ut möbeln i Butiken OCH på Tradera. `publicera` är bara butiken. */
  lage?: "godkann" | "publicera" | "ta-ner" | "sald" | "levererad" | "returnerad" | "slapp";
  kanal?: "butik" | "tradera";
  /** Kastar alla rättelser. Skilt från att sätta fälten till null — se server/src/adminAnnonser.ts. */
  aterstall?: boolean;
  /** Enskilda fält som ska följa besiktningen igen. Resten av rättelserna står kvar. */
  aterstallFalt?: string[];
}

// ---- Tradera-posten (GET /api/admin/tradera-post) ----

export type TraderaPostKind = "sald" | "betald" | "fraga" | "bud" | "osald" | "ovrigt";

/** Ett Tradera-mejl som bevakaren läst, och vad den gjorde. Se server/src/integrations/tradera/mailwatch.ts. */
export interface TraderaPost {
  id: string;
  kind: TraderaPostKind;
  subject: string;
  receivedAt: string;
  itemId: number | null;
  title: string | null;
  amountSek: number | null;
  alias: string | null;
  excerpt: string;
  url: string | null;
  loopaId: string | null;
  outcome: "sald" | "redan-sald" | "okand-annons" | "noterad" | "betald" | "betald-fel" | "upplagd-igen";
  outcomeNote: string | null;
  handledAt: string | null;
  seenAt: string;
  /** Ordern ett "Betalt objekt"-mejl blev. */
  order?: {
    id: string;
    reference: string;
    kopare: { namn: string | null; telefon: string | null; email: string | null; adress: string | null };
    sms: string;
    mejl: string;
    fraktLank: string;
  } | null;
}

export interface TraderaPostStatus {
  configured: boolean;
  missing: string[];
  account: string | null;
  pollMinutes: number;
  lastPollAt: string | null;
  lastError: string | null;
  ohanterade: number;
  /** Hur fraktlänken når Tradera-köparen. Saknas mot äldre servrar. */
  sms?: { provider: "46elks" | "file" | "none"; dryrun: boolean; saldoKr?: number | null; saldoGrans?: number };
  email?: string;
}

export interface TraderaPosten {
  poster: TraderaPost[];
  status: TraderaPostStatus;
  /** Bara med i svaret på en manuell hämtning. */
  resultat?: { fetched: number; nya: number; salda: number; fragor: number; error: string | null };
}

// ---- publik annons (GET /api/cards/:loopaId) ----

/**
 * Skadan som den står på ett publikt kort: platsen, allvaret och beskrivningen — inte bevisbilderna
 * och inte säljarens granskningsläge. Ett eget, smalare snitt av `Damage`, så vyn kan rita både det
 * inloggade kortet och det publika ur samma props.
 */
export type CardDamage = Pick<
  Damage,
  "id" | "type" | "part" | "semanticLocation" | "severity" | "impact" | "description"
> & {
  /**
   * Bildrutan skadan syns i, med markeringen och bildens mått.
   *
   * Null när inspektionen inte lämnade någon bevisruta — anmärkningen står kvar i listan ändå, för
   * den är sann även utan foto. Måtten följer med för att markeringen är angiven i ANDELAR: en ruta
   * ritad på en gissad bildproportion pekar ut ett ställe där skadan inte är.
   */
  bild: { url: string; mark: EvidenceMark; width: number; height: number } | null;
};

/** Priset som kortet visar det. `PriceEstimate` passar in här som den är. */
export interface CardPrice {
  status: "ok" | "no_data" | "unavailable";
  low: number | null;
  default: number | null;
  high: number | null;
  currency: "SEK";
  damageDeduction: number | null;
  unavailableReason: string | null;
}

/** Allt kortvyn ritar. Byggs antingen ur ett eget ConditionResult eller ur ett publikt kort. */
/**
 * Annonstexten som block — samma form som servern bygger Tradera-annonsen av (server/src/adContent.ts).
 * Säljarens vy ritar blocken under "Beskrivning", så att det som står där är det som står på Tradera.
 */
export type AdBlock =
  | { kind: "paragraph"; runs: Array<{ text: string; strong?: boolean }> }
  | { kind: "list"; ordered: boolean; items: string[] };

export interface AdText {
  blocks: AdBlock[];
  /** Sant när annonsen ligger ute (Tradera eller Blocket); falskt när texten är det som skulle gå upp. */
  published: boolean;
  /**
   * Går annonsen att ändra härifrån? På en publicerad annons bara när ändringar förs ut till
   * marknadsplatserna (server: ANNONS_UPPDATERING). Saknas i svar från äldre servrar = !published.
   */
  redigerbar?: boolean;
}

export interface ListingViewData {
  card: GeneratedListing;
  identity: FurnitureIdentity | null;
  grade: GradeExplanation | null;
  price: CardPrice | null;
  damages: CardDamage[];
  /** Hur många vyer besiktningen såg. Bildrutorna själva är aldrig publika. */
  imageCount: number;
  reviewed: boolean;
  productImage: ProductImage | null;
  /** Möbeln som säljs, mot vitt. Går före produktbilden — se ListingView. */
  cover: CardCover | null;
  /**
   * Annonsens galleri: möbeln från flera håll, alla urklippta, omslaget först.
   *
   * Adresserna är räknade av servern (publicCard.ts) ur exakt den lista porten prövar mot. Vyn får
   * alltså aldrig bygga en adress själv ur ett antal — en enda underkänd vinkel hade då gjort varje
   * följande bild till en trasig ruta.
   *
   * Tom eller utelämnad betyder "bara omslaget", vilket är normalfallet för äldre annonser. Vyn
   * visar då `cover` precis som förut, utan bläddring.
   *
   * Valfri, för att säljarens eget kort ritas ur ett jobbsvar som inte bär fältet.
   */
  bilder?: Array<{ url: string; kind: "cutout" }>;
}

/** Svaret från GET /api/cards/:loopaId — annonsen som vem som helst med ID:t kan läsa. */
export interface PublicCard extends ListingViewData {
  loopaId: string;
  createdAt: string;
  tradera: { status: string; url: string | null } | null;
}

/**
 * Vad ett chattsvar står på.
 *
 * `card` = det står på annonsen. `general` = allmän möbelkunskap som INTE är besiktad för just
 * den här möbeln. Skillnaden skrivs ut i chatten: ett kort vars svar inte går att skilja åt är
 * tillbaka på att vara ett påstående. Se server/src/cardChat.ts.
 */
export type AnswerSource = "card" | "general" | "unknown";

/** Svaret från POST /api/cards/:loopaId/chat. */
export interface CardAnswer {
  answer: string;
  source: AnswerSource;
}

// ---- debug trace (GET /api/jobs/:id/debug) ----

export interface CallMeta {
  purpose: string;
  tokensUsed: number;
  cached: boolean;
  modelUsed: string;
  latencyMs: number;
}

export interface PartInspection {
  part: string;
  visible: boolean;
  defectsFound: number;
}

export interface DebugTrace {
  jobId: string;
  defectFamiliesChecked: DamageType[];
  rawDefects: Damage[];
  partsInspected?: PartInspection[];
  /** Post-verification, pre-dedup — what dedupeDamages actually received. */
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

// ---- orderpanelen (GET /api/admin/ordrar) ----

/** En tid: köparens önskemål eller den bokade. Samma form som serverns OrderSlot. */
export interface AdminOrderSlot {
  date: string;
  window: string;
}

export interface AdminOrderHandelse {
  at: string;
  status: string | null;
  note: string;
  actor: "buyer" | "admin" | "system";
  publik: boolean;
}

/**
 * En order som den står i panelen.
 *
 * `attGora` är radens hela existensberättigande: den säger vad VI ska göra härnäst, skrivet som en
 * uppmaning. Är den null ligger bollen hos köparen eller ingen alls.
 */
export interface AdminOrderRad {
  id: string;
  reference: string;
  productId: string;
  titel: string;
  status: "pending" | "paid" | "booking" | "scheduled" | "delivered" | "cancel_requested" | "return_requested" | "returned" | "cancelled";
  attGora: string | null;
  priceSek: number;
  deliveryFeeSek: number;
  postalCode: string | null;
  deliveryZone: string | null;
  requestedSlots: AdminOrderSlot[];
  deliveryDate: string | null;
  deliveryWindow: string | null;
  buyerEmail: string | null;
  sellerEmail: string | null;
  createdAt: string;
  updatedAt: string;
  vantatTimmar: number | null;
  /** Var köpet skedde. Se server/src/adminOrdrar.ts. */
  kanal?: "butik" | "tradera";
  /** Tradera-köparen ur orderspecifikationen. */
  kopare?: AdminOrderPart | null;
  tradera?: AdminTraderaOrder | null;
  /** Fraktlänken köparen fick i SMS:et. */
  fraktLank?: string | null;
  /** Fritextadress som köparen bett oss granska på fraktsidan. */
  adressGranskning?: { text: string; status: "vantar" | "godkand" | "avvisad"; at: string; hanteradAt?: string | null } | null;
}

export interface AdminOrderPart {
  alias: string | null;
  namn: string | null;
  adress: string | null;
  postnummer: string | null;
  ort: string | null;
  email: string | null;
  telefon: string | null;
}

export interface AdminTraderaOrder {
  ordernummer: string;
  itemId: number | null;
  purchaseOrderId: string | null;
  jobId: string | null;
  jobOwnerId: string | null;
  saljare: AdminOrderPart;
  totaltSek: number | null;
  betalmetod: string | null;
  betaldAt: string;
}

export interface AdminOrderDetalj extends AdminOrderRad {
  handelser: AdminOrderHandelse[];
  loopaId: string | null;
}

export interface AdminOrdrar {
  rader: AdminOrderRad[];
  summering: {
    antal: number;
    attGora: number;
    betalda: number;
    bokade: number;
    levererade: number;
    omsattning: number;
  };
}

/**
 * En efterlysning som adminpanelen läser den. Se server/src/efterlysning/admin.ts.
 *
 * `originalText` står först i vyn och inte `summary`: sammanfattningen är vad TOLKNINGEN förstod,
 * meningen är vad personen faktiskt bad om, och matchningen sker för hand mot den senare.
 */
export interface AdminEfterlysning {
  id: string;
  state: "active" | "paused" | "fulfilled" | "expired";
  originalText: string | null;
  summary: string;
  epost: string | null;
  konto: boolean;
  varifran: string | null;
  fragor: { field: string; question: string; answer: string | null }[];
  filter: Record<string, unknown>;
  styleTags: string[];
  note: string | null;
  skapad: string;
  tipsade: string[];
}

/** En möbel panelen föreslår för en efterlysning. Ett förslag — knappen sitter hos människan. */
export interface EfterlysningKandidat {
  id: string;
  titel: string;
  marke: string | null;
  pris: number | null;
  bild: string | null;
  skick: string | null;
  kalla: string;
  lank: string;
  tipsad: boolean;
}

/** Vad panelen kan göra med en order. Se server/src/adminOrdrar.ts. */
export interface OrderAtgard {
  gor: "boka" | "levererad" | "anteckna" | "skicka-fraktlank" | "godkann-adress" | "avvisa-adress";
  adress?: string;
  postnummer?: string;
  ort?: string;
  datum?: string;
  tid?: string;
  text?: string;
  publik?: boolean;
}

// ---------------------------------------------------------------------------
// Datafliken — server/src/data/dataset.ts
// ---------------------------------------------------------------------------

/**
 * Ett fält som ett par: vad AI:n sa, och vad människan gjorde av det.
 *
 * `manniskanSa` null betyder ORÖRT, inte "höll med". Skillnaden bärs hela vägen från servern och får
 * inte plattas till i klienten — se server/src/data/dataset.ts.
 */
export interface DataFalt {
  falt: string;
  aiSa: string | null;
  manniskanSa: string | null;
  konfidens: string | null;
  kalla: string | null;
}

export interface DataRattelse {
  at: string;
  jobId: string;
  omrade: "identitet" | "skick" | "betyg" | "pris" | "annons";
  falt: string;
  fyndId: string | null;
  aiSa: string | null;
  manniskanSa: string | null;
  kalla: "saljare" | "admin" | "granskning";
  notis: string | null;
}

export interface DataFynd {
  id: string;
  typ: string;
  del: string;
  position: string;
  allvarlighet: string;
  paverkan: string;
  beskrivning: string;
  bilder: Array<{ imageId: string; viewLabel: string | null; cropPath: string | null }>;
  konfidens: number;
  granskning: string;
  granskningSkal: string;
  saljarenSa: "stämmer" | "stämmer inte" | "rättade" | null;
  saljarenLaTill: boolean;
  rattelser: DataRattelse[];
}

export interface DataObjekt {
  id: string;
  jobId: string;
  loopaId: string;
  createdAt: string;
  ownerId: string | null;
  ownerEmail: string | null;
  titel: string;
  lage: string;
  bildUrl: string | null;
  identitet: {
    falt: DataFalt[];
    konfidens: string | null;
    konfidensNotis: string | null;
    nyprisSek: number | null;
    nyprisKalla: string | null;
    kandidatRundor: number;
    aiForstaForslag: string | null;
    saljarensVal: string | null;
    identitetRattad: boolean;
  };
  skick: {
    fynd: DataFynd[];
    antalFynd: number;
    bekraftade: number;
    avvisade: number;
    saljarensEgna: number;
    obesvarade: number;
    betyg: string | null;
    betygEtikett: string | null;
    modellensBetyg: string | null;
    betygRattat: boolean;
    fragor: DataFalt[];
    antalBilder: number;
    taeckta: string[];
    saknade: string[];
    taeckning: string | null;
    taeckningNotis: string | null;
    ejSynligaDelar: string[];
  };
  flode: {
    sess: string | null;
    tidTillIntygatMs: number | null;
    perStegMs: Record<string, number>;
    besokta: string[];
    sistaSteg: string | null;
    intygat: boolean;
    fragor: Array<{ at: string; steg: string | null; chatt: string | null; kategori: string | null }>;
    chip: Array<{ at: string; steg: string | null; text: string | null }>;
    berattaPa: boolean;
    enhet: string | null;
    plattform: string | null;
    vy: string | null;
  };
  pris: {
    forslagSek: number | null;
    lagSek: number | null;
    hogSek: number | null;
    konfidens: string | null;
    motorNotis: string | null;
    saljarensStartSek: number | null;
    golvSek: number | null;
    veckoSankningPct: number | null;
    sankningar: Array<{ at: string; fran: number; till: number }>;
    nuSek: number | null;
    slutSek: number | null;
    andelAvNypris: number | null;
    andelAvForslag: number | null;
    prisRattat: boolean;
  };
  distribution: {
    kanaler: Array<{
      kanal: string;
      publiceradAt: string | null;
      visningar: number | null;
      forfragningar: number;
      klick: number;
      notis: string | null;
    }>;
    sidvisningar: number;
    unikaVisningar: number;
    listvisningar: number;
    kassor: number;
    kop: number;
    utgaendeTradera: number;
    perHandelse: Record<string, number>;
    bevakningar: number;
  };
  transaktion: {
    dagarTillForstaForfragan: number | null;
    dagarTillSald: number | null;
    kanal: string | null;
    betalsatt: string | null;
    meddelanden: Array<{ at: string; kanal: string; kategori: string; utdrag: string }>;
    antalMeddelanden: number;
    perKategori: Record<string, number>;
    follIgenom: boolean;
    orsak: string | null;
  };
  leverans: {
    hamtningsdatum: string | null;
    leveransdatum: string | null;
    zon: string | null;
    leveranskostnadSek: number | null;
    kontroll: DataFalt[];
    kopetGodkantAt: string | null;
    tvist: boolean | null;
  };
  rattelser: DataRattelse[];
  luckor: string[];
}

export interface DataTrattSteg {
  steg: string;
  naddeHit: number;
  stannade: number;
  medianMs: number | null;
}

export interface DataSvar {
  objekt: DataObjekt[];
  summering: {
    antal: number;
    medRattelse: number;
    rattelser: number;
    fynd: number;
    bekraftadeFynd: number;
    avvisadeFynd: number;
    egnaFynd: number;
    traffsakerhet: number | null;
    betygRattade: number;
    identitetRattade: number;
    prisRattade: number;
    medianTidTillIntygatMs: number | null;
    salda: number;
    medianDagarTillSald: number | null;
  };
  tratt: DataTrattSteg[];
  avhoppUtanJobb: number;
  /** De avbrutna flödena, ett i taget. Se server/src/data/flode.ts. */
  avhopp: DataAvhopp[];
  /** En rad per säljare, över alla deras flöden. Se server/src/data/dataset.ts. */
  saljare: DataSaljare[];
  /** Fält som inte samlas in än, med skälet. Visas som de är — aldrig som nollor. */
  luckor: Array<{ falt: string; skal: string }>;
}

/**
 * Ett flöde som tog slut utan ett intygat kort.
 *
 * `paborjad` skiljer en påbörjad annons från ett besök: den som öppnade startsidan och stängde den
 * har inte avbrutit något, den som valde märke och började filma har det.
 */
export interface DataAvhopp {
  sess: string;
  uid: string | null;
  jobId: string | null;
  start: string;
  slut: string;
  totaltMs: number;
  sistaSteg: string | null;
  besokta: string[];
  sistaStegMs: number | null;
  paborjad: boolean;
  antalFragor: number;
  enhet: string | null;
  plattform: string | null;
  vy: string | null;
}

/** En säljare, summerad över alla sina flöden och annonser. */
export interface DataSaljare {
  uid: string;
  floden: number;
  paborjade: number;
  intygade: number;
  avbrutna: number;
  perSistaSteg: Record<string, number>;
  /** Flöden där kontot kunde styrkas ur jobbets ägarskap, inte bara påstås av webbläsaren. */
  styrkta: number;
  annonser: number;
  salda: number;
  samtal: number;
  forsta: string | null;
  senaste: string | null;
  enheter: string[];
}

/**
 * Ett samtal i "Hur fungerar det?", ord för ord.
 *
 * Fritext skriven av en människa — den enda i hela datafliken. Se server/src/data/samtal.ts för vad
 * det innebär och varför den ändå sparas.
 */
export interface Samtal {
  id: string;
  sess: string | null;
  uid: string | null;
  chatt: string;
  start: string;
  slut: string;
  turer: Array<{ at: string; steg: string | null; fraga: string; svar: string; fel: boolean }>;
}

/**
 * Ett omdöme om processen, som adminpanelen läser det. Se server/src/feedback.ts.
 *
 * Betyg OCH text är var för sig valfria, och därför båda null-bara: säljaren som bara tryckte på en
 * fyra sa något, och raden ska bära det utan att låtsas att det fanns ord också.
 */
export interface AdminFeedback {
  id: string;
  jobId: string | null;
  loopaId: string | null;
  titel: string | null;
  userId: string;
  epost: string | null;
  betyg: number | null;
  text: string | null;
  skapad: string;
}

/** Feedbacklistan med snittet färdigräknat på servern — det ska vila på alla rader, inte på de visade. */
export interface AdminFeedbackSvar {
  poster: AdminFeedback[];
  snitt: number | null;
  antalBetyg: number;
}

// ---- adminpanelen: utskicket (GET/POST /api/admin/utskick) ----

/** En mottagare i utskickslistan. Adressen är nyckeln; förnamnet är det brevet hälsar med. */
export interface UtskickMottagare {
  epost: string;
  fornamn: string;
  namn: string | null;
  registrerad: string | null;
}

export interface UtskickLista {
  mottagare: UtskickMottagare[];
  /** Avsändaren som mottagaren ser den, t.ex. "Loopa <info@loopa.nu>". */
  avsandare: string;
  /** false = servern saknar SMTP-uppgifter, och då går ingenting att skicka. */
  konfigurerat: boolean;
}

/** Hur det går för utskicket just nu. Pollas medan `pagar` är sant. */
export interface UtskickLage {
  pagar: boolean;
  amne: string | null;
  totalt: number;
  skickade: number;
  fel: number;
  startad: string | null;
  klar: string | null;
  problem: Array<{ epost: string; orsak: string }>;
  /** Satt medan mejlservern strypt utskicket och det väntar. Saknas från äldre servrar. */
  vantarTill?: string | null;
}

// ---- Facebook-distributionen (GET /api/admin/facebook/*) ----
// Speglar server/src/integrations/facebook/types.ts för hand, som resten av filen speglar serverns modell.

export type FacebookSessionStatus = "CONNECTED" | "DISCONNECTED" | "CHECKPOINT" | "RESTRICTED" | "UNKNOWN";
export type FacebookAdsStatus = "ALLOWED" | "LIKELY_ALLOWED" | "UNCLEAR" | "PROHIBITED";
export type FacebookMembershipStatus =
  | "UNKNOWN"
  | "NOT_MEMBER"
  | "JOIN_REQUESTED"
  | "PENDING_APPROVAL"
  | "MEMBER"
  | "QUESTIONS_REQUIRED"
  | "JOIN_REJECTED"
  | "JOIN_BLOCKED"
  | "NEEDS_MANUAL_ACTION";
export type FacebookPublicationStatus = "QUEUED" | "PREPARING" | "WOULD_PUBLISH" | "PUBLISHED" | "FAILED" | "NEEDS_MANUAL_ACTION";
export type FacebookGroupCategory = "FURNITURE_BUY_SELL" | "LOCAL_BUY_SELL" | "SECONDHAND" | "BRAND_COMMUNITY" | "GENERAL" | "OTHER";
export type FacebookWorkerState = "running" | "paused" | "off";

export interface FacebookSessionRecord {
  status: FacebookSessionStatus;
  checkedAt: string;
  url: string | null;
  detail: string;
}

export interface FacebookOperatorProfile {
  displayName: string;
  city: string;
  region: string;
  interests: string;
  businessAffiliation: string;
  defaultJoinReason: string;
}

export interface FacebookSettings {
  operatorProfile: FacebookOperatorProfile;
  discoveryPaused: boolean;
  autoJoinPaused: boolean;
  marketplacePaused: boolean;
  groupPublishingPaused: boolean;
  /** Panelens tak för grupper per annons. Null = miljöns förval. */
  maxGroupsPerListing: number | null;
  /** Panelens tak för grupp-inlägg per dag, totalt. Null = miljöns förval. */
  maxGroupPostsPerDay: number | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface FacebookMembershipQuestion {
  text: string;
  kind: "text" | "choice" | "agree_rules" | "unknown";
  options?: string[];
  answer: string | null;
  answerable: boolean;
  basis: string;
  askedAt: string;
}

export interface FacebookMembershipEvent {
  at: string;
  from: FacebookMembershipStatus;
  to: FacebookMembershipStatus;
  detail: string;
  screenshot?: string | null;
}

export interface FacebookGroup {
  id: string;
  facebookGroupId: string;
  name: string;
  canonicalUrl: string;
  category: FacebookGroupCategory;
  geography: string;
  visibility: "PUBLIC" | "PRIVATE" | "UNKNOWN";
  memberCount: number | null;
  relevanceScore: number;
  activityScore: number;
  rankingReasons: string[];
  rulesText: string | null;
  aboutText: string | null;
  rulesLastCheckedAt: string | null;
  rulesEvidence: string[];
  adsStatus: FacebookAdsStatus;
  composerKind: "post" | "listing" | "none" | null;
  membershipStatus: FacebookMembershipStatus;
  membershipDetail: string | null;
  joinEligible: boolean;
  joinReasons: string[];
  postEligible: boolean;
  postReasons: string[];
  enabledForDistribution: boolean;
  enabledForDistributionSetBy: "auto" | "admin" | null;
  joinAttempts: number;
  joinRequestedAt: string | null;
  joinedAt: string | null;
  membershipLastCheckedAt: string | null;
  lastPostedAt: string | null;
  lastValidatedAt: string | null;
  questions: FacebookMembershipQuestion[];
  history: FacebookMembershipEvent[];
  discoveredVia: string[];
  createdAt: string;
  updatedAt: string;
}

export interface FacebookGroupRow extends FacebookGroup {
  publishedCount: number;
  queuedCount: number;
}

export interface FacebookPublicationStep {
  name: string;
  status: "ok" | "warning" | "error" | "running";
  at: string;
  details?: Record<string, unknown>;
}

export interface FacebookMarketplacePublication {
  listingId: string;
  jobId: string;
  status: FacebookPublicationStatus;
  phase: "before_publish" | "publish_clicked" | "verified" | null;
  attempts: number;
  queuedAt: string;
  attemptedAt: string | null;
  publishedAt: string | null;
  facebookUrl: string | null;
  facebookListingId: string | null;
  /** FACEBOOK_REVIEW = "Säljinlägget granskas" hos Facebook; ADMIN_APPROVAL = gruppens admin ska godkänna. */
  moderation?: "FACEBOOK_REVIEW" | "ADMIN_APPROVAL" | null;
  failureReason: string | null;
  screenshot: string | null;
  contentSnapshot: { title: string; price: number; description: string; category: string; condition: string | null; location: string; imageCount: number; canonicalUrl: string } | null;
  dryRun: boolean;
  steps: FacebookPublicationStep[];
  updatedAt: string;
}

export interface FacebookGroupPublication {
  listingId: string;
  groupId: string;
  jobId: string;
  status: FacebookPublicationStatus;
  phase: "before_publish" | "publish_clicked" | "verified" | null;
  attempts: number;
  queuedAt: string;
  attemptedAt: string | null;
  publishedAt: string | null;
  facebookPostUrl: string | null;
  /** "post" = textinlägg, "listing" = säljinlägg genom Sälj något. Saknas på äldre poster. */
  composer?: "post" | "listing" | "none" | null;
  facebookListingId?: string | null;
  /** FACEBOOK_REVIEW = "Säljinlägget granskas" hos Facebook; ADMIN_APPROVAL = gruppens admin ska godkänna. */
  moderation?: "FACEBOOK_REVIEW" | "ADMIN_APPROVAL" | null;
  failureReason: string | null;
  screenshot: string | null;
  contentSnapshot: { kind?: "post" | "listing"; text: string; title?: string | null; price?: number | null; imageCount: number; canonicalUrl: string } | null;
  dryRun: boolean;
  steps: FacebookPublicationStep[];
  updatedAt: string;
}

export interface FacebookManualAction {
  id: string;
  at: string;
  kind: string;
  reason: string;
  url: string | null;
  screenshot: string | null;
  lastCompletedStep: string | null;
  context: { worker: string; listingId?: string; groupId?: string };
  resolvedAt: string | null;
  resolvedBy: string | null;
}

export interface FacebookEvent {
  at: string;
  worker: string;
  level: "info" | "ok" | "warning" | "error";
  action: string;
  target: string | null;
  detail: string;
}

export interface FacebookOverview {
  enabled: boolean;
  mode: "live" | "mock";
  dryRun: boolean;
  profileDir: string;
  session: FacebookSessionRecord | null;
  browserBusyWith: string | null;
  flags: { autoDiscover: boolean; autoJoin: boolean; marketplaceEnabled: boolean; groupPublishingEnabled: boolean };
  workers: { discovery: FacebookWorkerState; autoJoin: FacebookWorkerState; marketplace: FacebookWorkerState; groupPublishing: FacebookWorkerState };
  settings: FacebookSettings;
  limits: Record<string, number>;
  groups: { discovered: number; validated: number; joinRequested: number; pending: number; member: number; postEligible: number; enabled: number; prohibited: number };
  marketplace: Record<FacebookPublicationStatus, number>;
  groupPosts: Record<FacebookPublicationStatus, number>;
  manualActionsOpen: number;
  lastDiscoveryAt: string | null;
  events: FacebookEvent[];
}

export interface FacebookGroupDetail {
  group: FacebookGroup;
  publications: FacebookGroupPublication[];
  manualActions: FacebookManualAction[];
}

export interface FacebookPublications {
  marketplace: FacebookMarketplacePublication[];
  groups: FacebookGroupPublication[];
  manualActions: FacebookManualAction[];
}

/** Speglar ListingGroupSelection i integrations/facebook/admin.ts. */
export interface FacebookGroupSelection {
  selected: Array<{ id: string; name: string; score: number; reasons: string[] }>;
  skipped: Array<{ id: string; name: string; reason: string }>;
}

/** Facebook-kanalerna på en annons. Speglar ListingChannelStatus i integrations/facebook/admin.ts. */
export interface FacebookListingChannels {
  marketplace: FacebookMarketplacePublication | null;
  groups: FacebookGroupPublication[];
  groupsTotal: number;
  groupsPublished: number;
  groupsWouldPublish: number;
  groupSelection: FacebookGroupSelection | null;
}

export type FacebookRunKind = "session" | "discover" | "sync-memberships" | "validate" | "join" | "recheck" | "queue" | "sweep";

export interface ProvKanalUtfall {
  status: "klar" | "oforandrad" | "torrkord" | "manuell" | "senare" | "fel" | "ej_uppe";
  detalj: string;
  at: string;
}

export interface ProvRedigering {
  status: "pagar" | "klar";
  riktning: "andra" | "angra";
  fran: string;
  till: string;
  startad: string;
  klar: string | null;
  kanaler: Partial<Record<"blocket" | "facebook", ProvKanalUtfall>>;
}

// ---------------------------------------------------------------------------
// Trafiken — speglar server/src/data/besok.ts, TrafikSvar
// ---------------------------------------------------------------------------

export interface TrafikKanalRad {
  kanal: string;
  besok: number;
  medKonto: number;
  nyaKonton: number;
  paborjade: number;
  intygade: number;
  sidorMedian: number;
  /** Andel besök med en enda sida, 0–1. */
  studs: number;
}

export interface TrafikSidRad {
  sida: string;
  visningar: number;
  besok: number;
  ingang: number;
  utgang: number;
  tidMedianMs: number | null;
}

export interface TrafikNyttKonto {
  id: string;
  namn: string | null;
  registrerad: string;
  ungefarligt: boolean;
  kanal: string | null;
  kalla: string | null;
  kampanj: string | null;
  landning: string | null;
  vag: string[];
  intygat: boolean;
}

export interface TrafikSvar {
  dagar: number;
  fran: string;
  summering: {
    besok: number;
    sidvisningar: number;
    nyaKonton: number;
    nyaKontonUtanKalla: number;
    paborjade: number;
    intygade: number;
    flerSidor: number;
    medKonto: number;
    atervandande: number;
  };
  kanaler: TrafikKanalRad[];
  kallor: Array<TrafikKanalRad & { kalla: string }>;
  kampanjer: Array<{ kampanj: string; besok: number; nyaKonton: number; intygade: number }>;
  sidor: TrafikSidRad[];
  overgangar: Array<{ fran: string; till: string; antal: number }>;
  vagar: Array<{ vag: string[]; antal: number }>;
  perDag: Array<{ dag: string; besok: number; nyaKonton: number; intygade: number }>;
  nyaKonton: TrafikNyttKonto[];
  matningSedan: string | null;
}

// ---------------------------------------------------------------------------
// Översikten — speglar server/src/data/oversikt.ts
// ---------------------------------------------------------------------------

export interface Jamforelse {
  nu: number;
  forra: number | null;
}

export interface Oversikt {
  dagar: number;
  fran: string;
  konton: {
    totalt: number;
    nya: Jamforelse;
    aktiva: Jamforelse;
    nyaBorjade: number;
    nyaMedAnnons: number;
    medianDygnTillForstaAnnons: number | null;
    saljare: number;
    saljareFlera: number;
  };
  perVecka: Array<{ vecka: string; nyaKonton: number; nyaAnnonser: number; nyaSaljare: number; salda: number }>;
  kohorter: Array<{ vecka: string; konton: number; inom1: number; inom7: number; inom30: number; flera: number; klar7: boolean; klar30: boolean }>;
  kohorterUtanDatum: number;
  grupper: Array<{ nyckel: GruppNyckel; antal: number; medlemmar: GruppMedlem[] }>;
  kanaler: Array<{ kanal: string; nyaKonton: number; medAnnons: number }>;
  inbjudningar: { lankarDelade: Jamforelse; registrerade: Jamforelse; gavAnnons: number };
  affar: { nyaAnnonser: Jamforelse; uteNu: number; kop: Jamforelse; varde: Jamforelse };
  nyaKontonLista: Array<{
    id: string;
    namn: string;
    registrerad: string;
    kanal: string | null;
    status: "annons" | "borjat" | "inget";
    telefon: string | null;
  }>;
}

// ---------------------------------------------------------------------------
// Resorna — speglar server/src/data/resor.ts
// ---------------------------------------------------------------------------

export interface KartSteg {
  namn: string;
  nadde: number;
  lamnade: number;
  vidare: Array<{ namn: string; antal: number; riktning: "fram" | "bak" }>;
  medianMs: number | null;
  fel: Array<{ namn: string; antal: number }>;
  klick: Array<{ namn: string; antal: number }>;
  felForeAvhopp: Array<{ namn: string; antal: number }>;
  mobil: { nadde: number; lamnade: number };
  dator: { nadde: number; lamnade: number };
}

export interface ResaRad {
  sess: string;
  uid: string | null;
  jobId: string | null;
  start: string;
  slut: string;
  varaktighetMs: number;
  enhet: string | null;
  sistaMikro: string | null;
  iMal: boolean;
  pagar: boolean;
  antalFel: number;
  antalKlick: number;
  sistaFel: string | null;
}

export interface ResorSvar {
  dagar: number;
  fran: string;
  matningSedan: string | null;
  summering: { besok: number; iMal: number; lamnade: number; pagar: number; medFel: number; medianMsTillMal: number | null };
  karta: KartSteg[];
  fel: Array<{ namn: string; antal: number; besok: number; ledTillAvhopp: number }>;
  resor: ResaRad[];
}

export interface ResaPunkt {
  at: string;
  typ: "steg" | "mikro" | "klick" | "fel" | "fraga" | "avhopp" | "intygat" | "konto";
  namn: string;
  steg: string | null;
  varde: number | null;
  detalj: string | null;
}

export interface Resa {
  sess: string;
  uid: string | null;
  jobId: string | null;
  start: string;
  slut: string;
  enhet: string | null;
  plattform: string | null;
  iMal: boolean;
  pagar: boolean;
  punkter: ResaPunkt[];
}

export type GruppNyckel = "nya" | "fastnade" | "aktiva" | "sovande" | "aldrig";

export interface GruppMedlem {
  id: string;
  namn: string;
  epost: string | null;
  telefon: string | null;
  registrerad: string | null;
  senast: string | null;
  annonser: number;
  stannadeVid: string | null;
}

/** Nordstjärnans mål. Se server/src/data/mal.ts. */
export interface Mal {
  matt: "nyaAnnonser" | "nyaSaljare" | "salda";
  perVecka: number | null;
  andradAv: string | null;
  andradAt: string | null;
}

/** En grupp som skickas från datafliken till Utskick, förvald. */
export interface UtskickForval {
  namn: string;
  epost: string[];
}

/** Kundresan: från besöket till utbetalningen. Se server/src/data/kundresa.ts. */
export interface KundresaSteg {
  nyckel: string;
  antal: number;
  forra: number | null;
  medianMs: number | null;
}

export type KundresaUtfall = "lamnade" | "tittade" | "mobler" | "salja" | "annons";

export interface KundresaIngang {
  sida: string;
  besok: number;
  utfall: Record<KundresaUtfall, number>;
  nasta: Array<{ sida: string | null; antal: number }>;
}

export interface KundresaKalla {
  kalla: string;
  besok: number;
  borjade: number;
  fardigaBesok: number;
  annonser: number;
  salda: number;
}

export interface KundresaKanal extends Omit<KundresaKalla, "kalla"> {
  kanal: string;
  forraBesok: number | null;
  forraFardigaBesok: number | null;
  kallor: KundresaKalla[];
}

export interface KundresaKampanj {
  kod: string;
  besok: number;
  borjade: number;
  fardigaBesok: number;
  annonser: number;
  salda: number;
  senast: string | null;
  /** Massproductions-valet för annonserna genom länken. Se server/src/data/kundresa.ts. */
  ersattning: { pengar: number; credits: number; saljare: number; saljareCredits: number };
}

export interface KundresaMatning {
  besok: number;
  utanKalla: number;
  viaLank: number;
  annonser: number;
  annonserOkand: number;
}

/** En kampanjlänk. Se server/src/data/kampanjer.ts. */
export interface Kampanj {
  kod: string;
  namn: string;
  plats: string;
  mal: string;
  skapad: string;
  av: string | null;
  /** Inbyggd samarbetslänk (t.ex. loopa.nu/k/massproduction). Går inte att ta bort. */
  fast?: boolean;
}

export interface Kampanjer {
  kampanjer: Kampanj[];
  platser: Array<{ id: string; namn: string }>;
  mal: Array<{ id: string; namn: string }>;
}

export interface KundresaSida {
  sida: string;
  besok: number;
  medDjup: number;
  djup: { 25: number; 50: number; 75: number; 100: number };
  sektioner: Array<{ namn: string; sedd: number; klick: number }>;
}

export interface KundresaFlodesSteg {
  steg: string;
  nadde: number;
  lamnade: number;
  medianMs: number | null;
  fel: Array<{ namn: string; antal: number }>;
}

export interface KundresaSession {
  sess: string;
  uid: string | null;
  start: string;
  slut: string;
  kanal: string;
  kalla: string;
  enhet: string | null;
  landning: string | null;
  sista: string | null;
  sidor: number;
  sistaSteg: string | null;
  fel: number;
  borjade: boolean;
  intygat: boolean;
  kassa: boolean;
  kop: boolean;
}

export interface Kundresa {
  dagar: number;
  fran: string;
  kanal: string | null;
  enhet: string | null;
  kanaler: string[];
  besoksdel: KundresaSteg[];
  annonsdel: KundresaSteg[];
  ligger: number;
  ko: { vantar: number; aldstaSedan: string | null; medianMs: number | null };
  perKanal: KundresaKanal[];
  perKampanj: KundresaKampanj[];
  matning: KundresaMatning;
  beteende: {
    saljflode: KundresaFlodesSteg[];
    alla: KundresaIngang;
    ingangar: KundresaIngang[];
    sidor: KundresaSida[];
    sessioner: KundresaSession[];
  };
  matningSedan: string | null;
}

export interface KundresaPunkt {
  at: string;
  typ: "landning" | "sida" | "handling" | "klick" | "flode";
  namn: string;
  sida: string | null;
  ms: number | null;
  djup: number | null;
  objekt: string | null;
  flode: ResaPunkt | null;
}

export interface KundresaTidslinje {
  sess: string;
  uid: string | null;
  start: string;
  slut: string;
  kanal: string;
  kalla: string;
  kampanj: string | null;
  enhet: string | null;
  punkter: KundresaPunkt[];
}

/** Vilka som är inne just nu. Se server/src/data/kundresa.ts, `justNu`. */
export interface KundresaLive {
  nu: string;
  minuter: number;
  besokare: number;
  iSaljflodet: number;
  perPlats: Array<{ plats: string; antal: number }>;
  rader: Array<{ sess: string; kanal: string; kalla: string; enhet: string | null; plats: string; sedan: string; senast: string }>;
}

/** Robotarnas dagliga hälsokontroll. Speglar server/src/robotHalsa.ts. */
export type RobotUtfall = "ok" | "varning" | "fel" | "av";

export interface RobotKontroll {
  namn: string;
  utfall: RobotUtfall;
  text: string;
}

export interface RobotRapport {
  kordAt: string;
  sekunder: number;
  utfall: RobotUtfall;
  robotar: Array<{ robot: "blocket" | "tradera" | "facebook" | "epost"; utfall: RobotUtfall; kontroller: RobotKontroll[] }>;
}

export interface RobotHalsaSvar {
  senaste: RobotRapport | null;
  /** Äldst först, högst 30. */
  historik: RobotRapport[];
  pagar: boolean;
}

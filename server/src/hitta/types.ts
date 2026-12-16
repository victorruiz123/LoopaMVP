/**
 * Köpsökningen ("Hitta"): en köpare beskriver vad hen vill ha, tjänsten söker över alla anslutna
 * marknadsplatser och föreslår de bästa kandidaterna.
 *
 * ALLA KÄLLOR TALAR SAMMA SPRÅK. Varje marknadsplats översätter sina egna annonser till `Listing`
 * och tar emot samma `BuySpec`. Allt efter det — sållning, dubbletter, AI-bedömning — vet inte vilken
 * plats en annons kom från. Att lägga till en marknadsplats är därför en fil, inte en omskrivning.
 *
 * `Listing` bär bara det vi faktiskt får veta. Saknas en uppgift är den null, aldrig en gissning: en
 * annons utan frakt är inte en annons med 0 kr i frakt.
 */

export type SourceId =
  | "loopa"
  | "tradera"
  | "blocket"
  | "vinted"
  | "sellpy"
  | "plick"
  | "auctionet"
  | "ebay"
  | "etsy"
  | "facebook"
  | "facebook_grupper";

/** Köparens önskemål, i den form koden och AI-stegen delar. Tolkningen ur fritext görs i ett eget steg. */
export interface BuySpec {
  /** Köparens egna ord, oförändrade. */
  query: string;
  /** Adresser till referensbilder. Bara adresser — bilderna laddas inte ned av sållningen. */
  referenceImageUrls: string[];
  /**
   * Korta söksträngar som en människa skulle skriva hos en marknadsplats (1–4 ord), framtagna av köpprofilen.
   * Utelämnat eller tomt: källorna bygger fraser ur märke, modell och `query`.
   */
  searchPhrases?: string[];
  /** Fri kategori. Ingen fast lista: tjänsten ska gälla alla kategorier. */
  categoryHint: string | null;
  brands: string[];
  models: string[];
  /** Synonymer, stil, färg, material — allt som hjälper att hitta men inte är ett krav. */
  keywords: string[];
  /** Ord som gör en annons ointressant ("defekt", "reservdelar"). Tolkas av koden, ordagrant. */
  excludeWords: string[];
  /** Krav som bara AI-steget kan pröva ("ska vara i original, inte omlackerad"). */
  mustHave: string[];
  minPriceSek: number | null;
  maxPriceSek: number | null;
  /** Tomt = hela landet. */
  regions: string[];
}

export interface Listing {
  /** `<källa>:<annons-id>` — stabil nyckel över körningar. */
  key: string;
  source: SourceId;
  /** Deep link till annonsen hos marknadsplatsen. Köpet sker där. */
  url: string;
  title: string;
  description: string | null;
  priceSek: number | null;
  shippingSek: number | null;
  location: string | null;
  /** Adresser. Hotlänkas; sparas aldrig utan att källans villkor säger att vi får. */
  imageUrls: string[];
  /** Säljarens EGNA uppgift om skicket. Ett påstående, aldrig vårt betyg. */
  sellerCondition: string | null;
  endsAt: string | null;
  listedAt: string | null;
  isAuction: boolean;
}

export interface SourceAdapter {
  id: SourceId;
  label: string;
  /** null = ansluten. Annars en mening om vad som saknas, som visas för den som kör sökningen. */
  missing(): string | null;
  search(spec: BuySpec, signal?: AbortSignal): Promise<Listing[]>;
  /** Egen tidsgräns för en långsam källa. Utelämnad = registrets förval. */
  timeoutMs?: number;
}

export type SourceStatus = "ok" | "ej_ansluten" | "fel" | "tidsgrans";

/** Vad som hände med en källa under en sökning. Visas för köparen: "Genomsökt" och "Ej genomsökt". */
export interface SourceReport {
  id: SourceId;
  label: string;
  status: SourceStatus;
  count: number;
  note: string | null;
  ms: number;
}

export function emptySpec(query = ""): BuySpec {
  return {
    query,
    referenceImageUrls: [],
    categoryHint: null,
    brands: [],
    models: [],
    keywords: [],
    excludeWords: [],
    mustHave: [],
    minPriceSek: null,
    maxPriceSek: null,
    regions: [],
  };
}

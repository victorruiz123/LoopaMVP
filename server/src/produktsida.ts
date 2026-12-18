/**
 * ALLMÄN PRODUKTSIDELÄSNING (2026-12-17) — en och samma läsning för VILKEN butik som helst, med bevis för varje bild.
 *
 * Bakgrund: Sweef fick en egen panelläsare (sidlasare.ts) och det räckte för Sweef. Användaren ville ha ett system som fungerar på alla sidor och ALDRIG ger en bild på fel modell. Mätt på 14 riktiga butiker
 * (IKEA, Mio, Furniturebox, Jotex, Ellos, Bolia, Sofacompany, Soffadirekt, Chilli m.fl.) fanns tre sätt för en generell läsning att gå fel, och de är det här modulen stänger:
 *
 *   1. LISTSIDOR SOM LÄMNAR BILDER. Chillis adress för Helsinki hamnade på kategorin "3 sits soffa", och den gamla läsningen plockade sex bilder på ANDRA soffor (Rossita, Havana, Valencia, Menard) ur sidans
 *      strukturerade data (ItemList). Nu läses bilder bara ur sidans EGEN produkt (Product/ProductGroup utanför varje lista), och en sida som bara är en lista är ingen produktsida (`lista`).
 *   2. FEL SIDA MED RÄTT ADRESS. En omdirigering till en kategori ("2-sits soffor", "3 sits soffa") har inte modellens namn i sin rubrik. Sidans egen rubrik (h1) och produktnamn ska bära modellen.
 *   3. BILDER SOM INTE HÖR TILL PRODUKTEN. Den ritade sidan har även relaterade produkter, tygprover (Bolias färgrutor), inspirationsbilder och reklam. Ur den ritade sidan tas bara bilder som (a) är stora, (b) ligger i
 *      sidans övre del, (c) inte ligger i en länk till en annan sida eller en rad med relaterade produkter, och (d) BÄR BEVIS: modellens namn i bildtexten eller filnamnet, eller samma galleri och samma
 *      storlek som en bild som gör det. En bild utan bevis används aldrig.
 *
 * Allt här är rena funktioner (ingen webbläsare, inget nät), så att varje regel kan prövas mot det riktiga sidmaterial som mättes.
 */

import { basnamn } from "./storlek.js";

const norm = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const ord = (s: string): string => ` ${norm(s)} `;

// --- Strukturerade data -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface LdProdukt {
  namn: string;
  sku: string | null;
  bilder: string[];
}

export interface Strukturerat {
  /** Sidans EGNA produkter: Product, ProductGroup och dess varianter, aldrig något som ligger i en lista med andra produkter. */
  produkter: LdProdukt[];
  /** Sidan är en lista (kategori, sökresultat): strukturerade data har en lista med flera olika produkter och ingen egen produkt. */
  lista: boolean;
  marke: string | null;
  /** Vad sidan gäller: produktnamn, kategori och brödsmulans nivåer. */
  typ: string[];
}

/** JSON-LD-nycklar som pekar på ANDRA produkter än sidans egen (relaterade, liknande, tillbehör). */
const RELATERADE = /^(isRelatedTo|isSimilarTo|isAccessoryOrSparePartFor|isConsumableFor|relatedLink|isVariantOf)$/i;
const PRODUKTTYP = /(^|\s)(Product|ProductGroup|IndividualProduct|ProductModel)(\s|$)/;
const LISTTYP = /(^|\s)(ItemList|CollectionPage|OfferCatalog|SearchResultsPage)(\s|$)/;

const strang = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function bilderUrNod(o: Record<string, unknown>, bas: string): string[] {
  const ut: string[] = [];
  if (!o.image) return ut;
  for (const i of ([] as unknown[]).concat(o.image)) {
    const u = typeof i === "string" ? i : strang((i as { url?: unknown } | null)?.url) ?? strang((i as { contentUrl?: unknown } | null)?.contentUrl);
    if (u) {
      const abs = absUrl(u, bas);
      if (abs) ut.push(abs);
    }
  }
  return ut;
}

export const absUrl = (u: string, bas: string): string => {
  try {
    return new URL(u.replace(/&amp;/g, "&"), bas).href;
  } catch {
    return "";
  }
};

const text = (h: string): string => h.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#?\w+;/g, " ").replace(/\s+/g, " ").trim();

/**
 * Läser sidans JSON-LD. En produkt räknas bara om den inte ligger i en lista (ItemList: kategorisidans produkter, "andra tittade på"): därför kan en kategorisida aldrig lämna andra modellers bilder. Ren funktion.
 */
export function lasStrukturerat(html: string, slutUrl: string): Strukturerat {
  const produkter: LdProdukt[] = [];
  const typ: string[] = [];
  const listnamn = new Set<string>();
  let marke: string | null = null;
  let markeAnnan: string | null = null;
  let listor = 0;
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let json: unknown;
    try {
      json = JSON.parse(m[1]);
    } catch {
      continue; // ogiltig JSON-LD
    }
    const walk = (v: unknown, iLista: boolean, djup: number): void => {
      if (djup > 14) return;
      if (Array.isArray(v)) return v.forEach((x) => walk(x, iLista, djup + 1));
      if (!v || typeof v !== "object") return;
      const o = v as Record<string, unknown>;
      const typer = ([] as unknown[]).concat(o["@type"] ?? []).map(String).join(" ");
      const arBrod = /BreadcrumbList/i.test(typer);
      const arLista = !arBrod && LISTTYP.test(typer);
      const namn = strang(o.name);
      if (arLista) listor++;
      const br = o.brand;
      const brandNamn = br ? (typeof br === "string" ? br : strang((br as { name?: unknown }).name)) : null;
      // Allt med ett namn under en lista (Chillis ListItem utan Product-typ) är en av listans produkter.
      if (iLista && namn && /(^|\s)(ListItem|Product)(\s|$)/.test(typer)) listnamn.add(norm(namn));
      if (PRODUKTTYP.test(typer)) {
        if (iLista) {
          /* listans produkt: räknad ovan, ger inga bilder */
        } else {
          produkter.push({ namn: namn ?? "", sku: strang(o.sku) ?? strang(o.productID) ?? null, bilder: bilderUrNod(o, slutUrl) });
          if (namn) typ.push(namn);
          if (!marke && brandNamn) marke = brandNamn;
        }
      } else if (!markeAnnan && brandNamn) markeAnnan = brandNamn;
      if (typeof o.category === "string" && !iLista) typ.push(o.category);
      // Brödsmulan: nivåerna säger vilken kategori sidan hör till ("Hem > Soffor > Stockholm").
      if (arBrod && Array.isArray(o.itemListElement)) {
        for (const el of o.itemListElement as Array<{ name?: unknown; item?: { name?: unknown } | string }>) {
          const n = typeof el?.name === "string" ? el.name : typeof el?.item === "object" ? el.item?.name : null;
          if (typeof n === "string") typ.push(n);
        }
        return;
      }
      for (const k of Object.keys(o)) {
        if (typeof o[k] !== "object" || !o[k] || RELATERADE.test(k)) continue;
        // Allt under en lista (itemListElement) är listans produkter, inte sidans.
        walk(o[k], iLista || arLista || k === "itemListElement", djup + 1);
      }
    };
    walk(json, false, 0);
  }
  const lista = produkter.length === 0 && listor > 0 && listnamn.size >= 3;
  return {
    produkter: dedupeProdukter(produkter),
    lista,
    marke: marke ?? markeAnnan,
    typ: [...new Set(typ.map((t) => text(t)).filter(Boolean))].slice(0, 12),
  };
}

function dedupeProdukter(p: LdProdukt[]): LdProdukt[] {
  const sett = new Map<string, LdProdukt>();
  for (const x of p) {
    const k = `${x.sku ?? ""}|${norm(x.namn)}|${x.bilder[0] ?? ""}`;
    if (!sett.has(k)) sett.set(k, x);
  }
  return [...sett.values()];
}

// --- Bildernas identitet ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Frågeparametrar som bara styr storlek, format och cache: samma bild i två storlekar är EN bild. */
const STORLEKSPARAM = new Set(["width", "height", "w", "h", "crop", "output", "format", "fm", "fit", "quality", "q", "auto", "store", "image-type", "f", "v", "m", "dpr", "ts", "t", "cb", "cachebust", "cachebusting", "size", "scale"]);

/** Samma bildfil oavsett storleksparametrar. Används för att slå ihop dubbletter ("…153276.jpg?width=1200" och "…?width=1920"). Ren funktion. */
export function bildNyckel(url: string): string {
  try {
    const u = new URL(url);
    const kvar = [...u.searchParams.entries()].filter(([k]) => !STORLEKSPARAM.has(k.toLowerCase())).sort(([a], [b]) => a.localeCompare(b));
    return `${u.hostname}${u.pathname}${kvar.length ? `?${kvar.map(([k, v]) => `${k}=${v}`).join("&")}` : ""}`;
  } catch {
    return url;
  }
}

export function unikaBilder(urls: string[]): string[] {
  const sett = new Set<string>();
  const ut: string[] = [];
  for (const u of urls) {
    const k = bildNyckel(u);
    if (sett.has(k)) continue;
    sett.add(k);
    ut.push(u);
  }
  return ut;
}

// --- Är sidan modellens? -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface Identitetsfakta {
  lista?: boolean;
  produktnamn?: string[];
  rubriker?: string[];
}

/** Står modellens namn (utan storlek) som hela ord i texten? */
const harNamn = (t: string, model: string): boolean => {
  const namn = ord(basnamn(model));
  return namn.trim().length >= 2 && ` ${norm(t)} `.includes(namn);
};

/**
 * Är det här SIDANS EGEN produkt som kortets modell? Sidans egna uppgifter om vad den gäller (produktnamnet i strukturerade data, rubriken h1) ska bära modellens namn. En lista (kategori, sökresultat)
 * är aldrig en produktsida. Säger sidan ingenting om sig själv (varken produktnamn eller rubrik) avgör anroparens övriga kontroller (adress, titel). Ren funktion.
 */
export function sidansIdentitet(model: string, s: Identitetsfakta): { ok: boolean; skal: string } {
  if (s.lista) return { ok: false, skal: "sidan är en lista med flera produkter (kategori eller sökresultat), inte en produktsida" };
  const egna = [...(s.produktnamn ?? []), ...(s.rubriker ?? [])].filter(Boolean);
  if (egna.length === 0) return { ok: true, skal: "sidan säger inget om sig själv (produktnamn och rubrik saknas)" };
  if (egna.some((t) => harNamn(t, model))) return { ok: true, skal: "sidans produktnamn eller rubrik bär modellens namn" };
  return { ok: false, skal: `sidans produktnamn och rubrik (${egna.slice(0, 2).map((t) => `"${t.slice(0, 40)}"`).join(", ")}) nämner inte ${basnamn(model)}` };
}

// --- Galleriet ur den ritade sidan ---------------------------------------------------------------------------------------------------------------------------------------------------------------

/** En bild på den ritade sidan, som webbläsaren ser den (sidlasare.ts samlar in dem). */
export interface DomBild {
  src: string;
  alt: string;
  /** Bildens ritade storlek och plats (px från sidans topp). */
  w: number;
  h: number;
  y: number;
  /** Bildens egen storlek (0 när den inte hunnit laddas, till exempel en dold bild i ett galleri). */
  nw: number;
  /** Adressen i närmaste omslutande länk, om någon (absolut). */
  href: string | null;
  /** Förfäderna närmast först: "li.product-gallery-item", "label.swatch", "section.related-products" … */
  forf: string[];
  /** Är bilden inne i ett formulärelement (en label, en knapp med val)? Då är den ett val (tygprov, färgruta), inte produktens bild. */
  val: boolean;
}

/** Förfäder och klasser som säger att bilden inte är produktens egen: relaterat, rekommenderat, reklam, sidhuvud, tygprov och liknande. */
const FRAMMANDE = /(related|recommend|similar|upsell|up-sell|cross-?sell|also[-_ ]?(?:like|bought|viewed)|you[-_ ]?may|suggest|recent|viewed|bundle|inspir|swatch|campaign|banner|promo|teaser|footer|header|navbar|megamenu|cookie|modal|review|brand-?logo|usp|trust|story|slider-slide|productcard|product-card|card-figure)/i;
const BILD_BORT = /(logo|favicon|sprite|placeholder|spinner|pixel|banner|icon|avatar|\.svg(\?|$)|\.gif(\?|$)|^data:)/i;
const STOR_MIN = 180;
const TOPP_MAX_Y = 1500;

const sokvagUr = (u: string): string => {
  try {
    return new URL(u).pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
};

const arBildfil = (u: string): boolean => /\.(jpe?g|png|webp|avif)(\?|#|$)/i.test(u);

/** Bildtexter som inte säger vad bilden föreställer ("Studio", "Bild nr 2", "Baksida"): en sådan bild i ett galleri hör till galleriets produkt. En bildtext som är ett NAMN gör det inte. */
const ALLMANT = new Set(["studio", "packshot", "front", "framifran", "framsida", "sida", "sidovy", "side", "back", "baksida", "bak", "detalj", "detail", "narbild", "closeup", "close", "up", "bild", "image", "foto", "photo", "vy", "view", "produktbild", "produkt", "product", "galleri", "gallery", "zoom", "nr", "no", "miljobild"]);
const arAllmanText = (alt: string): boolean => norm(alt).split(" ").filter(Boolean).every((w) => ALLMANT.has(w) || /^\d+$/.test(w));

/** Galleriets signatur: förfädernas taggar och klasser utan siffror och slumpvärden. Bilder i samma galleri delar den. */
const signatur = (b: DomBild): string => b.forf.slice(0, 3).map((f) => f.replace(/[0-9]+/g, "").replace(/-?sc-[a-z0-9-]+/gi, "")).join(">");

export interface GalleriVal {
  bilder: string[];
  /** Bildtexten per vald bild, för bevis i valet och i variantkontrollen. */
  texter: Record<string, string>;
  /** Hur många bilder som fick sin plats genom namn och hur många genom att tillhöra samma galleri. */
  genomNamn: number;
  genomGalleri: number;
}

/**
 * Bilderna ur den ritade sidan som får bli kandidater åt modellen. Varje bild ska passera ALLA kontroller:
 *   stor nog; i sidans övre del; inte ett val (tygprov, färgruta); inte i en rad med relaterade produkter eller reklam; inte i en länk till en annan sida (en annan produkts kort);
 *   och BEVIS: modellens namn i bildtexten eller filnamnet — eller samma galleri och samma storlek som en bild som har det OCH en bildtext som inte är ett namn ("Studio", "Bild nr 2", tom). En bild vars bildtext är ett
 *   annat namn ("Elefanten rak") tas aldrig, hur lik den än ligger.
 * Ordningen är sidans egen (första bilden i galleriet först). Ren funktion.
 */
export function galleriUrDom(bilder: DomBild[], model: string, sidUrl: string): GalleriVal {
  const sidsokvag = sokvagUr(sidUrl);
  const godkanda = bilder.filter((b) => {
    if (!/^https?:\/\//i.test(b.src) || BILD_BORT.test(b.src)) return false;
    if (b.w < STOR_MIN || b.h < STOR_MIN || b.y > TOPP_MAX_Y || b.val) return false;
    if (b.forf.some((f) => FRAMMANDE.test(f))) return false;
    if (b.href) {
      const s = sokvagUr(b.href);
      // En länk till en annan sida är en annan produkts kort. En länk till bildens egen stora fil (zoom) eller till samma sida är galleriets.
      if (!arBildfil(b.href) && s !== "" && s !== sidsokvag) return false;
    }
    return true;
  });
  const namnad = (b: DomBild): boolean => harNamn(b.alt, model) || harNamn(decodeURIComponentSafe(sokvagUr(b.src)), model);
  const harNamnBevis = godkanda.filter(namnad);
  const sigMedNamn = new Set(harNamnBevis.map((b) => `${signatur(b)}|${b.w}x${b.h}`));
  const ut: DomBild[] = [];
  let genomNamn = 0;
  let genomGalleri = 0;
  for (const b of godkanda) {
    if (namnad(b)) {
      ut.push(b);
      genomNamn++;
    } else if (sigMedNamn.has(`${signatur(b)}|${b.w}x${b.h}`) && signatur(b) !== "" && arAllmanText(b.alt)) {
      ut.push(b);
      genomGalleri++;
    }
  }
  const unika = unikaBilder(ut.map((b) => b.src));
  const texter: Record<string, string> = {};
  for (const b of ut) if (unika.includes(b.src) && b.alt) texter[b.src] = b.alt;
  return { bilder: unika, texter, genomNamn, genomGalleri };
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

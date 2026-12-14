/**
 * En läsare per marknadsplats: söksidans HTML in, `Listing[]` ut.
 *
 * LÄS DATAN SOM SIDAN SJÄLV BÄR, INTE HTML-ELEMENTEN. Tre av fyra sajter lägger annonserna som
 * strukturerad data i sidan (schema.org JSON-LD hos Blocket, en JSON-prop hos Auctionet, Next.js-data hos
 * Vinted). Den ändras mer sällan än klassnamn och layout. Bara Plick saknar det och läses ur korten.
 * Formen är uppmätt mot riktiga söksidor 2026-12-12, och testerna låser den med minimala kopior av
 * strukturen — inte med sidornas innehåll.
 *
 * EN ANNONS UTAN PRIS ELLER BILD KASTAS INTE. Saknas något blir det null, och sållningen och AI-steget
 * ser att det saknas. Det enda som kastar en annons är att den saknar länk eller rubrik: då finns
 * ingenting att visa eller länka till.
 *
 * LÄSARNA FELAR ÖPPET. Hittas ingen annonslista alls kastas ett fel ("sidan har ändrat form") i stället
 * för att svara tomt — en trasig läsare ska synas som trasig och inte se ut som ett tomt lager.
 */

import type { Listing, SourceId } from "../types.js";
import { WebFetchError } from "./fetcher.js";

// ---------------------------------------------------------------------------
// Gemensamma hjälpare
// ---------------------------------------------------------------------------

export function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

/** "2 254 SEK", "823 kr", "1 234,50 SEK" → heltal i kronor. Annan valuta eller inget tal → null. */
export function parseSek(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = /(\d[\d\s ]*)(?:[.,]\d+)?\s*(?:SEK|kr)\b/i.exec(text);
  if (!m) return null;
  const n = Number(m[1].replace(/[\s ]/g, ""));
  return Number.isFinite(n) ? n : null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function failShape(source: string, what: string): never {
  throw new WebFetchError(`${source}: hittade ${what} i sidan. Sidan kan ha ändrat form — läsaren behöver ses över.`, "format");
}

/** Hela JSON-värdet som börjar vid `start` (en `[` eller `{`), med hänsyn till strängar och escape. */
export function extractBalanced(text: string, start: number): string | null {
  const open = text[start];
  const close = open === "[" ? "]" : open === "{" ? "}" : null;
  if (!close) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === open) depth++;
    else if (ch === close && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Blocket — schema.org JSON-LD (CollectionPage → ItemList → Product)
// ---------------------------------------------------------------------------

const CONDITIONS: Record<string, string> = {
  newcondition: "Ny",
  usedcondition: "Begagnad",
  refurbishedcondition: "Renoverad",
  damagedcondition: "Skadad",
};

function conditionFrom(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  return CONDITIONS[s.split("/").pop()!.toLowerCase()] ?? null;
}

export function parseBlocket(html: string): Listing[] {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)];
  let elements: unknown[] | null = null;
  for (const b of blocks) {
    try {
      const data = JSON.parse(b[1]) as { mainEntity?: { itemListElement?: unknown[] } };
      if (Array.isArray(data.mainEntity?.itemListElement)) {
        elements = data.mainEntity!.itemListElement!;
        break;
      }
    } catch {
      /* ett trasigt block hindrar inte nästa */
    }
  }
  if (!elements) failShape("Blocket", "ingen annonslista (ItemList)");

  const out: Listing[] = [];
  for (const el of elements) {
    const p = ((el as { item?: unknown }).item ?? el) as Record<string, unknown>;
    const url = str(p.url);
    const title = str(p.name);
    const id = url ? /\/item\/(\d+)/.exec(url)?.[1] : null;
    if (!url || !title || !id) continue;

    const offers = (Array.isArray(p.offers) ? p.offers[0] : p.offers) as Record<string, unknown> | undefined;
    const price = Number(offers?.price);
    const currency = str(offers?.priceCurrency);
    const image = Array.isArray(p.image) ? str(p.image[0]) : str(p.image);
    const brand = str((p.brand as { name?: unknown } | undefined)?.name);
    const description = str(p.description);

    out.push({
      key: `blocket:${id}`,
      source: "blocket",
      url,
      title,
      description:
        [brand && !title.toLowerCase().includes(brand.toLowerCase()) ? `Märke: ${brand}` : null, description && description !== title ? description : null]
          .filter(Boolean)
          .join(". ") || null,
      priceSek: Number.isFinite(price) && (!currency || currency === "SEK") ? Math.round(price) : null,
      shippingSek: null,
      location: null,
      imageUrls: image ? [image] : [],
      sellerCondition: conditionFrom(p.itemCondition ?? offers?.itemCondition),
      endsAt: null,
      listedAt: null,
      isAuction: false,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Auctionet — JSON i attributet data-react-root-props-value
// ---------------------------------------------------------------------------

/** "9 tim 36 min", "2 dagar 3 tim", "45 min" → sluttid. Annat → null. */
export function endsAtFromRelative(text: string | null | undefined, now = Date.now()): string | null {
  if (!text) return null;
  const days = /(\d+)\s*(?:dagar|dag|d)\b/i.exec(text)?.[1];
  const hours = /(\d+)\s*(?:timmar|tim|h)\b/i.exec(text)?.[1];
  const mins = /(\d+)\s*(?:minuter|min)\b/i.exec(text)?.[1];
  if (!days && !hours && !mins) return null;
  const ms = (Number(days ?? 0) * 24 * 60 + Number(hours ?? 0) * 60 + Number(mins ?? 0)) * 60_000;
  return new Date(now + ms).toISOString();
}

function findAuctionetItems(node: unknown): Array<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    const first = node[0] as Record<string, unknown> | undefined;
    if (first && typeof first === "object" && "url" in first && "mainImageUrl" in first) return node as Array<Record<string, unknown>>;
    for (const v of node) {
      const r = findAuctionetItems(v);
      if (r) return r;
    }
  } else if (node && typeof node === "object") {
    for (const v of Object.values(node)) {
      const r = findAuctionetItems(v);
      if (r) return r;
    }
  }
  return null;
}

export function parseAuctionet(html: string, now = Date.now()): Listing[] {
  let items: Array<Record<string, unknown>> | null = null;
  for (const m of html.matchAll(/data-react-root-props-value="([^"]*)"/g)) {
    try {
      items = findAuctionetItems(JSON.parse(decodeEntities(m[1])));
    } catch {
      /* nästa */
    }
    if (items) break;
  }
  if (!items) {
    // En söksida utan träffar bär ingen lista alls. Säg det bara om sidan över huvud taget är en söksida.
    if (/data-react-root-props-value=/.test(html)) return [];
    failShape("Auctionet", "ingen annonslista");
  }

  const out: Listing[] = [];
  for (const it of items) {
    const path = str(it.url);
    const id = it.id;
    const rawTitle = str(it.longTitle) ?? str(it.shortTitle);
    if (!path || !rawTitle || id == null) continue;

    const title = decodeEntities(rawTitle).replace(/^\d+\.\s*/, "");
    const images = Array.isArray(it.imageUrls) ? it.imageUrls.map(str).filter((s): s is string => !!s) : [];
    const main = str(it.mainImageUrl);
    const notes = [str(it.amountLabel), str(it.amountTitle)].filter(Boolean).join(". ");

    out.push({
      key: `auctionet:${id}`,
      source: "auctionet",
      url: new URL(path, "https://auctionet.com").href,
      title,
      description: notes ? `${notes} (Auctionet)` : null,
      // Pågående bud i SEK. Annan valuta ger null hellre än ett felaktigt belopp.
      priceSek: parseSek(str(it.amountValue)),
      shippingSek: null,
      location: null,
      imageUrls: images.length ? images : main ? [main] : [],
      sellerCondition: null,
      endsAt: endsAtFromRelative(str(it.auctionEndTime), now),
      listedAt: null,
      isAuction: true,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vinted — Next.js-data (self.__next_f.push) med `"items":[{ productItem: {...} }]`
// ---------------------------------------------------------------------------

function nextFlightText(html: string): string {
  const parts: string[] = [];
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try {
      parts.push(JSON.parse(m[1]) as string);
    } catch {
      /* en trasig bit hindrar inte resten */
    }
  }
  return parts.join("");
}

export function parseVinted(html: string): Listing[] {
  const text = nextFlightText(html);
  let items: Array<Record<string, any>> | null = null;
  let from = 0;
  while (!items) {
    const at = text.indexOf('"items":[', from);
    if (at < 0) break;
    const raw = extractBalanced(text, at + '"items":'.length);
    from = at + 9;
    if (!raw) continue;
    try {
      const arr = JSON.parse(raw) as Array<Record<string, any>>;
      if (arr.length === 0 || arr[0]?.productItem) items = arr;
    } catch {
      /* nästa träff */
    }
  }
  if (!items) failShape("Vinted", "ingen annonslista");

  const out: Listing[] = [];
  for (const el of items) {
    const p = el.productItem as Record<string, any> | undefined;
    const path = str(p?.url);
    const title = str(p?.title);
    if (!p || !path || !title) continue;

    const amount = Number(p.price?.amount);
    const total = Number(p.totalItemPrice?.amount);
    const sek = (p.price?.currencyCode ?? "SEK") === "SEK";
    const photos = Array.isArray(p.photos) ? p.photos.map((x: { url?: unknown }) => str(x?.url)).filter((s: string | null): s is string => !!s) : [];
    const thumb = str(p.thumbnailUrl);
    const brand = str(p.itemBox?.firstLine);

    out.push({
      key: `vinted:${p.id ?? el.id}`,
      source: "vinted",
      url: new URL(path, "https://www.vinted.se").href,
      title,
      description:
        [brand ? `Märke: ${brand}` : null, sek && Number.isFinite(total) ? `Totalt med köparskydd: ${Math.round(total)} kr` : null]
          .filter(Boolean)
          .join(". ") || null,
      priceSek: sek && Number.isFinite(amount) ? Math.round(amount) : null,
      shippingSek: null,
      location: null,
      imageUrls: photos.length ? photos.slice(0, 5) : thumb ? [thumb] : [],
      sellerCondition: str(p.itemBox?.secondLine),
      endsAt: null,
      listedAt: null,
      isAuction: false,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Plick — serverrenderade kort (.listing-card-component)
// ---------------------------------------------------------------------------

export function parsePlick(html: string): Listing[] {
  if (!/id="listing_index"|listing-card-component/.test(html)) failShape("Plick", "inga annonskort eller sökresultat-ram");

  const out: Listing[] = [];
  for (const card of html.split('<div class="listing-card-component">').slice(1)) {
    const href = /listing-card-component__media">\s*<a href="([^"]+)"/.exec(card)?.[1];
    if (!href) continue;
    const img = /<img class="listing-card-component__card-image"[^>]*>/.exec(card)?.[0] ?? "";
    const alt = decodeEntities(/alt="([^"]*)"/.exec(img)?.[1] ?? "").trim();
    const image = /src="([^"]+)"/.exec(img)?.[1] ?? null;
    const brand = decodeEntities(/listing-card-component__title">([^<]*)</.exec(card)?.[1] ?? "").trim();
    const details = decodeEntities(/listing-card-component__details">([^<]*)</.exec(card)?.[1] ?? "").trim();
    const price = decodeEntities(/listing-card-component__price">([^<]*)</.exec(card)?.[1] ?? "").trim();

    const title = (alt.split(/\s+-\s+:?\s*/)[0] || brand).slice(0, 120).trim();
    if (!title) continue;
    const id = /-([A-Za-z0-9]{12,})$/.exec(href)?.[1] ?? href;
    const parts = details.split("·").map((s) => s.trim()).filter(Boolean);

    out.push({
      key: `plick:${id}`,
      source: "plick",
      url: new URL(href, "https://www.plick.se").href,
      title,
      description: [brand ? `Märke: ${brand}` : null, alt && alt !== title ? alt : null, parts.length > 1 ? `Storlek: ${parts[0]}` : null]
        .filter(Boolean)
        .join(". ") || null,
      priceSek: parseSek(price),
      shippingSek: null,
      location: null,
      imageUrls: image ? [image] : [],
      sellerCondition: parts.length ? parts[parts.length - 1] : null,
      endsAt: null,
      listedAt: null,
      isAuction: false,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sellpy — ritad sida: varje kort följs av ett schema.org-Product, utan länk i datan
// ---------------------------------------------------------------------------

/**
 * Sellpys söksida är ett tomt skal tills webbläsaren ritat den (se `render` i sites.ts). I den ritade sidan
 * ligger varje annons som ett `<article>` med länk till `/item/<id>` följt av ett JSON-LD-Product. Produkten
 * saknar adress, så länken parkopplas med datan: det senaste `/item/`-id:t före ett JSON-LD-block hör till det.
 */
export function parseSellpy(html: string): Listing[] {
  const out: Listing[] = [];
  const seen = new Set<string>();
  let lastId: string | null = null;

  for (const m of html.matchAll(/<a [^>]*href="\/item\/([A-Za-z0-9]+)"[^>]*>|<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    if (m[1]) {
      lastId = m[1];
      continue;
    }
    if (!lastId || seen.has(lastId)) continue;
    let p: Record<string, unknown>;
    try {
      p = JSON.parse(m[2]) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (p["@type"] !== "Product") continue;
    const title = str(p.name);
    if (!title) continue;

    const offers = (Array.isArray(p.offers) ? p.offers[0] : p.offers) as Record<string, unknown> | undefined;
    const price = Number(offers?.price);
    const currency = str(offers?.priceCurrency);
    const image = Array.isArray(p.image) ? str(p.image[0]) : str(p.image);
    const brand = str((p.brand as { name?: unknown } | undefined)?.name);

    seen.add(lastId);
    out.push({
      key: `sellpy:${lastId}`,
      source: "sellpy",
      url: `https://www.sellpy.se/item/${lastId}`,
      title,
      description: brand && !title.toLowerCase().includes(brand.toLowerCase()) ? `Märke: ${brand}` : null,
      priceSek: Number.isFinite(price) && (!currency || currency === "SEK") ? Math.round(price) : null,
      shippingSek: null,
      location: null,
      imageUrls: image ? [image] : [],
      sellerCondition: conditionFrom(p.itemCondition ?? offers?.itemCondition),
      endsAt: null,
      listedAt: null,
      isAuction: false,
    });
  }

  // Det oritade skalet är ~10 kB och har inga annonser; en ritad sida utan träffar är mångdubbelt större.
  if (out.length === 0 && html.length < 20_000) failShape("Sellpy", "ingen ritad söksida");
  return out;
}

export type ParserId = Extract<SourceId, "blocket" | "auctionet" | "vinted" | "plick" | "sellpy">;

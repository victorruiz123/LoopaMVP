/**
 * Loopas eget lager som källa.
 *
 * Bara PUBLICERADE varor: utkast är förturens hög och ska inte visas för en vanlig köpare. Skicket vi
 * granskat är det enda "betyg" i hela tjänsten som vi kan stå för, och det följer med i `sellerCondition`
 * bara som text — rangordningen får avgöra hur mycket det väger, listan ska inte låtsas att det är
 * säljarens ord.
 */

import { allProducts } from "../../butik/inventory.js";
import type { Product } from "../../butik/types.js";
import type { Listing, SourceAdapter } from "../types.js";

export function productToListing(p: Product): Listing {
  return {
    key: `loopa:${p.id}`,
    source: "loopa",
    url: `/butik/objekt/${encodeURIComponent(p.id)}`,
    title: p.title,
    description: p.condition?.rationale ?? null,
    priceSek: p.priceSek,
    shippingSek: null,
    location: p.region,
    imageUrls: p.imageUrl ? [p.imageUrl] : [],
    sellerCondition: p.condition ? `Loopa-granskad: ${p.condition.label}` : null,
    endsAt: null,
    listedAt: p.listedAtKnown ? p.listedAt : null,
    isAuction: false,
  };
}

export const loopaSource: SourceAdapter = {
  id: "loopa",
  label: "Loopa",
  missing: () => null,
  async search() {
    const all = await allProducts();
    return all.filter((p) => p.source === "loopa" && p.state === "live").map(productToListing);
  },
};

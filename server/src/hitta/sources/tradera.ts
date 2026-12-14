/**
 * Tradera som källa för köpsökningen: hela Sverige, alla kategorier, sökning även i beskrivningen.
 *
 * ETT ANROP PER SÖKFRAS, OCH ETT TAK PÅ HUR MÅNGA. Traderas anropsgräns för vårt konto är inte känd
 * (utvecklarsidan gick inte att läsa), och tolv anrop per köpare tar slut på en dagskvot på några
 * minuter om den är låg. `HITTA_TRADERA_MAX_CALLS` (förval 3) är bromsen tills gränsen är kontrollerad.
 *
 * Fraserna går från snävast till bredast: märke + modell först, sedan köparens egna ord, sist
 * nyckelorden. Dubbletter mellan fraserna slås ihop på annons-id.
 */

import { searchTraderaWide, traderaSourceEnabled } from "../../integrations/tradera/search.js";
import type { Product } from "../../butik/types.js";
import { phrasesFor } from "../phrases.js";
import type { Listing, SourceAdapter } from "../types.js";

const MAX_CALLS = () => Math.max(1, Number(process.env.HITTA_TRADERA_MAX_CALLS ?? 3));

export { phrasesFor };

export function traderaProductToListing(p: Product): Listing {
  return {
    key: p.id,
    source: "tradera",
    url: p.externalUrl ?? "",
    title: p.title,
    // Traderas sökresultat bär ingen beskrivning. Null, inte tom sträng: AI-steget ska veta att den saknas.
    description: null,
    priceSek: p.priceSek,
    shippingSek: null,
    location: null,
    imageUrls: p.imageUrl ? [p.imageUrl] : [],
    sellerCondition: p.sellerCondition ?? null,
    endsAt: p.auction?.endsAt ?? null,
    listedAt: p.listedAtKnown ? p.listedAt : null,
    isAuction: p.auction?.isAuction ?? false,
  };
}

export const traderaSource: SourceAdapter = {
  id: "tradera",
  label: "Tradera",
  missing: () =>
    traderaSourceEnabled() ? null : "TRADERA_APP_ID och TRADERA_APP_KEY saknas, eller så är TRADERA_SOURCE=0.",
  async search(spec) {
    const found = new Map<string, Listing>();
    // Sekventiellt med flit: parallella anrop mot ett API med okänt tak är ett bra sätt att bli avstängd.
    for (const phrase of phrasesFor(spec).slice(0, MAX_CALLS())) {
      const products = await searchTraderaWide(phrase, {
        minPriceSek: spec.minPriceSek,
        maxPriceSek: spec.maxPriceSek,
      });
      for (const p of products) {
        const l = traderaProductToListing(p);
        if (l.url && !found.has(l.key)) found.set(l.key, l);
      }
    }
    return [...found.values()];
  },
};

/**
 * Marknadsplatserna som läses direkt från webben, med söksidornas adresser (uppmätta 2026-12-12).
 *
 * En ny plats = en adress och en läsare i parsers.ts. Adresserna är söksidor som vilken besökare som
 * helst når; inga interna API-anrop och inga inloggade sidor.
 *
 * `ownerPermission` = Loopas ägare har bekräftat (2026-12-12) att marknadsplatsen tillåtit visning av
 * annonserna från webben. Det återkallas per källa med `HITTA_PERMISSION_<KÄLLA>=0`. Se web/fetcher.ts.
 */

import { createWebSource } from "./source.js";
import { parseAuctionet, parseBlocket, parsePlick, parseSellpy, parseVinted } from "./parsers.js";

const q = encodeURIComponent;

export const blocketWeb = createWebSource({
  id: "blocket",
  label: "Blocket",
  searchUrl: (p) => `https://www.blocket.se/recommerce/forsale/search?q=${q(p)}`,
  parse: parseBlocket,
  ownerPermission: true,
});

export const vintedWeb = createWebSource({
  id: "vinted",
  label: "Vinted",
  searchUrl: (p) => `https://www.vinted.se/catalog?search_text=${q(p)}`,
  parse: parseVinted,
  ownerPermission: true,
});

export const auctionetWeb = createWebSource({
  id: "auctionet",
  label: "Auctionet",
  searchUrl: (p) => `https://auctionet.com/sv/search?q=${q(p)}`,
  parse: (html) => parseAuctionet(html),
  ownerPermission: true,
});

export const plickWeb = createWebSource({
  id: "plick",
  label: "Plick",
  searchUrl: (p) => `https://www.plick.se/produkter?query=${q(p)}`,
  parse: parsePlick,
  ownerPermission: true,
});

/** Sellpys söksida byggs av JavaScript: den ritas i en webbläsare och läses som en besökare ser den. */
export const sellpyWeb = createWebSource({
  id: "sellpy",
  label: "Sellpy",
  searchUrl: (p) => `https://www.sellpy.se/search?query=${q(p)}`,
  parse: parseSellpy,
  render: true,
  ownerPermission: true,
});

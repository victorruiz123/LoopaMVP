/**
 * Facebook Marketplace och Facebook-grupperna som källor. Se browser.ts för spärrarna och parse.ts för tolkningen.
 *
 * GRUPPERNA söks med EN sida: Facebooks egen sökning över inlägg i grupper (`/groups/search/posts`), inte en laddning
 * per grupp. Bara säljinlägg (med pris) kommer med, och förvalet är bara offentliga grupper
 * (`HITTA_FB_PRIVATE_GROUPS=1` tar med privata).
 *
 * En sökfras per källa, den bredaste: varje fras är en sidladdning på en människas konto.
 */

import { phrasesFor } from "../phrases.js";
import type { BuySpec, SourceAdapter } from "../types.js";
import { facebookMissing, readFacebook } from "./browser.js";
import { parseGroupPosts, parseMarketplaceCards, type RawCard, type RawPost } from "./parse.js";

// Skripten körs inne i sidan. De ligger som text så att byggverktyget inte skriver om dem.
const MARKETPLACE_SCRIPT = `(() => Array.from(document.querySelectorAll('a[href*="/marketplace/item/"]')).map((a) => ({
  href: (a.getAttribute("href") || "").split("?")[0],
  text: a.innerText,
  img: a.querySelector("img") ? a.querySelector("img").src : "",
})))()`;

export const GROUP_SCRIPT = `(() => {
  const found = new Map();
  for (const a of document.querySelectorAll('a[href*="/commerce/listing/"]')) {
    const id = ((a.getAttribute("href") || "").match(/\\/commerce\\/listing\\/(\\d+)/) || [])[1];
    if (!id || found.has(id)) continue;
    let el = a;
    while (el && !(el.getAttribute("role") === "article" || (el.parentElement && el.parentElement.getAttribute("role") === "feed"))) el = el.parentElement;
    if (el) found.set(id, el);
  }
  return Array.from(found, ([id, el]) => ({
    id,
    lines: (el.innerText || "").split("\\n").map((l) => l.trim()).filter((l) => l.length > 1 && l !== "Facebook"),
    imgs: Array.from(el.querySelectorAll('img[src*="scontent"]')).map((i) => ({ src: i.src, w: i.width })),
    audience: Array.from(el.querySelectorAll('[aria-label*="Delat med"], [title*="Delat med"], svg title'))
      .map((e) => e.getAttribute("aria-label") || e.getAttribute("title") || e.textContent || "")
      .filter((t) => /delat med|offentlig|privat/i.test(t)),
  }));
})()`;

const CITIES: Record<string, string> = { stockholm: "stockholm", goteborg: "goteborg", "göteborg": "goteborg", malmo: "malmo", "malmö": "malmo", uppsala: "uppsala" };

export function marketplaceUrl(phrase: string, spec: BuySpec): string {
  const city = CITIES[spec.regions[0]?.trim().toLowerCase() ?? ""] ?? "stockholm";
  const q = new URLSearchParams({ query: phrase, exact: "false" });
  if (spec.minPriceSek !== null) q.set("minPrice", String(spec.minPriceSek));
  if (spec.maxPriceSek !== null) q.set("maxPrice", String(spec.maxPriceSek));
  return `https://www.facebook.com/marketplace/${city}/search?${q}`;
}

export const facebookMarketplaceSource: SourceAdapter = {
  id: "facebook",
  label: "Facebook Marketplace",
  timeoutMs: 60_000,
  missing: facebookMissing,
  async search(spec, signal) {
    const phrase = phrasesFor(spec)[0];
    if (!phrase) return [];
    const cards = await readFacebook<RawCard>(marketplaceUrl(phrase, spec), MARKETPLACE_SCRIPT, { scrolls: 3, signal });
    const listings = parseMarketplaceCards(cards);
    if (cards.length > 0 && listings.length === 0) throw new Error("Facebook Marketplace har ändrat form: korten gick inte att tolka.");
    return listings;
  },
};

export const facebookGroupsSource: SourceAdapter = {
  id: "facebook_grupper",
  label: "Facebook-grupper",
  timeoutMs: 75_000,
  missing: facebookMissing,
  async search(spec, signal) {
    const phrase = phrasesFor(spec)[0];
    if (!phrase) return [];
    const url = `https://www.facebook.com/groups/search/posts/?${new URLSearchParams({ q: phrase })}`;
    const posts = await readFacebook<RawPost>(url, GROUP_SCRIPT, { scrolls: 14, signal });
    return parseGroupPosts(posts, { includePrivate: process.env.HITTA_FB_PRIVATE_GROUPS === "1" });
  },
};

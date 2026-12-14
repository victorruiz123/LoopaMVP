/**
 * Sökfraserna en källa frågar efter, snävast först. Delas av alla källor så att Tradera och
 * webbkällorna letar efter samma saker och dubbletterna mellan dem går att slå ihop.
 */

import type { BuySpec } from "./types.js";

export function phrasesFor(spec: BuySpec): string[] {
  const phrases: string[] = [...(spec.searchPhrases ?? []).map((p) => p.trim()).filter(Boolean)];
  const brandModel = [...spec.brands.slice(0, 1), ...spec.models.slice(0, 1)].join(" ").trim();
  if (brandModel) phrases.push(brandModel);
  if (spec.query.trim()) phrases.push(spec.query.trim());
  const keywords = [...spec.brands.slice(0, 1), ...spec.keywords.slice(0, 3)].join(" ").trim();
  if (keywords) phrases.push(keywords);
  return [...new Set(phrases.map((p) => p.replace(/\s+/g, " ")))].filter(Boolean);
}

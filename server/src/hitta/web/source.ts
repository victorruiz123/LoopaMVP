/**
 * En webbkälla: söksidan hämtas, läsaren översätter, resultatet är `Listing[]`.
 *
 * ALLA FRASER FALLER = KÄLLAN FALLER. Går minst en fras igenom returneras det vi fick; faller alla kastas
 * det första felet, så att rapporten säger VARFÖR ("blockerad", "kräver tillstånd", "sidan har ändrat
 * form") i stället för att se ut som en marknadsplats utan träffar.
 *
 * AVSTÄNGNING UTAN OMSTART AV KOD: `HITTA_SOURCE_<KÄLLA>=0` stänger källan (till exempel om en marknadsplats
 * ber oss sluta). Den visas då som ej ansluten, med orsaken.
 */

import { phrasesFor } from "../phrases.js";
import type { BuySpec, Listing, SourceAdapter, SourceId } from "../types.js";
import { fetchPage } from "./fetcher.js";

export interface WebSourceConfig {
  id: SourceId;
  label: string;
  /** Söksidans adress för en fras. Frasen är redan vald; koda den här. */
  searchUrl(phrase: string): string;
  parse(html: string): Listing[];
  /** Så många fraser (= söksidor) vi hämtar per sökning. Förval 2: snävast och bredast. */
  maxPhrases?: number;
  /** Sidan byggs av JavaScript och måste ritas i en webbläsare för att annonserna ska synas. */
  render?: boolean;
  /** Ägaren har bekräftat att marknadsplatsen tillåtit hämtningen. Se web/fetcher.ts. */
  ownerPermission?: boolean;
}

export function createWebSource(cfg: WebSourceConfig): SourceAdapter {
  const switchName = `HITTA_SOURCE_${cfg.id.toUpperCase()}`;
  return {
    id: cfg.id,
    label: cfg.label,
    missing: () => (process.env[switchName] === "0" ? `Avstängd (${switchName}=0).` : null),
    async search(spec: BuySpec, signal?: AbortSignal): Promise<Listing[]> {
      const phrases = phrasesFor(spec).slice(0, cfg.maxPhrases ?? 2);
      if (phrases.length === 0) return [];

      const found = new Map<string, Listing>();
      let firstError: unknown = null;
      let succeeded = 0;
      // Sekventiellt: en hövlig hämtning i taget per värd (se fetcher.ts).
      for (const phrase of phrases) {
        try {
          const html = await fetchPage(cfg.id, cfg.searchUrl(phrase), signal, {
            render: cfg.render,
            ownerPermission: cfg.ownerPermission,
          });
          for (const l of cfg.parse(html)) if (!found.has(l.key)) found.set(l.key, l);
          succeeded++;
        } catch (err) {
          firstError ??= err;
        }
      }
      if (succeeded === 0 && firstError) throw firstError;
      return [...found.values()];
    },
  };
}

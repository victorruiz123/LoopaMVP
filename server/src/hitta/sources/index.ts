/**
 * Källregistret och sökningen över alla källor.
 *
 * ALLA MARKNADSPLATSER STÅR HÄR FRÅN START, även de vi ännu inte har åtkomst till. En källa utan
 * åtkomst är `ej_ansluten` och SYNS som det i rapporten. Det är hela poängen med rapporten: en köpare
 * som får tre träffar ska kunna se om det beror på att marknaden är tom eller på att vi inte sökte
 * på Blocket. Att tyst hoppa över en källa hade sett ut som ett tomt lager.
 *
 * EN KÄLLA SOM FALLER FÄLLER INTE SÖKNINGEN. Varje källa körs parallellt med egen tidsgräns och eget
 * felfång; de andra svarar ändå.
 *
 * EN INTEGRATION ÄR INTE KLAR FÖRRÄN DEN ÄR PROVAD MOT ETT RIKTIGT SVAR. De källor som står som
 * `väntarPåÅtkomst` har ingen sökkod ännu, med flit: vi vet inte deras API, flöde eller regler förrän
 * de skickat dem, och en påhittad koppling hade sett färdig ut utan att vara det.
 */

import type { BuySpec, Listing, SourceAdapter, SourceId, SourceReport } from "../types.js";
import { auctionetWeb, blocketWeb, plickWeb, sellpyWeb, vintedWeb } from "../web/sites.js";
import { loopaSource } from "./loopa.js";
import { traderaSource } from "./tradera.js";
import { facebookGroupsSource, facebookMarketplaceSource } from "../facebook/sources.js";

/**
 * Marknadsplats som ännu inte går att läsa. Byts mot en riktig källa när vägen in är klar.
 * `reason` säger varför, i klartext: det är det som visas för den som kör sökningen.
 */
export function vantarPaAtkomst(id: SourceId, label: string, reason?: string): SourceAdapter {
  return {
    id,
    label,
    missing: () => reason ?? `Väntar på åtkomst från ${label}: API eller flöde, nycklar, anropsgränser och vad vi får lagra.`,
    search: async () => {
      throw new Error(`${label} är inte ansluten ännu.`);
    },
  };
}

export const ALL_SOURCES: SourceAdapter[] = [
  loopaSource,
  traderaSource,
  // Läses direkt från webben (se web/): marknadsplatserna har tillåtit visning därifrån, inte gett något API.
  blocketWeb,
  vintedWeb,
  auctionetWeb,
  plickWeb,
  sellpyWeb,
  vantarPaAtkomst(
    "ebay",
    "eBay",
    "eBay blockerar LoopaBot (403, bot-skydd). Be er kontakt släppa igenom användaragenten, så bygger jag läsaren mot en riktig sida. eBays officiella Browse API är den stabilaste vägen.",
  ),
  vantarPaAtkomst(
    "etsy",
    "Etsy",
    "Etsy blockerar LoopaBot (403, bot-skydd). Be er kontakt släppa igenom användaragenten, så bygger jag läsaren mot en riktig sida.",
  ),
  // Läses i en egen, för hand inloggad webbläsarprofil (se facebook/browser.ts).
  facebookMarketplaceSource,
  facebookGroupsSource,
];

/** Så länge en enskild källa får ta. Därefter går sökningen vidare utan den. */
const SOURCE_TIMEOUT_MS = Number(process.env.HITTA_SOURCE_TIMEOUT_MS ?? 30_000);

export interface SourceRun {
  listings: Listing[];
  reports: SourceReport[];
}

export async function runSources(spec: BuySpec, sources: SourceAdapter[] = ALL_SOURCES): Promise<SourceRun> {
  const results = await Promise.all(sources.map((s) => runOne(s, spec)));
  return {
    listings: results.flatMap((r) => r.listings),
    reports: results.map((r) => r.report),
  };
}

async function runOne(source: SourceAdapter, spec: BuySpec): Promise<{ listings: Listing[]; report: SourceReport }> {
  const started = Date.now();
  const base = { id: source.id, label: source.label };

  const missing = source.missing();
  if (missing) {
    return { listings: [], report: { ...base, status: "ej_ansluten", count: 0, note: missing, ms: 0 } };
  }

  const limit = source.timeoutMs ?? SOURCE_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, limit);
  });

  try {
    const outcome = await Promise.race([source.search(spec, controller.signal), timeout]);
    if (outcome === "timeout") {
      return {
        listings: [],
        report: { ...base, status: "tidsgrans", count: 0, note: `Svarade inte inom ${limit / 1000} s.`, ms: Date.now() - started },
      };
    }
    return { listings: outcome, report: { ...base, status: "ok", count: outcome.length, note: null, ms: Date.now() - started } };
  } catch (err) {
    return {
      listings: [],
      report: { ...base, status: "fel", count: 0, note: err instanceof Error ? err.message : String(err), ms: Date.now() - started },
    };
  } finally {
    clearTimeout(timer);
  }
}

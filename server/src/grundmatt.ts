import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ListingAttribute } from "./types.js";

/**
 * GRUNDMÅTTEN PÅ DET FÄRDIGA KORTET: bredd, djup och höjd (och sitthöjd för en sittmöbel) ska alltid stå under "Måtten".
 *
 * Generatorn (loopa-landing-page-main, `ensureDimensions`) fyller redan i typiska mått rad för rad — men bara på SINA egna
 * attribut. När forskningens rader går före generatorns (annons.ts, `mergeResearchAttributes`) kastas generatorns
 * uppskattningar så fort forskningen hittat något mått alls, och kvar står ett kort som har djup och höjd men ingen
 * bredd. Det var precis vad säljaren såg på en 3-sitssoffa: tre mått, och en ritning som själv hittat på 200 cm.
 *
 * Funktionen här körs därför på det SAMMANSLAGNA kortet, efter att forskningen och generatorn gjort sitt. Den lägger bara
 * till rader som saknas, märker dem `estimated` och skriver dem med "ca", och rör aldrig något som redan står där.
 * Logiken bor på ETT ställe — generatorns — och laddas därifrån: en kopia hade glidit isär.
 *
 * Laddningen är dynamisk med flit, av samma skäl som i listing.ts: en statisk import hade dragit in landningssidans egen
 * TypeScript-uppsättning i serverns typkontroll. Faller laddningen (filen saknas) händer ingenting — kortet blir som förut.
 */
const SHARED = path.resolve(import.meta.dirname, "..", "..", "loopa-landing-page-main", "functions", "api", "_shared");
const SPECS_MODULE = pathToFileURL(path.join(SHARED, "seller-specs.ts")).href;
const TYPICAL_MODULE = pathToFileURL(path.join(SHARED, "seller-typical-dimensions.ts")).href;

interface Ensured {
  attributes: ListingAttribute[];
  basis: string | null;
  added: string[];
  allEstimated: boolean;
}

interface SpecsModule {
  ensureDimensions: (attributes: ListingAttribute[], context: Array<string | null | undefined>, skip?: string[], hints?: ListingAttribute[]) => Ensured;
}
interface TypicalModule {
  estimatedDimensionsNote: (basis: string) => string;
  estimatedRowsNote: (labels: string[], basis: string) => string;
}

let modul: Promise<{ specs: SpecsModule; typical: TypicalModule } | null> | null = null;
const ladda = () =>
  (modul ??= Promise.all([import(SPECS_MODULE), import(TYPICAL_MODULE)]).then(
    ([specs, typical]) => ({ specs: specs as SpecsModule, typical: typical as TypicalModule }),
    (err) => {
      console.warn(`[grundmått] kunde inte ladda generatorns måtthjälp: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    },
  ));

/**
 * Måttyperna forskningen kan hålla tillbaka (`view.heldBack[].type`) → raden de upptar. En typ som hållits tillbaka för att den
 * skiljer sig mellan utförandena får inte fyllas på med en gissning: då ser gissningen ut som svaret på frågan säljaren
 * ännu inte fått ställd.
 */
const RAD_FOR_TYP: Record<string, string> = {
  overall_width: "bredd",
  overall_depth: "djup",
  overall_height: "hojd",
  length: "langd",
  seat_height: "sitthojd",
};

/** Grundmåttets typ → [rad, etikett]. Bara de fem som uppskattas; delmått som armstödshöjd gissas aldrig. */
const HINT_RAD: Record<string, [string, string]> = {
  overall_width: ["bredd", "Bredd"],
  overall_depth: ["djup", "Djup"],
  overall_height: ["hojd", "Höjd"],
  length: ["langd", "Längd"],
  seat_height: ["sitthojd", "Sitthöjd"],
};

/** Mått sökningen själv märkt som uppskattade ({ type: "overall_width", value: 202 }) som rader redo att fylla en lucka. */
const hintRader = (uppskattade: Array<{ type: string; value: number }>): ListingAttribute[] =>
  uppskattade.flatMap((u) => {
    const rad = HINT_RAD[u.type];
    return rad ? [{ key: rad[0], label: rad[1], value: `ca ${u.value} cm`, sourceUrl: null, estimated: true }] : [];
  });

export interface Grundmatt {
  attributes: ListingAttribute[];
  /** Etiketterna på raderna som lades till ("Bredd"). Tom när inget saknades. */
  added: string[];
  basis: string | null;
  /** Inget belagt mått fanns: allt under "Måtten" är uppskattat. */
  allEstimated: boolean;
  /** Noten som hör till uppskattningen — samma mening som generatorn skriver. Null när inget lades till. */
  note: string | null;
}

/** Fyller i de grundmått som saknas. Kastar aldrig; ger tillbaka indata orörd när något går fel eller inget saknas. */
export async function fyllGrundmatt(
  attributes: ListingAttribute[],
  kontext: Array<string | null | undefined>,
  hallnaTillbaka: Iterable<string> = [],
  /** Mått AI-läget självt märkt "uppskattat" i sitt svar. Föredras framför typtabellen när en rad saknas. */
  uppskattade: Array<{ type: string; value: number }> = [],
): Promise<Grundmatt> {
  const orord: Grundmatt = { attributes, added: [], basis: null, allEstimated: false, note: null };
  try {
    const m = await ladda();
    if (!m) return orord;
    const skip = [...hallnaTillbaka].map((t) => RAD_FOR_TYP[t]).filter((r): r is string => !!r);
    const r = m.specs.ensureDimensions(attributes, kontext, skip, hintRader(uppskattade));
    if (r.added.length === 0 || !r.basis) return orord;
    const note = r.allEstimated ? m.typical.estimatedDimensionsNote(r.basis) : m.typical.estimatedRowsNote(r.added, r.basis);
    return { attributes: r.attributes, added: r.added, basis: r.basis, allEstimated: r.allEstimated, note };
  } catch (err) {
    console.warn(`[grundmått] ${err instanceof Error ? err.message : String(err)}`);
    return orord;
  }
}

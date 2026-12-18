/**
 * SISTA UTVÄGEN: ett grovt pris per möbeltyp (2026-12-17).
 *
 * Användaren: "AI:n ska ALLTID lyckas ge något pris. Den ska inte lämna det tomt." Kedjan i estimatePrice (pricing.ts) är: prisminnet → tre rutnätsfrågor → nödfrågan (får inte avstå) → den gamla
 * prismotorn om den är uppsatt → DEN HÄR. Hit kommer vi bara när Googles AI-läge inte gav något läsbart pris alls, eller inte gick att nå (nyckel, dygnstak, nät).
 *
 * TALEN ÄR MINA UPPSKATTNINGAR av vad en vanlig begagnad möbel av typen går för i Sverige, INTE uppmätta och inte hämtade ur någon tjänst. De är med flit försiktiga och breda, märks alltid som
 * `confidence: "low"` och `basis: "kategori"`, och säljaren får veta att det är en grov uppskattning och att de bör jämföra med liknande annonser (se PriceScreen). Priset sparas ALDRIG i prisminnet:
 * nästa gång modellen prissätts försöker vi det riktiga vägen igen. Justera tabellen när riktiga försäljningar finns att mäta mot.
 *
 * Skicket skalar med samma faktorer som rutnätstesterna använder; spannet kring rekommenderat läggs sedan som för alla andra AI-priser (justeraSpann), så att reglaget och gränserna beter sig lika.
 */

import { typfamilj } from "../candidateType.js";
import { PRIS_SKICK, justeraSpann, rundaPris, skickRad, type Prisrad } from "./pris.js";

/** Rekommenderat för "Bra skick", i kronor, per möbelfamilj. `annan` används när typen är okänd eller blandad. */
export const KATEGORIPRIS_BRA: Record<"fatolj" | "soffa" | "stol" | "bord" | "sang" | "annan", number> = {
  fatolj: 1000,
  soffa: 2500,
  stol: 450,
  bord: 1000,
  sang: 1500,
  annan: 700,
};

const SKICK_FAKTOR: Record<(typeof PRIS_SKICK)[number], number> = { Nyskick: 1.35, "Mycket bra skick": 1.15, "Bra skick": 1, "Okej skick": 0.7 };

const SV_NAMN: Record<keyof typeof KATEGORIPRIS_BRA, string> = { fatolj: "fåtölj", soffa: "soffa", stol: "stol", bord: "bord", sang: "säng", annan: "möbel" };

export interface Kategoripris extends Prisrad {
  /** Möbeltypen priset gäller, på svenska ("fåtölj", "möbel"). */
  typ: string;
  skick: (typeof PRIS_SKICK)[number];
}

/** Ett grovt pris för en möbeltyp i ett skick. Ger ALLTID ett pris: okänd typ blir "annan". Ren funktion. */
export function kategoriPris(productType: string | null | undefined, condition: string | null | undefined): Kategoripris {
  const fam = typfamilj(productType ?? "") ?? "annan";
  const skick = skickRad(condition);
  const rek = rundaPris(KATEGORIPRIS_BRA[fam] * SKICK_FAKTOR[skick]);
  // Spannet kring rekommenderat läggs av justeraSpann: det gör "snabb" och "högt" till exakt det andra AI-priser får, utan en andra uppsättning tal att hålla i takt.
  const rad = justeraSpann({ snabb: rek, rekommenderat: rek, hogt: rek * 2 });
  return { ...rad, typ: SV_NAMN[fam], skick };
}

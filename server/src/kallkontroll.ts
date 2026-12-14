import { motsagerTyp, typfamilj } from "./candidateType.js";
import { utanNamn } from "./kategorigrind.js";
import { kravForKandidat, lankFelUtforande } from "./variantgrind.js";

/**
 * Får den här adressen vara KÄLLA för just den här möbeln?
 *
 * 2026-12-12, SoffaDirekt DJURSHOLM: säljaren valde 3-sitssoffan, och varje mått, varje material och omslagsbilden pekade på
 * `/djursholm-fatolj-beige.html` — fåtöljen i samma serie. Alla tre ställen som väljer en sida för en uppgift gjorde det på
 * modellnamnet ensamt ("djursholm" står i adressen), så en annan möbel med samma namn dög. Bredden 112 cm och sittdjupet 58 cm på
 * soffans kort var fåtöljens. Bild- och länkkoden hade redan de här kontrollerna (motsagerTyp, lankFelUtforande); specvägen hade dem inte.
 *
 * Ett FELAKTIGT LÄNKAT svar är värre än ett olänkat: säljaren klickar på "källa" för att kontrollera, och möts av en annan möbel. Därför
 * tas länken bort, inte bara nedgraderas — se verify.ts (`judge`) och annons.ts (`rensaKallor`).
 *
 * Bedömningen läser ADRESSENS SÖKVÄG, inte värdnamnet ("soffadirekt.se" innehåller "soffa" och säger inget om vilken möbel sidan gäller).
 * Säger adressen ingenting om typen eller utförandet är den kvar: tystnad är inget bevis mot sidan, och en ren produktadress
 * som `/p/djursholm/` ska inte förlora sin länk för att den är kort.
 */
export interface Produkt {
  /** Möbeltypen på svenska ("soffa", "fåtölj", "matstol"). Okänd = ingen typkontroll. */
  productType?: string | null;
  /** Utförandet kortet gäller ("3-sits", "3-sits divan"). Bara soffor. */
  utforande?: string | null;
  /** Variantens egen beteckning ("3-sitssoffa, slätt polyestertyg …"): ger utförandet när `utforande` saknas. */
  variant?: string | null;
  brand?: string | null;
  model?: string | null;
}

const sokvag = (url: string): string => {
  try {
    const u = new URL(url);
    try {
      return decodeURIComponent(u.pathname);
    } catch {
      return u.pathname;
    }
  } catch {
    return url;
  }
};

/** Varför adressen INTE får vara källa — på svenska, för loggen — eller null när den duger (eller inget går att säga). */
export function kallaFel(url: string | null | undefined, p: Produkt | null | undefined, titel?: string | null): string | null {
  if (!url || !p) return null;
  const fam = typfamilj(p.productType);
  if (!fam) return null;
  // Märkets och modellens namn är inget bevis om typ: "SoffaDirekt" innehåller "soffa", och det gjorde att en FÅTÖLJ hos SoffaDirekt lästes som både
  // fåtölj och soffa och passerade. Samma regel som lankbilder.ts (utanNamn); sajtens egna namn ligger redan utanför eftersom bara sökvägen läses.
  const text = utanNamn(`${sokvag(url)} ${titel ?? ""}`, [p.brand, p.model]);
  if (motsagerTyp(text, fam)) return "sidan gäller en annan möbeltyp";
  if (fam === "soffa") {
    const krav = p.utforande !== undefined && p.utforande !== null ? p.utforande : kravForKandidat({ productType: p.productType, variant: p.variant, model: p.model });
    if (lankFelUtforande(fam, krav, url, [p.brand, p.model])) return "sidan gäller ett annat utförande";
  }
  return null;
}

/** Länkarna som FÅR vara källa för möbeln, i oförändrad ordning. */
export const gallandeLankar = (urls: string[], p: Produkt | null | undefined): string[] => urls.filter((u) => !kallaFel(u, p));

/**
 * Sista säkerhetsnätet på det färdiga kortet: en rad vars länk gäller en ANNAN möbel mister länken och räknas som obekräftad. Värdet står kvar
 * — det kan vara riktigt för serien — men det får aldrig se ut att vara belagt av en sida om fel möbel. Normalt har verify.ts redan tagit
 * bort dem; det här fångar det som kommer in på andra vägar (sidskörden, generatorns egna rader, ett äldre sparat jobb).
 */
export function rensaKallor<T extends { sourceUrl?: string | null; verified?: boolean; verification?: string }>(rader: T[], p: Produkt | null | undefined): { rader: T[]; rensade: number } {
  let rensade = 0;
  const ut = rader.map((r) => {
    if (!r.sourceUrl || !kallaFel(r.sourceUrl, p)) return r;
    rensade++;
    return { ...r, sourceUrl: null, verified: false, ...(r.verification !== undefined ? { verification: "unverified" } : {}) };
  });
  return { rader: ut, rensade };
}

/**
 * Skick och mått som de står i annonsen till köparen — inte i säljarens egen besiktningsrapport.
 *
 * BESLUT 2026-12-21: annonsen talar inte ner skicket. Inga helhetsomdömen ("tydligt allmänt slitage",
 * "tydligt använd", "normalt slitage"), bara de faktiska skadorna, beskrivna sakligt och lugnt. Skickordet
 * (kanalens dropdown) och skadelistan räcker; en sammanfattande mening ovanpå dem stod dessutom ofta i
 * strid med skickordet ("Mycket bra skick" följt av "tydligt slitage" följt av "inga synliga skador").
 *
 * Det som INTE ändras: varje skada står kvar, och en stor skada kallas aldrig liten.
 */
import type { ListingAttribute, Severity } from "./types.js";

/** Allvarsgraden i skadelistan. Stora skador får ingen etikett alls hellre än en som förminskar dem. */
export const ANNONS_ALLVAR: Record<Severity, string | null> = {
  S1: "liten",
  S2: "mindre",
  S3: null,
  S4: null,
};

/** Generatorns egna omdömen om slitage — de står i skadelistans ställe och säger mindre än den. */
const NEDTALANDE = /slitage|sliten|slitn|bruksskick|bruksspår|nött|nedsutten|tydligt använd|synligt använd|märken efter användning/i;
/** "utan synliga skador/fläckar" — sant bara när besiktningen inte hittade något. */
const INGA_SKADOR = /utan (?:några )?(?:synliga )?(?:skador|fläckar|märken|repor)/i;
/** En mening som räknar upp mått. Måtten har ett eget stycke, och två uppsättningar gick ofta isär. */
const MATTMENING = /(bredd|djup|h[öo]jd|l[äa]ngd|m[åa]tt)[^.!?]*\d|\d+\s*(?:x|×)\s*\d+\s*(?:x|×)\s*\d+/i;

/**
 * Generatorns möbelbeskrivning utan skickomdömen och utan egna mått.
 *
 * Hela meningen faller. Den bär ibland något annat på köpet ("… med avtagbart överdrag"), men en
 * halv mening ihopskarvad med regex läser sämre än en mening mindre.
 */
export function annonsensBeskrivning(text: string | null | undefined, antalSkador: number): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean
    .split(/(?<=[.!?])\s+/)
    .filter((m) => !NEDTALANDE.test(m))
    .filter((m) => !(antalSkador > 0 && INGA_SKADOR.test(m)))
    .filter((m) => !MATTMENING.test(m))
    .join(" ")
    .trim();
}

/** Besiktningens beskrivning av en skada, utan förstärkningsord. "Tydliga veck i tyget" -> "Veck i tyget". */
export function lugnSkadebeskrivning(text: string): string {
  const ut = text
    .replace(/\b(?:tydlig[at]?|klart|väl synlig[at]?|tydligt synlig[at]?)\s+/gi, "")
    .replace(/,?\s*(?:från|efter|av) (?:normal )?användning/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return ut ? ut.charAt(0).toUpperCase() + ut.slice(1) : ut;
}

const DIMENSION = /(m[åa]tt|bredd|djup|h[öo]jd|l[äa]ngd|diameter|dimension|sitth[öo]jd|storlek)/i;
const VIKT = /vikt|weight/i;
/** Ett mått som räknar upp alternativ ("210 cm (eller 152 cm …)") mäter en produktserie, inte möbeln. */
const ALTERNATIV = /\beller\b|beroende p[åa]|\bvarianter?\b|utdragbar|utdragen/i;
const BORD = /\bbord|bordsskiva|matbord/i;

function cmAv(value: string): number | null {
  const m = /(\d+(?:[.,]\d+)?)/.exec(value);
  return m ? Number(m[1].replace(",", ".")) : null;
}

/**
 * Måtten som de kan skrivas ut. Rättar enheten, och stryker mått som inte kan vara möbelns:
 *  - värden som räknar upp alternativ eller handlar om ett bord på en stol (NORDVIKEN, ROSENTORP),
 *  - en parentes som kapats mitt i ("87 cm (för rektangulära utdragbara borde"),
 *  - ett sittdjup större än hela möbelns djup (Mio Nevada: 118 mot 84),
 *  - stolsmått som bara ett bord har (bredd över 80 cm, djup över 100 cm).
 */
export function annonsensMatt(attributes: ListingAttribute[], categorySlug: string | null): ListingAttribute[] {
  const stol = categorySlug === "stolar";
  const fixade = attributes.flatMap((a): ListingAttribute[] => {
    const etikett = `${a.key} ${a.label}`;
    let value = a.value.replace(/\s+/g, " ").trim();
    // "Modell: ." — modelletningen sparade en punkt när den gav upp. Ett värde utan bokstav eller siffra står inte.
    if (!/[\p{L}\p{N}]/u.test(value)) return [];
    const arMatt = DIMENSION.test(etikett);
    const arVikt = VIKT.test(etikett);
    if (!arMatt && !arVikt) return [a];
    if (stol && BORD.test(value)) return [];
    if (ALTERNATIV.test(value)) return [];
    // Kapad eller ofullständig parentes: behåll talet före den.
    if ((value.match(/\(/g) ?? []).length !== (value.match(/\)/g) ?? []).length) value = value.replace(/\s*\(.*$/, "").trim();
    // "185cm" -> "185 cm"; "115" -> "115 cm"; "65" -> "65 kg".
    value = value.replace(/(\d)(cm|mm|kg)\b/gi, "$1 $2");
    if (/^(ca\.? )?\d+(?:[.,]\d+)?$/i.test(value)) value = `${value} ${arVikt ? "kg" : "cm"}`;
    if (!value || !/\d/.test(value)) return [];
    return [{ ...a, value }];
  });

  const varde = (re: RegExp) => {
    const a = fixade.find((x) => re.test(`${x.key} ${x.label}`) && !/sitt|sits|seat|arm/i.test(`${x.key} ${x.label}`));
    return a ? cmAv(a.value) : null;
  };
  const djup = varde(/djup|depth/i);

  return fixade.filter((a) => {
    const etikett = `${a.key} ${a.label}`;
    const tal = cmAv(a.value);
    if (tal === null) return true;
    if (/sittdjup|sitsdjup|seat.?depth/i.test(etikett) && djup !== null && tal >= djup) return false;
    if (stol && /sitt|sits|seat|arm/i.test(etikett) === false) {
      if (/bredd|width/i.test(etikett) && tal > 80) return false;
      if (/djup|depth/i.test(etikett) && tal > 100) return false;
    }
    return true;
  });
}

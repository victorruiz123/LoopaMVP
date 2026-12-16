/**
 * STORLEKEN I MODELLNAMNET (2026-12-12, på säljarens krav).
 *
 * Fältprov: AI-läget föreslog en Bolia Zyl Puff i tre diametrar (Ø70, Ø50 och Ø90 cm) och en soffa finns som 3-sits och 4-sits. Kortet hette bara "Zyl Puff" eller "Djursholm", så säljaren kunde inte
 * se vilken storlek som menades, och två storlekar av samma modell föll ihop till ett kort. Nu skriver AI-läget storleken i förslaget ("Zyl Puff Ø70 cm", "Djursholm 3-sits", "Impulse (Bred)"),
 * och den står kvar i kortets modellnamn hela vägen: kortet, valet, måttfrågan och annonsen.
 *
 * Modellnamnet är samtidigt kortets NYCKEL och det som jämförs med sidtitlar, adresser och bildrader. En sida om Zyl Puff heter inte "Zyl Puff Ø70 cm", så allt som LETAR efter modellen läser
 * `basnamn` (namnet utan storleken). Allt som SKILJER korten åt läser hela namnet.
 *
 * En storleksbeteckning är bara det som skiljer MÅTTEN åt: antal sitsar, diameter, mått i cm, ett storleksord (Bred, Smal, Stor …) i parentes eller sist. Färg, tyg och ben ingår aldrig.
 */

/** Antal sitsar: "3-sits", "3 sits", "2,5-sits", "3-sitssoffa", "3-seater". */
const SITS = String.raw`(?<![\p{L}\p{N}])[1-9](?:[.,]5)?\s*-?\s*(?:sits[\p{L}]*|seaters?|sitzer)(?![\p{L}])`;
/** Diameter: "Ø70 cm", "ø 90", "⌀50cm". */
const DIAMETER = String.raw`[Øø⌀]\s*\d+(?:[.,]\d+)?(?:\s*(?:cm|mm))?(?![\p{L}\p{N}])`;
/** Mått: "70 cm", "140x200", "140 x 200 cm". */
const MATT = String.raw`(?<![\p{L}\p{N}])\d{2,3}(?:[.,]\d+)?\s*(?:cm|mm)(?![\p{L}])|(?<![\p{L}\p{N}])\d{2,3}\s*[x×]\s*\d{2,3}(?:\s*[x×]\s*\d{2,3})?(?:\s*cm)?(?![\p{L}\p{N}])`;
/** En parentes (kommentar eller storlek): se delaStorlek. */
const PARENTES = String.raw`\s*\([^)]*\)`;
/** Storleksord som kan stå sist i namnet ("Impulse Bred"). Aldrig ensamt: ett namn som bara är ett sådant ord behålls. */
const STORLEKSORD = ["bred", "smal", "stor", "liten", "large", "small", "medium", "wide", "narrow", "xxl", "xl", "xs"];
const ORD_SIST = new RegExp(String.raw`\s+(${STORLEKSORD.join("|")})$`, "iu");
const ALLA = new RegExp(`${PARENTES}|${SITS}|${DIAMETER}|${MATT}`, "giu");
const TECKEN = /^[\s,;:/\-–]+|[\s,;:/\-–]+$/g;

/** En beteckning på ett enda sätt, så att "Ø70", "ø 70cm" och "Ø70 cm" blir samma namn och "3 sits" och "3-sitssoffa" blir "3-sits". */
function kanon(del: string): string {
  const t = del.trim();
  const sits = new RegExp(`^${SITS}$`, "iu").exec(t);
  if (sits) return `${/^[1-9](?:[.,]5)?/.exec(t)![0]}-sits`;
  const diam = /^[Øø⌀]\s*(\d+(?:[.,]\d+)?)\s*(cm|mm)?$/iu.exec(t);
  if (diam) return `Ø${diam[1]} ${(diam[2] ?? "cm").toLowerCase()}`;
  const matt = /^(\d{2,3}(?:[.,]\d+)?)\s*(cm|mm)$/iu.exec(t);
  if (matt) return `${matt[1]} ${matt[2].toLowerCase()}`;
  return t.replace(/\s+/g, " ");
}

/** Antal sitsar på ett enda sätt i en löpande text ("3-sitssoffa", "3 sits" → "3-sits"), så att namnet "Djursholm 3-sits" hittas på rubriken "Djursholm 3-sitssoffa". Ren funktion. */
export const kanonSits = (text: string): string => String(text).replace(new RegExp(SITS, "giu"), (m) => `${/^[1-9](?:[.,]5)?/.exec(m)![0]}-sits`);

/** Är texten (till exempel innehållet i en parentes) en storleksbeteckning? "Bred", "Ø70 cm", "3-sits", "140x200". Ren funktion. */
export function arStorleksbeteckning(text: string): boolean {
  const t = String(text).trim();
  if (!t) return false;
  const rest = t
    .replace(new RegExp(`${SITS}|${DIAMETER}|${MATT}`, "giu"), " ")
    .replace(new RegExp(String.raw`(?<![\p{L}])(?:${STORLEKSORD.join("|")})(?![\p{L}])`, "giu"), " ")
    .replace(/[\s,;:/&+\-–]+|(?<![\p{L}])(?:och|eller|and|or)(?![\p{L}])/giu, " ")
    .trim();
  return rest === "";
}

/**
 * Delar ett modellnamn i NAMNET och STORLEKEN: "Zyl Puff Ø70 cm" → { bas: "Zyl Puff", storlek: ["Ø70 cm"] }, "Djursholm 3-sitssoffa" → { bas: "Djursholm", storlek: ["3-sits"] }, "Impulse (Bred)"
 * → { bas: "Impulse", storlek: ["(Bred)"] }, "Impulse Bred" → { bas: "Impulse", storlek: ["Bred"] }. Storleksbeteckningar skrivs på ett enda sätt (kanon). En parentes som inte är en storlek är en
 * kommentar och faller bort. Ett namn som bara består av en beteckning behålls helt som namn. Ren funktion.
 */
export function delaStorlek(model: string): { bas: string; storlek: string[] } {
  const original = String(model).replace(/\s+/g, " ").trim();
  const storlek: string[] = [];
  let bas = original
    .replace(ALLA, (m) => {
      const t = m.trim();
      if (t.startsWith("(")) {
        const inre = t.slice(1, -1).trim();
        if (arStorleksbeteckning(inre)) storlek.push(`(${kanon(inre)})`);
      } else {
        storlek.push(kanon(t));
      }
      return " ";
    })
    .replace(/\s+/g, " ")
    .replace(TECKEN, "");
  for (;;) {
    const m = ORD_SIST.exec(bas);
    if (!m || bas.slice(0, m.index).trim() === "") break;
    storlek.push(m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase());
    bas = bas.slice(0, m.index).trim();
  }
  if (!bas) return { bas: original, storlek: [] };
  return { bas, storlek: [...new Set(storlek)] };
}

/** Modellnamnet utan storleken ("Zyl Puff Ø70 cm" → "Zyl Puff"): det en sidtitel, en adress eller en bildrad nämner. Ett namn utan storlek returneras som det är. Ren funktion. */
export const basnamn = (model: string): string => delaStorlek(model).bas;

/** Namnet med storleken skriven på ett enda sätt: "Djursholm 3 sitssoffa" → "Djursholm 3-sits". `bas` får bytas ut (cleanModelName rensar det först). Ren funktion. */
export function medStorlek(model: string, bas?: string): string {
  const d = delaStorlek(model);
  return [bas ?? d.bas, ...d.storlek].join(" ").trim();
}

/** Har namnet en storleksbeteckning? Ren funktion. */
export const harStorlek = (model: string): boolean => delaStorlek(model).storlek.length > 0;

/** Är de två namnen samma modell i olika (eller samma) storlekar: "Zyl Puff Ø70 cm" och "Zyl Puff Ø50 cm"? Ren funktion. */
export const sammaBasnamn = (a: string, b: string): boolean => basnamn(a).toLowerCase() === basnamn(b).toLowerCase();

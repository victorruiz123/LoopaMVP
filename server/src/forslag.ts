/**
 * Läser ETT förslag ur AI-lägets svar (2026-12-12): vilket modellnamn det egentligen menar, och om svaret säger att modellen är utgången.
 *
 * 1. EN MODELL PER KORT. Svaret skrev "4. STOCKHOLM / STOCKHOLM PREMIUM 3-sitssoffa" och länkade till Premium-sidan. Kortet fick namnet "Stockholm / Stockholm Premium", som ingen butikssida och ingen
 *    bildrad heter, och blev utan bild. Systemet avgör själv vilken av dem det är: förslagets egen länkrad och länkarnas adresser väger tyngst; vid lika vinner det mest specifika namnet (en sida
 *    för "Stockholm Premium" kan inte förväxlas med en sida för "Stockholm", men tvärtom).
 * 2. UTGÅNGEN. Frågan ber AI-läget ange för varje förslag om det är aktuellt eller utgånget, och svaret har en "Status:"-rad. Kortet visar den som ett ärligt besked när ingen bild finns.
 */

import { RUBRIK } from "./variantgrind.js";
import { arStorleksbeteckning, basnamn, kanonSits } from "./storlek.js";

/** Namnet som ord för jämförelse. Antal sitsar skrivs på ett enda sätt, så att "Djursholm 3-sits" hittas på rubriken "Djursholm 3-sitssoffa". */
const ord = (s: string): string => ` ${kanonSits(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim()} `;

/**
 * De namn ett modellfält pekar ut när det står flera: "Stockholm / Stockholm Premium", "A eller B". Ett namn ger en lista med det namnet. En del som BARA är en storlek ("Zyl Puff Ø70 / Ø50 cm",
 * "Djursholm 3-sits eller 4-sits") är samma modell i en annan storlek och får det första namnets modellnamn. Ren funktion.
 */
export function delaModellnamn(namn: string): string[] {
  const sett = new Set<string>();
  const delar = String(namn)
    .split(/\s*(?:\/|\beller\b|\bor\b)\s*/i)
    .map((d) => d.trim())
    .filter(Boolean);
  const forsta = delar[0] ?? "";
  return delar
    .map((d, i) => (i > 0 && arStorleksbeteckning(d) ? `${basnamn(forsta)} ${d}` : d))
    .filter((d) => !sett.has(ord(d)) && !!sett.add(ord(d)));
}

/** Slutet på ett förslag: nästa numrerade rad, rubrik eller tabellrad, eller en rad som bara är fetstilt. Högst tolv rader. */
const NASTA = /^\s*(?:[-*•]\s+)?(?:\d{1,2}\s*[.)\t]|#{1,6}\s|\|)|^\s*\*\*[^*:]+\*\*\s*$/;

/** Raderna under en rubrik som visar att den är ett förslag: Status, Säkerhet, Sannolikhet eller Motivering. */
const FORSLAGSFALT = /^\s*[*_\s•-]*(?:status|säkerhet|sannolikhet|motivering)\b/i;

/**
 * En rubrik utan nummer, punkt eller fetstil: AI-lägets svar kommer ibland som ren text ("Zyl Puff Ø70 cm" på en egen rad, med "Status: Aktuell modell" under), särskilt när förslagen skiljer sig
 * åt i storlek (mätt på Bolias Zyl Puff, 2026-12-12). Kort rad utan kolon, med ett av förslagsfälten inom de tre raderna under.
 */
const arPlainRubrik = (rader: string[], i: number, djup = 1): boolean =>
  rader[i].trim().length > 0 && rader[i].length < 90 && !rader[i].includes(":") && rader.slice(i + 1, i + 1 + djup).some((l) => FORSLAGSFALT.test(l));

/** Raderna som hör till ETT förslag: rubrikraden som nämner namnet, och raderna under den. Tom lista när ingen rubrikrad nämner namnet. Ren funktion. */
export function forslagsblock(answer: string, namn: string): string[] {
  const n = ord(namn);
  if (n.trim().length < 2) return [];
  const rader = String(answer).split("\n");
  let start = rader.findIndex((l) => RUBRIK.test(l) && ord(l).includes(n));
  // Först en rad med förslagsfältet DIREKT under ("Zyl Puff Ø70 cm" / "Status: …"), annars inom tre rader: inledningen ("… sannolikhet Zyl Puff Ø70 cm från Bolia.") ska inte räknas som rubriken.
  if (start < 0) start = rader.findIndex((l, i) => arPlainRubrik(rader, i, 1) && ord(l).includes(n));
  if (start < 0) start = rader.findIndex((l, i) => arPlainRubrik(rader, i, 3) && ord(l).includes(n));
  if (start < 0) return [];
  let slut = Math.min(rader.length, start + 12);
  for (let i = start + 1; i < slut; i++) {
    if (NASTA.test(rader[i]) || arPlainRubrik(rader, i)) {
      slut = i;
      break;
    }
  }
  return rader.slice(start, slut);
}

const sokvag = (u: string): string => {
  try {
    const p = new URL(u).pathname;
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  } catch {
    return "";
  }
};

/**
 * Ett modellnamn som EN modell. Står det ett namn returneras det som det är. Står det flera ("A / B") väljer systemet det som förslagets egna rader och länkar pekar på: en text räknas till det
 * LÄNGSTA av namnen den innehåller (en sida för "Stockholm Premium" är inte en sida för "Stockholm"), länkraden under förslaget väger fyra, övriga rader och adresserna en vardera, och rubrikraden
 * själv räknas inte (den nämner alla). Lika poäng: det längsta namnet. `avvisade`: de andra namnen, som en länk eller bild för det valda namnet inte får tillhöra. Ren funktion.
 */
export function valjEnModell(namn: string, answer: string, links: string[]): { model: string; avvisade: string[] } {
  const delar = delaModellnamn(namn);
  if (delar.length < 2) return { model: String(namn).trim(), avvisade: [] };
  const poang = new Map(delar.map((d) => [d, 0]));
  const tilldela = (text: string, vikt: number) => {
    const t = ord(text);
    const traff = delar.filter((d) => t.includes(ord(d)));
    if (traff.length === 0) return;
    const langst = traff.reduce((a, b) => (ord(b).length > ord(a).length ? b : a));
    poang.set(langst, (poang.get(langst) ?? 0) + vikt);
  };
  // Alla delnamn står på rubrikraden; raderna under är förslagets egna.
  const block = forslagsblock(answer, delar[0]);
  for (const l of block.slice(1)) tilldela(l, /^\s*[*_\s]*(?:länk|link|produktsida)/i.test(l) ? 4 : 1);
  for (const u of links) tilldela(sokvag(u), 1);
  const vald = [...delar].sort((a, b) => (poang.get(b) ?? 0) - (poang.get(a) ?? 0) || ord(b).length - ord(a).length)[0];
  return { model: vald, avvisade: delar.filter((d) => d !== vald) };
}

/**
 * ETT FÖRSLAG = EN MODELL, hela vägen (2026-12-12, på säljarens krav). Frågan till AI-läget förbjuder redan två namn på samma förslag (serpapi/prompts.ts), men skriver svaret ändå "A / B" blir varje
 * namn ett EGET förslag, i den ordning de står, med eget kort och egen bildjakt: "Stockholm" och "Stockholm Premium" har var sin produktsida. Det första namnet är förslagets plats; de andra
 * kommer direkt efter. Den länk förslaget har hör till det namn länkens adress och raderna under rubriken pekar på (valjEnModell), de andra namnen får ingen länk av förslaget.
 *
 * `rader`: förslag 1 först, sedan alternativen i svarets ordning. `rensa`: namnrensningen per namn (cleanModelName). Samma modell två gånger tas en gång. `max` kort totalt: det som inte ryms hamnar i
 * `kapade`, så att deras sidor och bilder ändå inte lånas av ett kort vars namn ingår i deras ("Stockholm" och "Stockholm Premium"). Ren funktion.
 */
export function enModellPerForslag<T extends { model: string; sourceUrl?: string | null }>(
  rader: T[],
  rensa: (namn: string) => string,
  answer: string,
  links: string[],
  max: number,
): { rader: T[]; kapade: string[] } {
  const ut: T[] = [];
  const kapade: string[] = [];
  const sedda = new Set<string>();
  for (const rad of rader) {
    const delar = delaModellnamn(rad.model)
      .map((d) => rensa(d))
      .filter((d) => d.trim() !== "");
    const delat = delar.length > 1;
    const vald = delat ? valjEnModell(delar.join(" / "), answer, links).model : "";
    for (const del of delar) {
      const nyckel = ord(del);
      if (sedda.has(nyckel)) continue;
      sedda.add(nyckel);
      if (ut.length >= max) {
        kapade.push(del);
        continue;
      }
      ut.push({ ...rad, model: del, ...(delat && del !== vald && "sourceUrl" in rad ? { sourceUrl: null } : {}) } as T);
    }
  }
  return { rader: ut, kapade };
}

/**
 * De andra korten vars namn är LÄNGRE och innehåller detta som hela ord ("Stockholm Premium" för "Stockholm"). En källa som nämner ett sådant namn handlar om syskonet, inte om kortet: titeln
 * "Stockholm Premium 3-sits" är ingen bild på Stockholm. Det omvända ("Stockholm" för "Stockholm Premium") kräver redan att titeln säger Premium. Jämförs på namnet UTAN storlek (storlek.ts):
 * "Stockholm 3-sits" och "Stockholm Premium 3-sits" är syskon, "Zyl Puff Ø70 cm" och "Zyl Puff Ø50 cm" är samma modell och inga syskon. Svaret är syskonens namn utan storlek. Ren funktion.
 */
export function langreSyskon(model: string, modeller: string[]): string[] {
  const jag = ord(basnamn(model)).trim();
  if (jag.length < 2) return [];
  const sett = new Set<string>();
  const ut: string[] = [];
  for (const m of modeller) {
    const bas = basnamn(m);
    const o = ord(bas).trim();
    if (o.length > jag.length && ` ${o} `.includes(` ${jag} `) && !sett.has(o)) {
      sett.add(o);
      ut.push(bas);
    }
  }
  return ut;
}

/** Det första syskonnamnet någon av texterna (titel, adress, filnamn) nämner, eller null. Ren funktion. */
export function namnerSyskon(texter: Array<string | null | undefined>, syskon: string[]): string | null {
  if (syskon.length === 0) return null;
  const t = texter.filter((x): x is string => !!x).map((x) => ord(ordAvkodad(x)));
  return syskon.find((s) => t.some((x) => x.includes(ord(s)))) ?? null;
}
const ordAvkodad = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * Säger svaret att modellen är utgången? Ur förslagets "Status:"-rad ("Utgången modell (säljs inte längre …)" / "Aktuell modell (säljs idag)"), annars ur rubrikraden (tabellformen
 * "1⇥NORDVIKEN⇥Aktuell⇥100 %"). Null när svaret inte säger något. Ren funktion.
 */
export function utgangenFor(answer: string, model: string): boolean | null {
  const block = forslagsblock(answer, model);
  if (block.length === 0) return null;
  const statusrad = block.find((l) => /^\s*[*_\s•-]*status\b/i.test(l));
  const text = ord((statusrad ?? block[0]).replace(/^\s*[*_\s•-]*status[*_\s]*:?[*_\s]*/i, "")).trim();
  if (/^(aktuell|saljs idag|finns i sortimentet)/.test(text)) return false;
  if (/(^|\s)(utgangen|utgangna|utgatt|utgangen modell|discontinued|ej langre|inte langre|slutforsald|ur sortiment)(\s|$)/.test(text)) return true;
  if (/(^|\s)aktuell/.test(text)) return false;
  return null;
}

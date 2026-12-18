/**
 * KÄLLSIDORNA PER FÖRSLAG (2026-12-14).
 *
 * SerpApis svar säger för varje förslag vilka källor det bygger på (`text_blocks[..].reference_indexes` in i `references`), och AI-lägets rad "Produktsida: Zyl Puff Ø70 cm på BOLIA" pekar på just
 * den sidan. Förut slogs alla länkar ihop till en lista: fyra storlekar av Bolia Zyl fick då alla Ø50-sidan som källa, och tre av fyra fick ingen bild, fast rätt sida fanns i svaret. Butikens
 * adresser är nummer (…/02-023-35_00119/) och säger inte modellnamnet, så adressen ensam kunde aldrig avgöra vilken sida som hörde till vilket kort.
 *
 * Här läses kopplingen ut (gratis, ur samma svar), och storleken jämförs mot sidans rubrik. Rena funktioner.
 */

import { delaStorlek } from "./storlek.js";

export interface Forslagskalla {
  /** Förslagets rubrik i svaret ("Zyl Puff Ø70 cm", "1. PORTOFINO 3-sitssoffa"). */
  rubrik: string;
  /** Adresserna svaret anger för just det förslaget, den utpekade produktsidan först. */
  lankar: string[];
}

type Nod = Record<string, unknown>;

const rader = (v: unknown): Nod[] => (Array.isArray(v) ? (v.filter((x) => !!x && typeof x === "object") as Nod[]) : []);
const ordet = (n: Nod): string => String(n.snippet ?? n.title ?? n.text ?? "").replace(/\*\*/g, "").trim();
const barn = (n: Nod): Nod[] => [...rader(n.list), ...rader(n.text_blocks), ...rader(n.items)];
/** Rader som beskriver ett förslag ("Status: …") och alltså inte själva är ett. */
const FALT = /^(status|säkerhet|sannolikhet|motivering|länk|produktsida|källa|mått|pris|nypris|utförande|material)\b/i;
const UTPEKAD = /^(länk|produktsida|källa)\b/i;

const giltig = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && !/(^|\.)google\.[a-z.]+$/i.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
};

/** Noden och allt under den: källornas nummer och länkar i löptexten. `utpekade`: det som står på raden "Länk:" / "Produktsida:". */
function samla(n: Nod, referenser: string[], utpekade: string[], ovriga: string[], iUtpekad = false): void {
  const har = iUtpekad || UTPEKAD.test(ordet(n));
  const mal = har ? utpekade : ovriga;
  for (const s of rader(n.snippet_links)) {
    const u = giltig(s.link);
    if (u) mal.push(u);
  }
  for (const i of Array.isArray(n.reference_indexes) ? (n.reference_indexes as unknown[]) : []) {
    const u = typeof i === "number" ? referenser[i] : undefined;
    if (u) mal.push(u);
  }
  for (const b of barn(n)) samla(b, referenser, utpekade, ovriga, har);
}

/**
 * Förslagen i svaret och deras källor. Två former förekommer: en rubrik ("1. PORTOFINO 3-sitssoffa") följd av en lista med fält, eller en lista där varje punkt är ett förslag med fälten under sig.
 * Kan svaret inte läsas så blir listan tom och allt fungerar som förut.
 */
export function forslagskallor(resp: unknown): Forslagskalla[] {
  const r = (resp ?? {}) as Nod;
  const referenser: string[] = [];
  rader(r.references).forEach((ref, i) => {
    const u = giltig(ref.link);
    if (u) referenser[typeof ref.index === "number" ? ref.index : i] = u;
  });
  const ut: Forslagskalla[] = [];
  const lagg = (rubrik: string, utpekade: string[], ovriga: string[]) => {
    // Den utpekade sidan står ofta sist bland sina källor; raderna "Länk:" går ändå före förslagets övriga källor.
    const lankar = [...new Set([...utpekade, ...ovriga])].slice(0, 8);
    if (rubrik && lankar.length) ut.push({ rubrik: rubrik.slice(0, 160), lankar });
  };
  let oppen: { rubrik: string; utpekade: string[]; ovriga: string[] } | null = null;
  const stang = () => {
    if (oppen) lagg(oppen.rubrik, oppen.utpekade, oppen.ovriga);
    oppen = null;
  };
  for (const block of rader(r.text_blocks)) {
    if (block.type === "heading") {
      stang();
      oppen = { rubrik: ordet(block), utpekade: [], ovriga: [] };
      continue;
    }
    if (block.type === "table") continue;
    const punkter = rader(block.list);
    if (punkter.length === 0) {
      if (oppen) samla(block, referenser, oppen.utpekade, oppen.ovriga);
      continue;
    }
    for (const p of punkter) {
      if (barn(p).length > 0 && !FALT.test(ordet(p))) {
        const utpekade: string[] = [];
        const ovriga: string[] = [];
        samla(p, referenser, utpekade, ovriga);
        lagg(ordet(p), utpekade, ovriga);
      } else if (oppen) samla(p, referenser, oppen.utpekade, oppen.ovriga);
    }
  }
  stang();
  return ut;
}

const norm = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const storleksNyckel = (storlek: string[]): string => storlek.map((s) => s.toLowerCase().replace(/[()]/g, "")).sort().join("|");

/**
 * Vilket kort gäller rubriken? Kortet med SAMMA storlek vars namn står i rubriken; nämner rubriken flera kortnamn vinner det längsta ("Stockholm Premium" före "Stockholm").
 * `rubrik` i svaret är den utan storlek, normaliserad.
 */
function kortForRubrik(modeller: string[], rubriken: string): { modell: string; bas: string; rubrik: string } | null {
  const r = delaStorlek(rubriken.replace(/^\s*\d+[.)]\s*/, ""));
  const rubrik = ` ${norm(r.bas)} `;
  let basta: { modell: string; bas: string; rubrik: string } | null = null;
  for (const m of modeller) {
    const d = delaStorlek(m);
    const bas = norm(d.bas);
    if (!bas || storleksNyckel(d.storlek) !== storleksNyckel(r.storlek) || !rubrik.includes(` ${bas} `)) continue;
    if (bas.length > (basta?.bas.length ?? 0)) basta = { modell: m, bas, rubrik };
  }
  return basta;
}

/** Vilka källsidor hör till vilket kort? Ger bara de kort som fick något. */
export function lankarPerKort(modeller: string[], kallor: Forslagskalla[]): Map<string, string[]> {
  const ut = new Map<string, string[]>();
  for (const k of kallor) {
    const t = kortForRubrik(modeller, k.rubrik);
    if (t) ut.set(t.modell, [...new Set([...(ut.get(t.modell) ?? []), ...k.lankar])]);
  }
  return ut;
}

/**
 * Korten vars egen rubrik säger att modellen är en puff ("Zyl Puff Ø50 cm"). Översättningen tar ofta bort ordet ur kortnamnet ("Zyl Ø50 cm"), och då bedömdes bilden som en stol och kunde
 * avvisas. Ordet ska stå direkt efter modellnamnet: "Strandmon fåtölj med pall" är en fåtölj.
 */
export function puffarPerKort(modeller: string[], kallor: Forslagskalla[]): Set<string> {
  const ut = new Set<string>();
  for (const k of kallor) {
    const t = kortForRubrik(modeller, k.rubrik);
    if (t && new RegExp(` ${t.bas} (?:sitt|fot)?(?:puff|puffen|pouf|pouffe|pall) `).test(t.rubrik)) ut.add(t.modell);
  }
  return ut;
}

/** Diametrar och mått i centimeter i en text ("Ø70", "70 cm", "140x200 cm"). Sitsar och storleksord räknas inte (variantgrind.ts prövar sitsar). */
export function cmTal(text: string): number[] {
  const t = String(text);
  const ut = new Set<number>();
  for (const m of t.matchAll(/[Øø⌀]\s*(\d{2,3})/g)) ut.add(Number(m[1]));
  for (const m of t.matchAll(/(?<![\d,.])(\d{2,3})\s*cm(?![\p{L}])/giu)) ut.add(Number(m[1]));
  for (const m of t.matchAll(/(?<![\d,.])(\d{2,3})\s*[x×]\s*(\d{2,3})(?![\d])/g)) {
    ut.add(Number(m[1]));
    ut.add(Number(m[2]));
  }
  return [...ut];
}

/**
 * Gäller en sida kortets storlek? "samma": rubriken säger kortets mått. "annan": den säger ett annat. "okand": kortet har inget mått, eller rubriken säger inget (en sida om hela modellen).
 */
export function storlekPaSidan(modell: string, titlar: string[], adress?: string): "samma" | "annan" | "okand" {
  const kort = cmTal(delaStorlek(modell).storlek.join(" "));
  if (kort.length === 0) return "okand";
  // Storleken kan stå utan enhet: Front of Sweden har titeln "Zyl Puff Rund | 90" och adressen "…/zyl-puff-o90" (mätt 2026-12-17: sidan för Ø90 godkändes som Ø70:s och Ø130:s egen sida).
  const sida = new Set([...titlar.flatMap(cmTal), ...titlar.flatMap(nakenaTal), ...(adress ? cmTalIAdress(adress) : [])]);
  if (sida.size === 0) return "okand";
  return kort.every((n) => sida.has(n)) ? "samma" : "annan";
}

/** Ett tal som ett eget avsnitt i en titel med lodräta streck ("Zyl Puff Rund | 90 | BOLIA"): en butiks sätt att skriva måttet utan enhet. */
export function nakenaTal(titel: string): number[] {
  return [...String(titel).matchAll(/(?:^|\|)\s*(\d{2,3})\s*(?=\||$)/g)].map((m) => Number(m[1]));
}

/** Storleken i adressens sökväg: "…/zyl-puff-o90", "…-ø70", "…/bord-120cm", "…%C3%B870". Bara sökvägen (inte frågedelen) och bara ett O/Ø direkt efter ett skiljetecken, så produktkoder ("02-023-40_00246") inte läses som mått. */
export function cmTalIAdress(adress: string): number[] {
  let sokvag = adress;
  try {
    sokvag = decodeURIComponent(new URL(adress).pathname);
  } catch {
    /* ogiltig adress eller felkodad: läs den som den är */
  }
  const ut = new Set<number>();
  for (const m of sokvag.matchAll(/(?:^|[-_/])[oøØ]\s?(\d{2,3})(?![\d])/g)) ut.add(Number(m[1]));
  for (const m of sokvag.matchAll(/(?:^|[-_/])(\d{2,3})-?cm(?![\p{L}])/giu)) ut.add(Number(m[1]));
  return [...ut];
}

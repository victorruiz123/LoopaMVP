/**
 * VARIANTGRINDEN (2026-12-11) — en bild på fel UTFÖRANDE får aldrig bli ett modellkort. Hellre "ingen bild".
 *
 * Fältprov: säljarens Djursholm är en 3-sits, och kortet visade en 4-sits ur en Blocket-annons med rubriken "4-sits soffa från SoffaDirekt – DJURSHOLM". Märke, modell och kategori stämde alla;
 * förslaget bar dessutom varianten "3-sits", men ingen bildväg jämförde den med något.
 *
 * Regeln för soffor (kategorigrind.ts avgör SORTEN, den här avgör utförandet). Är inget känt om utförandet döms ingenting.
 *   1. Säger bildens källa (filnamn, sidans eller annonsens rubrik, adressens sökväg, Googles radtitel) ett ANNAT antal sitsar, hörnsoffa, divan eller bäddsoffa än kortets: bort.
 *   2. Är kortets antal sitsar känt måste källan SÄGA det. En källa som inte säger något räcker inte: två dynor ser likadana ut på en 3-sits och en 4-sits, så bilden själv kan inte avgöra det.
 *
 * Kravet läses ur AI-lägets egen rubrik för förslaget ("1. Djursholm 3-sitssoffa"). Färg och klädsel ingår inte: väljarskärmen säger redan att de kan skilja.
 * LOOPA_VARIANTGRIND=0 stänger av grinden.
 */

import { typfamilj, type Typfamilj } from "./candidateType.js";

export type Form = "horn" | "divan" | "badd";
export interface Utforande {
  /** Antalet sitsar texten nämner, utan dubbletter: "2", "2.5", "3". */
  sitsar: string[];
  former: Form[];
}

export const variantgrindPa = (): boolean => process.env.LOOPA_VARIANTGRIND !== "0";

const FORMORD: Record<Form, string> = { horn: "hörnsoffa", divan: "divan", badd: "bäddsoffa" };
const FORMER: Array<[Form, RegExp]> = [
  ["horn", /hornsoff|hornmodul|hornsektion|(?<![a-z])horn(?![a-z])|(?<![a-z])corner(?![a-z])|ecksofa|hjornesofa|(?<![a-z])u[ -]?soff/],
  ["divan", /divan|schas[ -]?long|schaeslong|chaise|(?<![a-z])longue(?![a-z])/],
  ["badd", /baddsoff|badd[ -]soff|baddfunktion|sofa[ -]?bed|bed[ -]?sofa|sovesoff?a|schlafsofa|(?<![a-z])sleeper(?![a-z])/],
];

/** Orden som följer ett antal sitsar. "3 sitsdynor" och "2 seat cushions" räknar dynor, inte sitsar. */
const ENHET = String.raw`(?:sits(?!\s*-?\s*(?:dyn|kudd|plym|hojd|djup|bredd))|seaters?|seat(?!s?\s*-?\s*(?:cushion|height|depth|pad|width))|seters|seter(?![a-z])|personers|personsoff|pers(?![a-z])|sitzer|zits)`;
const FORE = String.raw`(?<![a-z0-9])(?<!\d[.,])`;
const ANTAL = new RegExp(String.raw`${FORE}([1-9])((?:\s*[.,]\s*5|\s*-\s*5)(?!\d))?\s*-?\s*${ENHET}`, "g");
/** "25-sits" och "35-sits" i adresser är 2,5 och 3,5. */
const SAMMANSKRIVEN = new RegExp(String.raw`${FORE}([23])5\s*-?\s*${ENHET}`, "g");
/** Första talet i "2- och 3-sits", "3+2-sits" och "2-3-sits". */
const FLERA = [
  new RegExp(String.raw`${FORE}([1-9])\s*-?\s*(?:\/|&|\+|och|eller|and|or|,\s)\s*(?=[1-9](?:\s*[.,-]\s*5)?\s*-?\s*${ENHET})`, "g"),
  new RegExp(String.raw`${FORE}([1-9])\s*-\s*(?=(?!5)[1-9]\s*-?\s*${ENHET})`, "g"),
];
const RAKNEORD: Record<string, string> = { tva: "2", two: "2", tre: "3", three: "3", fyra: "4", four: "4", fem: "5", five: "5" };
/** Ord som aldrig tas bort ur texten, även om märket heter så (Sits). */
const EJ_NAMN = new Set(["sits", "seat", "seater", "soffa", "sofa"]);

const enkel = (s: string): string =>
  s
    .toLowerCase()
    .replace(/(\d)\s*(?:½|1[/⁄]2(?!\d))/g, "$1.5")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9.,/&+-]+/g, " ");

/** En adress läses bara på sökvägen: värdnamnet säger butiken, inte möbeln. */
function barText(t: string): string {
  if (!/^https?:\/\//i.test(t)) return t;
  try {
    const sokvag = new URL(t).pathname;
    try {
      return decodeURIComponent(sokvag);
    } catch {
      return sokvag;
    }
  } catch {
    return t;
  }
}

/** Vad EN text säger om utförandet. `bort`: märke och modell, som inte är bevis. Ren funktion. */
export function lasUtforande(text: string, bort: Array<string | null | undefined> = []): Utforande {
  let t = ` ${enkel(barText(text))} `;
  for (const namn of bort) {
    for (const ordet of enkel(namn ?? "").split(/[^a-z0-9]+/)) {
      if (ordet.length >= 3 && !EJ_NAMN.has(ordet)) t = t.replace(new RegExp(`(?<![a-z0-9])${ordet}(?![a-z0-9])`, "g"), " ");
    }
  }
  t = t.replace(/(?<![a-z])(tva|two|tre|three|fyra|four|fem|five)\s*-?\s*(?=sits|seater|personers)/g, (_, o: string) => `${RAKNEORD[o]}-`);
  const sitsar = new Set<string>();
  for (const m of t.matchAll(ANTAL)) sitsar.add(m[2] ? `${m[1]}.5` : m[1]);
  for (const m of t.matchAll(SAMMANSKRIVEN)) sitsar.add(`${m[1]}.5`);
  for (const re of FLERA) for (const m of t.matchAll(re)) sitsar.add(m[1]);
  return { sitsar: [...sitsar].sort(), former: FORMER.filter(([, re]) => re.test(t)).map(([f]) => f) };
}

/** Kravet som en kort sträng ("3-sits", "3-sits divan"), eller null när inget är känt. Går att läsa tillbaka med lasUtforande. */
export function utforandeKod(sitsar: string | null, former: Form[]): string | null {
  const delar = [...(sitsar ? [`${sitsar}-sits`] : []), ...former.map((f) => FORMORD[f])];
  return delar.length ? delar.join(" ") : null;
}

export type Utforandedom = "ratt" | "fel" | "okant";
const sitsord = (s: string): string => `${s.replace(".", ",")}-sits`;

/**
 * Jämför bildens källa mot kortets utförande. "fel": någon text säger något annat. "okant": kravet är känt men ingen text bekräftar det. "ratt": bekräftat, eller inget att kräva
 * (utan krav döms ingenting: en modell som bara finns som bäddsoffa ska inte bli utan bild för att svaret inte nämnde det).
 * Ren funktion.
 */
export function utforandeDom(krav: string | null | undefined, texter: Array<string | null | undefined>, bort: Array<string | null | undefined> = []): { dom: Utforandedom; skal: string } {
  if (!krav) return { dom: "ratt", skal: "inget utförande att kräva" };
  const k = lasUtforande(krav);
  const sits = k.sitsar.length === 1 ? k.sitsar[0] : null;
  const lasta = texter.filter((x): x is string => !!x).map((t) => lasUtforande(t, bort));
  for (const u of lasta) {
    if (sits && u.sitsar.length > 0 && !u.sitsar.includes(sits)) return { dom: "fel", skal: `källan säger ${u.sitsar.map(sitsord).join(" och ")}, vi söker ${sitsord(sits)}` };
    const frammande = u.former.find((f) => !k.former.includes(f));
    if (frammande) return { dom: "fel", skal: `källan säger ${FORMORD[frammande]}, och det är inte kortets utförande` };
  }
  if (sits && !lasta.some((u) => u.sitsar.length === 1 && u.sitsar[0] === sits)) return { dom: "okant", skal: `inget i källan säger ${sitsord(sits)}` };
  const saknad = k.former.find((f) => !lasta.some((u) => u.former.includes(f)));
  if (saknad) return { dom: "okant", skal: `inget i källan säger ${FORMORD[saknad]}` };
  return { dom: "ratt", skal: `källan bekräftar ${krav}` };
}

/** Får bilden bli kortets? Bara soffor prövas; för dem krävs "ratt". */
export function utforandeGrind(
  fam: Typfamilj | null | undefined,
  krav: string | null | undefined,
  texter: Array<string | null | undefined>,
  bort: Array<string | null | undefined> = [],
): { ok: boolean; skal: string } {
  if (fam !== "soffa" || !variantgrindPa()) return { ok: true, skal: "" };
  const d = utforandeDom(krav, texter, bort);
  return { ok: d.dom === "ratt", skal: d.skal };
}

/** Säger adressen ett ANNAT utförande? En sådan sida får varken bli kortets sida eller måttens källa. Säger den inget är länken kvar. */
export const lankFelUtforande = (fam: Typfamilj | null | undefined, krav: string | null | undefined, url: string, bort: Array<string | null | undefined> = []): boolean =>
  fam === "soffa" && variantgrindPa() && utforandeDom(krav, [url], bort).dom === "fel";

export const RUBRIK = /^\s*(?:[-*•]\s+)?(?:\d{1,2}\s*[.)\t]|#{1,6}\s|\*\*|\|)/;

/**
 * Utförandet AI-läget menar med ett förslag: ur förslagets egen rubrikrad, annars variantfältet, annars det de andra rubrikerna (eller hela svaret) är ense om. Antalet sitsar gäller säljarens
 * soffa, så förslagen brukar säga detsamma. Null när svaret inte säger något entydigt. Ren funktion.
 */
export function utforandeForKandidat(answer: string, model: string, modeller: string[], variant?: string | null): string | null {
  const rader = String(answer).split("\n");
  const rubrikFor = (m: string): string => {
    const esc = m.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (!esc) return "";
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}([^\\p{L}\\p{N}]|$)`, "iu");
    // Namnet kan sluta med en storlek ("Djursholm 3-sits") som rubriken skriver längre ("Djursholm 3-sitssoffa"): då duger namnet som början på ett ord.
    const reForlangt = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}`, "iu");
    const rad =
      rader.find((l) => RUBRIK.test(l) && re.test(l)) ??
      rader.find((l) => l.length < 80 && re.test(l) && lasUtforande(l, [m]).sitsar.length > 0) ??
      rader.find((l) => RUBRIK.test(l) && reForlangt.test(l)) ??
      "";
    // "(finns även som hörnsoffa)" säger något om serien, inte om det här förslaget.
    return rad.replace(/\([^)]*(?:även|också|finns|serien|also)[^)]*\)/gi, " ");
  };
  const tom: Utforande = { sitsar: [], former: [] };
  const rubrik = rubrikFor(model);
  const egen = rubrik ? lasUtforande(rubrik, [model]) : tom;
  const ur = variant ? lasUtforande(variant, [model]) : tom;
  // Står antalet sitsar i kortets EGET namn ("Djursholm 3-sits", storlek.ts) är det kravet: förslaget har redan sagt vilken storlek det menar, och en rubrik som nämner flera storlekar avgör inget.
  const iNamnet = lasUtforande(model);
  let sits = iNamnet.sitsar.length === 1 ? iNamnet.sitsar[0] : egen.sitsar.length === 1 ? egen.sitsar[0] : ur.sitsar.length === 1 ? ur.sitsar[0] : null;
  if (!sits) {
    const enda = (u: string[]): string | null => (new Set(u).size === 1 ? u[0] : null);
    const andras = enda(modeller.flatMap((m) => lasUtforande(rubrikFor(m), [m]).sitsar)) ?? enda(lasUtforande(answer, modeller).sitsar);
    if (andras && (egen.sitsar.length === 0 || egen.sitsar.includes(andras))) sits = andras;
  }
  return utforandeKod(sits, [...new Set([...egen.former, ...ur.former])]);
}

/** Det en kandidat kräver, för vägar som inte har AI-lägets svar: det satta värdet, annars variantfältet, annars det kandidaternas varianter är ense om. Bara soffor. */
export function kravForKandidat(
  c: { productType?: string | null; utforande?: string | null; variant?: string | null; model?: string | null },
  alla: Array<{ variant?: string | null }> = [],
): string | null {
  if (typfamilj(c.productType) !== "soffa") return null;
  if (c.utforande !== undefined) return c.utforande;
  const egen = c.variant ? lasUtforande(c.variant, [c.model]) : null;
  const gemensam = new Set(alla.flatMap((a) => (a.variant ? lasUtforande(a.variant).sitsar : [])));
  const sits = egen?.sitsar.length === 1 ? egen.sitsar[0] : gemensam.size === 1 ? [...gemensam][0] : null;
  return utforandeKod(sits, egen?.former ?? []);
}

/** Registrets typnyckel: kategorin och utförandet. Utan det delade en 3-sits och en 4-sits samma sparade bild. */
export function registerTyp(
  c: { productType?: string | null; utforande?: string | null; variant?: string | null; model?: string | null },
  alla: Array<{ variant?: string | null }> = [],
): string | null {
  const fam = typfamilj(c.productType);
  const krav = kravForKandidat(c, alla);
  return krav ? `${fam}:${krav}` : fam;
}

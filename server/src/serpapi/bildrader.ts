/**
 * GOOGLES BILDRADER (bildtestet, se bildtest.ts).
 *
 * När frågan till AI-läget har ett foto OCH ber om exempelbilder ritar Google en rad bilder per modell. SerpApis tolkade JSON saknar dem, men de ligger i den råa sidan
 * (search_metadata.raw_html_file; ingår i samma sökning):
 *   <img id="…" alt="källsidans titel">   +   sn._setImageSrc('<id>','data:image/…')   +   länken (/goto?url=…) direkt efter bilden.
 *
 * ODOKUMENTERAD STRUKTUR: Google kan ändra sidan utan förvarning. Hittas inget ska flödet gå vidare utan bilder, aldrig falla.
 */

import { createHash } from "node:crypto";
import { typfamilj, type Undertyp } from "../candidateType.js";
import { lokalOriginalbild, sparaInbaddadKandidatbild } from "../kandidatbild.js";
import { filnamnUr, grindBild, kravFran, loggaAvvisad, textDom } from "../kategorigrind.js";
import { utforandeGrind } from "../variantgrind.js";
import { langreSyskon, namnerSyskon } from "../forslag.js";
import { basnamn } from "../storlek.js";

const log = (...a: unknown[]) => console.log("[google-bilder]", ...a);

export interface GoogleBild {
  titel: string;
  dataUri: string;
  /** Bildtaggens plats i sidan: raderna ligger efter sin modells rubrik. */
  at: number;
  /** Källsidan: ur bildens data, annars länken direkt efter bilden (Googles omdirigering). */
  kalla: string | null;
  /** Originalbildens adress ur bildens data. Rutan i raden (dataUri) är ofta en beskuren och liten kopia av den. */
  original: string | null;
}

/** Datan efter bildtaggen: Googles egen kopia (adress, mått), originalets adress, mått, källsidan. */
const BILDDATA = /"https:\/\/encrypted-tbn\d\.gstatic\.com\/images\?q\\u003dtbn:[^"]+",\d+,\d+,"(https?:[^"]+)",\d+,\d+,"(https?:[^"]+)"/;
/** Adresserna står som JSON-strängar (= för =). */
const avkodaJson = (s: string): string | null => {
  try {
    return JSON.parse(`"${s}"`) as string;
  } catch {
    return null;
  }
};

const entiteter = (s: string): string => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const avkodaSkript = (s: string): string => s.replace(/\\x([0-9a-f]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))).replace(/\\\//g, "/");
const attribut = (tagg: string, namn: string): string => new RegExp(`\\s${namn}="([^"]*)"`, "i").exec(tagg)?.[1] ?? "";

/** Bilderna med titel och bilddata, i sidans ordning. Ren funktion. */
export function lasGoogleBilder(html: string): GoogleBild[] {
  const data = new Map<string, string>();
  for (const m of html.matchAll(/_setImageSrc\('([^']+)','(data:image[^']+)'\)/g)) data.set(m[1], avkodaSkript(m[2]));
  const taggar = [...html.matchAll(/<img\b[^>]*>/gi)];
  const ut: GoogleBild[] = [];
  taggar.forEach((m, i) => {
    const dataUri = data.get(attribut(m[0], "id"));
    const titel = entiteter(attribut(m[0], "alt")).trim();
    // Säljarens egen uppladdade bild ligger också på sidan ("Bild för visuell sökning").
    if (!dataUri || !titel || /visuell sökning|visual search/i.test(titel)) return;
    const nasta = taggar[i + 1]?.index ?? html.length;
    const lank = /href="(\/goto\?url=[^"]+|https?:\/\/(?![^"]*google\.)[^"]+)"/.exec(html.slice(m.index, Math.min(nasta, m.index + 3500)))?.[1];
    const googlelank = lank ? (lank.startsWith("/") ? `https://www.google.com${entiteter(lank)}` : entiteter(lank)) : null;
    // Datan står ibland med citattecknen som &quot;, därför avkodas utsnittet först.
    const post = BILDDATA.exec(entiteter(html.slice(m.index, Math.min(nasta, m.index + 6000))));
    ut.push({ titel, dataUri, at: m.index, kalla: (post && avkodaJson(post[2])) || googlelank, original: post ? avkodaJson(post[1]) : null });
  });
  return ut;
}

const norm = (s: string): string => ` ${s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim()} `;
const nammer = (titel: string, namn: string): boolean => norm(namn).trim() !== "" && norm(titel).includes(norm(namn));
/** Andrahand och auktioner: "Möbler - Fåtöljer …" är auktionsnätverkets titelform, som inte alltid säger "auktion". */
const ANDRAHAND = /blocket|tradera|auktion|auction|bukowskis|facebook|marketplace|sellpy|vinted|begagna|möbler - (fåtöljer|soffor)/i;

/** Andra namn AI-läget gav modellen i rubriken: "Genova (säljs även under namnet Clapton)" → ["Clapton"]. Ren funktion. */
export function aliasUrSvaret(answer: string, model: string): string[] {
  const ut = new Set<string>();
  for (const rad of answer.split("\n")) {
    if (!/^[\s#*]*\d[.)]/.test(rad) || !nammer(rad, model)) continue;
    for (const m of rad.matchAll(/(?:även (?:under namnet|som|kallad)|även känd som)\s+(\p{Lu}[\p{L}\p{N}-]+)/gu)) {
      if (norm(m[1]) !== norm(model)) ut.add(m[1]);
    }
  }
  return [...ut];
}

/**
 * Bilderna som får bli modellens kortbild, bästa först. Titeln måste nämna modellen (eller dess andra namn), får inte vara andrahand och inte säga en annan möbeltyp. Ordning:
 * modellens namn i den egna raden, namnet annanstans, andra namnet i den egna raden, andra namnet annanstans; inom varje grupp Googles egen ordning. Ren funktion.
 */
export function bildKandidater(
  bilder: GoogleBild[],
  html: string,
  c: { brand: string; model: string; productType: string | null; utforande?: string | null },
  alias: string[],
  allaModeller: string[],
): GoogleBild[] {
  const rubriker = allaModeller
    .map((m) => ({ m, at: html.indexOf(`${c.brand} ${m}`.trim()) }))
    .filter((r) => r.at >= 0)
    .sort((a, b) => a.at - b.at);
  const jag = rubriker.findIndex((r) => r.m === c.model);
  const fran = jag >= 0 ? rubriker[jag].at : -1;
  const till = jag >= 0 ? (rubriker[jag + 1]?.at ?? html.length) : -1;
  const egen = (b: GoogleBild) => fran >= 0 && b.at > fran && b.at < till;
  const fam = typfamilj(c.productType);
  const grupp = (b: GoogleBild): number => {
    if (nammer(b.titel, basnamn(c.model))) return egen(b) ? 0 : 1;
    if (alias.some((a) => nammer(b.titel, a))) return egen(b) ? 2 : 3;
    return -1;
  };
  const sedda = new Set<string>();
  // Ett annat korts längre namn ("Stockholm Premium" för "Stockholm") i titeln eller adressen: bilden visar syskonet.
  const syskon = langreSyskon(c.model, allaModeller);
  return bilder
    .map((b) => ({ b, g: grupp(b) }))
    .filter(({ b, g }) => g >= 0 && !namnerSyskon([b.titel, b.kalla, b.original], syskon) && !ANDRAHAND.test(`${b.titel} ${b.kalla ?? ""} ${b.original ?? ""}`) && !(fam && textDom({ fam, undertyp: null, bort: [c.brand, c.model] }, [b.titel], [b.kalla]) === "fel") && utforandeGrind(fam, c.utforande, [b.titel, b.kalla, b.original], [c.brand, c.model]).ok)
    .sort((x, y) => x.g - y.g || x.b.at - y.b.at)
    .map(({ b }) => b)
    .filter((b) => !sedda.has(b.dataUri) && !!sedda.add(b.dataUri));
}

// --- Sidan hämtas när svaret kommer, och bilderna väljs när modellnamnen är klara ----------------------------------------------------------------------------------------------------

interface Sida {
  html: string;
  bilder: GoogleBild[];
  skapad: number;
}
/** Nyckel: exakt den svarstext webben får och skickar tillbaka till jobbet. Så behöver varken webben eller jobbet bära bilderna. */
const sidor = new Map<string, Sida>();
const nyckel = (answer: string): string => createHash("sha1").update(answer).digest("hex");
const TTL_MS = 30 * 60 * 1000;

/** Hämtar den råa sidan och sparar bilderna för det här svaret. Ger antalet bilder; 0 när sidan inte går att hämta eller inte har några. Kastar aldrig. */
export async function forberedGoogleBilder(answer: string, raHtmlUrl: string | null, hamta: typeof fetch = fetch): Promise<number> {
  if (!raHtmlUrl) return 0;
  try {
    const t0 = Date.now();
    const res = await hamta(raHtmlUrl, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = (await res.text()).slice(0, 8_000_000);
    const bilder = lasGoogleBilder(html);
    for (const [k, v] of sidor) if (Date.now() - v.skapad > TTL_MS) sidor.delete(k);
    sidor.set(nyckel(answer), { html, bilder, skapad: Date.now() });
    log(`rå sida ${Math.round(html.length / 1024)} kB på ${Date.now() - t0} ms: ${bilder.length} bilder med titel`);
    return bilder.length;
  } catch (err) {
    log(`den råa sidan gick inte att läsa: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
    return 0;
  }
}

/**
 * Originalen hämtas I FÖRVÄG, medan servern översätter svaret till kort (structureExternalAnswer: 10–20 s, mätt 2026-11-25). Utan det började nedladdningen först när korten fanns, och
 * väljarskärmen väntade på den (6 s tidsgräns per original).
 *
 * ÄNDRAR INGET I VALET. Det här lägger bara bilderna på disk (samma cache som lokalOriginalbild läser); valjGoogleBilder gör sedan exakt samma urval som förut med de riktiga korten, och
 * hittar originalen färdiga när namnen stämmer. Namnen här är svarets egna (proposalNames, samma som bildsökningen i förväg använder). Stämmer de inte med kortens namn hämtar valet sina
 * original som förut, och det som hämtades i förväg är bara en bild på disk som ingen använde. Kostar ingen sökning och inget AI-anrop. Kastar aldrig.
 */
export function forvarmGoogleBilder(answer: string, brand: string, productType: string | null, namn: string[], hamtaOriginal: (url: string) => Promise<unknown> = lokalOriginalbild): number {
  const sida = sidor.get(nyckel(answer));
  if (!sida || namn.length === 0) return 0;
  const adresser = new Set<string>();
  for (const model of namn) {
    try {
      const kand = bildKandidater(sida.bilder, sida.html, { brand, model, productType }, aliasUrSvaret(answer, model), namn);
      // Samma två som valet provar (de två första med original, i valets ordning).
      for (const b of kand.filter((k) => k.original).slice(0, 2)) adresser.add(b.original!);
    } catch {
      /* förvärmningen får aldrig fälla något */
    }
  }
  for (const url of adresser) void Promise.resolve().then(() => hamtaOriginal(url)).catch(() => undefined);
  if (adresser.size) log(`hämtar ${adresser.size} original i förväg åt ${namn.join(", ")}`);
  return adresser.size;
}

export interface ValdBild {
  url: string;
  source: string | null;
}

/**
 * Kortbilden per modell: den första av Googles bilder som klarar titelkontrollen (bildKandidater) OCH kategorigrinden (kategorigrind.ts), eller ingen. Kastar aldrig för en enskild modell.
 *
 * Titeln ("Stockholm | Soffadirekt") säger modellen men inte vilken kategori bilden visar: samma serie har både soffa och fåtölj, och Googles rad blandar dem. Förut valdes bilden på titeln ensam och
 * kortet för en soffa kunde få fåtöljen. Nu granskas varje bild som kan bli vald av ett fristående bildomdöme (ett litet anrop, cachat på innehållet), parallellt för de två originalen, och den
 * första i Googles ordning som klarar det vinner. Kategorin okänd = ingen kontroll, som förut.
 */
export async function valjGoogleBilder(
  jobId: string,
  answer: string,
  candidates: Array<{ brand: string; model: string; productType?: string | null; undertyp?: Undertyp | null; utforande?: string | null }>,
): Promise<Map<string, ValdBild>> {
  const ut = new Map<string, ValdBild>();
  const sida = sidor.get(nyckel(answer));
  if (!sida) {
    log(`${jobId.slice(0, 8)} ingen rå sida sparad för svaret`);
    return ut;
  }
  const namnen = candidates.map((c) => c.model);
  await Promise.all(
    candidates.map(async (c) => {
      try {
        const kand = bildKandidater(sida.bilder, sida.html, { brand: c.brand, model: c.model, productType: c.productType ?? null, utforande: c.utforande ?? null }, aliasUrSvaret(answer, c.model), namnen);
        const krav = kravFran(c);
        const ta = (b: GoogleBild, url: string, vilken: string) => {
          ut.set(c.model, { url, source: b.kalla });
          log(`${jobId.slice(0, 8)} ${c.model}: "${b.titel.slice(0, 80)}" (${vilken})`);
        };
        /** Den hämtade bilden om den visar rätt kategori, annars null. Bildens egna ord (Googles titel, filnamnet) bekräftar bara när bildomdömet inte gick att göra. */
        const granska = async (url: string | null, b: GoogleBild): Promise<string | null> => {
          if (!url) return null;
          const g = await grindBild(url, krav, [b.titel, b.original ? filnamnUr(b.original) : null], [b.kalla, b.original]);
          if (!g.ok) loggaAvvisad(`${jobId.slice(0, 8)} ${c.model}`, `"${b.titel.slice(0, 60)}"`, g.skal);
          return g.ok ? url : null;
        };
        // Först originalet: hela möbeln i full upplösning. Högst två försök, så att en butik som inte svarar inte drar ut på tiden. Båda hämtas (och granskas) SAMTIDIGT men väljs i ordning:
        // det första som gick att hämta och är rätt kategori vinner, precis som när de hämtades efter varandra — bara utan att vänta ut det förstas tidsgräns innan det andra börjar.
        const forsok = kand.filter((k) => k.original).slice(0, 2).map((b) => ({ b, url: lokalOriginalbild(b.original!).catch(() => null).then((u) => granska(u, b)) }));
        for (const { b, url: p } of forsok) {
          const url = await p;
          if (url) return ta(b, url, "originalet");
        }
        // Annars rutan ur Googles bildrad (kan vara beskuren och liten, men finns alltid). De fyra första sparas och granskas samtidigt; den första i ordningen som duger tas.
        const reserv = kand.slice(0, 4).map((b) => ({ b, url: sparaInbaddadKandidatbild(b.dataUri).catch(() => null).then((u) => granska(u, b)) }));
        for (const { b, url: p } of reserv) {
          const url = await p;
          if (url) return ta(b, url, "Googles ruta");
        }
        log(`${jobId.slice(0, 8)} ${c.model}: ingen bild (${kand.length} passande titlar)`);
      } catch (err) {
        log(`${jobId.slice(0, 8)} ${c.model}: urvalet föll — ${err instanceof Error ? err.message.slice(0, 100) : err}`);
      }
    }),
  );
  return ut;
}

/**
 * STEG L — kortbilder ur de LÄNKAR AI-läget redan gav (2026-12-09).
 *
 * AI-läget ger en länk per förslag ("en länk till modellens produktsida", PROMPT), och SerpApis svar bär dessutom källkorten. Mätt på de åtta sparade svaren (server/data/serpapi-log, 2026-11-25):
 * ungefär två av tre modeller har en produktsida med modellens namn i adressen, och de som saknar en är nästan alltid utgångna modeller — där ger AI-läget i stället en annons- eller auktionslänk
 * (Auctionet, Blocket). Sidorna svarar på 0,2–0,8 s och bär 1–6 bilder (JSON-LD, og:image); bara ett par butiker är långsamma (9 s) eller blockerade (Cloudflare-prov).
 *
 * Kedjan var förut A (EN länk per modell, bara produktsidor) → C (Googles bildsök, via appen) → B (Gemini med webbsök). Det som kostade tid var inte hämtningarna utan ORDNINGEN: A startade först när
 * översättningen till kort var klar (10–20 s) och höll då kortens publicering i upp till 20 s till. Här:
 *
 *   1. PRODUKTSIDAN FÖRST (steg A, samma regler som förut: arProduktsida, sidanArModellen, jämförande val). Nu med ALLA modellens produktlänkar i svaret, inte bara en, så att en butik som blockerar
 *      eller saknar bilder inte stoppar modellen när en annan länk finns.
 *   2. ANNONSSIDAN SEDAN (steg M): en annons eller auktion för just modellen (Auctionet, Blocket, Tradera …) — märket OCH modellen ska stå i adressen eller sidans titel, och valet får ta ett vanligt
 *      foto (`marknad` i valet). Det är reserven för utgångna modeller utan katalogbild. M skrivs aldrig in i registret: en annonsbild ska inte bli modellens bild åt nästa säljare när en katalogbild kan hittas.
 *   3. FÖRVÄRMNING: länkarna finns när AI-läget svarat, inte först när översättningen är klar. forvarmLankbilder startar hela kedjan för svarets namn medan översättningen pågår; resultatet
 *      cachas på exakt samma indata (märke, modell, typ, undertyp, länkar) och återanvänds när kortens egna värden stämmer, annars görs det om — med sidor och bilder redan hämtade.
 *
 * Det som inte hittas här går vidare till C och B som förut, och finns ingen bild efter dem visar kortet ett ärligt besked (ModelSelectScreen). Ingen gissning: en sida måste visa märket och modellen.
 */

import { arAnnonssajt, arMojligSida, arProduktsida, avkodad, hamtaSidan, sidanArFelKategori, sidanArModellen, valjBland, valjCtx, type RefKandidat, type RefTraff, type SidaInnehall } from "./referensbild.js";
import { motsagerTyp, motsagerUndertyp, typfamilj } from "./candidateType.js";
import { grindPa, kravFran, textDom, utanNamn } from "./kategorigrind.js";
import { lankFelUtforande } from "./variantgrind.js";
import { basnamn } from "./storlek.js";
import { storlekPaSidan } from "./forslagskallor.js";

const log = (...a: unknown[]) => console.log("[lankbild]", ...a);

const norm = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const ord = (s: string): string => ` ${norm(s)} `;

/** Högst så många sidor per nivå och modell: en sida är billig (0,2–0,8 s) men inte gratis, och fler än tre produktlänkar för samma modell är sällan olika sidor. */
const MAX_PRODUKT = 3;
const MAX_MARKNAD = 2;
/** Bilder till det jämförande valet: samma tak som steg A hade (fem från en sida), fördelat över sidorna när det är flera. */
const MAX_BILDER = 6;

// --- Länkarna ----------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * AI-lägets länklista med de fel den bär: markdownens skiljetecken ger ibland "sit/-down/-3/-sits" i stället för "sit-down-3-sits" (samma adress finns också rätt i listan), och filer
 * (pdf, bilder) är ingen sida. Reparerar, tar bort dubbletter och filer. Ren funktion.
 */
export function rensaLankar(links: string[]): string[] {
  const ut = new Set<string>();
  for (const l of links) {
    // Markdownens skiljetecken lämnar "/-" mellan orden och ett bakåtstreck sist (…?id=M1799558\): båda bort, så att adressen blir den rätta och slås ihop med den.
    const u = l.trim().replace(/\\/g, "").replace(/\/-(?=[a-z0-9%])/gi, "-");
    if (!/^https?:\/\//i.test(u) || /\.(pdf|zip|jpe?g|png|webp|gif|svg)(\?|#|$)/i.test(u)) continue;
    ut.add(u);
  }
  return [...ut];
}

/** Webbadresserna som står i svarets egen text (bildtestets "Bildkälla: https://…"), för att de ska räknas med bland länkarna även när källistan saknar dem. Ren funktion. */
export function lankarUrSvaret(answer: string): string[] {
  return [...answer.matchAll(/https?:\/\/[^\s<>"'`]+/g)].map((m) => m[0].replace(/[.,;:!?)\]}*_]+$/, ""));
}

/**
 * Länkarna som kan vara en sida för just den här modellen, i den ordning de ska prövas.
 *
 * PRODUKT: arProduktsida (modellens namn i sökvägen; inte startsida, kategori, kollektion, annons, prisjämförare, tillbehör eller annan typ). Kandidatens egen länk först, sedan märkets egen sajt, sedan
 * resten i svarets ordning.
 * MARKNAD: annons- och auktionssajter (arAnnonssajt). Modellens namn i sökvägen går före; en annonslänk utan namnet prövas ändå (titeln kan ha det) men sist, och aldrig om sökvägen säger
 * en annan möbeltyp. Själva avgörandet — står märket OCH modellen i adressen eller titeln? — görs på den hämtade sidan.
 * Ren funktion.
 */
export function lankarForModell(c: RefKandidat, links: string[]): { produkt: string[]; marknad: string[] } {
  const rena = rensaLankar(links);
  const modell = ord(basnamn(c.model));
  const marke = norm(c.brand).replace(/\s+/g, "");
  const host = (u: string): string => {
    try {
      return norm(new URL(u).hostname).replace(/\s+/g, "");
    } catch {
      return "";
    }
  };
  const lika = (a: string, b: string) => a.replace(/[#?].*$/, "").replace(/\/+$/, "") === b.replace(/[#?].*$/, "").replace(/\/+$/, "");
  const egen = c.sourceUrl?.trim() ?? "";

  const fam = typfamilj(c.productType);
  // En adress som säger ett annat utförande (…-4-sits för en 3-sits) är inte kortets sida (variantgrind.ts).
  const annatUtforande = (u: string) => lankFelUtforande(fam, c.utforande, u, [c.brand, c.model]);

  // Sidorna AI-läget angav för just det här förslaget går först och behöver inte ha modellnamnet i adressen (rubriken prövas när sidan hämtats). Märkets egen sajt först, svenska sidan före andra språk.
  const citerade = rensaLankar(c.citerade ?? [])
    .filter((u) => !arAnnonssajt(u) && arMojligSida(u, c) && !annatUtforande(u))
    .map((u, i) => ({ u, i, rang: (marke && host(u).includes(marke) ? 0 : 2) + (/\/sv([-_/]|$)|\.se\//i.test(u) ? 0 : 1) }))
    .sort((a, b) => a.rang - b.rang || a.i - b.i)
    .map((x) => x.u);
  const ovriga = rena
    .filter((u) => arProduktsida(u, c) && !annatUtforande(u))
    .map((u, i) => ({ u, i, rang: egen && lika(u, egen) ? 0 : marke && host(u).includes(marke) ? 1 : 2 }))
    .sort((a, b) => a.rang - b.rang || a.i - b.i)
    .map((x) => x.u);
  const produkt = [...new Set([...citerade, ...ovriga])].slice(0, MAX_PRODUKT);

  const marknad = rena
    .filter((u) => arAnnonssajt(u) && !annatUtforande(u))
    .filter((u) => {
      const sokvag = (() => {
        try {
          return avkodad(new URL(u).pathname).toLowerCase();
        } catch {
          return "";
        }
      })();
      // Sökvägen säger en annan möbeltyp ("…/soffa-…" för en stol): sidan gäller inte den här möbeln. Bara sökvägen — annonsernas titlar bär kategorirader ("Möbler - Fåtölj") som inte säger vad annonsen handlar om.
      // Modellens och märkets namn är inget bevis om kategori ("Bordeaux" innehåller "bord"): sökvägen läses utan dem.
      const sokvagKat = utanNamn(sokvag, [c.model, c.brand]);
      if (fam && motsagerTyp(sokvagKat, fam)) return false;
      if (c.undertyp && motsagerUndertyp(sokvagKat, c.undertyp)) return false;
      return true;
    })
    .map((u, i) => {
      let namnet = false;
      try {
        namnet = ord(avkodad(new URL(u).pathname)).includes(modell);
      } catch {
        /* ogiltig adress: ingen träff */
      }
      return { u, i, rang: namnet ? 0 : 1 };
    })
    .sort((a, b) => a.rang - b.rang || a.i - b.i)
    .map((x) => x.u)
    .slice(0, MAX_MARKNAD);

  return { produkt, marknad };
}

/**
 * Länkarna minus dem vars sökväg säger en ANNAN möbeltyp (märkets fåtölj- eller fotpallssida för samma modellnamn, mätt 2026-12-11: Djursholm och Sandhamn). En sådan sida får varken bli
 * kortets sida eller måttens källa. Säger adressen inget om typen är länken kvar. `namn` (märke och modeller) är inget bevis om kategori. Ren funktion.
 */
export function lankarIKategorin(links: string[], productType: string | null, namn: string[]): string[] {
  if (!grindPa()) return links;
  const krav = kravFran({ productType });
  return links.filter((l) => {
    try {
      const u = new URL(l);
      return textDom(krav, [avkodad(u.pathname)], [...namn, u.hostname]) !== "fel";
    } catch {
      return true;
    }
  });
}

/** Länkarna som får bli ETT korts sida: en adress som nämner ett annat förslags modell (och inte kortets) hör till det förslaget. Utan det fick kortet utan egen sida grannmodellens. Ren funktion. */
export function lankarForKort(links: string[], model: string, modeller: string[]): string[] {
  // Namnen UTAN storlek (storlek.ts): en sida heter "zyl-puff", och "Zyl Puff Ø70 cm" och "Zyl Puff Ø50 cm" är samma modell och delar sidor. Samma modell i andra storlekar är ingen "annan" modell.
  const jag = ord(basnamn(model));
  const bas = modeller.map((m) => ord(basnamn(m))).filter((m) => m.trim() !== jag.trim());
  const andra = bas.filter((m) => m.trim().length >= 3 && !jag.includes(m));
  // Ett LÄNGRE namn som innehåller mitt är en annan modell ("Stockholm Premium" för "Stockholm"): dess sidor är inte mina, trots att mitt namn står i adressen.
  const langre = bas.filter((m) => m.trim().length > jag.trim().length && m.includes(jag));
  // Och tvärtom: nämner adressen ett KORTARE namn som ingår i mitt ("Stockholm" för "Stockholm Premium") men inte mitt eget är den det kortares sida.
  const kortare = bas.filter((m) => m.trim().length >= 3 && m.trim().length < jag.trim().length && jag.includes(m));
  return links.filter((l) => {
    let sokvag = "";
    try {
      sokvag = ord(avkodad(new URL(l).pathname));
    } catch {
      return true;
    }
    if (langre.some((m) => sokvag.includes(m))) return false;
    if (!sokvag.includes(jag) && kortare.some((m) => sokvag.includes(m))) return false;
    return sokvag.includes(jag) || !andra.some((m) => sokvag.includes(m));
  });
}

// --- Cacher: sidor och resultat ----------------------------------------------------------------------------------------------------------------------------------------

const SIDA_TTL_MS = 5 * 60_000;
/** En sida som inte gick att hämta (403, Cloudflare-prov, nätfel) prövas igen efter en minut: felet kan vara övergående, men inte för varje kandidat i samma körning. */
const SIDA_MISSLYCKAD_TTL_MS = 60_000;
const RESULTAT_TTL_MS = 15 * 60_000;

const sidor = new Map<string, { p: Promise<SidaInnehall | null>; t: number; klar: boolean; ok: boolean }>();
const resultat = new Map<string, { p: Promise<RefTraff | null>; t: number }>();

/** Samma sida hämtas EN gång även när flera modeller (eller förvärmningen och det riktiga steget) pekar på den. */
function sidaCachad(url: string): Promise<SidaInnehall | null> {
  const nu = Date.now();
  for (const [k, v] of sidor) if (v.klar && nu - v.t > (v.ok ? SIDA_TTL_MS : SIDA_MISSLYCKAD_TTL_MS)) sidor.delete(k);
  const funnen = sidor.get(url);
  if (funnen) return funnen.p;
  const post = { p: Promise.resolve<SidaInnehall | null>(null), t: nu, klar: false, ok: false };
  post.p = hamtaSidan(url)
    .catch(() => null)
    .then((s) => {
      post.klar = true;
      post.ok = !!s;
      post.t = Date.now();
      return s;
    });
  sidor.set(url, post);
  return post.p;
}

/** För tester: glömmer sidor och resultat. */
export function glomLankcache(): void {
  sidor.clear();
  resultat.clear();
}

// --- Steget ----------------------------------------------------------------------------------------------------------------------------------------------------------------

const hostnamn = (u: string): string | undefined => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
};

interface Sidbild {
  src: string;
  titel: string;
  kalla?: string;
  referer: string;
  bred: boolean;
  /** Sidans rubriker: variantgrinden läser dem ("4-sits soffa från …"). */
  bevis: string[];
}

/** Möbler som är naturligt breda: en tresitssoffa på en produktbild är ofta 1,8–2:1 (Mio: 1200×647), och det är ingen banner. */
const BREDA = new Set(["soffa", "bord", "sang"]);

/** Bilderna ur sidorna som klarat sin kontroll, fördelade så att ingen sida tar hela valet. En sida AI-läget angav får ha en bred produktbild (Bolia: 1100×530), som fylls ut med vitt. */
function bilderUr(c: RefKandidat, sidor: Array<SidaInnehall & { angiven?: boolean }>, perSida: number): Sidbild[] {
  const per = Math.max(1, Math.min(perSida, Math.ceil(MAX_BILDER / Math.max(1, sidor.length))));
  const fam = typfamilj(c.productType);
  const bred = !!fam && BREDA.has(fam);
  return sidor.flatMap((s) => s.bilder.slice(0, per).map((src) => ({ src, titel: s.titlar[0] || s.slutUrl, kalla: hostnamn(s.slutUrl), referer: s.slutUrl, bred: bred || s.angiven === true, bevis: s.titlar })));
}

/**
 * Steg L för EN kandidat: produktsidorna först, annonssidorna om ingen produktsida gav en bild som dög. Null = gå vidare till nästa steg (C, B). Cachad på kandidatens värden och länkarna, så att
 * förvärmningen (medan översättningen pågår) och det riktiga steget delar ett och samma arbete. Kastar aldrig.
 */
/** Hämtar sidorna i förväg (cachade), så att de finns när korten är klara. Kostar inga sökningar. */
export function forvarmSidor(urls: string[]): void {
  for (const u of urls.slice(0, 12)) if (/^https?:\/\//i.test(u) && !arAnnonssajt(u)) void sidaCachad(u);
}

/** Vad en redan hämtad sida säger om kortets storlek. Null när sidan inte gick att få. */
export async function sidansStorlek(model: string, url: string): Promise<"samma" | "annan" | "okand" | null> {
  const s = await sidaCachad(url);
  return s ? storlekPaSidan(model, s.titlar) : null;
}

/**
 * Väntar på sidorna, men inte på en som hänger: när en sida har kommit får resten `efterForstaMs` på sig. En butikssida som aldrig svarar (uppmätt: en Bolia-adress som aldrig öppnade
 * anslutningen) höll annars alla kort i 15 s. `undefined` = hann inte.
 */
async function hamtaSomHinner(urls: string[], efterForstaMs = 2_500): Promise<Array<SidaInnehall | null | undefined>> {
  const ut: Array<SidaInnehall | null | undefined> = urls.map(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await new Promise<void>((klar) => {
    let kvar = urls.length;
    if (kvar === 0) klar();
    urls.forEach((u, i) => {
      void sidaCachad(u).then((s) => {
        ut[i] = s;
        if (s && !timer) timer = setTimeout(klar, efterForstaMs);
        if (--kvar === 0) klar();
      });
    });
  });
  if (timer) clearTimeout(timer);
  return [...ut];
}

export function losFranLankar(c: RefKandidat, links: string[], jobId: string): Promise<RefTraff | null> {
  const { produkt, marknad } = lankarForModell(c, links);
  if (produkt.length === 0 && marknad.length === 0) {
    log(`${jobId.slice(0, 8)} ${c.model}: ingen länk att gå på (varken produktsida eller annons)`);
    return Promise.resolve(null);
  }
  const nyckel = [jobId, c.brand, c.model, c.productType ?? "", c.undertyp ?? "", c.utforande ?? "", (c.syskon ?? []).join(","), (c.citerade ?? []).join(","), c.beskrivning ?? "", ...produkt, "|", ...marknad].join("\u0001");
  const nu = Date.now();
  for (const [k, v] of resultat) if (nu - v.t > RESULTAT_TTL_MS) resultat.delete(k);
  const funnen = resultat.get(nyckel);
  if (funnen) return funnen.p;
  const p = korLankar(c, produkt, marknad, jobId).catch((err) => {
    log(`${jobId.slice(0, 8)} ${c.model}: föll — ${err instanceof Error ? err.message.slice(0, 100) : err}`);
    return null;
  });
  resultat.set(nyckel, { p, t: nu });
  return p;
}

async function korLankar(c: RefKandidat, produkt: string[], marknad: string[], jobId: string): Promise<RefTraff | null> {
  const id = jobId.slice(0, 8);
  const ctx = valjCtx(c, { jobId });

  // 1. Produktsidorna: alla parallellt. En sida räknas om den (efter omdirigering) fortfarande är en produktsida för modellen, visar märket OCH modellen och har bilder.
  if (produkt.length > 0) {
    const citerade = new Set(rensaLankar(c.citerade ?? []));
    const lasta = await hamtaSomHinner(produkt);
    const godkanda = lasta.flatMap((s, i) => {
      if (!s) {
        log(`${id} ${c.model}: A föll — sidan ${s === undefined ? "hann inte svara" : "gick inte att hämta"} (${produkt[i].slice(0, 60)})`);
        return [];
      }
      const angiven = citerade.has(produkt[i]);
      if (!(angiven ? arMojligSida(s.slutUrl, c) : arProduktsida(s.slutUrl, c)) || !sidanArModellen(c, s)) {
        log(`${id} ${c.model}: A avvisad — sidan visar inte tydligt ${c.brand} ${c.model} (${s.slutUrl.slice(0, 70)})`);
        return [];
      }
      // Märket och modellen stämmer, men sidan kan gälla modellens ANDRA kategori (Stockholm-fåtöljen för en Stockholm-soffa): titel, adress och brödsmula får inte säga en annan.
      if (sidanArFelKategori(c, s)) {
        log(`${id} ${c.model}: A avvisad — sidan gäller en annan möbelkategori än ${ctx.ord} (${s.slutUrl.slice(0, 70)})`);
        return [];
      }
      if (s.bilder.length === 0) {
        log(`${id} ${c.model}: A föll — inga bilder på sidan (${s.slutUrl.slice(0, 60)})`);
        return [];
      }
      return [{ ...s, angiven }];
    });
    // Sidan för kortets egen storlek (eller en sida om hela modellen) går före; en annan storleks sida lånar bara ut sin bild.
    const egna = godkanda.filter((s) => storlekPaSidan(c.model, s.titlar) !== "annan");
    for (const [grupp, delad] of [[egna, false], [godkanda.filter((s) => !egna.includes(s)), true]] as const) {
      if (grupp.length === 0) continue;
      const kallor = bilderUr(c, grupp, 5);
      const vinnare = await valjBland(ctx, kallor);
      if (vinnare) {
        // Källan är sidan vinnarbilden kom från: valets index pekar in i samma lista.
        const sida = kallor[vinnare.index]?.referer ?? grupp[0].slutUrl;
        log(`${id} ${c.model}: A klar${delad ? " (bild från en annan storlek, ingen källänk)" : ""} — ${sida.slice(0, 80)}`);
        return { url: vinnare.lokal, source: sida, steg: "A", ...(delad ? { delad: true } : {}) };
      }
      log(`${id} ${c.model}: A föll — ingen av ${grupp.length} sidors bilder dög`);
    }
  }

  // 2. Annonssidorna: reserven för modeller utan katalogbild (utgångna). Märket OCH modellen ska stå i adressen eller titeln.
  if (marknad.length > 0) {
    const lasta = await Promise.all(marknad.map((u) => sidaCachad(u)));
    const godkanda = lasta.flatMap((s, i) => {
      if (!s) {
        log(`${id} ${c.model}: M föll — sidan gick inte att hämta (${marknad[i].slice(0, 60)})`);
        return [];
      }
      if (!arAnnonssajt(s.slutUrl) || !sidanArModellen(c, s)) {
        log(`${id} ${c.model}: M avvisad — annonsen visar inte tydligt ${c.brand} ${c.model} (${s.slutUrl.slice(0, 70)})`);
        return [];
      }
      // Annonsens titel räknas inte (kategorirader), men adressen efter eventuell omdirigering gör det.
      if (sidanArFelKategori(c, s, false)) {
        log(`${id} ${c.model}: M avvisad — annonsen gäller en annan möbelkategori än ${ctx.ord} (${s.slutUrl.slice(0, 70)})`);
        return [];
      }
      if (s.bilder.length === 0) {
        log(`${id} ${c.model}: M föll — inga bilder i annonsen (${s.slutUrl.slice(0, 60)})`);
        return [];
      }
      return [s];
    });
    if (godkanda.length > 0) {
      const kallor = bilderUr(c, godkanda, 4);
      const vinnare = await valjBland(valjCtx(c, { marknad: true, jobId }), kallor);
      if (vinnare) {
        const sida = kallor[vinnare.index]?.referer ?? godkanda[0].slutUrl;
        log(`${id} ${c.model}: M klar — ${sida.slice(0, 80)}`);
        return { url: vinnare.lokal, source: sida, steg: "M" };
      }
      log(`${id} ${c.model}: M föll — ingen av ${godkanda.length} annonsers bilder dög`);
    }
  }
  return null;
}

/** Steg L för alla kandidater parallellt, med ett tak för hela steget: de som inte hunnit är inte klara, och nästa steg tar dem. Bara de som fick en bild finns i svaret. */
export async function losLankbilder(jobId: string, kandidater: RefKandidat[], links: string[], budgetMs = 20_000): Promise<Map<string, RefTraff>> {
  const ut = new Map<string, RefTraff>();
  await Promise.all(
    kandidater.map(async (c) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tak = new Promise<null>((r) => {
        timer = setTimeout(() => r(null), budgetMs);
      });
      try {
        const t = await Promise.race([losFranLankar(c, links, jobId), tak]);
        if (t) ut.set(c.model, t);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }),
  );
  return ut;
}

/**
 * Startar steg L för svarets namn MEDAN översättningen till kort pågår (10–20 s), så att sidor, bilder och det jämförande valet redan är klara när korten finns. Inget som väljs ändras: resultatet
 * cachas på kandidatens exakta värden och används bara om kortens egna värden blir desamma; annars körs steget om efteråt, då med sidorna och bilderna redan hämtade. Ger antalet startade. Kastar aldrig.
 */
export function forvarmLankbilder(jobId: string, kandidater: RefKandidat[], links: string[]): number {
  let n = 0;
  for (const c of kandidater) {
    try {
      const { produkt, marknad } = lankarForModell(c, links);
      if (produkt.length === 0 && marknad.length === 0) continue;
      n++;
      void losFranLankar(c, links, jobId);
    } catch {
      /* förvärmningen får aldrig fälla något */
    }
  }
  if (n) log(`${jobId.slice(0, 8)} förvärmning: ${n} modeller (${kandidater.map((c) => c.model).join(", ")})`);
  return n;
}

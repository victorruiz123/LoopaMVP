import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { DATA_DIR } from "./jobStore.js";
import { vitBakgrund, vitBakgrundKravs } from "./vitBakgrund.js";

/**
 * Modellväljarens miniatyrer, hämtade EN gång och sedan våra egna.
 *
 * Kandidatbilderna pekade tidigare rakt på butikernas egna adresser: servern letade upp en
 * produktsida, plockade ut `og:image`, och skickade den adressen till telefonen. Säljaren fick
 * därmed hämta bilden själv, från ett CDN vi inte råder över, över mobilnätet — och det är det som
 * gör att rutorna står och snurrar.
 *
 * TRE SAKER GICK FEL PÅ DEN VÄGEN, och alla tre försvinner här:
 *
 *   1. STORLEKEN. En produktbild i butikens katalog är ofta 2000 px bred och ett par megabyte. Rutan
 *      den ritas i är under 200 px. Säljaren väntade alltså på hundra gånger fler bytes än skärmen
 *      kan visa.
 *   2. TYSTNADEN. Ett CDN som inte svarar ger varken fel eller bild — anslutningen är inte bruten,
 *      bara stum — och webbläsaren väntar utan tidsgräns. Väljarskärmen har en egen på tolv sekunder
 *      just därför, och tolv sekunders skimmer är precis den upplevelse som ska bort.
 *   3. LÄNKSKYDDET. Flera butiker vägrar lämna ut bilder till en främmande sida. Servern har ingen
 *      sådan spärr mot sig: den hämtar med sidans egen adress som `referer`, alltså som en läsare
 *      som redan står på produktsidan.
 *
 * HÄMTNINGEN ÄR OCKSÅ KONTROLLEN. Förut ställdes en HEAD-fråga för att se om adressen levde, och
 * sedan hoppades det bästa. Nu är beviset att bilden faktiskt ligger på disk: går den inte att hämta
 * eller att avkoda finns den inte, och kandidaten får nästa adress i stället för en tom ruta hos
 * säljaren.
 *
 * Cachen är innehållsadresserad på källadressen. Samma soffa som skannas av tio säljare hämtas en
 * gång; de nio andra får filen som redan ligger där.
 */

/**
 * Var miniatyrerna ligger. En FUNKTION och inte en konstant, för att testerna ska kunna peka om den.
 *
 * Utan den möjligheten skrev testkörningen påhittade modeller — "Sits NORDVIKEN" — i driftens
 * register, och nästa säljare som råkade ha en NORDVIKEN hade fått en bild ur ett test. Ett test som
 * kan förorena driften är värre än inget test.
 */
export function kandidatbilderDir(): string {
  return process.env.LOOPA_KANDIDATBILDER_DIR || path.join(DATA_DIR, "kandidatbilder");
}

/** Adressen klienten får. Serveras av `/api/kandidatbild/:fil` — en ren filutlämning, se server.ts. */
const URL_PREFIX = "/api/kandidatbild";

/**
 * Miniatyrens största sida.
 *
 * Rutan i väljaren är under 200 px bred. 400 räcker för dubbel pixeltäthet och lämnar marginal om
 * rutan växer; en jpeg i den storleken landar på 15–30 kB, vilket är storleksordningen "syns direkt"
 * även på ett svagt mobilnät.
 */
const MINIATYR_PX = 400;

/** Så länge en hämtning får hålla på. Bilden ligger inte på någons kritiska väg, men den får inte hänga. */
const HAMTA_TIMEOUT_MS = 6000;

/**
 * Minsta sida på en bild som får duga som produktbild — MÄTT, inte utläst.
 *
 * Sidorna bär `width`-attribut som säger vad som helst, och den gamla spärren i candidateImages
 * kunde bara tro på dem: stod ingen storlek passerade bilden. Följden var att en 58 × 58 pixlar stor
 * butiksikon från ikea.com.tw blev SÖDERHAMNs kandidatbild, uppblåst i väljaren.
 *
 * Här är bilden redan hämtad och avkodad, så frågan går att ställa till pixlarna. En bild vars
 * största sida är under 200 px är en ikon, en logotyp eller en spårpixel — aldrig en möbel — och
 * anroparen får ta nästa adress på sidan i stället.
 */
const MIN_SIDA_PX = 200;

/**
 * Bredaste förhållandet (bredd / höjd) en produktbild får ha.
 *
 * Mätt i en riktig körning (2026-10-21, Sits): kandidaten Brandon fick som "produktbild" en 1200 × 630 pixlar bred reklambanner med
 * tillverkarens logga och texten "Making furniture for people" — sidans og:image är bolagets, inte produktens. Produktbilder är
 * kvadratiska, stående eller högst 3:2 (1,5); bannrar och hjältebilder är 1,9 eller bredare. 1,75 släpper igenom varje produktbild vi
 * mätt och stoppar varje banner.
 */
export const MAX_BREDD_MOT_HOJD = 1.75;

/** Duger en bild av den här storleken som produktbild? Ikoner och spårpixlar (MIN_SIDA_PX) och bannrar (MAX_BREDD_MOT_HOJD) gör det inte. */
export function dugerSomProduktbild(width: number, height: number): boolean {
  if (Math.max(width, height) < MIN_SIDA_PX) return false;
  return width / Math.max(1, height) <= MAX_BREDD_MOT_HOJD;
}

/**
 * Taket för vad vi läser in. Produktbilder är sällan över några megabyte; en sida som skickar mer
 * skickar något annat än en bild, och den ska inte få äta minne medan den bevisar det.
 */
const MAX_BYTES = 8 * 1024 * 1024;

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

/** Filnamnet för en källadress. Innehållsadresserat, så samma bild aldrig hämtas två gånger. */
function filnamn(url: string): string {
  return `${createHash("sha1").update(url).digest("hex")}.jpg`;
}

/**
 * Hämtningar som pågår, per filnamn.
 *
 * Fyra kandidater kan peka på samma bild, och identifieringen prövar dessutom om bilden när färgen
 * blivit känd. Utan den här skulle samma adress hämtas flera gånger parallellt och skriva över sig
 * själv medan den lästes.
 */
const pagar = new Map<string, Promise<string | null>>();

/** Går miniatyren på disken att läsa, och duger den som produktbild? Miniatyrens förhållande är källbildens (skalad med `fit: inside`). */
async function miniatyrDuger(abs: string): Promise<boolean> {
  try {
    const m = await sharp(abs).metadata();
    return dugerSomProduktbild(m.width ?? 0, m.height ?? 0);
  } catch {
    return false;
  }
}

/**
 * Källadress in, lokal adress ut. Null när bilden inte gick att hämta eller inte var en bild.
 *
 * NULL ÄR ETT SVAR OCH INTE ETT FEL: anroparen tar nästa bildadress på sidan. Det är hela skillnaden
 * mot förut, då en oprövad adress skickades vidare och blev säljarens problem.
 */
export async function lokalKandidatbild(url: string, referer: string | null = null): Promise<string | null> {
  if (!/^https?:\/\//i.test(url)) return null;
  const namn = filnamn(url);
  const abs = path.join(kandidatbilderDir(), namn);

  // Redan hämtad. Det vanliga fallet så fort en modell setts en gång tidigare — men en miniatyr som lades på disk innan bannerspärren
  // fanns (eller en som skadats) ska inte få vara kvar: den prövas på samma villkor som en ny.
  if (existsSync(abs) && (await miniatyrDuger(abs))) return `${URL_PREFIX}/${namn}`;

  const pagaende = pagar.get(namn);
  if (pagaende) return await pagaende;

  const arbete = hamta(url, referer, abs, namn).finally(() => pagar.delete(namn));
  pagar.set(namn, arbete);
  return await arbete;
}

/** Kortbildens största sida när originalet bakom en bild i Googles bildrader används. Kortet i bred vy ritas på knappt 500 skärmpunkter, så 400 blir suddigt där. */
const ORIGINAL_PX = 640;
/** Bredaste original som godtas. En soffas produktbild är ofta omkring 2:1. */
const ORIGINAL_MAX_BREDD_MOT_HOJD = 2.6;

/**
 * Originalet bakom en bild i Googles bildrader (serpapi/bildrader.ts): hela möbeln i full upplösning, medan rutan i raden ofta är beskuren och ibland bara 200 px bred.
 * Ett brett original skulle falla på bannerspärren. Här kommer bilden ur Googles träffar för modellen, så den fylls i stället ut med vitt till 4:3, som är kortets form.
 */
export async function lokalOriginalbild(url: string, referer: string | null = null): Promise<string | null> {
  if (!/^https:\/\//i.test(url)) return null;
  const namn = filnamn(`original:${url}`);
  const abs = path.join(kandidatbilderDir(), namn);
  if (existsSync(abs) && (await miniatyrDuger(abs))) return `${URL_PREFIX}/${namn}`;
  // En hämtning som redan pågår (förvärmningen medan svaret översätts, se serpapi/bildrader.ts) väntas in i stället för att startas en gång till.
  const pagaende = pagar.get(namn);
  if (pagaende) return await pagaende;
  const arbete = hamta(url, referer, abs, namn, sparaOriginal).finally(() => pagar.delete(namn));
  pagar.set(namn, arbete);
  return await arbete;
}

/**
 * En PRODUKTBILD ur butikens egen variantlista (sidlasare.ts): en 3D-bild med genomskinlig bakgrund där möbeln bara upptar en bråkdel av bilden (Sweef: 1366×1708, soffan 1076×339 px mitt i). Läggs på vitt, de tomma
 * kanterna trimmas bort, och möbeln fylls ut till kortets 4:3 med en liten marginal — annars blir soffan en liten rand i mitten av kortet. Samma storleks- och bannerkrav som övriga bilder; null när bilden inte duger.
 */
export async function lokalProduktbild(url: string, referer: string | null = null): Promise<string | null> {
  if (!/^https:\/\//i.test(url)) return null;
  const namn = filnamn(`produkt:${url}`);
  const abs = path.join(kandidatbilderDir(), namn);
  if (existsSync(abs) && (await miniatyrDuger(abs))) return `${URL_PREFIX}/${namn}`;
  const pagaende = pagar.get(namn);
  if (pagaende) return await pagaende;
  const arbete = hamta(url, referer, abs, namn, sparaProduktbild).finally(() => pagar.delete(namn));
  pagar.set(namn, arbete);
  return await arbete;
}

/**
 * En produktbild ur en butiks sida (strukturerade data eller galleri) som STÅR MOT VIT BAKGRUND (2026-12-17). Vitkontrollen görs på ORIGINALET, före allt annat: en bild som inte är vit når aldrig vidare. Därefter trimmas den
 * vita marginalen och möbeln fylls ut till kortets 4:3 (som sparaProduktbild gör för 3D-bilderna). Det ger två saker som originalvägen inte gav: en soffa som fyller kortet i stället för att vara en liten rand i mitten av en
 * 2656×4000 stor bild (Jotex, Ellos), och en bred packshot (Mio Saturday, 2,6:1) som inte faller på bannerspärren.
 * Bannerspärren gäller MÖBELN efter trimningen, inte originalets vita marginal: `bred` (soffa, bord, säng) tillåter 3,5:1, övriga 1,75:1 (en stol är inte bredare). En vit banner med en logga eller text i mitten har
 * ett brett innehåll och faller på det.
 */
const VIT_MAX_BREDD_MOT_HOJD_BRED = 3.5;
export async function lokalVitProduktbild(url: string, referer: string | null = null, bred = false): Promise<string | null> {
  if (!/^https:\/\//i.test(url)) return null;
  const namn = filnamn(`${bred ? "vit" : "vits"}:${url}`);
  const abs = path.join(kandidatbilderDir(), namn);
  if (existsSync(abs) && (await miniatyrDuger(abs))) return `${URL_PREFIX}/${namn}`;
  const pagaende = pagar.get(namn);
  if (pagaende) return await pagaende;
  const arbete = hamta(url, referer, abs, namn, (ra, a, n) => sparaVitProduktbild(ra, a, n, bred ? VIT_MAX_BREDD_MOT_HOJD_BRED : MAX_BREDD_MOT_HOJD)).finally(() => pagar.delete(namn));
  pagar.set(namn, arbete);
  return await arbete;
}

async function sparaVitProduktbild(ra: Buffer, abs: string, namn: string, maxForhallande: number): Promise<string | null> {
  if (ra.length === 0 || ra.length > MAX_BYTES) return null;
  const matt = await sharp(ra).metadata();
  if (Math.max(matt.width ?? 0, matt.height ?? 0) < MIN_SIDA_PX) return null;
  // Först en rimlig storlek: en 2656×4000-bild (Jotex, Ellos) tog sex sekunder att kontrollera och trimma i full upplösning, och kortet visas i 640 px. JPEG avkodas redan förminskad.
  const liten = await sharp(ra).resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).toBuffer();
  // Originalet ska stå mot vitt. Trimning och utfyllnad till 4:3 gör annars vilken bild som helst "vit i kanten".
  if (!(await vitBakgrund(liten)).vit) return null;
  // Möbeln fyller 88 % av kortet: marginalen (6 %) ligger utanför ramen som vitkontrollen mäter (4 %), så miniatyren klarar samma kontroll som originalet.
  return await sparaProduktbild(liten, abs, namn, maxForhallande, 0.88);
}

async function sparaProduktbild(ra: Buffer, abs: string, namn: string, maxForhallande?: number, fyllning = 0.94): Promise<string | null> {
  if (ra.length === 0 || ra.length > MAX_BYTES) return null;
  const matt = await sharp(ra).metadata();
  if (Math.max(matt.width ?? 0, matt.height ?? 0) < MIN_SIDA_PX) return null;
  const vit = { r: 255, g: 255, b: 255 };
  const flat = await sharp(ra).flatten({ background: vit }).png().toBuffer();
  // Trimmen utgår från hörnpixeln (vit efter utläggningen). Blir allt bortklippt, eller nästan inget kvar, är bilden inte en möbel på ett fält.
  let trimmad: { data: Buffer; info: { width: number; height: number } };
  try {
    trimmad = await sharp(flat).trim({ threshold: 12 }).toBuffer({ resolveWithObject: true });
  } catch {
    return null;
  }
  if (trimmad.info.width < 120 || trimmad.info.height < 60) return null;
  if (maxForhallande !== undefined && trimmad.info.width / trimmad.info.height > maxForhallande) return null;
  const B = 640;
  const H = 480;
  const inre = await sharp(trimmad.data).resize(Math.round(B * fyllning), Math.round(H * fyllning), { fit: "inside", withoutEnlargement: false }).png().toBuffer({ resolveWithObject: true });
  const sidled = Math.max(0, B - inre.info.width);
  const hojdled = Math.max(0, H - inre.info.height);
  const miniatyr = await sharp(inre.data)
    .extend({ left: Math.floor(sidled / 2), right: Math.ceil(sidled / 2), top: Math.floor(hojdled / 2), bottom: Math.ceil(hojdled / 2), background: vit })
    .jpeg({ quality: 88 })
    .toBuffer();
  return await skrivMiniatyr(miniatyr, abs, namn);
}

async function sparaOriginal(ra: Buffer, abs: string, namn: string): Promise<string | null> {
  if (ra.length === 0 || ra.length > MAX_BYTES) return null;
  const matt = await sharp(ra).metadata();
  const bredd = matt.width ?? 0;
  const hojd = matt.height ?? 0;
  if (Math.max(bredd, hojd) < MIN_SIDA_PX || bredd / Math.max(1, hojd) > ORIGINAL_MAX_BREDD_MOT_HOJD) return null;

  const vit = { r: 255, g: 255, b: 255 };
  const { data, info } = await sharp(ra).flatten({ background: vit }).resize(ORIGINAL_PX, ORIGINAL_PX, { fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
  const fyll = Math.max(0, Math.ceil((info.width * 3) / 4) - info.height);
  const miniatyr = await sharp(data).extend({ top: Math.floor(fyll / 2), bottom: Math.ceil(fyll / 2), background: vit }).jpeg({ quality: 85 }).toBuffer();
  return await skrivMiniatyr(miniatyr, abs, namn);
}

async function hamta(url: string, referer: string | null, abs: string, namn: string, spara: typeof sparaMiniatyr = sparaMiniatyr): Promise<string | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(HAMTA_TIMEOUT_MS),
      redirect: "follow",
      headers: {
        "user-agent": UA,
        /**
         * INGEN AVIF, och det är inte en smaksak.
         *
         * sharp bär en libheif som inte klarar IKEA:s AVIF-ström: `Bitstream not supported by this
         * decoder`. Butikerna innehållsförhandlar — samma adress som slutar på `.jpg` lämnar ut AVIF
         * så fort vi säger att vi tar emot det — så varenda IKEA-bild föll på avkodningen, och IKEA
         * är det vanligaste märket i listan. Mätt på samma adress: med avif 519 kB som inte gick att
         * avkoda, utan avif 482 kB webp som blev en 28 kB miniatyr.
         *
         * Att be om mindre är alltså att få mer. Vill man ha AVIF tillbaka är det libheif som ska
         * bytas, inte den här raden.
         */
        accept: "image/webp,image/jpeg,image/png,image/*;q=0.8",
        // Butikens egen sida som avsändare. Det är den som gör att länkskyddade CDN:er svarar.
        ...(referer ? { referer } : {}),
      },
    });
    if (!res.ok) return null;

    const langd = Number(res.headers.get("content-length"));
    if (Number.isFinite(langd) && langd > MAX_BYTES) return null;

    return await spara(Buffer.from(await res.arrayBuffer()), abs, namn);
  } catch {
    // Timeout, avbruten anslutning, något som inte var en bild. Alla betyder samma sak för anroparen.
    return null;
  }
}

/**
 * En bild som ligger inbäddad i en sida (data:image/…;base64) i stället för bakom en adress: Googles bildrader (serpapi/bildrader.ts). Samma kontroller och samma miniatyr som
 * för en hämtad bild. Egen funktion, så att lokalKandidatbild fortsätter att bara ta emot http(s)-adresser.
 */
export async function sparaInbaddadKandidatbild(dataUri: string): Promise<string | null> {
  const m = /^data:image\/(?:jpe?g|png|webp);base64,/i.exec(dataUri);
  if (!m) return null;
  const namn = filnamn(dataUri);
  const abs = path.join(kandidatbilderDir(), namn);
  if (existsSync(abs) && (await miniatyrDuger(abs))) return `${URL_PREFIX}/${namn}`;
  try {
    return await sparaMiniatyr(Buffer.from(dataUri.slice(m[0].length), "base64"), abs, namn);
  } catch {
    return null;
  }
}

/** Prövar och skalar ner bildens bytes och lägger miniatyren på disk. Null när det inte duger; kastar när det inte går att avkoda eller skriva. */
async function sparaMiniatyr(ra: Buffer, abs: string, namn: string): Promise<string | null> {
  if (ra.length === 0 || ra.length > MAX_BYTES) return null;

  /**
   * SHARP ÄR KONTROLLEN. En felsida med statuskod 200 — den vanligaste döda bilden av alla — är
   * HTML, och HTML går inte att avkoda som en bild. Att fråga efter innehållstypen hade varit att
   * lita på ett påstående; det här är ett försök.
   *
   * `withoutEnlargement` för att en liten källbild inte ska skalas upp till suddighet, och
   * `flatten` mot vitt för att en png med genomskinlighet annars blir svart som jpeg.
   */
  const bild = sharp(ra);
  const matt = await bild.metadata();
  // Mätt storlek, inte påstådd. Se MIN_SIDA_PX och MAX_BREDD_MOT_HOJD.
  if (!dugerSomProduktbild(matt.width ?? 0, matt.height ?? 0)) return null;

  const miniatyr = await bild
    .resize(MINIATYR_PX, MINIATYR_PX, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality: 80 })
    .toBuffer();

  return await skrivMiniatyr(miniatyr, abs, namn);
}

async function skrivMiniatyr(miniatyr: Buffer, abs: string, namn: string): Promise<string> {
  await mkdir(kandidatbilderDir(), { recursive: true });
  /**
   * Skrivs under ett tillfälligt namn och byter namn sist.
   *
   * `existsSync` ovan är hela cachens uppslagning. Skrevs filen på plats direkt skulle en samtidig
   * läsare kunna se ett halvskrivet namn som "färdigt" och servera en trasig bild. Namnbytet är
   * atomärt: filen finns antingen inte, eller finns hel.
   */
  const tmp = `${abs}.${process.pid}.tmp`;
  await writeFile(tmp, miniatyr);
  await rename(tmp, abs);
  return `${URL_PREFIX}/${namn}`;
}

/**
 * REGISTRET: märke och modell → färdig miniatyr.
 *
 * Cachen ovan sparar en HÄMTNING; det här sparar hela LETANDET. Att hitta bilden till en modell tar
 * fem till tjugo sekunder — sidor ska hämtas, sökmotorer frågas, träffar rangordnas — och den tiden
 * står säljaren och tittar på ett skimmer. Men samma soffa skannas om och om igen: IKEA EKTORP är
 * inte en möbel utan en modell som tusen personer säljer. Andra gången någon ser den ska bilden vara
 * framme direkt, och det är den enda vägen till "direkt" som finns — själva letandet går inte att
 * göra snabbt.
 *
 * NYCKELN ÄR NORMALISERAD men annars ordagrann. "Ektorp", "EKTORP" och " ektorp " är samma modell;
 * "EKTORP 3-sits" är det inte, och ska inte heller vara det — en variant kan ha en annan bild.
 *
 * MISSLYCKANDEN SPARAS INTE. En modell som inte gav någon bild i dag kan ge en i morgon, när sidan
 * finns eller sökmotorn svarar. Att skriva ned ett nej hade gjort en tillfällig tystnad permanent.
 */
/**
 * `register.v4.json`, inte `register.v3.json`/`register.v2.json`: den första versionen bar bilder som valts utan bannerspärren och utan spärren mot
 * sökresultatsidor (Sits Brandon fick en reklambanner, Sits Quattro solstolar från en butiks träfflista). Den andra bar bilder som valts
 * utan att möbeltypen prövats (Sits Stella, Brandon, Quattro och Hugo — fåtöljer — stod med hörnsoffor, se candidateType.ts) och nycklades på
 * märke och modell bara, så en modell som finns som både soffa och fåtölj delade en bild. Ett nytt namn gör att de gamla posterna slutar
 * gälla utan att någon fil tas bort — modellerna letas upp på nytt, med reglerna som gäller nu. Den tredje levde några timmar och bar bilder som valts utan fotokontrollen
 * (candidateType.ts): Sits Impulse stod med en måttritning.
 */
/**
 * `register.v6.json` (2026-11-12): v5 bar bilder som valts UTAN beskrivning och säljarens foto, och nyckeln skilde inte två möbler med samma namn åt (IKEA PREBEN: den äldre pinnstolens bild sparades och
 * återanvändes för den moderna stolen). v6 börjar tomt; nycklarna bär modellens generation (se registerTyp i referensbild.ts) och bilderna skrivs bara när de valts med underlag.
 *
 * `register.v5.json` (2026-11-03): v4 bar bilder som valts före kontrollerna i candidateType.ts och externalImages.ts. Appens kort visade därför, dagar senare och utan ny kontroll, en
 * andrahandsannons källarbild för IKEA NORRNÄS och matstolen för IKEA NORDVIKEN-BARSTOLEN. Ett nytt namn gör att alla gamla poster slutar gälla. Appens (Googles bildsök) poster ligger
 * under egna nycklar ("g:…", se pipeline/identify.ts) och skrivs bara av bilder som klarat ALLA kontroller.
 */
/**
 * `register.v6.json` (2026-12-09): v5 bar bilder som valts utan kategorikontroll (kategorigrind.ts). Kedjan A → C → B litade på ett jämförande val, och kortet för Soffadirekt Stockholm (en soffa)
 * fick en fåtölj; en sådan bild hade levt kvar i registret åt varje senare säljare. Ett nytt namn gör att alla gamla poster slutar gälla (modellerna letas upp på nytt, med grinden på). Nya poster skrivs
 * bara av bilder som passerat valjBland, och bara för kandidater vars kategori är känd.
 */
/**
 * `register.v7.json` (2026-12-11): v6 bar bilder som valts utan variantkontroll (variantgrind.ts), under en nyckel utan antal sitsar. En 4-sits bild sparad för en modell hade visats för nästa
 * säljares 3-sits utan någon ny kontroll.
 */
/**
 * `register.v8.json` (2026-12-16): v7 bar en bild på fel variant (en hörnsoffa med divan för Sweef Valen XL) som sparats under några timmar då variantkravet var uppmjukat, och bilder med miljö bakom
 * möbeln. Från och med nu visas bara bilder med vit bakgrund (vitBakgrund.ts). Ett nytt namn gör att alla gamla poster slutar gälla.
 */
const REGISTER_FIL = () => path.join(kandidatbilderDir(), "register.v8.json");

let register: Map<string, string> | null = null;
/** Sidan bilden kom från, bredvid registret (nyckel som registrets). Posten bär bilden den hör till: en bild som bytts ut är en länk som inte längre gäller. */
let lankRegister: Map<string, { bild: string; kalla: string }> | null = null;
const LANK_FIL = () => path.join(kandidatbilderDir(), "register.v8.lankar.json");

/** Glömmer det inlästa registret. För tester, som byter katalog mellan körningar. */
export function slappKandidatbildsregister(): void {
  register = null;
  lankRegister = null;
}

async function laddaLankar(): Promise<Map<string, { bild: string; kalla: string }>> {
  if (lankRegister) return lankRegister;
  try {
    const rå: unknown = JSON.parse(await readFile(LANK_FIL(), "utf8"));
    const poster = Object.entries(rå as Record<string, unknown>).filter((p): p is [string, { bild: string; kalla: string }] => {
      const v = p[1] as { bild?: unknown; kalla?: unknown } | null;
      return !!v && typeof v.bild === "string" && typeof v.kalla === "string";
    });
    lankRegister = new Map(poster);
  } catch {
    lankRegister = new Map();
  }
  return lankRegister;
}

/** Typen är med i nyckeln när den är känd: Brandon som fåtölj och Brandon som soffa är två bilder. Okänd typ ger samma nyckel som förut. */
function nyckel(brand: string | null | undefined, model: string, typ?: string | null): string {
  return `${(brand ?? "").trim().toLowerCase()}|${model.trim().toLowerCase()}${typ ? `|${typ}` : ""}`;
}

async function laddaRegister(): Promise<Map<string, string>> {
  if (register) return register;
  try {
    const rå: unknown = JSON.parse(await readFile(REGISTER_FIL(), "utf8"));
    const poster = Object.entries(rå as Record<string, unknown>).filter(
      (p): p is [string, string] => typeof p[1] === "string",
    );
    register = new Map(poster);
  } catch {
    // Finns inte än, eller är trasig. Ett register som inte går att läsa är ett tomt register —
    // det kostar en långsam omgång, aldrig ett fel.
    register = new Map();
  }
  return register;
}

/** Modellens miniatyr, om någon hittat den förut. Null betyder "leta". */
export async function registreradKandidatbild(
  brand: string | null | undefined,
  model: string,
  typ?: string | null,
): Promise<string | null> {
  const träff = (await laddaRegister()).get(nyckel(brand, model, typ));
  if (!träff) return null;
  /**
   * Filen måste ligga kvar. Registret pekar på disk, och disken kan ha städats — en post som pekar
   * på en borttagen fil är värre än ingen post: den ger säljaren en trasig ruta i stället för ett
   * letande som hade kunnat lyckas.
   */
  const fil = path.join(kandidatbilderDir(), path.basename(träff));
  if (!existsSync(fil) || !(await miniatyrDuger(fil))) return null;
  /**
   * Bilden prövas på nytt varje gång den läses ur registret (2026-12-17). En post är skriven under de regler som gällde då: Valen Pre-made (XL) visades på en soffa på svart bakgrund, en divansoffa,
   * som sparats kvällen innan vitkontrollen fick sin spärr mot mörka bakgrundsrutor, och den levde kvar i registret trots att dagens regler hade stoppat den. Kontrollen är gratis (en miniatyr läses).
   * Faller bilden nu är posten som om den inte fanns: modellen letas upp på nytt, och den nya bilden skriver över den gamla.
   */
  if (vitBakgrundKravs() && !(await vitBakgrund(fil)).vit) return null;
  return träff;
}

/**
 * Sidan som registrets bild hämtades från, eller null. Förut gav en registerträff bilden men ingen länk (2026-12-18: Bolias adresser är nummer, "…/02-023-40_00246/", så länken ur AI-svaret
 * bär inget modellnamn och föll; kortet fick en bild man inte kunde kontrollera). Länken gäller bara så länge registrets bild är den bild den sparades med.
 */
export async function registreradKallank(brand: string | null | undefined, model: string, typ?: string | null): Promise<string | null> {
  const k = nyckel(brand, model, typ);
  const l = (await laddaLankar()).get(k);
  if (!l) return null;
  return (await laddaRegister()).get(k) === l.bild ? l.kalla : null;
}

/**
 * Skriver ned det som hittats. Tyst vid fel: ett register som inte kan skrivas är en långsam nästa gång.
 * `kalla` är produktsidan bilden kommer från, och ges bara när bild och sida hör ihop (steg A). Utan `kalla` rensas en gammal länk för den nyckeln när bilden byts.
 */
export async function registreraKandidatbilder(
  poster: Array<{ brand: string | null | undefined; model: string; typ?: string | null; url: string; kalla?: string | null }>,
): Promise<void> {
  const reg = await laddaRegister();
  const lankar = await laddaLankar();
  let nytt = false;
  let nyaLankar = false;
  for (const p of poster) {
    if (!p.url.startsWith(URL_PREFIX)) continue;
    const k = nyckel(p.brand, p.model, p.typ);
    if (reg.get(k) !== p.url) {
      reg.set(k, p.url);
      nytt = true;
    }
    const gammal = lankar.get(k);
    if (p.kalla && /^https?:\/\//i.test(p.kalla)) {
      if (!gammal || gammal.bild !== p.url || gammal.kalla !== p.kalla) {
        lankar.set(k, { bild: p.url, kalla: p.kalla });
        nyaLankar = true;
      }
    } else if (gammal && gammal.bild !== p.url) {
      lankar.delete(k);
      nyaLankar = true;
    }
  }
  if (!nytt && !nyaLankar) return;
  try {
    await mkdir(kandidatbilderDir(), { recursive: true });
    const skriv = async (fil: string, data: unknown) => {
      const tmp = `${fil}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(data, null, 0), "utf8");
      await rename(tmp, fil);
    };
    if (nytt) await skriv(REGISTER_FIL(), Object.fromEntries(reg));
    if (nyaLankar) await skriv(LANK_FIL(), Object.fromEntries(lankar));
  } catch {
    /* se doc-kommentaren */
  }
}

/**
 * Är filnamnet ett vi själva kan ha skrivit?
 *
 * Porten tar ett filnamn ur adressen, och en adress är något vem som helst skriver. Namnen är
 * sha1-summor med känd form, så kravet kan ställas exakt i stället för att leta efter `..` — allt
 * som inte är fyrtio hexadecimaler och `.jpg` är inte vårt, oavsett vad det försöker vara.
 */
export function giltigtKandidatbildsnamn(namn: string): boolean {
  return /^[0-9a-f]{40}\.jpg$/.test(namn);
}

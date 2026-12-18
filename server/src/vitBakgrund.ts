import sharp from "sharp";

/**
 * Står möbeln mot vit bakgrund? (2026-12-16, användarens krav: bara produktbilder på vitt, inga miljöbilder.)
 *
 * Miljöbilder (en soffa i ett vardagsrum, en studiobild mot beige vägg) är den vanligaste källan till fel bild på ett modellkort: de visar ofta hela serien, en annan storlek eller ett annat utförande,
 * och bildkontrollen kan inte avgöra det. En produktbild på vitt visar möbeln och inget annat.
 *
 * Mätningen: bilden skalas ner, och den yttersta ramen (några procent av sidan) räknas. En pixel är "vit" när alla kanaler är över VIT_MIN och den är nästan färglös (en grå skuggkant duger,
 * en beige vägg gör det inte). Genomskinlighet räknas som vitt, för bilden visas mot vitt (kortets ruta är vit). Ren utöver bildens bytes; kastar aldrig.
 */
export interface VitBakgrund {
  /** Andelen av ramens pixlar som är vita (0–1). */
  andel: number;
  vit: boolean;
}

const MATT_PX = 96;
/** Under det här är en pixel inte vit. Mätt på produktbilder: IKEA 250–255, Sofacompany 245–255; beige studiovägg 190–215; ljusgrå vägg 225–235. */
const VIT_MIN = 238;
/** Största skillnaden mellan starkaste och svagaste kanalen för att pixeln ska räknas som färglös. */
const VIT_FARG = 14;
/** Så stor andel av ramen som måste vara vit. */
const VIT_ANDEL = 0.9;

export function vitBakgrundPaPixlar(rgb: Uint8Array | Buffer, bredd: number, hojd: number, kanaler: number): VitBakgrund {
  const ram = Math.max(2, Math.round(Math.min(bredd, hojd) * 0.04));
  let tot = 0;
  let vita = 0;
  for (let y = 0; y < hojd; y++) {
    const kantRad = y < ram || y >= hojd - ram;
    for (let x = 0; x < bredd; x++) {
      if (!kantRad && x >= ram && x < bredd - ram) continue;
      const i = (y * bredd + x) * kanaler;
      const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2];
      tot++;
      if (Math.min(r, g, b) >= VIT_MIN && Math.max(r, g, b) - Math.min(r, g, b) <= VIT_FARG) vita++;
    }
  }
  const andel = tot > 0 ? vita / tot : 0;
  return { andel, vit: andel >= VIT_ANDEL && !arBakgrundsruta(rgb, bredd, hojd, kanaler) };
}

const arVit = (r: number, g: number, b: number): boolean => Math.min(r, g, b) >= VIT_MIN && Math.max(r, g, b) - Math.min(r, g, b) <= VIT_FARG;

/**
 * Är det "vita" bara en ram runt en ensfärgad ruta? (Fältprov 2026-12-16: en soffa på svart bakgrund, ett genomskinligt original som miniatyren ritat svart, stod i en kvadrat med vit kant och klarade ramkontrollen.)
 * Rutan hittas som omskrivande rektangel kring allt som inte är vitt. Är rektangelns innersta kant (bandet strax innanför) ensfärgad och inte vit är det en bakgrund och inte en möbel: en möbels silhuett nuddar sin rektangel
 * på några ställen, resten av kanten är vit bakgrund.
 */
function arBakgrundsruta(rgb: Uint8Array | Buffer, bredd: number, hojd: number, kanaler: number): boolean {
  let x0 = bredd, y0 = hojd, x1 = -1, y1 = -1;
  for (let y = 0; y < hojd; y++) for (let x = 0; x < bredd; x++) {
    const i = (y * bredd + x) * kanaler;
    if (!arVit(rgb[i], rgb[i + 1], rgb[i + 2])) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 - x0 < 12 || y1 - y0 < 12) return false;
  const px: number[][] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    // Bandet börjar två pixlar innanför rektangelns kant och är tre pixlar brett: kanten själv är en övergång (nedskalningen blandar vitt och svart) och räknas inte.
    const d = Math.min(y - y0, y1 - y, x - x0, x1 - x);
    if (d < 2 || d > 4) continue;
    const i = (y * bredd + x) * kanaler;
    px.push([rgb[i], rgb[i + 1], rgb[i + 2]]);
  }
  const mean = [0, 1, 2].map((k) => px.reduce((a, p) => a + p[k], 0) / px.length);
  if (arVit(mean[0], mean[1], mean[2])) return false;
  // Bara MÖRKA bakgrundsrutor (svart är vad en miniatyr av ett genomskinligt original ritas som). En ljus eller färgad kant är lika ofta en beige soffa som fyller sin rektangel: 5 av 30 vita produktbilder
  // på ljusa soffor föll när kravet gällde alla färger (mätt på sparade sökningar 2026-12-16).
  if (Math.max(mean[0], mean[1], mean[2]) > 90) return false;
  const avstand = (r: number, g: number, b: number): number => Math.max(Math.abs(r - mean[0]), Math.abs(g - mean[1]), Math.abs(b - mean[2]));
  const lika = px.filter((p) => avstand(p[0], p[1], p[2]) <= 40).length / px.length;
  if (lika < 0.8) return false;
  // En ensfärgad möbel (en beige eller svart soffa som fyller sin rektangel) har också en ensfärgad kant. Skillnaden: i en bakgrundsruta finns något ANNAT inuti (en vit soffa på svart), minst var åttonde pixel
  // skiljer sig kraftigt från kantens färg; i en ensfärgad möbel är nästan allt inuti samma färg (skuggor och sömmar är få).
  let inre = 0;
  let annat = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (Math.min(y - y0, y1 - y, x - x0, x1 - x) <= 4) continue;
    const i = (y * bredd + x) * kanaler;
    inre++;
    if (avstand(rgb[i], rgb[i + 1], rgb[i + 2]) >= 70) annat++;
  }
  return inre > 0 && annat / inre >= 0.12;
}

/** Bytes in (jpeg, png, webp), svar ut. Går bilden inte att läsa är svaret "inte vit": hellre ingen bild än en oprövad. */
/** Så stor andel av bilden som ska vara genomskinlig för att den räknas som ett utklipp (en möbel utan bakgrund). */
const UTKLIPP_ANDEL = 0.3;
/** Lägsta genomskinliga andel när minst två hörn är genomskinliga (tätt beskuren möbel). */
const UTKLIPP_HORN_MIN = 0.03;

export async function vitBakgrund(bytes: Buffer | string): Promise<VitBakgrund> {
  try {
    // UTKLIPP (2026-12-17): en PNG eller WebP med genomskinlig bakgrund (Bolias galleri) är en möbel utan bakgrund och ritas mot kortets vita ruta. Dess ram kan ändå vara full av möbel (en soffa som fyller hela bredden), så
    // ramkontrollen nedan ger fel; genomskinligheten själv är beviset. En miljöbild eller ett studiofoto har ingen genomskinlighet.
    const meta = await sharp(bytes).metadata();
    if (meta.hasAlpha) {
      const a = await sharp(bytes).resize(MATT_PX, MATT_PX, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const genomskinlig = (x: number, y: number): boolean => a.data[(y * a.info.width + x) * 4 + 3] < 16;
      let genomskinliga = 0;
      for (let i = 3; i < a.data.length; i += 4) if (a.data[i] < 16) genomskinliga++;
      const andelGenomskinlig = genomskinliga / (a.info.width * a.info.height);
      if (andelGenomskinlig >= UTKLIPP_ANDEL) return { andel: 1, vit: true };
      // En tätt beskuren bred möbel (Bolia Sepia: 1024x322, soffan fyller bredden och har rundade fötter) har bara en femtedel genomskinlig yta och kanske bara två tomma hörn: det är ändå ett utklipp. Ett foto eller en miljöbild har inga genomskinliga hörn.
      if (andelGenomskinlig >= UTKLIPP_HORN_MIN) {
        const sida = Math.max(2, Math.round(Math.min(a.info.width, a.info.height) * 0.12));
        const hornTomt = (x0: number, y0: number): boolean => {
          let tomma = 0;
          for (let y = y0; y < y0 + sida; y++) for (let x = x0; x < x0 + sida; x++) if (genomskinlig(x, y)) tomma++;
          return tomma / (sida * sida) >= 0.9;
        };
        const w = a.info.width, h = a.info.height;
        const tomma = [hornTomt(0, 0), hornTomt(w - sida, 0), hornTomt(0, h - sida), hornTomt(w - sida, h - sida)].filter(Boolean).length;
        if (tomma >= 2) return { andel: 1, vit: true };
      }
    }
    // Samma ordning som kandidatbild.ts (skala, sedan fyll genomskinligt med vitt): flatten före resize kraschade i libvips på png med genomskinlighet.
    const { data, info } = await sharp(bytes)
      .resize(MATT_PX, MATT_PX, { fit: "inside" })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return vitBakgrundPaPixlar(data, info.width, info.height, info.channels);
  } catch (e) {
    if (process.env.LOOPA_VIT_DEBUG) console.error("[vit]", e);
    return { andel: 0, vit: false };
  }
}

/** Nödbroms: LOOPA_VIT_BAKGRUND=0 stänger av kravet (bilder med miljö släpps igenom igen). */
export const vitBakgrundKravs = (): boolean => process.env.LOOPA_VIT_BAKGRUND !== "0";

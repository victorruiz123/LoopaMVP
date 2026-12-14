/**
 * AI-FRÅGAN REDAN VID OMSLAGSFOTOT (2026-12-14, säljarens krav: inget onödigt väntande).
 *
 * Frågan till Googles AI-läge bär bara omslagsbilden och märket, och båda finns så fort första fotot är taget. Förut ställdes den först när alla bilder var tagna och jobbet skapat, så säljaren
 * satt av hela svarstiden (12–60 s) efter "fortsätt". Nu går den iväg direkt och svaret väntar in resten av fotograferingen; App.tsx hämtar det när jobbet finns.
 *
 * Det kostar en sökning i onödan om säljaren tar om omslaget eller avbryter. Därför högst MAX_TIDIGA per fotografering; därefter ställs frågan vid inskicket, som förut.
 */

import { serpApiBridgeAktiv, syncSerpApiBridge } from "./serpApiBridge";
import type { LoopaAppBridge } from "./appBridge";

export type AiSvar = Awaited<ReturnType<LoopaAppBridge["identify"]>>;

const MAX_TIDIGA = 2;

let pagaende: { brand: string; bild: string; svar: Promise<AiSvar> } | null = null;
let antal = 0;
/** Vilken fråga som gäller: en äldre som ännu inte ställts får inte ställas. */
let senaste = 0;

/** Omslagsfotot är taget: ställ frågan nu, om flödet är på. Fel syns först för den som hämtar svaret, och då ställs frågan på vanligt sätt. */
export function startaTidigt(brand: string, bild: string): void {
  if (pagaende && pagaende.brand === brand && pagaende.bild === bild) return;
  if (antal >= MAX_TIDIGA) return;
  antal += 1;
  const mitt = ++senaste;
  const ersatt = () => {
    if (mitt !== senaste) throw new Error("omslaget byttes: frågan ställs inte");
  };
  const svar = (async () => {
    await syncSerpApiBridge();
    ersatt();
    const app = window.loopaApp;
    if (!app || !serpApiBridgeAktiv() || app.flags?.allImages) throw new Error("tidig fråga används inte här");
    await app.prepare({ images: [bild] });
    ersatt();
    return app.identify({ brand, furnitureType: null, typUrBild: true });
  })();
  svar.catch((err) => console.info("[loopa-app] tidig AI-fråga:", err instanceof Error ? err.message : err));
  pagaende = { brand, bild, svar };
}

/** Svaret för just det här märket och omslaget, eller null. Lämnas ut en gång; efter det börjar räkningen om. */
export function taTidigt(brand: string, bild: string): Promise<AiSvar> | null {
  const p = pagaende;
  pagaende = null;
  antal = 0;
  if (p && p.brand === brand && p.bild === bild) return p.svar;
  senaste += 1;
  return null;
}

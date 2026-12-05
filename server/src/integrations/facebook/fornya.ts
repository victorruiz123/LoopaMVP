/**
 * Förnyar Marketplace-inlägg automatiskt: allt som står under "Att förnya" i säljaröversikten.
 *
 * UPPMÄTT 2026-12-05, inloggad som kontot 100090024781765, svensk yta:
 *
 *   Ingången  Säljaröversikten (/marketplace/you/dashboard) har rutan "Att förnya <antal>". Den öppnar
 *             /marketplace/selling/renew_listings/, som också går att gå till direkt.
 *   Dialogen  [role=dialog][aria-label="Förnya inlägg"]: en rad per inlägg — rubrik, pris och knappen
 *             [role=button][aria-label="Förnya"] — samt "Klart" och "Stäng".
 *   Klicket   Knappen byter till aria-label="Förnyad" med aria-disabled="true". Inget mer frågas.
 *
 * Alla inlägg i listan förnyas, även sådana som lagts upp för hand: att förnya ändrar ingenting i
 * annonsen, det flyttar den bara upp i flödet.
 */

import type { Page } from "playwright";
import { facebookConfigured } from "./config.js";
import { FacebookInterrupt } from "./checkpoint.js";
import { assertNoInterrupt, fbUrl, recordInterrupt, screenshot, withFacebookBrowser } from "./session.js";
import { logEvent } from "./store.js";

const WORKER = "fornya";
const DIALOG = '[role="dialog"][aria-label="Förnya inlägg"]';
const KNAPP = '[role="button"][aria-label="Förnya"]';
const KLAR = '[role="button"][aria-label="Förnyad"]';

export interface FornyaRad {
  rubrik: string;
  pris: string | null;
  status: "fornyad" | "att-fornya" | "fel";
  fel?: string;
}

export interface FornyaResultat {
  skarpt: boolean;
  rader: FornyaRad[];
}

/** "Chilli .\n2 000 kr\nFörnya" → rubrik och pris. Ren logik, testas. */
export function tolkaRad(text: string): { rubrik: string; pris: string | null } {
  const delar = text
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !/^förnya(d)?$/i.test(s));
  const prisIndex = delar.findIndex((s) => /\d\s*kr$/i.test(s));
  const pris = prisIndex >= 0 ? delar[prisIndex] : null;
  const rubrik = delar.filter((_, i) => i !== prisIndex).join(" ") || "(utan rubrik)";
  return { rubrik, pris };
}

const RADKNAPPAR = `${KNAPP}, ${KLAR}`;

/**
 * Radernas text, en per knapp: klättra uppåt så länge föräldern bara har EN radknapp (Förnya eller
 * Förnyad), och aldrig ut ur dialogen — annars blir den sista kvarvarande raden hela sidan.
 */
async function radTexter(page: Page, knapp: string): Promise<string[]> {
  return page
    .locator(DIALOG)
    .locator(knapp)
    .evaluateAll((knappar, sel) =>
      knappar.map((b) => {
        let e: Element = b;
        while (e.parentElement && e.parentElement.getAttribute("role") !== "dialog" && e.parentElement.querySelectorAll(sel).length === 1) e = e.parentElement;
        return (e as HTMLElement).innerText ?? "";
      }),
    RADKNAPPAR);
}

/**
 * Öppnar listan och förnyar varje inlägg i den. Utan `skarpt` listas inläggen bara — inget klickas.
 */
export async function fornyaInlagg(opts: { skarpt: boolean }): Promise<FornyaResultat> {
  return withFacebookBrowser(WORKER, async ({ page }) => {
    const rader: FornyaRad[] = [];
    try {
      await page.goto(fbUrl("/marketplace/selling/renew_listings/"), { waitUntil: "domcontentloaded", timeout: 45_000 });
      await assertNoInterrupt(page, "förnya: öppna listan");
      const dialog = page.locator(DIALOG);
      const syns = await dialog
        .waitFor({ state: "visible", timeout: 25_000 })
        .then(() => true)
        .catch(() => false);
      if (!syns) {
        await assertNoInterrupt(page, "förnya: väntar på dialogen");
        // Ingen dialog och inget avbrott: listan är tom eller sidan har ändrats. Skärmbild för felsökning.
        const bild = await screenshot(page, "fornya_ingen_dialog");
        await logEvent({ worker: WORKER, level: "warning", action: "INGEN_LISTA", target: null, detail: `Dialogen "Förnya inlägg" syntes inte (${page.url()}). Skärmbild: ${bild ?? "–"}` });
        return { skarpt: opts.skarpt, rader };
      }
      await page.waitForTimeout(2_000); // raderna laddas efter dialogens ram

      if (!opts.skarpt) {
        for (const t of await radTexter(page, KNAPP)) rader.push({ ...tolkaRad(t), status: "att-fornya" });
        return { skarpt: false, rader };
      }

      // Skarpt: klicka den första kvarvarande knappen tills inga finns. Taket skyddar mot en knapp som aldrig byter läge.
      for (let varv = 0; varv < 50; varv++) {
        const kvar = await dialog.locator(KNAPP).count();
        if (!kvar) break;
        const rad = tolkaRad((await radTexter(page, KNAPP))[0] ?? "");
        const fornyadeFore = await dialog.locator(KLAR).count();
        await dialog.locator(KNAPP).first().click();
        const ok = await page
          .waitForFunction(
            ({ d, k, n }) => (document.querySelector(d)?.querySelectorAll(k).length ?? 0) > n,
            { d: DIALOG, k: KLAR, n: fornyadeFore },
            { timeout: 15_000 },
          )
          .then(() => true)
          .catch(() => false);
        if (!ok) {
          await assertNoInterrupt(page, `förnya: ${rad.rubrik}`);
          const bild = await screenshot(page, "fornya_fastnade");
          rader.push({ ...rad, status: "fel", fel: "Knappen bytte inte till Förnyad" });
          await logEvent({ worker: WORKER, level: "error", action: "FORNYA_FEL", target: rad.rubrik, detail: `Knappen bytte inte till "Förnyad" inom 15 s — stoppar. Skärmbild: ${bild ?? "–"}` });
          break;
        }
        rader.push({ ...rad, status: "fornyad" });
        await logEvent({ worker: WORKER, level: "info", action: "FORNYAD", target: rad.rubrik, detail: `Förnyade "${rad.rubrik}"${rad.pris ? ` (${rad.pris})` : ""}.` });
        await page.waitForTimeout(2_000 + Math.floor(Math.random() * 2_000)); // lugn takt, inte en salva
      }
      return { skarpt: true, rader };
    } catch (err) {
      if (err instanceof FacebookInterrupt) await recordInterrupt(err, { worker: WORKER }, rader.length ? `förnyade ${rader.length}` : null);
      throw err;
    }
  });
}

/**
 * FACEBOOK_FORNYA=pa slår på den automatiska förnyelsen, var FACEBOOK_FORNYA_TIMMAR:e timme (6). Av som förval.
 * Facebook låter ett inlägg förnyas först efter några dagar, så täta varv gör ingen nytta.
 */
export function startFacebookFornya(): void {
  const lage = (process.env.FACEBOOK_FORNYA ?? "av").trim().toLowerCase();
  if (lage !== "pa" && lage !== "på") {
    console.info(`[facebook-fornya] avstängd (FACEBOOK_FORNYA=${lage})`);
    return;
  }
  if (!facebookConfigured()) {
    console.info("[facebook-fornya] Facebook är inte konfigurerat — av");
    return;
  }
  const timmar = Math.max(1, Number(process.env.FACEBOOK_FORNYA_TIMMAR ?? 6) || 6);
  const varv = () =>
    fornyaInlagg({ skarpt: true })
      .then((r) => {
        const n = r.rader.filter((x) => x.status === "fornyad").length;
        if (n) console.info(`[facebook-fornya] förnyade ${n}: ${r.rader.map((x) => x.rubrik).join(", ")}`);
      })
      .catch((err) => console.warn(`[facebook-fornya] körningen föll: ${err instanceof Error ? err.message : String(err)}`));
  setTimeout(() => void varv(), 20 * 60_000).unref();
  setInterval(() => void varv(), timmar * 3_600_000).unref();
  console.info(`[facebook-fornya] på, var ${timmar}:e timme`);
}

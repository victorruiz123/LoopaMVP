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
import { facebookConfigured, facebookDryRun } from "./config.js";
import { FacebookInterrupt } from "./checkpoint.js";
import { assertNoInterrupt, fbUrl, recordInterrupt, screenshot, withFacebookBrowser } from "./session.js";
import { logEvent, readSettings } from "./store.js";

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
      // Raderna laddas efter dialogens ram. Vänta tills antingen en radknapp eller tomtexten syns (uppmätt
      // 2026-12-05: "Du har inga fler inlägg som är kvalificerade för att kunna förnyas.") — annars kan en
      // långsam sida se tom ut.
      const laddad = await page
        .waitForFunction(
          ({ d, k }) => {
            const el = document.querySelector(d);
            return !!el && (el.querySelector(k) !== null || /inga (fler )?inlägg/i.test((el as HTMLElement).innerText));
          },
          { d: DIALOG, k: RADKNAPPAR },
          { timeout: 20_000 },
        )
        .then(() => true)
        .catch(() => false);
      if (!laddad) {
        await assertNoInterrupt(page, "förnya: väntar på raderna");
        const bild = await screenshot(page, "fornya_okand_lista");
        await logEvent({ worker: WORKER, level: "warning", action: "OKAND_LISTA", target: null, detail: `Dialogen visade varken inlägg eller tomtexten inom 20 s. Skärmbild: ${bild ?? "–"}` });
        return { skarpt: opts.skarpt, rader };
      }
      await page.waitForTimeout(1_000); // låt resten av raderna komma med

      if (!opts.skarpt) {
        for (const t of await radTexter(page, KNAPP)) rader.push({ ...tolkaRad(t), status: "att-fornya" });
        return { skarpt: false, rader };
      }

      // Skarpt: klicka den första kvarvarande knappen tills inga finns. Taket skyddar mot en knapp som aldrig byter läge.
      for (let varv = 0; varv < 50; varv++) {
        const kvar = await dialog.locator(KNAPP).count();
        if (!kvar) break;
        const rad = tolkaRad((await radTexter(page, KNAPP))[0] ?? "");
        await dialog.locator(KNAPP).first().click();
        // Klart när en Förnya-knapp mindre finns: knappen har bytt till "Förnyad" (uppmätt) eller raden försvunnit.
        const ok = await page
          .waitForFunction(
            ({ d, k, n }) => (document.querySelector(d)?.querySelectorAll(k).length ?? 0) < n,
            { d: DIALOG, k: KNAPP, n: kvar },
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
 * Ett automatiskt varv. Står still när Marketplace är pausat i panelen, och bara listar (klickar inget)
 * när FACEBOOK_DRY_RUN är på — samma brytare som resten av Facebook-roboten.
 */
export async function automatisktVarv(): Promise<FornyaResultat | null> {
  if ((await readSettings()).marketplacePaused) {
    console.info("[facebook-fornya] Marketplace är pausat i panelen — hoppar över");
    return null;
  }
  const skarpt = !facebookDryRun();
  const r = await fornyaInlagg({ skarpt });
  const n = r.rader.filter((x) => x.status === "fornyad").length;
  if (n) console.info(`[facebook-fornya] förnyade ${n}: ${r.rader.filter((x) => x.status === "fornyad").map((x) => x.rubrik).join(", ")}`);
  if (!skarpt && r.rader.length) console.info(`[facebook-fornya] FACEBOOK_DRY_RUN — skulle ha förnyat: ${r.rader.map((x) => x.rubrik).join(", ")}`);
  return r;
}

/**
 * FACEBOOK_FORNYA=pa slår på den automatiska förnyelsen, var FACEBOOK_FORNYA_TIMMAR:e timme (6). Av som förval.
 * Facebook låter ett inlägg förnyas först efter några dagar, så täta varv gör ingen nytta.
 * Returnerar om den startades (för testerna).
 */
export function startFacebookFornya(): boolean {
  const lage = (process.env.FACEBOOK_FORNYA ?? "av").trim().toLowerCase();
  if (lage !== "pa" && lage !== "på") {
    console.info(`[facebook-fornya] avstängd (FACEBOOK_FORNYA=${lage})`);
    return false;
  }
  if (!facebookConfigured()) {
    console.info("[facebook-fornya] Facebook är inte konfigurerat — av");
    return false;
  }
  const timmar = Math.max(1, Number(process.env.FACEBOOK_FORNYA_TIMMAR ?? 6) || 6);
  const varv = () => automatisktVarv().catch((err) => console.warn(`[facebook-fornya] körningen föll: ${err instanceof Error ? err.message : String(err)}`));
  setTimeout(() => void varv(), 20 * 60_000).unref();
  setInterval(() => void varv(), timmar * 3_600_000).unref();
  console.info(`[facebook-fornya] på, var ${timmar}:e timme`);
  return true;
}

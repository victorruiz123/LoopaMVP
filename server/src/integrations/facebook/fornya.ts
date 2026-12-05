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

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright";
import { facebookConfigured, facebookDataDir, facebookDryRun } from "./config.js";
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
      else {
        const bild = await screenshot(page, "fornya_kraschade");
        await logEvent({ worker: WORKER, level: "error", action: "FORNYA_FEL", target: null, detail: `${err instanceof Error ? err.message : String(err)} (efter ${rader.length} förnyade). Skärmbild: ${bild ?? "–"}` });
      }
      throw err;
    }
  });
}

// ─── Schemat: var FACEBOOK_FORNYA_DAGAR:e dag (3), oberoende av omstarter ──────────────────────────

/** Sparas i data/facebook/fornya.json så att en omstart av servern inte nollställer räkningen. */
export interface FornyaTillstand {
  /** Senaste varvet som gick igenom utan fel. */
  senastKlartAt: string | null;
  /** Senaste försöket, lyckat eller inte. */
  senastForsokAt: string | null;
}

const TIMME = 3_600_000;
/** Efter ett misslyckat varv: nytt försök så här snart, inte först om tre dagar. */
const OMFORSOK_TIMMAR = 6;

export function fornyaDagar(): number {
  const n = Number(process.env.FACEBOOK_FORNYA_DAGAR ?? 3);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

/** Är det dags för ett varv? Ren logik, testas. */
export function arDags(t: FornyaTillstand, nu: number, dagar = fornyaDagar()): boolean {
  const klart = t.senastKlartAt ? Date.parse(t.senastKlartAt) : NaN;
  const forsok = t.senastForsokAt ? Date.parse(t.senastForsokAt) : NaN;
  if (Number.isFinite(forsok) && nu - forsok < OMFORSOK_TIMMAR * TIMME) return false; // vila efter varje försök
  return !Number.isFinite(klart) || nu - klart >= dagar * 24 * TIMME - 30 * 60_000; // halvtimmes marginal mot timkollen
}

const tillstandsFil = () => path.join(facebookDataDir(), "fornya.json");

export async function lasTillstand(): Promise<FornyaTillstand> {
  try {
    const t = JSON.parse(await readFile(tillstandsFil(), "utf-8")) as Partial<FornyaTillstand>;
    return { senastKlartAt: t.senastKlartAt ?? null, senastForsokAt: t.senastForsokAt ?? null };
  } catch {
    return { senastKlartAt: null, senastForsokAt: null };
  }
}

async function sparaTillstand(t: FornyaTillstand): Promise<void> {
  await mkdir(path.dirname(tillstandsFil()), { recursive: true });
  await writeFile(tillstandsFil(), JSON.stringify(t, null, 2));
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
 * Timkollen: kör ett varv om det är dags (arDags) och bokför utfallet. Ett varv räknas som klart bara när
 * det gick utan fel; annars görs ett nytt försök om OMFORSOK_TIMMAR. Returnerar om ett varv kördes.
 */
export async function kollaOchKor(nu = Date.now()): Promise<boolean> {
  const t = await lasTillstand();
  if (!arDags(t, nu)) return false;
  const forsokAt = new Date(nu).toISOString();
  await sparaTillstand({ ...t, senastForsokAt: forsokAt });
  try {
    const r = await automatisktVarv();
    if (r === null) {
      // Pausat: räkna inte som försök, så att varvet körs inom en timme efter att pausen hävts.
      await sparaTillstand(t);
      return false;
    }
    if (!r.rader.some((x) => x.status === "fel")) await sparaTillstand({ senastKlartAt: forsokAt, senastForsokAt: forsokAt });
  } catch (err) {
    console.warn(`[facebook-fornya] körningen föll, nytt försök om ${OMFORSOK_TIMMAR} h: ${err instanceof Error ? err.message : String(err)}`);
  }
  return true;
}

/**
 * FACEBOOK_FORNYA=pa slår på den automatiska förnyelsen: var FACEBOOK_FORNYA_DAGAR:e dag (3). Av som förval.
 * Kollar en gång i timmen om det är dags; när det senast gick står i data/facebook/fornya.json.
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
  const kolla = () => kollaOchKor().catch((err) => console.warn(`[facebook-fornya] timkollen föll: ${err instanceof Error ? err.message : String(err)}`));
  setTimeout(() => void kolla(), 20 * 60_000).unref();
  setInterval(() => void kolla(), TIMME).unref();
  console.info(`[facebook-fornya] på, var ${fornyaDagar()}:e dag (kollar varje timme)`);
  return true;
}

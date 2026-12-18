/**
 * Automatiskt godkännande av annonser som inte behöver en människa.
 *
 * VARFÖR. Varje annons stod i kö tills en admin hunnit öppna panelen. För säljaren är det en väntan
 * på en sak de redan gjort klart — och en annons som inte syns är en annons som inte säljer. Nästan
 * alla annonser är dessutom fullt rutinmässiga: säljaren valde modell, skicket gick att bedöma,
 * priset finns och annonsgranskaren (granskning/agent.ts) hittade ingenting att anmärka på.
 *
 * AVSTÄNGT SOM STANDARD. Att lägga ut en annons på Tradera, Blocket och i butiken är utåtriktat och
 * går inte att ta tillbaka utan spår. Därför gör inget här något förrän `LOOPA_AUTOGODKANN=1` är satt
 * på servern — av en människa, medvetet. Utan flaggan är beteendet exakt det gamla: kön, och admin
 * trycker godkänn.
 *
 * VEM SOM ALLTID GÅR TILL EN MÄNNISKA — varje rad nedan är ett skäl att inte godkänna automatiskt:
 *   • granskaren sa något annat än "godkänn" utan anmärkningar, föll, eller är inte klar
 *   • något obligatoriskt saknas, eller annonsen är markerad ofullständig
 *   • priset saknas
 *   • en skada som bilderna visar har sagts emot eller ändrats av säljaren, eller är fortfarande
 *     osäker och obesvarad. Att ta bort en skada ur annonsen är det enda som kan göra en annons
 *     vilseledande åt köparen, och det är precis det en människa ska titta på.
 *
 * Funktionen som avgör (`skalForManuellGranskning`) är ren och går att pröva utan disk och nät.
 */

import { missingForPublish } from "./pipeline/tasks.js";
import { resolveAdPrice } from "./adContent.js";
import type { AnnonsGranskning } from "./granskning/store.js";
import type { ConditionJob, Damage } from "./types.js";

/** Det enda sättet att slå på det. Allt annat än exakt "1" är av. */
export function autoGodkannPa(): boolean {
  return process.env.LOOPA_AUTOGODKANN?.trim() === "1";
}

/** AI:n såg en skada som säljaren sedan tagit bort eller ändrat — en människa ska se det. */
function motsagd(d: Damage): boolean {
  if (d.sellerAction === "rejected") return d.verification !== "REJECTED";
  return d.sellerAction === "corrected";
}

/** Osäker och obesvarad: granskningen kunde inte avgöra, och säljaren har inte sagt något om den. */
function obesvaradOsaker(d: Damage): boolean {
  return !d.sellerAction && d.verification === "UNCERTAIN";
}

/**
 * Skälen till att den här annonsen ska till en människa. Tom lista = säker att godkänna automatiskt.
 * Flaggan prövas INTE här — den som anropar bestämmer om det alls är på (se `autoGodkannOmSakert`).
 */
export function skalForManuellGranskning(job: ConditionJob, granskning: AnnonsGranskning | null): string[] {
  const skal: string[] = [];

  if (!granskning) skal.push("annonsgranskaren har inte körts");
  else if (granskning.status !== "klar") skal.push(`annonsgranskningen är inte klar (${granskning.status})`);
  else if (granskning.beslut !== "godkann") skal.push("annonsgranskaren rekommenderar att den inte godkänns");
  else if (granskning.problem.length > 0) skal.push("annonsgranskaren hittade anmärkningar");

  const saknas = missingForPublish(job);
  if (saknas.length > 0) skal.push(`saknar ${saknas.join(", ")}`);
  if (job.incomplete) skal.push("annonsen är markerad som ofullständig");
  if (!resolveAdPrice(job)) skal.push("priset saknas");

  const skador = job.result?.damages ?? [];
  if (skador.some(motsagd)) skal.push("säljaren har tagit bort eller ändrat en skada som bilderna visar");
  if (skador.some(obesvaradOsaker)) skal.push("en osäker skada är obesvarad");

  return skal;
}

export type AutoUtfall = { godkand: true } | { godkand: false; skal: string[] };

/**
 * Godkänner annonsen om flaggan är på OCH inget talar emot. Samma väg som adminens tryck
 * (`godkannAutomatiskt` → `godkann`), så butik, kanaler och prisklocka beter sig likadant.
 *
 * Kastar aldrig: ett fel här får inte nå säljarens svar, och annonsen ligger då kvar i kön för admin.
 */
export async function autoGodkannOmSakert(job: ConditionJob, granskning: AnnonsGranskning | null): Promise<AutoUtfall> {
  if (!autoGodkannPa()) return { godkand: false, skal: ["automatiskt godkännande är avstängt"] };
  if (!job.tradera || job.tradera.status !== "pending" || job.tradera.approvedAt) {
    return { godkand: false, skal: ["annonsen väntar inte på godkännande"] };
  }
  const skal = skalForManuellGranskning(job, granskning);
  if (skal.length > 0) {
    console.info(`[autogodkann] ${job.id} går till en människa: ${skal.join("; ")}.`);
    return { godkand: false, skal };
  }
  try {
    const { godkannAutomatiskt } = await import("./adminAnnonser.js");
    await godkannAutomatiskt(job);
    console.info(`[autogodkann] ${job.id} godkänd automatiskt.`);
    return { godkand: true };
  } catch (err) {
    const meddelande = err instanceof Error ? err.message : String(err);
    console.warn(`[autogodkann] ${job.id} kunde inte godkännas automatiskt — ligger kvar i kön: ${meddelande}`);
    return { godkand: false, skal: [meddelande] };
  }
}

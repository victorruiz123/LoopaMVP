/**
 * "Osålt objekt" — Tradera-annonsen gick ut utan köpare. Då läggs den upp igen som en NY annons.
 *
 * BESLUT 2026-12-21. Förut bokfördes en utgången annons som "manuell" och blev liggande tills någon
 * lade om den för hand; de som nått sitt golvpris lades aldrig om alls. Nu är mejlet signalen: det
 * kommer till Tradera-inkorgen i samma stund som annonsen avslutas, och bevakaren (mailwatch.ts)
 * läser den var tionde minut.
 *
 * EN NY ANNONS, INTE EN OMSTART. Publiceringen är samma väg som veckans omläggning
 * (omlaggning.ts `publiceraEfterOmlaggning` → `runTraderaPublish`): rubrik, text, bilder och pris
 * byggs om från jobbet med den kod som gäller i dag. En omstart av den gamla annonsen hade burit med
 * sig texten den en gång gick ut med.
 *
 * FYRA SPÄRRAR, i den ordningen — varje fel här kostar en annons som säljer samma möbel två gånger,
 * eller en som inte läggs upp och ingen märker:
 *   1. Mejlet måste gälla jobbets AKTUELLA annons. Ett osålt-mejl för en annons som redan ersatts
 *      (veckans omläggning hann före) får inte lägga upp en till.
 *   2. Möbeln får inte vara såld, reserverad eller levererad i butiken.
 *   3. Annonsen måste stå som publicerad hos oss — inte redan på väg upp.
 *   4. Traderas API måste säga att annonsen är avslutad UTAN vinnare. Mejlet ensamt räcker inte.
 */
import type { ConditionJob } from "../../types.js";
import type { TraderaLage } from "./tradera.js";

export interface OsaltUtfall {
  outcome: "upplagd-igen" | "noterad";
  outcomeNote: string | null;
  nyttItemId?: number | null;
}

export interface OsaltBeroenden {
  butiksLage: (loopaId: string) => Promise<string | null>;
  traderaLage: (itemId: number) => Promise<TraderaLage | null>;
  publicera: (job: ConditionJob) => Promise<{ status: "uppe" } | { status: "fel"; fel: string } | { status: "senare"; skal: string }>;
  nyttItemId: (jobId: string) => Promise<number | null>;
}

const riktiga: OsaltBeroenden = {
  butiksLage: async (loopaId) => (await (await import("../../butik/store.js")).store().get(loopaId))?.state ?? null,
  traderaLage: async (itemId) => (await import("./tradera.js")).getTraderaLage(itemId),
  publicera: async (job) => (await import("../omlaggning.js")).publiceraEfterOmlaggning(job, "tradera"),
  nyttItemId: async (jobId) => (await (await import("../../jobStore.js")).getJob(jobId))?.tradera?.itemId ?? null,
};

const EJ_TILLGANGLIG = new Set(["sold", "reserved", "delivered", "returned"]);

export async function laggUppOsaldIgen(
  job: ConditionJob,
  loopaId: string,
  itemId: number | null,
  d: OsaltBeroenden = riktiga,
): Promise<OsaltUtfall> {
  const aktuell = job.tradera?.itemId ?? null;
  if (!itemId || itemId !== aktuell) {
    return { outcome: "noterad", outcomeNote: `Gällde en äldre annons (${itemId ?? "okänd"}); den aktuella är ${aktuell ?? "ingen"}. Ingenting upplagt.` };
  }
  const lage = await d.butiksLage(loopaId);
  if (lage && EJ_TILLGANGLIG.has(lage)) {
    return { outcome: "noterad", outcomeNote: `Möbeln är ${lage} i Loopa och läggs inte upp igen.` };
  }
  if (job.tradera?.status !== "published") {
    return { outcome: "noterad", outcomeNote: `Tradera-annonsen står som "${job.tradera?.status ?? "saknas"}" hos oss — ingenting upplagt.` };
  }
  const tl = await d.traderaLage(itemId);
  if (!tl) return { outcome: "noterad", outcomeNote: "Traderas API svarade inte, så det gick inte att bekräfta att annonsen gått ut. Lägg upp den för hand." };
  if (!tl.ended) return { outcome: "noterad", outcomeNote: "Tradera säger att annonsen fortfarande ligger ute — ingenting upplagt." };
  if (tl.gotWinner) return { outcome: "noterad", outcomeNote: "Tradera säger att annonsen fick en köpare — ingenting upplagt." };

  const ut = await d.publicera(job);
  if (ut.status !== "uppe") {
    const varfor = ut.status === "fel" ? ut.fel : ut.skal;
    console.error(`[tradera-osald] ${loopaId}: annons ${itemId} gick ut osåld men kom INTE upp igen: ${varfor}`);
    return { outcome: "noterad", outcomeNote: `Gick ut osåld, men den nya annonsen kom inte upp: ${varfor}. Lägg upp den för hand.` };
  }
  const nytt = await d.nyttItemId(job.id);
  console.info(`[tradera-osald] ${loopaId}: annons ${itemId} gick ut osåld — upplagd igen som ${nytt ?? "?"}.`);
  return { outcome: "upplagd-igen", outcomeNote: `Upplagd igen som en ny annons (${nytt ?? "okänt nummer"}) med dagens text och pris.`, nyttItemId: nytt };
}

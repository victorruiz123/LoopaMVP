/**
 * Omställningen av Blocket-annonser som redan ligger ute: frakten UT ur priset och IN i texten.
 *
 * Beslut 2026-12-20: priset på Blocket och Facebook är bara möbeln, och texten säger "Hämtas i … eller
 * fraktas för 600 kr". Nya annonser går ut så direkt (publish.ts). En annons från före det bär frakten
 * inbakad i priset och ", inkl. hemleverans" i rubriken (hemleverans.ts `blocketFraktIPris`); den
 * ställs om här — rubrik, text och pris i ETT Spara (redigera.ts, `fraktombyte`).
 *
 * EN I TAGET, OCH BARA NÄR DEN FÖRRA ÄR GODKÄND. Blocket granskar varje ändring, och annonser har nekats
 * förut av skäl som inte gick att se i förväg. Därför:
 *
 *   - Varje varv gör HÖGST EN omställning.
 *   - Nästa tas först när den förra står som "Aktiv" på Mina annonser OCH den publika sidan svarar
 *     (`publiktSynlig`). "Granskas", eller en publik 404, = vänta.
 *   - En "Nekad" STOPPAR allt: ingen fler ställs om, och admin får ett brev. Att fortsätta hade
 *     riskerat att få fler annonser nekade för samma sak.
 *
 * Styrs av BLOCKET_FRAKTOMBYTE, samma form som TRADERA_FRAKTBYTE:
 *
 *   osatt / "0"         av
 *   "alla"              varje publicerad Blocket-annons av den gamla sorten
 *   "993b08eb,35d112ba" bara de jobb vars id börjar så — för att pröva på en annons först
 *
 * KÖRS I SERVERN, inte i ett skript bredvid: jobben hålls i serverns minne.
 */

import { adminEmails } from "../../admin.js";
import { blocketFraktIPris } from "../../hemleverans.js";
import { listJobs, persist } from "../../jobStore.js";
import { blocketConfigured, lasHalsa, sessionFileExists } from "./blocket.js";
import { ensureSession, startBrowser } from "./browser.js";
import { adIdFromUrl, annonsenArAktiv, felText, lasLage } from "./pris.js";
import { redigeraBlocketAnnons } from "./redigera.js";
import { arUpptagen, markeraUpptagen } from "./vakt.js";
import type { BlocketFraktombyte, ConditionJob } from "../../types.js";

const VARV_MS = 15 * 60 * 1000;
/** Hur ofta läget på en annons som granskas läses om. */
const LAS_OM_MS = 30 * 60 * 1000;
/** En omställning som föll försöks igen efter så här lång tid. */
const OMFORSOK_MS = 6 * 60 * 60 * 1000;

function installning(): string {
  return process.env.BLOCKET_FRAKTOMBYTE?.trim() ?? "";
}

export function fraktombytePa(): boolean {
  const v = installning();
  return !!v && v !== "0";
}

/** Ska den här annonsen ställas om? Publicerad, av den gamla sorten, och med i BLOCKET_FRAKTOMBYTE. */
export function fraktombyteVantar(job: Pick<ConditionJob, "id" | "blocket">): boolean {
  const v = installning();
  if (!v || v === "0") return false;
  if (!blocketFraktIPris(job) || !job.blocket?.url) return false;
  if (v === "alla") return true;
  return v.split(",").some((p) => p.trim().length >= 4 && job.id.startsWith(p.trim()));
}

/** Priset annonsen ska stå på efter omställningen: möbelpriset den bekräftats ligga på, utan frakten. */
export function prisEfterOmbyte(job: ConditionJob): number | null {
  const p = job.blocket?.pris?.bekraftat ?? job.priceLadder?.currentPrice ?? null;
  return typeof p === "number" && p > 0 ? Math.round(p) : null;
}

/** Vad ska göras nu? Ren logik, för testerna. */
export type Steg =
  | { slag: "stopp"; job: ConditionJob }
  | { slag: "las"; job: ConditionJob }
  | { slag: "vanta"; job: ConditionJob }
  | { slag: "stall_om"; job: ConditionJob }
  | { slag: "klart" };

export function nastaSteg(jobs: ConditionJob[], now: number): Steg {
  const ute = jobs.filter((j) => j.blocket?.status === "published");
  const nekad = ute.find((j) => j.blocket!.fraktombyte?.lage === "Nekad");
  if (nekad) return { slag: "stopp", job: nekad };
  // Den senast omställda som ännu inte är godkänd.
  const ogodkand = ute
    .filter((j) => j.blocket!.fraktombyte?.at && j.blocket!.fraktombyte.lage !== "Aktiv")
    .sort((a, b) => (b.blocket!.fraktombyte!.at! < a.blocket!.fraktombyte!.at! ? -1 : 1))[0];
  if (ogodkand) {
    const senast = ogodkand.blocket!.fraktombyte!.lastAt;
    return senast && now - Date.parse(senast) < LAS_OM_MS ? { slag: "vanta", job: ogodkand } : { slag: "las", job: ogodkand };
  }
  const nasta = ute.find((j) => {
    if (!fraktombyteVantar(j)) return false;
    const vid = j.blocket!.fraktombyte?.nastaForsokAt;
    return !vid || Date.parse(vid) <= now;
  });
  return nasta ? { slag: "stall_om", job: nasta } : { slag: "klart" };
}

function bokfor(job: ConditionJob, andring: Partial<BlocketFraktombyte>): void {
  const pub = job.blocket!;
  pub.fraktombyte = { at: null, lage: null, lastAt: null, fel: null, nastaForsokAt: null, ...(pub.fraktombyte ?? {}), ...andring };
}

/**
 * Syns annonsen publikt? Uppmätt 2026-12-20: direkt efter en redigering visade Mina annonser "Aktiv"
 * medan den publika sidan svarade 404 — ändringen låg i Blockets granskning. Godkänd är den först när
 * den publika adressen svarar igen. Null = gick inte att avgöra (nätfel).
 */
export async function publiktSynlig(url: string | null | undefined, hamta: typeof fetch = fetch): Promise<boolean | null> {
  if (!url) return null;
  try {
    const res = await hamta(url, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10_000) });
    if (res.status === 404 || res.status === 410) return false;
    return res.status < 400 ? true : null;
  } catch {
    return null;
  }
}

/** "Aktiv" räknas bara när den publika sidan också svarar; annars granskas ändringen fortfarande. */
export function godkant(lage: string | null, synlig: boolean | null): string | null {
  if (lage !== "Aktiv") return lage;
  return synlig === true ? "Aktiv" : "Granskas";
}

/** Läser annonsens läge på Mina annonser. Står den bland de aktiva men läget inte gick att läsa: "Aktiv". */
async function lasLaget(job: ConditionJob): Promise<string | null> {
  const id = adIdFromUrl(job.blocket?.url);
  let session: Awaited<ReturnType<typeof startBrowser>> | null = null;
  markeraUpptagen(true);
  try {
    session = await startBrowser();
    await ensureSession(session.page, () => undefined);
    const lage = await lasLage(session.page, id);
    if (lage) return lage;
    return (await annonsenArAktiv(session.page, id, () => undefined)) ? "Aktiv" : null;
  } finally {
    markeraUpptagen(false);
    await session?.browser.close().catch(() => undefined);
  }
}

let stoppBrevSkickat = false;

async function brevOmNekad(job: ConditionJob): Promise<void> {
  if (stoppBrevSkickat) return;
  stoppBrevSkickat = true;
  const body = [
    `Blocket nekade annonsen ${job.blocket?.url ?? job.id} efter att frakten flyttats ur priset och in i texten.`,
    "",
    "Omställningen av Blocket-annonserna är stoppad: ingen fler ställs om förrän det här är utrett.",
    "Rätta annonsen för hand, och nollställ sedan `blocket.fraktombyte` på jobbet (eller ta bort den ur",
    "BLOCKET_FRAKTOMBYTE) för att fortsätta.",
  ].join("\n");
  const { sendLetter } = await import("../../efterlysning/notify.js");
  for (const to of adminEmails()) {
    await sendLetter({ to, subject: "Blocket: omställd annons nekad — omställningen stoppad", body, kind: "blocket" }).catch(() => undefined);
  }
}

/** Ett varv: högst en läsning eller en omställning. Svarar med en rad om vad som hände. */
export async function korFraktombyte(now = Date.now()): Promise<string> {
  if (!fraktombytePa()) return "av";
  if (!blocketConfigured() || !sessionFileExists()) return "Blocket är inte konfigurerat";
  const halsa = lasHalsa();
  if (halsa && !halsa.ok) return "Blocket-sessionen har gått ut";
  if (arUpptagen()) return "en annan Blocket-körning pågår";

  const steg = nastaSteg(await listJobs(), now);
  if (steg.slag === "klart") return "inget kvar att ställa om";
  if (steg.slag === "vanta") return `väntar på att ${steg.job.id.slice(0, 8)} godkänns`;
  if (steg.slag === "stopp") {
    await brevOmNekad(steg.job);
    return `STOPPAD: ${steg.job.id.slice(0, 8)} nekades`;
  }

  const job = steg.job;
  if (steg.slag === "las") {
    try {
      const lage = godkant(await lasLaget(job), await publiktSynlig(job.blocket?.url));
      bokfor(job, { lage, lastAt: new Date(now).toISOString() });
      await persist(job);
      if (lage === "Nekad") await brevOmNekad(job);
      return `${job.id.slice(0, 8)} är ${lage ?? "okänd"}`;
    } catch (err) {
      bokfor(job, { lastAt: new Date(now).toISOString() });
      await persist(job).catch(() => undefined);
      return `läget för ${job.id.slice(0, 8)} gick inte att läsa — ${felText(err)}`;
    }
  }

  const pris = prisEfterOmbyte(job);
  if (!pris) {
    bokfor(job, { fel: "Inget möbelpris att sätta.", nastaForsokAt: new Date(now + OMFORSOK_MS).toISOString() });
    await persist(job);
    return `${job.id.slice(0, 8)}: inget möbelpris`;
  }
  const fore = job.blocket?.innehall?.rubrik ?? "?";
  const utfall = await redigeraBlocketAnnons(job, undefined, { skarp: true, fraktombyte: { pris } });
  const tid = new Date(now).toISOString();
  if (utfall.status === "klar") {
    // Läget direkt efter Spara säger inte om ändringen är godkänd: den läses om senare (steget "las").
    const lage = utfall.lage === "Nekad" ? "Nekad" : godkant(utfall.lage ?? null, await publiktSynlig(job.blocket?.url));
    bokfor(job, { at: tid, lage, lastAt: tid, fel: null, nastaForsokAt: null });
    await persist(job);
    if (lage === "Nekad") await brevOmNekad(job);
    return `${job.id.slice(0, 8)} omställd ("${fore}" → ${pris} kr, ${lage ?? "läge okänt"})`;
  }
  bokfor(job, { fel: utfall.detalj, nastaForsokAt: new Date(now + OMFORSOK_MS).toISOString() });
  await persist(job);
  return `${job.id.slice(0, 8)}: ${utfall.status} — ${utfall.detalj}`;
}

let pagar = false;

export function startBlocketFraktombyte(): () => void {
  const varv = async () => {
    if (pagar || !fraktombytePa()) return;
    pagar = true;
    try {
      const rad = await korFraktombyte();
      if (rad !== "inget kvar att ställa om") console.info(`[blocket-fraktombyte] ${rad}`);
      // Köparsvaren (svar.ts) går också var 15:e minut och höll låset på exakt samma sekund varje varv
      // (2026-12-20). Ett upptaget varv prövas därför om efter fyra minuter i stället för om en kvart.
      if (rad === "en annan Blocket-körning pågår") setTimeout(() => void varv(), 4 * 60 * 1000).unref();
    } catch (err) {
      console.warn(`[blocket-fraktombyte] varvet föll — ${felText(err)}`);
    } finally {
      pagar = false;
    }
  };
  // Första varvet efter fem minuter: prisroboten och vakten tar sina första varv vid start.
  const forsta = setTimeout(() => void varv(), 5 * 60 * 1000);
  const timer = setInterval(() => void varv(), VARV_MS);
  return () => {
    clearTimeout(forsta);
    clearInterval(timer);
  };
}

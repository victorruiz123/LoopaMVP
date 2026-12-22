/**
 * Åtgärdskön: kanalåtgärder som körs I SERVERPROCESSEN, en i taget.
 *
 * VARFÖR EN KÖ OCH INTE ETT SKRIPT. Jobben ligger som delade objekt i minnet (jobStore.ts) och
 * Blocket-låset är en räknare i minnet (blocket/vakt.ts). Ett skript i en egen process ser inget av
 * det: det skriver job.json bakom ryggen på servern, som sedan sparar sin gamla kopia ovanpå, och det
 * startar en Chromium mitt i en pågående Blocket-körning. Kön löser båda — den körs här, med samma
 * objekt och samma lås som robotarna.
 *
 * VEM SOM LÄGGER I KÖN:
 *   - Borttagningen (server.ts handleDeleteJob): Blocket-annonsen ska ner när säljaren tar bort sin
 *     annons. Förut togs bara Tradera ner, och Blocket låg kvar (Bellus, Volang, Remo, Rosentorp 2026-12).
 *   - En människa på servern, genom att lägga en rad i data/atgarder.json (se `laggIKo`). Filen läses
 *     om varje varv, så en rad som skrivits för hand plockas upp utan omstart.
 *
 * TYPERNA:
 *   tradera-lagg-om    Tar ner Tradera-annonsen och lägger upp den igen med dagens text och pris
 *                      (samma två halvsteg som veckans omläggning, omlaggning.ts).
 *   blocket-ta-ner     Tar ner Blocket-annonsen, även om en köpare skrivit — möbeln finns inte längre.
 *   blocket-publicera  Lägger upp möbeln på Blocket igen (t.ex. när annonsen försvunnit efter en nekad ändring).
 *   ta-ner-utanfor-tradera  Det borttagningen gör efter Tradera: köar Blocket och gör Facebook-uppgifter.
 *                      För möbler som togs bort innan borttagningen gjorde det själv.
 *
 * "Senare" (Blocket upptaget) försöks om efter fem minuter. Ett fel försöks högst MAX_FORSOK gånger
 * och står sedan kvar som "fel" med meddelandet.
 */
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR, getJob, persist } from "./jobStore.js";
import { loopaIdFor } from "./loopaId.js";
import type { ConditionJob } from "./types.js";

export type AtgardsTyp = "tradera-lagg-om" | "blocket-ta-ner" | "blocket-publicera" | "ta-ner-utanfor-tradera";

export interface Atgard {
  id: string;
  jobId: string;
  typ: AtgardsTyp;
  skal: string;
  skapadAt: string;
  status: "vantar" | "klar" | "fel";
  forsok: number;
  nastaForsokAt: string | null;
  resultat: string | null;
  klarAt: string | null;
}

export type AtgardsUtfall = { status: "klar"; resultat: string } | { status: "senare"; skal: string } | { status: "fel"; fel: string };

const MAX_FORSOK = 3;
const SENARE_MS = 5 * 60_000;
const FIL = () => path.join(process.env.ATGARDER_DIR?.trim() || DATA_DIR, "atgarder.json");

async function lasKo(): Promise<Atgard[]> {
  try {
    const raw = JSON.parse(await readFile(FIL(), "utf-8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

async function skrivKo(ko: Atgard[]): Promise<void> {
  await mkdir(path.dirname(FIL()), { recursive: true });
  const tmp = `${FIL()}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(ko, null, 2));
  await rename(tmp, FIL());
}

let kedja: Promise<unknown> = Promise.resolve();
function iTur<T>(f: () => Promise<T>): Promise<T> {
  const p = kedja.then(f, f);
  kedja = p.catch(() => undefined);
  return p;
}

/** Lägger en åtgärd i kön. Står samma typ redan och väntar för jobbet läggs ingen till. */
export function laggIKo(jobId: string, typ: AtgardsTyp, skal: string): Promise<Atgard> {
  return iTur(async () => {
    const ko = await lasKo();
    const finns = ko.find((a) => a.jobId === jobId && a.typ === typ && a.status === "vantar");
    if (finns) return finns;
    const a: Atgard = {
      id: randomUUID(),
      jobId,
      typ,
      skal,
      skapadAt: new Date().toISOString(),
      status: "vantar",
      forsok: 0,
      nastaForsokAt: null,
      resultat: null,
      klarAt: null,
    };
    ko.push(a);
    await skrivKo(ko);
    console.info(`[atgardsko] ${loopaIdFor(jobId)}: ${typ} i kö — ${skal}`);
    return a;
  });
}

export async function listaAtgarder(): Promise<Atgard[]> {
  return lasKo();
}

// ─── Utförandet ─────────────────────────────────────────────────────────────────────────────────

export interface AtgardsBeroenden {
  utfor: (job: ConditionJob, typ: AtgardsTyp) => Promise<AtgardsUtfall>;
  hamtaJobb: (id: string) => Promise<ConditionJob | undefined>;
}

const SALD = new Set(["sold", "reserved", "delivered", "returned"]);

async function butiksLage(loopaId: string): Promise<string | null> {
  try {
    return (await (await import("./butik/store.js")).store().get(loopaId))?.state ?? null;
  } catch {
    return null;
  }
}

async function utforRiktigt(job: ConditionJob, typ: AtgardsTyp): Promise<AtgardsUtfall> {
  const loopaId = loopaIdFor(job.id);
  if (typ === "tradera-lagg-om") {
    if (job.removedAt) return { status: "klar", resultat: "Annonsen är borttagen av säljaren — inget att lägga om." };
    if (SALD.has((await butiksLage(loopaId)) ?? "")) return { status: "klar", resultat: "Möbeln är såld eller reserverad — inget att lägga om." };
    if (job.tradera?.status !== "published") return { status: "fel", fel: `Tradera-annonsen står som "${job.tradera?.status ?? "saknas"}".` };
    const { taNerForOmlaggning, publiceraEfterOmlaggning } = await import("./integrations/omlaggning.js");
    const fore = job.tradera.itemId;
    const ner = await taNerForOmlaggning(job, "tradera");
    const upp = await publiceraEfterOmlaggning(job, "tradera");
    if (upp.status !== "uppe") return { status: "fel", fel: `Den nya annonsen kom inte upp: ${upp.status === "fel" ? upp.fel : upp.skal}` };
    const efter = (await getJob(job.id))?.tradera?.itemId ?? null;
    const behallen = ner && ner.status === "behallen" ? ` (den gamla ligger kvar: ${ner.skal})` : "";
    return { status: "klar", resultat: `Omlagd: ${fore} → ${efter}${behallen}.` };
  }

  if (typ === "blocket-ta-ner") {
    if (job.blocket?.status !== "published") return { status: "klar", resultat: "Ingen Blocket-annons uppe enligt jobbet." };
    const { arUpptagen } = await import("./integrations/blocket/vakt.js");
    if (arUpptagen()) return { status: "senare", skal: "En annan Blocket-körning pågår." };
    const { taNerBlocketAnnons } = await import("./integrations/blocket/borttagning.js");
    const ut = await taNerBlocketAnnons(job, { kontrolleraMeddelanden: false });
    if (ut.status === "senare") return ut;
    const url = job.blocket.url;
    job.blocket = { ...job.blocket, status: "error", error: `Borttagen från Blocket ${new Date().toISOString().slice(0, 10)}: ${job.removedAt ? "säljaren tog bort annonsen" : "på begäran"}.` };
    await persist(job);
    return { status: "klar", resultat: `Borttagen från Blocket (${url}).` };
  }

  if (typ === "ta-ner-utanfor-tradera") {
    const r = await taNerUtanforTradera(job, job.removedAt ? "säljaren tog bort annonsen" : "möbeln säljs inte längre");
    return { status: "klar", resultat: `Blocket ${r.blocket ? "köad för nedtagning" : "inte uppe"}; ${r.facebook} Facebook-inlägg att ta bort för hand.` };
  }

  // blocket-publicera
  if (job.removedAt) return { status: "klar", resultat: "Annonsen är borttagen av säljaren — läggs inte upp." };
  if (SALD.has((await butiksLage(loopaId)) ?? "")) return { status: "klar", resultat: "Möbeln är såld eller reserverad — läggs inte upp." };
  const { publiceraEfterOmlaggning } = await import("./integrations/omlaggning.js");
  const ut = await publiceraEfterOmlaggning(job, "blocket");
  if (ut.status === "senare") return ut;
  if (ut.status === "fel") return { status: "fel", fel: ut.fel };
  return { status: "klar", resultat: `Upplagd på Blocket: ${(await getJob(job.id))?.blocket?.url ?? "okänd adress"}.` };
}

const riktiga: AtgardsBeroenden = { utfor: utforRiktigt, hamtaJobb: getJob };

/** Ett varv: tar den äldsta väntande åtgärden vars tid kommit och kör den. */
let korPagar = false;

export async function korEttVarv(d: AtgardsBeroenden = riktiga, nu = Date.now()): Promise<Atgard | null> {
  // Filen låses bara när den läses och skrivs — inte medan åtgärden körs, som kan ta minuter.
  if (korPagar) return null;
  korPagar = true;
  try {
    const a = await iTur(async () =>
      (await lasKo()).find((x) => x.status === "vantar" && (!x.nastaForsokAt || Date.parse(x.nastaForsokAt) <= nu)) ?? null,
    );
    if (!a) return null;
    const job = await d.hamtaJobb(a.jobId);
    let ut: AtgardsUtfall;
    if (!job) ut = { status: "fel", fel: "Jobbet finns inte." };
    else {
      try {
        ut = await d.utfor(job, a.typ);
      } catch (err) {
        ut = { status: "fel", fel: err instanceof Error ? err.message : String(err) };
      }
    }
    return await iTur(async () => {
    // Läs om: utförandet kan ha tagit minuter, och nya rader kan ha lagts till under tiden.
    const farsk = await lasKo();
    const rad = farsk.find((x) => x.id === a.id);
    if (!rad) return null;
    const id = loopaIdFor(a.jobId);
    if (ut.status === "klar") {
      Object.assign(rad, { status: "klar", resultat: ut.resultat, klarAt: new Date(nu).toISOString() });
      console.info(`[atgardsko] ${id}: ${a.typ} klar — ${ut.resultat}`);
    } else if (ut.status === "senare") {
      Object.assign(rad, { nastaForsokAt: new Date(nu + SENARE_MS).toISOString(), resultat: ut.skal });
    } else {
      rad.forsok += 1;
      rad.resultat = ut.fel;
      if (rad.forsok >= MAX_FORSOK) {
        rad.status = "fel";
        rad.klarAt = new Date(nu).toISOString();
        console.error(`[atgardsko] ${id}: ${a.typ} gav upp efter ${rad.forsok} försök — ${ut.fel}`);
      } else {
        rad.nastaForsokAt = new Date(nu + SENARE_MS * rad.forsok).toISOString();
        console.warn(`[atgardsko] ${id}: ${a.typ} föll (försök ${rad.forsok}) — ${ut.fel}`);
      }
    }
    await skrivKo(farsk);
    return rad;
    });
  } finally {
    korPagar = false;
  }
}

/** Startas av server.ts. Ett varv i minuten; ett varv kör högst en åtgärd. */
export function startAtgardsko(): void {
  const varv = () => void korEttVarv().catch((err) => console.warn(`[atgardsko] varvet föll: ${err instanceof Error ? err.message : String(err)}`));
  setTimeout(varv, 90_000).unref();
  setInterval(varv, 60_000).unref();
  console.info("[atgardsko] igång, ett varv i minuten");
}

/**
 * Allt som ska ner när möbeln inte längre säljs (säljaren tog bort annonsen). Tradera tas ner direkt
 * av anroparen; här köas Blocket, och Facebook-inläggen blir manuella uppgifter i panelen — det finns
 * ingen robot som tar bort ett Facebook-inlägg, och ett inlägg om en möbel som inte finns ger bara
 * meddelanden vi inte kan svara ja på.
 */
export async function taNerUtanforTradera(job: ConditionJob, skal: string): Promise<{ blocket: boolean; facebook: number }> {
  const loopaId = loopaIdFor(job.id);
  let blocket = false;
  if (job.blocket?.status === "published") {
    await laggIKo(job.id, "blocket-ta-ner", skal);
    blocket = true;
  }
  let facebook = 0;
  try {
    const fb = await import("./integrations/facebook/store.js");
    const uppe = [
      ...(await fb.allMarketplace()).filter((p) => p.listingId === loopaId && p.status === "PUBLISHED").map((p) => ({ url: p.facebookUrl, groupId: undefined as string | undefined })),
      ...(await fb.allGroupPublications())
        .filter((p) => p.listingId === loopaId && p.status === "PUBLISHED")
        .map((p) => ({ url: p.facebookPostUrl ?? null, groupId: p.groupId })),
    ];
    for (const p of uppe) {
      await fb.recordManualAction({
        kind: "OTHER",
        reason: `Ta bort inlägget på Facebook: ${skal}.`,
        url: p.url,
        screenshot: null,
        lastCompletedStep: null,
        context: { worker: "borttagning", listingId: loopaId, ...(p.groupId ? { groupId: p.groupId } : {}) },
      });
      facebook++;
    }
  } catch (err) {
    console.warn(`[atgardsko] ${loopaId}: Facebook-uppgifterna kunde inte skapas: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { blocket, facebook };
}

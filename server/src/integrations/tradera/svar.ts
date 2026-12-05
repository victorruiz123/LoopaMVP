/**
 * Svar till köpare på Tradera — FÖRSLAGSLÄGET, samma flöde som Blocket (blocket/svar.ts) och Facebook
 * (facebook/svar.ts).
 *
 * Roboten läser Tradera-inkorgen, skriver ett svarsförslag (alltid den lokala modellen) på varje obesvarad
 * köparfråga om EN AV VÅRA ANNONSER och mejlar det. Inget skickas förrän en människa tryckt "Skicka svaret"
 * på sidan /tradera-svar/<tråd> (blocket/svarGodkann.ts) eller kört
 * `npm run tradera:svar -- --skicka <tråd> --skarpt`.
 *
 * UPPMÄTT 2026-12-05, inloggad som säljaren (6557094, Irra007), med sessionen från `npm run tradera:logga-in`:
 *
 *   Meddelandesidan /messaging hämtar allt från Traderas webbklient-API, med kakorna (trd_at/trd_rt) och
 *   `x-requested-with: XMLHttpRequest` — ingen CSRF-token. Utanför sidan svarar samma adresser 401
 *   (inkorg.ts), så anropen görs med fetch INIFRÅN en öppen tradera.com-sida.
 *
 *     GET /api/webclient/messaging/inbox?filter=All&limit=N   trådarna: threadId, lastMessage{messageId,
 *                                                             senderId, type, createdAt, data.message},
 *                                                             listingInfo{listingId, state, title},
 *                                                             members{<id>: {username, messagePermission}}
 *     GET /api/webclient/messaging/inbox/<tråd>                 en tråd, samma form
 *     GET /api/webclient/messaging/inbox/<tråd>/messages       meddelandena, NYAST FÖRST
 *     POST /api/webclient/messaging/messages                   {threadId, type:"TEXT", message, messageId}
 *                                                             — sidans egen sändning (klientkoden
 *                                                             `sendMessage`); messageId väljs av klienten
 *     PUT /api/webclient/messaging/threads/<tråd>/read         markerar läst — ANROPAS ALDRIG här
 *
 *   ATT LÄSA MARKERAR INGET SOM LÄST. Det är trådsidan som gör PUT …/read när den visas; roboten öppnar
 *   bara listsidan och läser med GET, så säljaren ser fortfarande vad som är oläst.
 *
 *   Trådens id är <köpare>_<säljare>_l<annons-id> (eller tvärtom); xcs_… är Traderas kundtjänst.
 *   Meddelandetyper: TEXT, IMAGE, VIDEO, CSTEXT (kundtjänst), PURCHASE_OFFER_* / COUNTER_OFFER_*
 *   (prisförslag — de besvaras med Traderas egna knappar, aldrig med text härifrån).
 *   messagePermission "ENDED"/"BLOCKED" = sidan låter ingen skriva i tråden.
 *
 * AUTOMATLÄGET (TRADERA_SVAR=auto). Förslaget skickas av sig själv efter ett ÅNGERFÖNSTER
 * (TRADERA_SVAR_AUTO_MINUTER, 10) — mejlet går ut direkt och säger när, och "Svara inte" på sidan stoppar
 * det. Bara svar som kedjan själv bedömt klara och som klarat alla kontroller, och bara typerna i
 * TRADERA_SVAR_AUTO_TYPER: förval "finns_kvar" (mallen med priset ur jobbet); "fraga_om_mobeln" (svar ur
 * ett ordagrant citat i annonsen, men formulerat av modellen) kan läggas till. Bud, köp,
 * misstänkta bedrägerier och frågor annonsen inte besvarar går alltid till en människa. Dessutom: högst
 * TRADERA_SVAR_AUTO_PER_TRAD (2) automatiska svar per tråd, högst TRADERA_SVAR_AUTO_PER_DYGN (20) totalt,
 * och bara mellan TRADERA_SVAR_AUTO_TIDER (07-22, svensk tid). Före sändningen läses tråden om: har
 * köparen skrivit något nytt eller någon svarat för hand skickas inget.
 *
 * VAD SOM ALDRIG BESVARAS: kundtjänstens trådar, annonser som inte är våra, trådar där vi skrev sist, där
 * köparens senaste meddelande inte är text (prisförslag, bild) eller är äldre än TRADERA_SVAR_MAX_DAGAR (7),
 * trådar där Tradera inte längre tillåter meddelanden, och avslutade eller sålda annonser — där är den
 * som skriver oftast köparen som väntar på sin leverans.
 */

import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright";
import { DATA_DIR, listJobs } from "../../jobStore.js";
import type { ConditionJob } from "../../types.js";
import { adTitle, renderAdPlain } from "../../adContent.js";
import { traderaAnnonspris, traderaFraktSeparat } from "../../hemleverans.js";
import { store as butikStore } from "../../butik/store.js";
import { sender } from "../../notify/outbox.js";
import { mottagare as blocketMottagare, skrivForslag, type Fakta, type SvarForslag, type TradRad } from "../blocket/svar.js";
import { godkannLank, hanteraSvar, type SvarKanal } from "../blocket/svarGodkann.js";
import { kontrolleraFacebookSvar } from "../facebook/svar.js";
import { sparaTraderaSession, traderaInkorgKonfigurerad, traderaSessionFile } from "./inkorg.js";

const BAS = "https://www.tradera.com";

// ─── API:ts form (det vi läser av det) ───────────────────────────────────────────────────────────

export interface TrMeddelande {
  messageId: string;
  senderId: string;
  type: string;
  createdAt: string;
  data?: { message?: string } | null;
}

export interface TrTrad {
  threadId: string;
  lastMessageAt?: string;
  lastMessage?: TrMeddelande | null;
  listingInfo?: { listingId: string; sellerId?: string; state?: string; title?: string } | null;
  members?: Record<string, { username?: string; messagePermission?: string; suspendedState?: string }> | null;
}

// ─── Urvalet (ren logik) ─────────────────────────────────────────────────────────────────────────

export function maxDagar(): number {
  const n = Number(process.env.TRADERA_SVAR_MAX_DAGAR ?? 7);
  return Number.isFinite(n) && n > 0 ? n : 7;
}

/** Köparens medlems-id: den i tråden som inte är vi. Null för kundtjänstens trådar. */
export function kopareId(t: Pick<TrTrad, "threadId" | "members">, jag: string): string | null {
  if (t.threadId.startsWith("xcs_")) return null;
  const urMedlemmar = Object.keys(t.members ?? {}).find((id) => id !== jag);
  if (urMedlemmar) return urMedlemmar;
  const m = t.threadId.match(/^u(\d+)_u(\d+)_l\d+$/);
  return m ? (m[1] === jag ? m[2] : m[1]) : null;
}

/** Varför tråden inte ska få ett förslag, eller null när den ska. Ren funktion. */
export function skalAttHoppa(t: TrTrad, jag: string, nu = Date.now()): string | null {
  if (t.threadId.startsWith("xcs_")) return "Traderas kundtjänst";
  if (t.listingInfo?.sellerId && t.listingInfo.sellerId !== jag) return "kontot är inte säljaren";
  const sista = t.lastMessage;
  if (!sista) return "inga meddelanden";
  if (sista.senderId === jag) return "vi skrev sist";
  if (sista.type !== "TEXT") return `köparens senaste är ${sista.type} — hanteras på Tradera`;
  const ms = Date.parse(sista.createdAt);
  if (Number.isFinite(ms) && nu - ms > maxDagar() * 86_400_000) return `äldre än ${maxDagar()} dagar`;
  const behorighet = t.members?.[jag]?.messagePermission;
  if (behorighet === "ENDED" || behorighet === "BLOCKED") return `Tradera tillåter inga meddelanden (${behorighet})`;
  // En avslutad annons är oftast SÅLD, och den som skriver är köparen som väntar på leveransen. Modellen
  // svarade då "den är tyvärr inte längre till salu" till just köparen (uppmätt 2026-12-05). Sådant
  // hanteras för hand. Bara det uppmätta värdet — ett okänt state släpps igenom.
  if (t.listingInfo?.state === "ENDED") return "annonsen är avslutad (såld eller nedtagen) — hanteras för hand";
  return null;
}

/**
 * Vilket jobb annonsen tillhör: den aktuella Tradera-annonsen, en kvarlämnad annons eller en äldre annons
 * från en omläggning. Bara id — aldrig rubriken, som en tidigare annons för samma möbel delar.
 */
export function jobbForAnnons(listingId: string | number | null | undefined, jobb: ConditionJob[]): ConditionJob | null {
  const id = Number(listingId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const levande = jobb.filter((j) => !j.removedAt);
  return (
    levande.find((j) => j.tradera?.itemId === id) ??
    levande.find((j) => (j.kvarlamnadeAnnonser ?? []).some((k) => k.kanal === "tradera" && k.itemId === id)) ??
    levande.find((j) => (j.priceLadder?.omlaggningar ?? []).some((o) => o.kanal === "tradera" && (Number(o.fran) === id || Number(o.till) === id))) ??
    null
  );
}

/** Tråden i tidsordning, äldst först, bara text. */
export function tradUrApi(meddelanden: TrMeddelande[], jag: string): TradRad[] {
  return [...meddelanden]
    .filter((m) => m.type === "TEXT" && (m.data?.message ?? "").trim())
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((m) => ({ fran: m.senderId === jag ? ("vi" as const) : ("kopare" as const), text: m.data!.message!.trim(), sent: m.createdAt }));
}

export function faktaFor(job: ConditionJob, t: TrTrad, status: string | null): Fakta {
  const frakt = job.tradera?.shippingSek ?? 0;
  const separat = traderaFraktSeparat(job);
  const mobel = job.tradera?.pris?.bekraftat ?? job.priceLadder?.currentPrice ?? null;
  const golv = job.priceLadder?.floorPrice ?? null;
  const blocks = job.tradera?.adBlocks;
  let beskrivning = blocks?.length ? renderAdPlain(blocks) : job.adText ?? "";
  // Frakten i kassan står inte i annonstexten; utan raden svarar modellen på leveransfrågor i blindo.
  if (separat && frakt > 0 && !/hemleverans/i.test(beskrivning)) beskrivning += `\n\nHemleverans i Stockholm: ${frakt} kr, väljs som frakt i Traderas kassa.`;
  return {
    rubrik: t.listingInfo?.title || job.tradera?.rubrik || adTitle(job),
    beskrivning,
    annonsprisSek: mobel === null ? null : traderaAnnonspris(job, mobel, frakt),
    golvSek: golv === null ? null : traderaAnnonspris(job, golv, frakt),
    // Sant bara där frakten är inbakad i priset (äldre annonser); annars är den en egen rad i kassan.
    hemleverans: !separat && frakt > 0,
    annonsStatus: status,
  };
}

// ─── Automatläget (ren logik) ────────────────────────────────────────────────────────────────────

export type Lage = "av" | "forslag" | "auto";

export function lage(): Lage {
  const v = (process.env.TRADERA_SVAR ?? "av").trim().toLowerCase();
  return v === "forslag" || v === "auto" ? v : "av";
}

export interface AutoRegler {
  /** Svarstyperna som får skickas av sig själva. */
  typer: string[];
  fordrojningMin: number;
  perTrad: number;
  perDygn: number;
  /** Svensk tid, hela timmar: från och med `fran`, till (inte med) `till`. */
  fran: number;
  till: number;
}

/**
 * De typer som ALLS kan skickas automatiskt. "finns_kvar" är en mall — koden skriver hela texten, med priset
 * ur jobbet. "fraga_om_mobeln" formuleras av modellen ur ett citat i annonsen; faktan är belagd men språket
 * inte: "Hemleverans kostar 600 kr tillkommer i kassan." (uppmätt 2026-12-05). Därför bara finns_kvar som
 * förval; TRADERA_SVAR_AUTO_TYPER=finns_kvar,fraga_om_mobeln slår på frågorna. Allt annat kräver en människa.
 */
const AUTO_TYPER = new Set(["finns_kvar", "fraga_om_mobeln"]);

const tal = (v: string | undefined, forval: number, min = 0) => {
  const n = Number(v);
  return v !== undefined && v.trim() !== "" && Number.isFinite(n) && n >= min ? n : forval;
};

export function autoRegler(env: NodeJS.ProcessEnv = process.env): AutoRegler {
  const tider = (env.TRADERA_SVAR_AUTO_TIDER ?? "07-22").match(/^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/);
  const typer = (env.TRADERA_SVAR_AUTO_TYPER ?? "finns_kvar").split(",").map((t) => t.trim()).filter((t) => AUTO_TYPER.has(t));
  return {
    typer: typer.length ? typer : ["finns_kvar"],
    fordrojningMin: tal(env.TRADERA_SVAR_AUTO_MINUTER, 10, 0),
    perTrad: tal(env.TRADERA_SVAR_AUTO_PER_TRAD, 2, 0),
    perDygn: tal(env.TRADERA_SVAR_AUTO_PER_DYGN, 20, 0),
    fran: tider ? Math.min(24, Number(tider[1])) : 7,
    till: tider ? Math.min(24, Number(tider[2])) : 22,
  };
}

/** Timmen i Stockholm. */
export function svenskTimme(ms: number): number {
  return Number(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", hour: "2-digit", hourCycle: "h23" }).format(ms));
}

export function inomTider(ms: number, r: Pick<AutoRegler, "fran" | "till">): boolean {
  const h = svenskTimme(ms);
  return r.fran <= r.till ? h >= r.fran && h < r.till : h >= r.fran || h < r.till;
}


/** Varför förslaget INTE får skickas av sig själv, eller null när det får det. Ren funktion. */
export function autoSkal(f: SvarForslag, r: Pick<AutoRegler, "perTrad" | "typer">): string | null {
  if (!f.svar.trim()) return "inget svar att skicka";
  if (f.behoverManniska) return f.motivering || "behöver en människa";
  if (f.varningar.length) return `kontroller: ${f.varningar.join("; ")}`;
  if (!r.typer.includes(f.typ)) return `typen ${f.typ} skickas inte automatiskt`;
  if (f.fakta.annonsStatus) return `annonsen: ${f.fakta.annonsStatus}`;
  if (f.fakta.annonsprisSek === null) return "priset är okänt";
  if (f.svar.length > 400) return "svaret är längre än 400 tecken";
  if ((f.autoAntal ?? 0) >= r.perTrad) return `redan ${f.autoAntal} automatiska svar i tråden — nu svarar en människa`;
  return null;
}

/** Förslagen som ska skickas nu: ångerfönstret har gått, inom tiderna, under dygnstaket. Ren funktion. */
export function valjAutoUtskick(alla: SvarForslag[], nu: number, r: AutoRegler): SvarForslag[] {
  if (!inomTider(nu, r)) return [];
  const senasteDygnet = alla.filter((f) => f.autoSkickat && f.skickatAt && nu - Date.parse(f.skickatAt) < 86_400_000).length;
  const kvar = Math.max(0, r.perDygn - senasteDygnet);
  return alla
    .filter((f) => f.status === "forslag" && f.autoEfter && Date.parse(f.autoEfter) <= nu)
    .sort((a, b) => a.autoEfter!.localeCompare(b.autoEfter!))
    .slice(0, kvar);
}

// ─── Lagringen ───────────────────────────────────────────────────────────────────────────────────

export function svarDir(): string {
  return process.env.TRADERA_SVAR_DIR?.trim() || path.join(DATA_DIR, "tradera-svar");
}

const fil = (id: string) => path.join(svarDir(), `${id.replace(/[^\w-]/g, "_")}.json`);

export async function lasForslag(id: string): Promise<SvarForslag | null> {
  return readFile(fil(id), "utf-8").then((s) => JSON.parse(s) as SvarForslag, () => null);
}

export async function sparaForslag(f: SvarForslag): Promise<void> {
  await mkdir(svarDir(), { recursive: true });
  await writeFile(fil(f.conversationId), JSON.stringify(f, null, 2), "utf-8");
}

export async function allaForslag(): Promise<SvarForslag[]> {
  const namn = await readdir(svarDir()).catch(() => [] as string[]);
  const ut: SvarForslag[] = [];
  for (const n of namn) {
    if (!n.endsWith(".json") || n === "sedda.json") continue;
    const f = await lasForslag(n.slice(0, -5));
    if (f) ut.push(f);
  }
  return ut.sort((a, b) => b.skapatAt.localeCompare(a.skapatAt));
}

/**
 * Köparens senaste meddelande per tråd när tråden senast gicks igenom utan att bli ett förslag ("Tack!",
 * vi skrev sist, möbeln såld). Utan minnet läses en sådan tråd om, och går genom modellen, var femtonde minut
 * i en vecka. Ett fel (modellen svarade inte) skrivs inte hit — då försöker nästa varv igen.
 */
async function lasSedda(): Promise<Record<string, string>> {
  return readFile(path.join(svarDir(), "sedda.json"), "utf-8").then((s) => JSON.parse(s) as Record<string, string>, () => ({}));
}

async function sparaSedda(s: Record<string, string>): Promise<void> {
  await mkdir(svarDir(), { recursive: true });
  await writeFile(path.join(svarDir(), "sedda.json"), JSON.stringify(s, null, 2), "utf-8");
}

// ─── Tradera: webbläsaren och API:t ──────────────────────────────────────────────────────────────

/** Säljarens medlems-id. TRADERA_USER_ID står redan i .env för API:t. */
function jagId(): string {
  const id = process.env.TRADERA_USER_ID?.trim();
  if (!id) throw new Error("TRADERA_USER_ID saknas i .env.");
  return id;
}

/**
 * Öppnar /messaging (listsidan — den markerar inget läst) med den sparade sessionen och kör `fn`. Sessionen
 * sparas tillbaka efter en körning som visat sig vara inloggad (inkorg.ts `sparaTraderaSession`).
 */
async function medTraderaSida<T>(fn: (page: Page) => Promise<T>): Promise<T> {
  if (!traderaInkorgKonfigurerad()) throw new Error("Ingen Tradera-session på servern — kör npm run tradera:logga-in.");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-blink-features=AutomationControlled"],
  });
  try {
    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      viewport: { width: 1280, height: 900 },
      locale: "sv-SE",
      storageState: traderaSessionFile(),
    });
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    });
    const page = await context.newPage();
    await page.goto(`${BAS}/messaging`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (/login|logga-in/i.test(new URL(page.url()).pathname)) throw new Error("Tradera-sessionen har gått ut — kör npm run tradera:logga-in.");
    const profil = await api<{ requireIdentityVerification?: boolean }>(page, "GET", "/api/webclient/messaging/profile");
    if (profil.requireIdentityVerification) throw new Error("Tradera kräver identitetsverifiering innan meddelanden kan skickas.");
    const ut = await fn(page);
    await sparaTraderaSession(context);
    return ut;
  } finally {
    await browser.close().catch(() => null);
  }
}

/** Ett anrop till webbklient-API:t inifrån sidan. Kastar på allt utom 2xx. */
async function api<T>(page: Page, method: "GET" | "POST", url: string, body?: unknown, igen = false): Promise<T> {
  const r = await page.evaluate(
    async ({ method, url, body }) => {
      const res = await fetch(url, {
        method,
        credentials: "include",
        headers: {
          accept: "application/json",
          "x-requested-with": "XMLHttpRequest",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, text: await res.text() };
    },
    { method, url, body },
  );
  // Traderas klient förnyar inloggningen (trd_at) när den får 401 (/auth/session/status). Sidan gör det när
  // den laddas — ladda om och försök en gång till innan sessionen räknas som död.
  if (r.status === 401 && !igen) {
    await page.goto(`${BAS}/messaging`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForTimeout(3000);
    return api<T>(page, method, url, body, true);
  }
  if (r.status === 401 || r.status === 403) throw new Error(`Tradera svarade ${r.status} på ${url} — sessionen har troligen gått ut.`);
  if (r.status < 200 || r.status >= 300) throw new Error(`Tradera svarade ${r.status} på ${url}: ${r.text.slice(0, 200)}`);
  return (r.text ? JSON.parse(r.text) : {}) as T;
}

export const lasInkorg = (page: Page, antal = 50) =>
  api<{ threads?: TrTrad[] }>(page, "GET", `/api/webclient/messaging/inbox?filter=All&limit=${antal}`).then((r) => r.threads ?? []);

export const lasTradInfo = (page: Page, tradId: string) => api<TrTrad>(page, "GET", `/api/webclient/messaging/inbox/${encodeURIComponent(tradId)}`);

export const lasMeddelanden = (page: Page, tradId: string) =>
  api<{ messages?: TrMeddelande[] }>(page, "GET", `/api/webclient/messaging/inbox/${encodeURIComponent(tradId)}/messages`).then((r) => r.messages ?? []);

// ─── Körningen: läs, föreslå, mejla ──────────────────────────────────────────────────────────────

export interface Korning {
  nya: SvarForslag[];
  hoppade: Array<{ tradId: string; skal: string }>;
  fel: string[];
}

export async function korTraderaSvar(opts: { mejla?: boolean; logg?: (s: string) => void; endast?: string } = {}): Promise<Korning> {
  const logg = opts.logg ?? ((s: string) => console.info(`[tradera-svar] ${s}`));
  const jag = jagId();
  const ut: Korning = { nya: [], hoppade: [], fel: [] };
  const hoppa = (tradId: string, skal: string) => ut.hoppade.push({ tradId, skal });

  const jobb = await listJobs();
  const butik = new Map((await butikStore().all()).filter((r) => r.jobId).map((r) => [r.jobId as string, r]));
  const sedda = await lasSedda();
  const sett = (t: TrTrad) => {
    if (t.lastMessage?.messageId) sedda[t.threadId] = t.lastMessage.messageId;
  };

  // Läses med webbläsaren öppen; förslagen skrivs först när den är stängd — Chromium och den lokala
  // modellen ska aldrig dela serverns minne (samma skäl som Blocket och Facebook).
  const lasta: Array<{ trad: TrTrad; job: ConditionJob; meddelanden: TrMeddelande[] }> = [];
  await medTraderaSida(async (page) => {
    const tradar = opts.endast ? [await lasTradInfo(page, opts.endast)] : await lasInkorg(page);
    for (const t of tradar) {
      const skal = skalAttHoppa(t, jag);
      if (skal && !(opts.endast && skal === "vi skrev sist")) { hoppa(t.threadId, skal); continue; }
      const job = jobbForAnnons(t.listingInfo?.listingId ?? t.threadId.match(/_l(\d+)$/)?.[1], jobb);
      if (!job) { hoppa(t.threadId, `"${t.listingInfo?.title ?? "?"}" är inte vår annons`); continue; }
      const tidigare = await lasForslag(t.threadId);
      if (!opts.endast && tidigare && tidigare.senasteKopareId === t.lastMessage?.messageId) continue;
      if (!opts.endast && t.lastMessage?.messageId && sedda[t.threadId] === t.lastMessage.messageId) continue;
      try {
        lasta.push({ trad: t, job, meddelanden: await lasMeddelanden(page, t.threadId) });
      } catch (err) {
        ut.fel.push(`${t.threadId}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (lasta.length >= 10) break;
    }
  });
  logg(`${lasta.length} obesvarade köpartrådar om våra annonser`);

  for (const { trad, job, meddelanden } of lasta) {
    try {
      const rader = tradUrApi(meddelanden, jag);
      const sistaKop = [...meddelanden].filter((m) => m.senderId !== jag).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
      if (!sistaKop || rader.at(-1)?.fran !== "kopare") { hoppa(trad.threadId, "vi skrev sist"); sett(trad); continue; }
      const iButiken = butik.get(job.id)?.state;
      if (iButiken === "sold" || iButiken === "delivered") { hoppa(trad.threadId, "möbeln är såld — hanteras för hand"); sett(trad); continue; }
      const status = iButiken === "reserved" ? "Reserverad" : null;
      const fakta = faktaFor(job, trad, status);
      const ai = await skrivForslag(fakta, rader);
      if (ai.typ === "tack_eller_avslut" && !ai.svar) { hoppa(trad.threadId, "köparen tackade eller avslutade"); sett(trad); continue; }
      const varningar = kontrolleraFacebookSvar(ai.svar, fakta);
      const kopare = kopareId(trad, jag);
      const f: SvarForslag = {
        conversationId: trad.threadId,
        annonsId: String(trad.listingInfo?.listingId ?? job.tradera?.itemId ?? ""),
        jobId: job.id,
        rubrik: fakta.rubrik,
        kopare: { namn: (kopare && trad.members?.[kopare]?.username) || null, bankId: null, betyg: null, antalBetyg: null },
        senasteKopareId: sistaKop.messageId,
        trad: rader,
        svar: ai.svar,
        typ: ai.typ,
        behoverManniska: ai.behoverManniska || varningar.length > 0 || !ai.svar,
        motivering: ai.motivering,
        varningar,
        fakta,
        modell: ai.modell,
        status: "forslag",
        skapatAt: new Date().toISOString(),
        autoAntal: (await lasForslag(trad.threadId))?.autoAntal ?? 0,
      };
      if (lage() === "auto") {
        const regler = autoRegler();
        // "Priset är X kr" stämmer bara på Köp nu-annonser; på en auktion avgör buden.
        f.autoSkal = process.env.TRADERA_LISTING_MODE === "auction" ? "annonserna är auktioner — priset avgörs av buden" : autoSkal(f, regler);
        f.autoEfter = f.autoSkal ? null : new Date(Date.now() + regler.fordrojningMin * 60_000).toISOString();
      }
      await sparaForslag(f);
      ut.nya.push(f);
      logg(`förslag till ${f.kopare.namn ?? "köpare"} om "${f.rubrik}" (${f.typ}${f.behoverManniska ? ", behöver människa" : ""}${f.autoEfter ? `, skickas automatiskt ${f.autoEfter}` : ""})`);
    } catch (err) {
      ut.fel.push(`${trad.threadId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  await sparaSedda(sedda);
  if (opts.mejla !== false && ut.nya.length) await mejlaForslag(ut.nya);
  return ut;
}

export function mottagare(): string[] {
  const egna = (process.env.TRADERA_SVAR_EPOST ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  return egna.length ? egna : blocketMottagare();
}

const klocka = (iso: string) =>
  new Date(iso).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Raden om automatläget i mejlet, eller null utanför det. */
export function autoRad(f: SvarForslag): string | null {
  if (f.autoEfter) return `⏱ SKICKAS AUTOMATISKT ${klocka(f.autoEfter)} (inom ${autoRegler().fran}–${autoRegler().till}) om du inte trycker "Svara inte".`;
  if (f.autoSkal) return `✋ Skickas inte automatiskt: ${f.autoSkal}`;
  return null;
}

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function brevText(nya: SvarForslag[]): string {
  return nya
    .map((f) => {
      const lank = godkannLank(f, TRADERA_KANAL);
      return [
        `━━ ${f.rubrik} — ${f.kopare.namn ?? "köpare"} (Tradera)`,
        `Pris i annonsen: ${f.fakta.annonsprisSek ?? "?"} kr · golv: ${f.fakta.golvSek ?? "?"} kr${f.fakta.annonsStatus ? ` · status: ${f.fakta.annonsStatus}` : ""}`,
        "",
        ...f.trad.slice(-6).map((r) => `  ${r.fran === "vi" ? "Vi" : "Köparen"}: ${r.text.replace(/\n+/g, " ")}`),
        "",
        `FÖRSLAG (${f.typ}): ${f.svar || "(inget svar — hantera själv)"}`,
        f.behoverManniska ? `⚠ Behöver en människa. ${f.motivering}${f.varningar.length ? ` Kontroller: ${f.varningar.join("; ")}.` : ""}` : `Motivering: ${f.motivering}`,
        ...(autoRad(f) ? [autoRad(f)!] : []),
        "",
        `Skicka: cd /opt/loopa/server && npm run tradera:svar -- --skicka ${f.conversationId} --skarpt`,
        `Eller svara själv: ${BAS}/messaging/threads/${f.conversationId}`,
        ...(lank ? ["", `▶ GRANSKA, SKICKA ELLER SVARA INTE: ${lank}`] : []),
      ].join("\n");
    })
    .join("\n\n");
}

export function brevHtml(nya: SvarForslag[]): string {
  return nya
    .map((f) => {
      const lank = godkannLank(f, TRADERA_KANAL);
      const trad = f.trad
        .slice(-4)
        .map((r) => `<p style="margin:4px 0"><b>${r.fran === "vi" ? "Du" : escHtml(f.kopare.namn ?? "Köparen")}:</b> ${escHtml(r.text)}</p>`)
        .join("");
      const knappar = lank
        ? `<p><a href="${lank}" style="background:#0a7d3b;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600">Granska och skicka</a>
&nbsp; <a href="${lank}" style="background:#e9e9e9;color:#333;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600">Svara inte</a></p>`
        : `<p>Skicka: <code>npm run tradera:svar -- --skicka ${f.conversationId} --skarpt</code></p>`;
      return `<div style="font-family:system-ui,sans-serif;border:1px solid #ddd;border-radius:8px;padding:14px;margin:12px 0">
<h3 style="margin:0 0 4px">${escHtml(f.rubrik)}</h3>
<p style="color:#666;margin:0 0 8px">${escHtml(f.kopare.namn ?? "Köpare")} · Tradera · ${f.fakta.annonsprisSek ?? "?"} kr i annonsen</p>
${trad}
<p style="background:#f2f8f4;border-left:4px solid #0a7d3b;padding:8px 10px"><b>Förslag:</b> ${escHtml(f.svar || "(inget svar — hantera själv)")}</p>
${f.behoverManniska ? `<p style="color:#9a6700">⚠ ${escHtml(f.motivering)}</p>` : ""}
${autoRad(f) ? `<p style="font-weight:600;color:${f.autoEfter ? "#0a5" : "#666"}">${escHtml(autoRad(f)!)}</p>` : ""}
${knappar}</div>`;
    })
    .join("");
}

async function mejlaForslag(nya: SvarForslag[]): Promise<void> {
  const auto = nya.filter((f) => f.autoEfter).length;
  const subject = `Tradera: ${
    nya.length === 1
      ? `${auto ? "svar skickas automatiskt" : "svarsförslag"} till ${nya[0].kopare.namn ?? "köpare"}`
      : `${nya.length} svarsförslag${auto ? ` (${auto} skickas automatiskt)` : " väntar"}`
  }`;
  const slut = auto
    ? `Förslag märkta ⏱ skickas av sig själva vid den tiden — tryck "Svara inte" på sidan för att stoppa. Övriga skickas inte förrän du trycker "Skicka svaret".`
    : `Inget skickas förrän du trycker "Skicka svaret" på sidan.`;
  const body = `${brevText(nya)}\n\n${slut}\n`;
  const html = `${brevHtml(nya)}<p style="color:#888;font-family:system-ui,sans-serif;font-size:13px">${escHtml(slut)}</p>`;
  for (const to of mottagare()) await sender().send({ to, subject, body, html, kind: "tradera-svar" });
}

// ─── Kvittot: ett mejl om vad som skickades ──────────────────────────────────────────────────────

export type KvittoUtfall = "skickat" | "osakert" | "ej-skickat";

/**
 * Mejlet efter en sändning — så att det alltid finns ett spår av vad köparen fick, ordagrant, och vem som
 * skickade (du eller automatläget). "osakert" = Tradera tog emot anropet men svaret syns inte, eller
 * anropet gav fel: kolla tråden innan något görs om. "ej-skickat" = automatläget stoppades (köparen har
 * skrivit nytt, någon svarade för hand, tråden är stängd). Ren funktion.
 */
export function kvittoBrev(f: SvarForslag, text: string, utfall: KvittoUtfall, auto: boolean, fel?: string): { subject: string; body: string; html: string } {
  const vem = f.kopare.namn ?? "köparen";
  const vemSkickade = auto ? "automatiskt av roboten" : "av dig (godkänt på sidan)";
  const rubrik =
    utfall === "skickat"
      ? `Tradera: svar skickat till ${vem}${auto ? " (automatiskt)" : ""}`
      : utfall === "osakert"
        ? `Tradera: OSÄKERT om svaret till ${vem} gick fram — kontrollera`
        : `Tradera: automatiskt svar till ${vem} skickades inte`;
  const huvud =
    utfall === "skickat"
      ? `Det här skickades ${vemSkickade} och syns nu i tråden på Tradera:`
      : utfall === "osakert"
        ? `Svaret skickades ${vemSkickade}, men det gick inte att se i tråden efteråt. Kontrollera på Tradera innan något görs om — förslaget är spärrat så att inget skickas två gånger.`
        : `Automatläget skickade inte svaret: ${fel ?? "okänt skäl"}. Svara själv på Tradera om det behövs.`;
  const lank = `${BAS}/messaging/threads/${f.conversationId}`;
  const fraga = f.trad.filter((r) => r.fran === "kopare").slice(-2);
  const body = [
    huvud,
    "",
    `Annons: ${f.rubrik}`,
    ...fraga.map((r) => `${vem}: ${r.text.replace(/\n+/g, " ")}`),
    `${utfall === "ej-skickat" ? "Förslaget var" : "Svaret"}: ${text}`,
    ...(utfall === "osakert" && fel ? ["", `Fel: ${fel}`] : []),
    "",
    `Tråden: ${lank}`,
  ].join("\n");
  const farg = utfall === "skickat" ? "#0a7d3b" : utfall === "osakert" ? "#b25e00" : "#666";
  const html = `<div style="font-family:system-ui,sans-serif;max-width:600px">
<p style="color:${farg};font-weight:600">${escHtml(huvud)}</p>
<div style="border:1px solid #ddd;border-radius:8px;padding:14px">
<h3 style="margin:0 0 6px">${escHtml(f.rubrik)}</h3>
${fraga.map((r) => `<p style="margin:4px 0"><b>${escHtml(vem)}:</b> ${escHtml(r.text)}</p>`).join("")}
<p style="background:#f2f8f4;border-left:4px solid ${farg};padding:8px 10px;margin:10px 0 0"><b>${utfall === "ej-skickat" ? "Förslaget var" : "Du"}:</b> ${escHtml(text).replace(/\n/g, "<br>")}</p>
${utfall === "osakert" && fel ? `<p style="color:#b25e00">Fel: ${escHtml(fel)}</p>` : ""}
</div>
<p><a href="${lank}">Öppna tråden på Tradera</a></p></div>`;
  return { subject: rubrik, body, html };
}

/** Skickar kvittot. Ett fel här får aldrig se ut som att själva svaret misslyckades. */
async function mejlaKvitto(f: SvarForslag, text: string, utfall: KvittoUtfall, auto: boolean, fel?: string): Promise<void> {
  try {
    const b = kvittoBrev(f, text, utfall, auto, fel);
    for (const to of mottagare()) await sender().send({ to, subject: b.subject, body: b.body, html: b.html, kind: "tradera-svar" });
  } catch (err) {
    console.warn(`[tradera-svar] kvittot gick inte att mejla: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ─── Skicka ett godkänt förslag ──────────────────────────────────────────────────────────────────

export interface Skickat {
  skarpt: boolean;
  text: string;
}

const jamfor = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Trådar som håller på att få ett svar, i den här processen. Automatläget och knappen på sidan kan annars
 * skicka samma förslag samtidigt — båda ser "forslag" innan någon av dem hunnit skriva "skickat".
 */
const skickasNu = new Set<string>();

/**
 * Skickar förslaget (eller `text`) i tråden, med sidans egen sändning. Utan `skarpt`: allt kontrolleras
 * (inloggning, tråden, att köparen skrev sist och att Tradera tillåter meddelanden) men inget skickas.
 * Har köparen skrivit något nytt, eller någon svarat för hand, skickas inget.
 */
export async function skickaForslag(tradId: string, opts: { skarpt: boolean; text?: string; auto?: boolean }): Promise<Skickat> {
  const f = await lasForslag(tradId);
  if (!f) throw new Error(`Inget förslag för ${tradId}.`);
  if (f.status !== "forslag") throw new Error(`Förslaget är redan ${f.status}.`);
  const text = (opts.text ?? f.svar).replace(/\r\n/g, "\n").trim();
  if (!text) throw new Error('Förslaget har ingen text — skicka med --text "…".');
  if (text.length > 1500) throw new Error("Svaret är längre än 1500 tecken.");
  const jag = jagId();
  if (skickasNu.has(tradId)) throw new Error("Ett svar i tråden håller redan på att skickas.");
  skickasNu.add(tradId);
  try {
    return await skickaILast(tradId, f, text, jag, opts);
  } finally {
    skickasNu.delete(tradId);
  }
}

async function skickaILast(tradId: string, f0: SvarForslag, text: string, jag: string, opts: { skarpt: boolean; auto?: boolean }): Promise<Skickat> {
  // Läses om inne i låset: ett "Svara inte" eller en annan sändning medan vi väntade gäller.
  const f = (await lasForslag(tradId)) ?? f0;
  if (f.status !== "forslag") throw new Error(`Förslaget är redan ${f.status}.`);

  return medTraderaSida(async (page) => {
    const info = await lasTradInfo(page, tradId);
    const behorighet = info.members?.[jag]?.messagePermission;
    if (behorighet === "ENDED" || behorighet === "BLOCKED") throw new Error(`Tradera tillåter inga meddelanden i tråden (${behorighet}).`);
    const meddelanden = [...(await lasMeddelanden(page, tradId))].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const sista = meddelanden.at(-1);
    if (!sista || sista.senderId === jag || sista.messageId !== f.senasteKopareId) {
      if (opts.skarpt) await sparaForslag({ ...f, status: "inaktuellt" });
      throw new Error(sista?.senderId === jag ? "Någon har redan svarat i tråden." : "Köparen har skrivit något nytt sedan förslaget — vänta på nästa förslag.");
    }
    if (!opts.skarpt) return { skarpt: false, text };

    try {
      await api(page, "POST", "/api/webclient/messaging/messages", { threadId: tradId, type: "TEXT", message: text, messageId: randomUUID() });
    } catch (err) {
      // Vi vet inte om Tradera sparade meddelandet. Spärra förslaget hellre än att riskera ett dubbelt svar
      // vid nästa försök.
      await sparaForslag({ ...f, status: "inaktuellt" });
      const fel = err instanceof Error ? err.message : String(err);
      await mejlaKvitto(f, text, "osakert", opts.auto === true, fel);
      throw new Error(`Sändningen gav fel (${fel}) — kontrollera tråden på tradera.com innan något görs om.`);
    }
    // Syns svaret i tråden? Ett svar som inte syns spärras ändå — ett andra försök kunde ge dubbelt.
    const borjan = jamfor(text).slice(0, 60);
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(1500);
      const nu = await lasMeddelanden(page, tradId).catch(() => [] as TrMeddelande[]);
      if (nu.some((m) => m.senderId === jag && m.type === "TEXT" && jamfor(m.data?.message ?? "").startsWith(borjan))) {
        await sparaForslag({
          ...f,
          status: "skickat",
          skickatAt: new Date().toISOString(),
          skickadText: text,
          autoSkickat: opts.auto === true,
          autoAntal: (f.autoAntal ?? 0) + (opts.auto ? 1 : 0),
        });
        await mejlaKvitto(f, text, "skickat", opts.auto === true);
        return { skarpt: true, text };
      }
    }
    await sparaForslag({ ...f, status: "inaktuellt" });
    await mejlaKvitto(f, text, "osakert", opts.auto === true, "svaret syns inte i tråden efter 15 sekunder");
    throw new Error("Tradera tog emot svaret men det syns inte i tråden — kontrollera på tradera.com innan något görs om.");
  });
}

/**
 * Automatläget: skickar de förslag vars ångerfönster gått ut. Ett förslag i taget, var och ett med sin egen
 * kontroll av tråden (skickaForslag) — har köparen skrivit nytt eller någon svarat blir det inaktuellt.
 * Läser om förslaget direkt före sändningen, så ett "Svara inte" i sista sekunden gäller.
 */
export async function skickaAutomatiska(opts: { logg?: (s: string) => void; nu?: number } = {}): Promise<{ skickade: string[]; fel: string[] }> {
  const logg = opts.logg ?? ((s: string) => console.info(`[tradera-svar] ${s}`));
  const ut = { skickade: [] as string[], fel: [] as string[] };
  for (const f of valjAutoUtskick(await allaForslag(), opts.nu ?? Date.now(), autoRegler())) {
    const nu = await lasForslag(f.conversationId);
    if (nu?.status !== "forslag" || nu.autoEfter !== f.autoEfter) continue;
    try {
      const r = await skickaForslag(f.conversationId, { skarpt: true, auto: true });
      ut.skickade.push(f.conversationId);
      logg(`skickade automatiskt till ${f.kopare.namn ?? "köpare"} om "${f.rubrik}": ${r.text}`);
    } catch (err) {
      ut.fel.push(`${f.conversationId}: ${err instanceof Error ? err.message : String(err)}`);
      const fel = err instanceof Error ? err.message : String(err);
      logg(`automatiskt svar till ${f.kopare.namn ?? "köpare"} skickades inte: ${fel}`);
      // Osäkra fall har redan fått sitt mejl inifrån skickaForslag; här de som stoppades före sändningen.
      if (!/kontrollera (tråden )?på tradera/i.test(fel)) await mejlaKvitto(f, f.svar, "ej-skickat", true, fel);
    }
  }
  return ut;
}

// ─── Godkännandesidan och serverprocessen ────────────────────────────────────────────────────────

export const TRADERA_KANAL: SvarKanal = {
  namn: "Tradera",
  vag: "tradera-svar",
  salt: "tradera:",
  las: (id) => lasForslag(id),
  spara: (f) => sparaForslag(f),
  skicka: (id, opts) => skickaForslag(id, opts),
};

export function hanteraTraderaSvar(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL): Promise<boolean> {
  return hanteraSvar(TRADERA_KANAL, req, res, url);
}

/**
 * TRADERA_SVAR=forslag slår på roboten, var TRADERA_SVAR_MINUTER:e minut (15; 10 i automatläget).
 * TRADERA_SVAR=auto skickar dessutom de säkra svaren av sig själva (se överst). Av som förval.
 */
export function startTraderaSvar(): void {
  const l = lage();
  if (l === "av") {
    console.info(`[tradera-svar] avstängd (TRADERA_SVAR=${process.env.TRADERA_SVAR ?? ""})`);
    return;
  }
  if (!traderaInkorgKonfigurerad() || !process.env.TRADERA_USER_ID?.trim()) {
    console.info("[tradera-svar] ingen Tradera-session eller TRADERA_USER_ID — av");
    return;
  }
  const forval = l === "auto" ? 10 : 15;
  const minuter = Math.max(5, Number(process.env.TRADERA_SVAR_MINUTER ?? forval) || forval);
  const fel = (err: unknown) => console.warn(`[tradera-svar] körningen föll: ${err instanceof Error ? err.message : String(err)}`);
  // Först det som väntar på att skickas, sedan nya frågor. Ett fel i det ena stoppar inte det andra.
  // Ett varv i taget: med den lokala modellen kan ett varv ta längre än intervallet.
  let pagar = false;
  const varv = async () => {
    if (pagar) return;
    pagar = true;
    try {
      if (lage() === "auto") await skickaAutomatiska().catch(fel);
      await korTraderaSvar().catch(fel);
    } finally {
      pagar = false;
    }
  };
  // Förskjutet mot Blocket (4 min) och Facebook (7 min), så att bara en webbläsare i taget delar minnet med modellen.
  setTimeout(() => void varv(), 10 * 60_000).unref();
  setInterval(() => void varv(), minuter * 60_000).unref();
  const r = autoRegler();
  console.info(
    l === "auto"
      ? `[tradera-svar] AUTOMATLÄGE, var ${minuter}:e minut: säkra svar skickas efter ${r.fordrojningMin} min, ${r.fran}–${r.till}, högst ${r.perTrad}/tråd och ${r.perDygn}/dygn`
      : `[tradera-svar] förslagsläge, var ${minuter}:e minut (lokal modell)`,
  );
}

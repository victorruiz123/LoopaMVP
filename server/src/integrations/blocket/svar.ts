/**
 * Svar till köpare på Blocket — FÖRSLAGSLÄGET.
 *
 * Roboten läser inkorgen, låter Gemini skriva ett svar på varje obesvarad köparfråga om en Loopa-annons,
 * och MEJLAR förslaget. Inget skickas förrän en människa kör `--skicka <id> --skarpt` (svar-kor.ts).
 *
 * UPPMÄTT 2026-12-01, inloggad som säljaren:
 *
 *   Läsning   Sidan /messages hämtar allt som JSON från Blockets eget meddelande-API, och samma anrop
 *             fungerar med sessionens kakor utan att sidan öppnas (context.request):
 *               GET /messages/api/conversations/users/<konto>/conversationgroups?offset=0&limit=20&…
 *                   en grupp per annons (itemInfo: itemId, title, status, isOwner) med dess
 *                   konversationer (conversationId, lastMessageOutgoing, unseenCounter, partnerName,
 *                   partnerEidVerified, partnerRatingScore …)
 *               GET /messages/api/conversations/users/<konto>/conversations/<id>/messages?order=asc&size=50
 *                   messageResponseList: { id, body, sent, outgoing, attachments }
 *             Att läsa via API:t markerar INTE meddelandet som läst (unseenCounter var 1 före och efter).
 *             Att öppna /messages i webbläsaren gör det — sidan hoppar till den senaste konversationen.
 *   Kontot    Id:t i adressen står inte läsbart i kakorna. BLOCKET_ANVANDAR_ID, annars hittas det en gång
 *             ur sidans eget anrop (med alla skrivande anrop blockerade) och sparas i konto.json.
 *   Skrivning textarea[data-testid="text-area"], "Skriv ditt meddelande och tryck på Retur för att
 *             skicka". RETUR SKICKAR — Shift+Retur är radbrytning. Svaret sätts därför med fill(), som
 *             sätter värdet utan tangenttryck, och skickas med knappen aria-label="Skicka".
 *
 * VAD SOM ALDRIG BESVARAS: konversationer om annonser som inte är ett Loopa-jobb (inkorgen har också
 * våra egna utskick till andra säljare), där vi skrev sist, och där köparens senaste meddelande är
 * äldre än BLOCKET_SVAR_MAX_DAGAR.
 */

import type { BrowserContext, Page } from "playwright";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, listJobs } from "../../jobStore.js";
import type { ConditionJob } from "../../types.js";
import { callGeminiStructured, Type } from "../../gemini.js";
import { adTitle } from "../../adContent.js";
import { adminEmails } from "../../admin.js";
import { sender } from "../../notify/outbox.js";
import { blocketBaseUrl, blocketConfigured } from "./blocket.js";
import { goAndSettle, isLoggedOut, saveSessionIfReal, startBrowser } from "./browser.js";
import { adIdFromUrl } from "./pris.js";
import { arUpptagen, markeraUpptagen } from "./vakt.js";
import { skrivStegvis, type JsonAnrop } from "./svarStegvis.js";
import { godkannLank } from "./svarGodkann.js";

// ─── Blockets API, som det svarade 2026-12-01 ────────────────────────────────────────────────────

export interface ApiKonversation {
  conversationId: string;
  itemId: string;
  lastMessageDate: string;
  lastMessagePreview: string;
  lastMessageOutgoing: boolean;
  partnerName: string | null;
  partnerEidVerified?: boolean | null;
  partnerRatingScore?: string | null;
  partnerRatingCount?: number | null;
  unseenCounter: number;
}

export interface ApiGrupp {
  groupBasis: { itemInfo?: { itemId: string; title: string | null; status: string | null; isOwner: boolean } | null };
  conversations: ApiKonversation[];
}

export interface ApiMeddelande {
  id: string;
  body: string;
  sent: string;
  outgoing: boolean;
  attachments?: unknown[];
}

// ─── Vilka konversationer som ska ha ett förslag (ren logik) ─────────────────────────────────────

/** Blocket-annonserna som hör till jobbet: den aktuella och de äldre som ligger kvar bredvid. */
export function blocketAnnonserFor(job: ConditionJob): Array<{ id: string; pris: number | null; aktuell: boolean }> {
  const ut: Array<{ id: string; pris: number | null; aktuell: boolean }> = [];
  const nu = adIdFromUrl(job.blocket?.url);
  if (nu && job.blocket?.status === "published") ut.push({ id: nu, pris: job.blocket.pris?.bekraftat ?? null, aktuell: true });
  for (const k of job.kvarlamnadeAnnonser ?? []) {
    const id = k.kanal === "blocket" ? adIdFromUrl(k.url) : null;
    if (id && !k.nedtagenAt && !ut.some((a) => a.id === id)) ut.push({ id, pris: k.pris, aktuell: false });
  }
  return ut;
}

export interface Kandidat {
  konversation: ApiKonversation;
  annonsId: string;
  annonsStatus: string | null;
  job: ConditionJob;
}

export function maxDagar(): number {
  const n = Number(process.env.BLOCKET_SVAR_MAX_DAGAR ?? 7);
  return Number.isFinite(n) && n > 0 ? n : 7;
}

/** Blockets tider saknar zon ("2026-08-29T11:22:50.46"); de är UTC — sidan visade samma meddelande som "29 aug 13:22". */
export function blocketTid(s: string): number {
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
}

export function valjKonversationer(
  grupper: ApiGrupp[],
  jobb: ConditionJob[],
  nu = Date.now(),
): { kandidater: Kandidat[]; hoppade: Array<{ conversationId: string; skal: string }> } {
  const perAnnons = new Map<string, ConditionJob>();
  for (const j of jobb) {
    if (j.removedAt) continue;
    for (const a of blocketAnnonserFor(j)) perAnnons.set(a.id, j);
  }
  const kandidater: Kandidat[] = [];
  const hoppade: Array<{ conversationId: string; skal: string }> = [];
  for (const g of grupper) {
    const info = g.groupBasis?.itemInfo;
    for (const k of g.conversations ?? []) {
      const job = perAnnons.get(String(k.itemId));
      const hoppa = (skal: string) => hoppade.push({ conversationId: k.conversationId, skal });
      if (!info?.isOwner) { hoppa("inte vår annons"); continue; }
      if (!job) { hoppa(`annons ${k.itemId} är inget Loopa-jobb`); continue; }
      if (k.lastMessageOutgoing) { hoppa("vi skrev sist"); continue; }
      if (nu - blocketTid(k.lastMessageDate) > maxDagar() * 86_400_000) { hoppa(`äldre än ${maxDagar()} dagar`); continue; }
      kandidater.push({ konversation: k, annonsId: String(k.itemId), annonsStatus: info.status ?? null, job });
    }
  }
  return { kandidater, hoppade };
}

// ─── Fakta som AI:n får hålla sig till (ren logik) ───────────────────────────────────────────────

export interface Fakta {
  rubrik: string;
  beskrivning: string;
  /** Priset som står i annonsen på Blocket, hemleveransen inräknad. */
  annonsprisSek: number | null;
  /** Säljarens golv, hemleveransen inräknad. Visas bara för människan — aldrig för AI:n. */
  golvSek: number | null;
  hemleverans: boolean;
  /** Blockets status för annonsen: null när den är aktiv, annars t.ex. "Såld". */
  annonsStatus: string | null;
}

export function faktaFor(job: ConditionJob, annonsId: string, annonsStatus: string | null): Fakta {
  const frakt = job.blocket?.shippingSek ?? 0;
  const annons = blocketAnnonserFor(job).find((a) => a.id === annonsId);
  const mobel = annons?.pris ?? job.priceLadder?.currentPrice ?? null;
  const golv = job.priceLadder?.floorPrice ?? null;
  return {
    rubrik: job.blocket?.innehall?.rubrik || adTitle(job),
    beskrivning: job.blocket?.innehall?.beskrivning || job.adText || "",
    annonsprisSek: mobel === null ? null : mobel + frakt,
    golvSek: golv === null ? null : golv + frakt,
    hemleverans: frakt > 0,
    annonsStatus,
  };
}

// ─── Förslaget ───────────────────────────────────────────────────────────────────────────────────

export const SVARSTYPER = ["finns_kvar", "bud", "hamtning_leverans", "fraga_om_mobeln", "kop", "tack_eller_avslut", "bedrageri", "ovrigt"] as const;
export type Svarstyp = (typeof SVARSTYPER)[number];

export interface AiSvar {
  svar: string;
  typ: Svarstyp;
  behoverManniska: boolean;
  motivering: string;
}

const SYSTEM = `Du svarar på köpares meddelanden på Blocket åt säljaren av en begagnad möbel.
Skriv på svenska, kort (1–4 meningar), vänligt och naturligt — som en privatperson på Blocket, inte som ett företag.
Ingen hälsningsfras med namn, ingen signatur, inga emojis, ingen markdown.

REGLER, utan undantag:
1. Använd BARA uppgifter som står i annonsen nedan. Står svaret inte där: säg att du kollar upp det och återkommer, och sätt behoverManniska=true.
2. Gå aldrig med på ett lägre pris än annonspriset och föreslå aldrig ett eget pris. Vid bud eller prutning: tacka, säg att du återkommer om budet, sätt typ="bud" och behoverManniska=true.
3. Lämna aldrig ut adress, telefonnummer, e-post, betalningsuppgifter eller länkar. Lova inga tider.
4. Om annonsen har en status (t.ex. Såld): säg vänligt att möbeln tyvärr inte längre är till salu.
5. Ser meddelandet ut som bedrägeri (betalning via länk, frakt via okänd firma, be om e-post/telefon, kod via SMS): svar="" , typ="bedrageri", behoverManniska=true.
6. Säg aldrig att du är en AI eller en robot.
7. Står hemleverans i annonsen och köparen frågar om frakt eller hämtning: beskriv hemleveransen som annonsen gör.
8. Har köparen bara tackat eller avslutat: svar="" och typ="tack_eller_avslut".
behoverManniska=true också när du är osäker på något. motivering: en kort mening om varför du svarade så.`;

const SCHEMA = {
  type: Type.OBJECT,
  properties: {
    svar: { type: Type.STRING },
    typ: { type: Type.STRING, enum: [...SVARSTYPER] },
    behoverManniska: { type: Type.BOOLEAN },
    motivering: { type: Type.STRING },
  },
  required: ["svar", "typ", "behoverManniska", "motivering"],
};

export interface TradRad {
  fran: "kopare" | "vi";
  text: string;
  sent: string;
}

export function tradUrApi(meddelanden: ApiMeddelande[]): TradRad[] {
  return meddelanden
    .map((m) => ({
      fran: (m.outgoing ? "vi" : "kopare") as TradRad["fran"],
      text: (m.body || "").trim() || (m.attachments?.length ? "[bild]" : ""),
      sent: m.sent,
    }))
    .filter((r) => r.text);
}

export function promptFor(fakta: Fakta, trad: TradRad[]): string {
  const pris = fakta.annonsprisSek === null ? "okänt" : `${fakta.annonsprisSek} kr`;
  return [
    "=== ANNONSEN ===",
    `Rubrik: ${fakta.rubrik}`,
    `Pris i annonsen: ${pris}`,
    `Status: ${fakta.annonsStatus ?? "aktiv, till salu"}`,
    "",
    fakta.beskrivning,
    "",
    "=== KONVERSATIONEN (äldst först) ===",
    ...trad.slice(-12).map((r) => `${r.fran === "vi" ? "Säljaren" : "Köparen"}: ${r.text}`),
    "",
    "Skriv säljarens svar på köparens senaste meddelande.",
  ].join("\n");
}

/** Kontroller av AI:ns text, oberoende av vad den själv sa. Varje träff kräver en människa. */
export function kontrolleraSvar(svar: string, fakta: Fakta): string[] {
  const v: string[] = [];
  const t = svar.trim();
  if (!t) return v;
  if (t.length > 800) v.push("svaret är längre än 800 tecken");
  if (/https?:\/\/|www\.|\.(se|com|nu)\b/i.test(t)) v.push("svaret innehåller en länk");
  if (/[\w.+-]+@[\w-]+\.\w+/.test(t)) v.push("svaret innehåller en e-postadress");
  if (/(\+46|\b0)7[\d\s-]{7,}/.test(t)) v.push("svaret innehåller ett telefonnummer");
  if (/\b(ai|robot|språkmodell|chatbot)\b/i.test(t)) v.push("svaret nämner AI/robot");
  if (fakta.annonsprisSek !== null) {
    for (const m of t.matchAll(/(\d[\d\s ]{0,7}\d|\d)\s*(?:kr|kronor|:-)/gi)) {
      const belopp = Number(m[1].replace(/\D/g, ""));
      if (belopp > 0 && belopp < fakta.annonsprisSek) v.push(`svaret nämner ${belopp} kr, under annonspriset ${fakta.annonsprisSek} kr`);
    }
  }
  return v;
}

/** Vem som skriver förslaget: "gemini" (förval) eller "lokal" — en öppen modell i Ollama på servern. */
export function svarsAi(): "gemini" | "lokal" {
  return (process.env.BLOCKET_SVAR_AI ?? "gemini").trim().toLowerCase() === "lokal" ? "lokal" : "gemini";
}

/**
 * Ett JSON-anrop till en öppen modell via Ollamas /api/chat (LOKAL_AI_URL, LOKAL_AI_MODELL). `format`
 * tvingar svaret till schemat, `think: false` stänger av resonemanget — på serverns två kärnor kostar
 * varje tänkt token tid, och kedjan i svarStegvis.ts gör resonerandet i stället.
 */
export function ollamaJson(): JsonAnrop & { modell: string } {
  const url = (process.env.LOKAL_AI_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
  const modell = process.env.LOKAL_AI_MODELL?.trim() || "gemma4-text:e4b";
  const anropa = async <T>(system: string, user: string, schema: object): Promise<T> => {
    const r = await fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(Number(process.env.LOKAL_AI_TIMEOUT_MS ?? 300_000)),
      body: JSON.stringify({
        model: modell,
        stream: false,
        think: false,
        format: schema,
        options: { temperature: 0 },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (!r.ok) throw new Error(`Lokala modellen svarade ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = (await r.json()) as { message?: { content?: string } };
    return JSON.parse(j.message?.content ?? "{}") as T;
  };
  return Object.assign(anropa, { modell });
}

/** Den lokala vägen: kedjan i svarStegvis.ts — analys, belägg, mall/formulering, kontroll. */
export async function skrivForslagLokalt(fakta: Fakta, trad: TradRad[], anropa = ollamaJson()): Promise<AiSvar & { modell: string }> {
  const r = await skrivStegvis(fakta, trad, anropa);
  return { svar: r.svar, typ: r.typ, behoverManniska: r.behoverManniska, motivering: r.motivering, modell: `lokal:${anropa.modell}` };
}

/** `ai` väljer modell; förval BLOCKET_SVAR_AI. Facebook-svaren (facebook/svar.ts) skickar sitt eget val. */
export async function skrivForslag(fakta: Fakta, trad: TradRad[], ai: "gemini" | "lokal" = svarsAi()): Promise<AiSvar & { modell: string }> {
  if (ai === "lokal") return skrivForslagLokalt(fakta, trad);
  const r = await callGeminiStructured<AiSvar>({
    purpose: "blocket_svar",
    systemPrompt: SYSTEM,
    userPrompt: promptFor(fakta, trad),
    images: [],
    responseSchema: SCHEMA,
    resolution: "low",
    primaryTimeoutMs: 30_000,
    fallbackTimeoutMs: 30_000,
  });
  return { ...r.data, svar: (r.data.svar ?? "").trim(), modell: r.modelUsed };
}

// ─── Lagringen ───────────────────────────────────────────────────────────────────────────────────

export interface SvarForslag {
  conversationId: string;
  annonsId: string;
  jobId: string;
  rubrik: string;
  kopare: { namn: string | null; bankId: boolean | null; betyg: string | null; antalBetyg: number | null };
  /** Köparens senaste meddelande när förslaget skrevs. Har ett nyare kommit är förslaget inaktuellt. */
  senasteKopareId: string;
  trad: TradRad[];
  svar: string;
  typ: Svarstyp;
  behoverManniska: boolean;
  motivering: string;
  varningar: string[];
  fakta: Fakta;
  modell: string;
  status: "forslag" | "skickat" | "inaktuellt" | "avbojt";
  skapatAt: string;
  skickatAt?: string | null;
  skickadText?: string | null;
}

export function svarDir(): string {
  return process.env.BLOCKET_SVAR_DIR?.trim() || path.join(DATA_DIR, "blocket-svar");
}

const fil = (id: string) => path.join(svarDir(), `${id.replace(/[^\w-]/g, "_")}.json`);

export async function lasForslag(id: string): Promise<SvarForslag | null> {
  try {
    return JSON.parse(await readFile(fil(id), "utf-8")) as SvarForslag;
  } catch {
    return null;
  }
}

export async function sparaForslag(f: SvarForslag): Promise<void> {
  await mkdir(svarDir(), { recursive: true });
  await writeFile(fil(f.conversationId), JSON.stringify(f, null, 2), "utf-8");
}

export async function allaForslag(): Promise<SvarForslag[]> {
  const namn = await readdir(svarDir()).catch(() => [] as string[]);
  const ut: SvarForslag[] = [];
  for (const n of namn) {
    if (!n.endsWith(".json") || n === "konto.json") continue;
    const f = await lasForslag(n.slice(0, -5));
    if (f) ut.push(f);
  }
  return ut.sort((a, b) => b.skapatAt.localeCompare(a.skapatAt));
}

// ─── Blocket: konto, inkorg, tråd ────────────────────────────────────────────────────────────────

const API = () => `${blocketBaseUrl()}/messages/api`;

/** Blockerar allt utom läsning mot meddelande-API:t: ingen markering som läst, inget skickat. */
export async function endastLasning(page: Page): Promise<void> {
  await page.route("**/messages/api/**", (r) => (r.request().method() === "GET" ? r.continue() : r.abort()));
}

export async function kontoId(context: BrowserContext): Promise<string> {
  const env = process.env.BLOCKET_ANVANDAR_ID?.trim();
  if (env) return env;
  const sparad = await readFile(path.join(svarDir(), "konto.json"), "utf-8").then((s) => JSON.parse(s).id as string, () => null);
  if (sparad) return sparad;

  const page = await context.newPage();
  try {
    await endastLasning(page);
    const hittad = page
      .waitForRequest((r) => /\/messages\/api\/conversations\/users\/\d+\//.test(r.url()), { timeout: 30_000 })
      .then((r) => r.url().match(/\/users\/(\d+)\//)![1]);
    await goAndSettle(page, `${blocketBaseUrl()}/messages`);
    if (isLoggedOut(page.url())) throw new Error("Blocket-sessionen har gått ut.");
    const id = await hittad;
    await mkdir(svarDir(), { recursive: true });
    await writeFile(path.join(svarDir(), "konto.json"), JSON.stringify({ id }), "utf-8");
    return id;
  } finally {
    await page.close();
  }
}

async function hamta<T>(context: BrowserContext, url: string): Promise<T> {
  const r = await context.request.get(url, { headers: { accept: "application/json" } });
  if (r.status() === 401 || r.status() === 403) throw new Error("Blocket-sessionen har gått ut.");
  if (!r.ok()) throw new Error(`Blocket svarade ${r.status()} på ${url.replace(/\?.*/, "")}`);
  return (await r.json()) as T;
}

export function lasGrupper(context: BrowserContext, konto: string): Promise<ApiGrupp[]> {
  return hamta(context, `${API()}/conversations/users/${konto}/conversationgroups?offset=0&limit=30&numberOfConversationsInGroup=10`);
}

export async function lasMeddelanden(context: BrowserContext, konto: string, conversationId: string): Promise<ApiMeddelande[]> {
  const r = await hamta<{ messageResponseList?: ApiMeddelande[] }>(
    context,
    `${API()}/conversations/users/${konto}/conversations/${encodeURIComponent(conversationId)}/messages?order=desc&size=50`,
  );
  return [...(r.messageResponseList ?? [])].sort((a, b) => blocketTid(a.sent) - blocketTid(b.sent));
}

/** Priset som Blocket själv visar för annonserna ("1 660 kr"), per id. Saknas det används jobbets bokförda pris. */
export async function lasAnnonspriser(context: BrowserContext, ids: string[]): Promise<Map<string, number>> {
  const ut = new Map<string, number>();
  if (!ids.length) return ut;
  const r = await hamta<{ ads?: Array<{ id: string; price?: string | null }> }>(
    context,
    `${API()}/listing?ids=${ids.map((id) => `ad${id}`).join(",")}`,
  ).catch(() => ({ ads: [] }));
  for (const a of r.ads ?? []) {
    const n = Number(String(a.price ?? "").replace(/\D/g, ""));
    if (n > 0) ut.set(String(a.id), n);
  }
  return ut;
}

// ─── Körningen: läs, föreslå, mejla ──────────────────────────────────────────────────────────────

export interface Korning {
  nya: SvarForslag[];
  hoppade: Array<{ conversationId: string; skal: string }>;
  fel: string[];
}

export async function korBlocketSvar(
  opts: { mejla?: boolean; logg?: (s: string) => void; endast?: string } = {},
): Promise<Korning | null> {
  const logg = opts.logg ?? ((s: string) => console.info(`[blocket-svar] ${s}`));
  if (!blocketConfigured()) throw new Error("Ingen Blocket-session konfigurerad.");
  if (arUpptagen()) {
    logg("en annan Blocket-körning pågår — väntar till nästa varv");
    return null;
  }
  markeraUpptagen(true);
  const s = await startBrowser();
  const ut: Korning = { nya: [], hoppade: [], fel: [] };
  // Läses med webbläsaren öppen; förslagen skrivs först när den är stängd, så att Chromium och en lokal
  // modell aldrig delar serverns minne samtidigt.
  const lasta: Array<{ k: Kandidat; meddelanden: ApiMeddelande[]; sista: ApiMeddelande; pris: number | null }> = [];
  try {
    const konto = await kontoId(s.context);
    const grupper = await lasGrupper(s.context, konto);
    const valda = valjKonversationer(grupper, await listJobs());
    const kandidater = opts.endast ? valda.kandidater.filter((k) => k.konversation.conversationId === opts.endast) : valda.kandidater;
    const hoppade = valda.hoppade;
    ut.hoppade = hoppade;
    logg(`${kandidater.length} obesvarade köparkonversationer om Loopa-annonser`);
    const priser = await lasAnnonspriser(s.context, [...new Set(kandidater.map((k) => k.annonsId))]);

    for (const k of kandidater.slice(0, 10)) {
      try {
        const meddelanden = await lasMeddelanden(s.context, konto, k.konversation.conversationId);
        const sista = meddelanden.at(-1);
        if (!sista || sista.outgoing) continue;
        const tidigare = await lasForslag(k.konversation.conversationId);
        if (tidigare && tidigare.senasteKopareId === sista.id) continue;
        lasta.push({ k, meddelanden, sista, pris: priser.get(k.annonsId) ?? null });
      } catch (err) {
        if (/gått ut/.test(String(err))) throw err;
        ut.fel.push(`${k.konversation.conversationId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    await saveSessionIfReal(s.context);
  } finally {
    await s.browser.close().catch(() => null);
    markeraUpptagen(false);
  }

  for (const { k, meddelanden, sista, pris } of lasta) {
    try {
      const trad = tradUrApi(meddelanden);
      const fakta = faktaFor(k.job, k.annonsId, k.annonsStatus);
      fakta.annonsprisSek = pris ?? fakta.annonsprisSek;
      const ai = await skrivForslag(fakta, trad);
      if (ai.typ === "tack_eller_avslut" && !ai.svar) continue;
      const varningar = kontrolleraSvar(ai.svar, fakta);
      const f: SvarForslag = {
        conversationId: k.konversation.conversationId,
        annonsId: k.annonsId,
        jobId: k.job.id,
        rubrik: fakta.rubrik,
        kopare: {
          namn: k.konversation.partnerName,
          bankId: k.konversation.partnerEidVerified ?? null,
          betyg: k.konversation.partnerRatingScore ?? null,
          antalBetyg: k.konversation.partnerRatingCount ?? null,
        },
        senasteKopareId: sista.id,
        trad,
        svar: ai.svar,
        typ: ai.typ,
        behoverManniska: ai.behoverManniska || varningar.length > 0 || !ai.svar,
        motivering: ai.motivering,
        varningar,
        fakta,
        modell: ai.modell,
        status: "forslag",
        skapatAt: new Date().toISOString(),
      };
      await sparaForslag(f);
      ut.nya.push(f);
      logg(`förslag till ${f.kopare.namn ?? "köpare"} om "${f.rubrik}" (${f.typ}${f.behoverManniska ? ", behöver människa" : ""})`);
    } catch (err) {
      ut.fel.push(`${k.konversation.conversationId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (opts.mejla !== false && ut.nya.length) await mejlaForslag(ut.nya);
  return ut;
}

export function mottagare(): string[] {
  const egna = (process.env.BLOCKET_SVAR_EPOST ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  return egna.length ? egna : adminEmails();
}

export function brevText(nya: SvarForslag[]): string {
  return nya
    .map((f) => {
      const k = f.kopare;
      const vem = [k.namn ?? "okänd", k.bankId ? "BankID" : null, k.betyg ? `betyg ${k.betyg} (${k.antalBetyg ?? 0})` : null].filter(Boolean).join(", ");
      return [
        `━━ ${f.rubrik} (annons ${f.annonsId}) — ${vem}`,
        `Pris i annonsen: ${f.fakta.annonsprisSek ?? "?"} kr · golv: ${f.fakta.golvSek ?? "?"} kr${f.fakta.annonsStatus ? ` · status: ${f.fakta.annonsStatus}` : ""}`,
        "",
        ...f.trad.slice(-6).map((r) => `  ${r.fran === "vi" ? "Vi" : "Köparen"}: ${r.text.replace(/\n+/g, " ")}`),
        "",
        `FÖRSLAG (${f.typ}): ${f.svar || "(inget svar — hantera själv)"}`,
        f.behoverManniska ? `⚠ Behöver en människa. ${f.motivering}${f.varningar.length ? ` Kontroller: ${f.varningar.join("; ")}.` : ""}` : `Motivering: ${f.motivering}`,
        "",
        "Skicka som det står:",
        `  cd /opt/loopa/server && npm run blocket:svar -- --skicka ${f.conversationId} --skarpt`,
        "Skicka med egen text:",
        `  npm run blocket:svar -- --skicka ${f.conversationId} --skarpt --text "…"`,
        `Eller svara själv: ${blocketBaseUrl()}/messages/id/${f.conversationId}`,
        ...(godkannLank(f) ? ["", `▶ GRANSKA, SKICKA ELLER SVARA INTE: ${godkannLank(f)}`] : []),
      ].join("\n");
    })
    .join("\n\n");
}

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** HTML-versionen: tråden, förslaget och två knappar. Båda öppnar sidan — inget skickas från mejlet. */
export function brevHtml(nya: SvarForslag[]): string {
  return nya
    .map((f) => {
      const lank = godkannLank(f);
      const trad = f.trad
        .slice(-4)
        .map((r) => `<p style="margin:4px 0"><b>${r.fran === "vi" ? "Du" : escHtml(f.kopare.namn ?? "Köparen")}:</b> ${escHtml(r.text)}</p>`)
        .join("");
      const knappar = lank
        ? `<p><a href="${lank}" style="background:#0a7d3b;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600">Granska och skicka</a>
&nbsp; <a href="${lank}" style="background:#e9e9e9;color:#333;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600">Svara inte</a></p>`
        : `<p>Skicka: <code>npm run blocket:svar -- --skicka ${f.conversationId} --skarpt</code></p>`;
      return `<div style="font-family:system-ui,sans-serif;border:1px solid #ddd;border-radius:8px;padding:14px;margin:12px 0">
<h3 style="margin:0 0 4px">${escHtml(f.rubrik)}</h3>
<p style="color:#666;margin:0 0 8px">${escHtml(f.kopare.namn ?? "Köpare")}${f.kopare.bankId ? " · BankID" : ""} · ${f.fakta.annonsprisSek ?? "?"} kr i annonsen</p>
${trad}
<p style="background:#f2f8f4;border-left:4px solid #0a7d3b;padding:8px 10px"><b>Förslag:</b> ${escHtml(f.svar || "(inget svar — hantera själv)")}</p>
${f.behoverManniska ? `<p style="color:#9a6700">⚠ ${escHtml(f.motivering)}</p>` : ""}
${knappar}</div>`;
    })
    .join("");
}

async function mejlaForslag(nya: SvarForslag[]): Promise<void> {
  const subject = `Blocket: ${nya.length === 1 ? `svarsförslag till ${nya[0].kopare.namn ?? "köpare"}` : `${nya.length} svarsförslag väntar`}`;
  const body = `${brevText(nya)}\n\nInget skickas förrän du trycker "Skicka svaret" på sidan.\n`;
  const html = `${brevHtml(nya)}<p style="color:#888;font-family:system-ui,sans-serif;font-size:13px">Inget skickas förrän du trycker "Skicka svaret" på sidan som knappen öppnar.</p>`;
  for (const to of mottagare()) await sender().send({ to, subject, body, html, kind: "blocket-svar" });
}

// ─── Skicka ett godkänt förslag ──────────────────────────────────────────────────────────────────

export interface Skickat {
  skarpt: boolean;
  text: string;
  skarmbild?: string;
}

/**
 * Skickar förslaget (eller `text`) i konversationen. Utan `skarpt` är det en provkörning: texten fylls
 * i, en skärmbild tas och fältet töms — och alla skrivande anrop är blockerade hela tiden.
 *
 * Har köparen skrivit något nytt sedan förslaget, eller har någon svarat för hand, skickas ingenting.
 */
export async function skickaForslag(conversationId: string, opts: { skarpt: boolean; text?: string }): Promise<Skickat> {
  const f = await lasForslag(conversationId);
  if (!f) throw new Error(`Inget förslag för ${conversationId}.`);
  if (f.status !== "forslag") throw new Error(`Förslaget är redan ${f.status}.`);
  const text = (opts.text ?? f.svar).trim();
  if (!text) throw new Error("Förslaget har ingen text — skicka med --text \"…\".");
  if (arUpptagen()) throw new Error("En annan Blocket-körning pågår — försök igen om en stund.");

  markeraUpptagen(true);
  const s = await startBrowser();
  try {
    const konto = await kontoId(s.context);
    const fore = await lasMeddelanden(s.context, konto, conversationId);
    const sista = fore.at(-1);
    if (!sista || sista.outgoing || sista.id !== f.senasteKopareId) {
      if (opts.skarpt) await sparaForslag({ ...f, status: "inaktuellt" });
      throw new Error(sista?.outgoing ? "Någon har redan svarat i konversationen." : "Köparen har skrivit något nytt sedan förslaget — kör om förslagen.");
    }

    const page = s.page;
    if (!opts.skarpt) await endastLasning(page);
    await goAndSettle(page, `${blocketBaseUrl()}/messages/id/${conversationId}`);
    if (isLoggedOut(page.url())) throw new Error("Blocket-sessionen har gått ut.");
    const falt = page.locator('textarea[data-testid="text-area"]');
    await falt.waitFor({ state: "visible", timeout: 20_000 });
    // fill() — aldrig type(): Retur i fältet skickar.
    await falt.fill(text);
    if ((await falt.inputValue()) !== text) throw new Error("Texten hamnade inte i meddelandefältet.");

    if (!opts.skarpt) {
      const skarmbild = path.join(svarDir(), `${conversationId.replace(/[^\w-]/g, "_")}-prov.png`);
      await mkdir(svarDir(), { recursive: true });
      await page.screenshot({ path: skarmbild });
      await falt.fill("");
      return { skarpt: false, text, skarmbild };
    }

    const start = Date.now();
    await page.locator('[data-testid="send-message-container"] button[aria-label="Skicka"]').click();
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(1500);
      const efter = await lasMeddelanden(s.context, konto, conversationId);
      const vart = efter.find((m) => m.outgoing && m.body.trim() === text && blocketTid(m.sent) > start - 120_000);
      if (vart) {
        await sparaForslag({ ...f, status: "skickat", skickatAt: new Date().toISOString(), skickadText: text });
        await saveSessionIfReal(s.context);
        return { skarpt: true, text };
      }
    }
    // Spärras: ett andra försök hade kunnat ge ett dubbelt meddelande om det första ändå gick fram.
    await sparaForslag({ ...f, status: "inaktuellt" });
    throw new Error("Skicka trycktes, men svaret syns inte i konversationen — kontrollera på Blocket innan något görs om.");
  } finally {
    await s.browser.close().catch(() => null);
    markeraUpptagen(false);
  }
}

// ─── I serverprocessen ───────────────────────────────────────────────────────────────────────────

/** BLOCKET_SVAR=forslag slår på förslagsroboten, var BLOCKET_SVAR_MINUTER:e minut (15). Av som förval. */
export function startBlocketSvar(): void {
  const lage = (process.env.BLOCKET_SVAR ?? "av").trim().toLowerCase();
  if (lage !== "forslag") {
    console.info(`[blocket-svar] avstängd (BLOCKET_SVAR=${lage})`);
    return;
  }
  if (!blocketConfigured()) {
    console.info("[blocket-svar] ingen Blocket-session — av");
    return;
  }
  const minuter = Math.max(5, Number(process.env.BLOCKET_SVAR_MINUTER ?? 15) || 15);
  const varv = () =>
    korBlocketSvar().catch((err) => console.warn(`[blocket-svar] körningen föll: ${err instanceof Error ? err.message : String(err)}`));
  setTimeout(() => void varv(), 4 * 60_000).unref();
  setInterval(() => void varv(), minuter * 60_000).unref();
  console.info(`[blocket-svar] förslagsläge, var ${minuter}:e minut`);
}

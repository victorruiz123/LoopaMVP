/**
 * Svar till köpare på Facebook Marketplace — FÖRSLAGSLÄGET, samma flöde som Blocket (blocket/svar.ts).
 *
 * Roboten läser Messengers Marketplace-lista, skriver ett svarsförslag på varje obesvarad köparfråga om
 * EN AV VÅRA ANNONSER och mejlar det. Inget skickas förrän en människa tryckt "Skicka svaret" på sidan
 * /facebook-svar/<tråd> (svarGodkann.ts) eller kört `npm run facebook:svar -- --skicka <tråd> --skarpt`.
 *
 * UPPMÄTT 2026-12-02, inloggad som kontot 100090024781765 (Victor Ruiz), svensk yta:
 *
 *   Listan    /marketplace/inbox/ finns inte längre ("Det här innehållet är inte tillgängligt"), och
 *             Marketplace-sidans "Meddelanden" är bara Facebooks säljaraviseringar. Köparchattarna ligger
 *             i Messenger-panelen (knappen aria-label="Messenger" i menyraden) under knappen
 *             "Marketplace": en länk per tråd, a[href="/messages/t/<id>/"], med raderna
 *             "Gira · Mio Remo matbord med marmormönstrad skiva" / "Gira: Erbjuder ni frakt?" / "2 v".
 *             Vår egen senaste rad börjar med "Du:". Panelen öppnar ingen tråd och markerar inget läst.
 *   Krypto    Marketplace-trådarna är INTE krypterade (/messages/t/…); kontots privata chattar är det
 *             (/messages/e2ee/t/…) och kräver en pinkod som roboten aldrig har och aldrig ska ha.
 *   Tråden    /messages/t/<id>/ — ATT ÖPPNA TRÅDEN MARKERAR DEN SOM LÄST. Därför öppnas en tråd bara när
 *             panelens senaste rad har ändrats sedan förra varvet (sedda.json).
 *             Varje meddelande har en dold etikett:
 *               aria-label="Skriv, Meddelandet skickades 16 november 2026 15:11 av Gira: Erbjuder ni frakt?"
 *               … "av Du: Yes 🙌" för våra egna. Tiden är svensk lokal tid.
 *             Facebooks egna rader kommer som köparens: "Gira har startat den här chatten." och
 *             "För att identifiera och minska mängden bluffar … Marketplace-meddelanden." (filtreras bort).
 *             "Visa köparens profil" står i tråden när KONTOT ÄR SÄLJAREN. Annonsen syns som länkar med
 *             dess id (marketplace/item/<id>, similar_items/<id> när den är borta) och "No longer
 *             available" när den inte längre är till salu.
 *   Skrivning [role=textbox][contenteditable] (Lexical), aria-label="Skriv till Gira · <rubrik>".
 *             RETUR SKICKAR, Shift+Retur är radbrytning. Texten sätts med insertText (inga tangenttryck).
 *             Skrivandet sker i trådens CHATTFÖNSTER från panelen, inte på helsidan: där blockerar
 *             pinkodsrutan för de krypterade chattarna skrivfältet och går inte att stänga.
 *
 * VAD SOM ALDRIG BESVARAS: trådar där kontot inte är säljaren (kontots egna köp och utskick), trådar om
 * annonser som inte är våra (kontots privata försäljningar), där vi skrev sist, och där köparens senaste
 * meddelande är äldre än FACEBOOK_SVAR_MAX_DAGAR (7). En annons är "vår" när dess Facebook-id står i
 * publiceringsloggen (marketplace.json, group-publications.json) eller — för annonser som lagts upp för
 * hand — när rubriken är exakt ett Loopa-jobbs rubrik.
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright";
import { listJobs } from "../../jobStore.js";
import type { ConditionJob } from "../../types.js";
import { adTitle } from "../../adContent.js";
import { leveransenIngar, medHemleverans, rubrikVarianter } from "./mapping.js";
import { jobToProduct } from "../../butik/normalize.js";
import { fraktFor } from "../../butik/delivery.js";
import { store as butikStore } from "../../butik/store.js";
import { sender } from "../../notify/outbox.js";
import { kontrolleraSvar, mottagare as blocketMottagare, skrivForslag, type Fakta, type SvarForslag, type TradRad } from "../blocket/svar.js";
import { godkannLank, hanteraSvar, type SvarKanal } from "../blocket/svarGodkann.js";
import { facebookConfigured, facebookDataDir } from "./config.js";
import { allGroupPublications, allMarketplace } from "./store.js";
import { assertNoInterrupt, fbUrl, screenshot, withFacebookBrowser } from "./session.js";
import { FacebookInterrupt } from "./checkpoint.js";
import type { GroupPublication, MarketplacePublication } from "./types.js";
import { fragaSaljaren, saldEnligtSaljaren } from "../../saljarFraga.js";

// ─── Etiketterna i tråden (ren logik) ────────────────────────────────────────────────────────────

const MANADER = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];

/** Stockholms förskjutning mot UTC i minuter vid en viss tidpunkt. */
function stockholmOffset(utcMs: number): number {
  const d = new Date(utcMs);
  const delar = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Stockholm", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  const lokal = Date.UTC(+delar.year, +delar.month - 1, +delar.day, +delar.hour, +delar.minute);
  return Math.round((lokal - Math.floor(utcMs / 60_000) * 60_000) / 60_000);
}

const VECKODAGAR = ["sön", "mån", "tis", "ons", "tors", "fre", "lör"];

/**
 * "16 november 2026 15:11" (svensk tid) → epok-ms. Dagens meddelanden står bara som "23:01", veckans som
 * "mån 14:02" (uppmätt 2026-12-02); "i dag 15:11"/"igår 09:02" räknas också från `nu`. Null när okänd.
 */
export function facebookTid(s: string, nu = Date.now()): number | null {
  const t = s.trim().toLowerCase();
  let y: number, mo: number, d: number, h: number, mi: number;
  const full = t.match(/^(\d{1,2}) ([a-zåäö]+) (\d{4}),? (\d{1,2})[:.](\d{2})$/);
  const rel = t.match(/^(?:(i dag|idag|i går|igår|sön|mån|tis|ons|tors|tor|fre|lör)[a-zåäö]*\.? )?(?:kl\.? )?(\d{1,2})[:.](\d{2})$/);
  if (full) {
    mo = MANADER.indexOf(full[2]);
    if (mo < 0) return null;
    [d, y, h, mi] = [+full[1], +full[3], +full[4], +full[5]];
  } else if (rel) {
    const lokalNu = new Date(nu + stockholmOffset(nu) * 60_000);
    const ord = rel[1] ?? "i dag";
    const vd = VECKODAGAR.indexOf(ord === "tor" ? "tors" : ord);
    const bakat = /går/.test(ord) ? 1 : vd >= 0 ? (lokalNu.getUTCDay() - vd + 7) % 7 || 7 : 0;
    const dag = new Date(lokalNu.getTime() - bakat * 86_400_000);
    [y, mo, d, h, mi] = [dag.getUTCFullYear(), dag.getUTCMonth(), dag.getUTCDate(), +rel[2], +rel[3]];
  } else return null;
  const somUtc = Date.UTC(y, mo, d, h, mi);
  return somUtc - stockholmOffset(somUtc) * 60_000;
}

export interface FbMeddelande {
  /** Stabilt id ur avsändare, tid och text — Facebook visar inget eget. */
  id: string;
  fran: "kopare" | "vi";
  avsandare: string;
  text: string;
  /** ISO-tid, eller tidsträngen som den stod när den inte gick att tolka. */
  sent: string;
  ms: number | null;
}

/** Facebooks egna rader i tråden, som kommer som köparens. */
const SYSTEMRAD = [/har startat den här chatten\.?$/i, /^För att identifiera och minska mängden bluffar/i, /granska Marketplace-meddelanden\.?$/i, /^Du har (?:tagit bort|blockerat|markerat)/i];

export function tolkaEtikett(etikett: string, nu = Date.now()): FbMeddelande | null {
  const m = etikett.match(/Meddelandet skickades (.+?) av ([^:]+?): ([\s\S]*)$/);
  if (!m) return null;
  const [, tid, avsandare, raText] = m;
  const text = raText.trim();
  if (!text || SYSTEMRAD.some((r) => r.test(text))) return null;
  const ms = facebookTid(tid, nu);
  const fran = /^(du|you)$/i.test(avsandare.trim()) ? "vi" : "kopare";
  const id = createHash("sha256").update(`${tid}|${avsandare}|${text}`).digest("base64url").slice(0, 16);
  return { id, fran, avsandare: avsandare.trim(), text, sent: ms === null ? tid : new Date(ms).toISOString(), ms };
}

export function tradUrEtiketter(etiketter: string[], nu = Date.now()): FbMeddelande[] {
  const ut: FbMeddelande[] = [];
  for (const e of etiketter) {
    const m = tolkaEtikett(e, nu);
    // Samma etikett kan sitta på två element (bubblan och dess behållare).
    if (m && ut.at(-1)?.id !== m.id) ut.push(m);
  }
  return ut;
}

// ─── Panelens lista (ren logik) ──────────────────────────────────────────────────────────────────

export interface ListRad {
  tradId: string;
  /** "Gira" — tom när raden saknar namn. */
  namn: string;
  rubrik: string;
  forhandsvisning: string;
  /** "2 v", "5 d", "3 t", "12 min". */
  alder: string;
}

export function tolkaListrad(href: string, innerText: string): ListRad | null {
  const id = href.match(/^\/messages\/t\/(\d+)\/?$/)?.[1];
  if (!id) return null;
  // Statusrader som inte hör till tråden: "Aktiv nu" (köparen är inloggad) och "Oläst meddelande:" före
  // en oläst senaste rad (uppmätt 2026-12-02).
  const STATUS = /^(aktiv( nu| för .+)?|oläst meddelande:?|olästa meddelanden:?)$/i;
  const rader = innerText.split("\n").map((r) => r.trim()).filter((r) => r && r !== "·" && !STATUS.test(r));
  if (!rader.length) return null;
  const [forsta, andra = "", ...rest] = rader;
  const delning = forsta.indexOf(" · ");
  return {
    tradId: id,
    namn: delning >= 0 ? forsta.slice(0, delning).trim() : "",
    rubrik: (delning >= 0 ? forsta.slice(delning + 3) : forsta).trim(),
    forhandsvisning: andra,
    alder: rest.at(-1) ?? "",
  };
}

/** "2 v" → dagar. Okänt → 0, så att tråden hellre öppnas än tappas. */
export function alderDagar(alder: string): number {
  const m = alder.trim().match(/^(\d+)\s*(min|m|t|h|d|v|å|år)$/i);
  if (!m) return 0;
  const n = Number(m[1]);
  return ({ min: 0, m: 0, t: 0, h: 0, d: n, v: n * 7, å: n * 365, år: n * 365 } as Record<string, number>)[m[2].toLowerCase()] ?? 0;
}

export const normaliseraRubrik = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

// ─── Våra annonser ───────────────────────────────────────────────────────────────────────────────

export interface VarAnnons {
  jobId: string;
  loopaId: string | null;
  facebookId: string | null;
  rubrik: string;
  beskrivning: string;
  prisSek: number | null;
}

export interface VaraAnnonser {
  perFacebookId: Map<string, VarAnnons>;
  perRubrik: Map<string, VarAnnons>;
}

/** Hemleveransen för jobbets möbel — samma avgift som Facebook-priset bär (mapping.ts). */
function fraktForJobb(job: ConditionJob): number {
  try {
    return fraktFor(jobToProduct(job, "live")?.categorySlug);
  } catch {
    return fraktFor(null);
  }
}

/** Ur publiceringsloggen och jobben. Rubrikerna från loggen går först — de är vad Facebook visar. */
export function varaAnnonser(mp: MarketplacePublication[], grp: GroupPublication[], jobb: ConditionJob[]): VaraAnnonser {
  const levande = new Map(jobb.filter((j) => !j.removedAt).map((j) => [j.id, j]));
  const perFacebookId = new Map<string, VarAnnons>();
  const perRubrik = new Map<string, VarAnnons>();
  const lagg = (a: VarAnnons) => {
    if (a.facebookId && !perFacebookId.has(a.facebookId)) perFacebookId.set(a.facebookId, a);
    for (const variant of rubrikVarianter(a.rubrik)) {
      const r = normaliseraRubrik(variant);
      if (!perRubrik.has(r)) perRubrik.set(r, a);
    }
  };
  const idUr = (url: string | null | undefined) => url?.match(/\/(?:marketplace\/item|commerce\/listing)\/(\d+)/)?.[1] ?? null;
  for (const p of mp) {
    if (!levande.has(p.jobId)) continue;
    const s = p.contentSnapshot;
    lagg({ jobId: p.jobId, loopaId: p.listingId, facebookId: p.facebookListingId ?? idUr(p.facebookUrl), rubrik: s?.title ?? "", beskrivning: s?.description ?? "", prisSek: s?.price ?? null });
  }
  for (const p of grp) {
    if (!levande.has(p.jobId)) continue;
    const s = p.contentSnapshot;
    for (const fid of new Set([p.facebookListingId ?? null, idUr(p.facebookPostUrl)])) {
      lagg({ jobId: p.jobId, loopaId: p.listingId, facebookId: fid, rubrik: s?.title ?? "", beskrivning: s?.text ?? "", prisSek: s?.price ?? null });
    }
  }
  // Annonser upplagda för hand: jobbets egen rubrik, eller Blocket-rubriken som ofta kopieras.
  for (const j of levande.values()) {
    const egen = adTitle(j);
    const mobel = j.priceLadder?.currentPrice ?? null;
    for (const rubrik of new Set([egen, egen && medHemleverans(egen), j.blocket?.innehall?.rubrik ?? ""])) {
      const r = normaliseraRubrik(rubrik);
      if (!r || perRubrik.has(r)) continue;
      // Säger rubriken att leveransen ingår står priset med frakt.
      const prisSek = mobel !== null && leveransenIngar(rubrik) ? mobel + fraktForJobb(j) : mobel;
      perRubrik.set(r, { jobId: j.id, loopaId: null, facebookId: null, rubrik, beskrivning: j.adText ?? "", prisSek });
    }
  }
  return { perFacebookId, perRubrik };
}

/** Annons-id:n i trådens länkar. */
export function annonsIdnUrLankar(hrefs: string[]): string[] {
  const ut = new Set<string>();
  for (const h of hrefs) {
    const m = h.match(/\/(?:marketplace\/item|marketplace\/similar_items|commerce\/listing)\/(\d+)/);
    if (m) ut.add(m[1]);
  }
  return [...ut];
}

/** Vilken av våra annonser tråden gäller, eller null. Id:t vinner över rubriken. */
export function hittaAnnons(v: VaraAnnonser, idn: string[], rubrik: string): { annons: VarAnnons; via: "id" | "rubrik" } | null {
  for (const id of idn) {
    const a = v.perFacebookId.get(id);
    if (a) return { annons: a, via: "id" };
  }
  const a = v.perRubrik.get(normaliseraRubrik(rubrik));
  return a ? { annons: a, via: "rubrik" } : null;
}

/**
 * Kontrollerna ur Blocket-svaren, utom prisvarningen för belopp som står i annonsen: på Facebook är
 * hemleveransen en egen rad ("Hemleverans i Stockholm: 700 kr"), och ett svar som återger den är inte ett
 * lägre pris (uppmätt 2026-12-02 med den lokala modellen).
 */
export function kontrolleraFacebookSvar(svar: string, fakta: Fakta): string[] {
  const annonsensBelopp = new Set([...fakta.beskrivning.matchAll(/(\d[\d\s ]{0,7}\d|\d)\s*(?:kr|kronor|:-)/gi)].map((m) => Number(m[1].replace(/\D/g, ""))));
  return kontrolleraSvar(svar, fakta).filter((v) => {
    const belopp = v.match(/^svaret nämner (\d+) kr, under annonspriset/)?.[1];
    return !(belopp && annonsensBelopp.has(Number(belopp)));
  });
}

export function maxDagar(): number {
  const n = Number(process.env.FACEBOOK_SVAR_MAX_DAGAR ?? 7);
  return Number.isFinite(n) && n > 0 ? n : 7;
}

export function faktaFor(annons: VarAnnons, job: ConditionJob | undefined, status: string | null): Fakta {
  const ingar = leveransenIngar(annons.rubrik);
  const golv = job?.priceLadder?.floorPrice ?? null;
  return {
    rubrik: annons.rubrik || (job ? adTitle(job) : ""),
    beskrivning: annons.beskrivning || job?.adText || "",
    annonsprisSek: annons.prisSek ?? job?.priceLadder?.currentPrice ?? null,
    golvSek: golv !== null && ingar && job ? golv + fraktForJobb(job) : golv,
    // Sant bara när annonsen själv säger "inkl. hemleverans". Ett inlägg från före 2026-12-15 bär
    // möbelpriset, med leveransen som en egen rad, och då får svaret inte säga att den ingår.
    hemleverans: ingar,
    annonsStatus: status,
  };
}

// ─── Lagringen ───────────────────────────────────────────────────────────────────────────────────

export function svarDir(): string {
  return process.env.FACEBOOK_SVAR_DIR?.trim() || path.join(facebookDataDir(), "svar");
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

/** Panelens senaste rad per tråd när den senast lästes — en oförändrad tråd öppnas inte igen. */
async function lasSedda(): Promise<Record<string, string>> {
  return readFile(path.join(svarDir(), "sedda.json"), "utf-8").then((s) => JSON.parse(s), () => ({}));
}

async function sparaSedda(s: Record<string, string>): Promise<void> {
  await mkdir(svarDir(), { recursive: true });
  await writeFile(path.join(svarDir(), "sedda.json"), JSON.stringify(s, null, 2), "utf-8");
}

// ─── Facebook: panelen och tråden ────────────────────────────────────────────────────────────────

/** Messenger-panelen i menyraden, med Marketplace-listan framme. */
async function oppnaMarketplacePanel(page: Page) {
  await page.goto(fbUrl("/marketplace/you/selling/"), { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForTimeout(4000);
  await assertNoInterrupt(page, "facebook-svar: panel");
  // Knappen i menyraden: role=button "Messenger", eller "Messenger, 1 olästa" när något är oläst. Panelen
  // själv är en role=dialog "Messenger" och får aldrig väljas (uppmätt 2026-12-02).
  await page.locator('[role=button][aria-label^="Messenger"]').filter({ visible: true }).first().click();
  const panel = page.locator("[role=dialog]").filter({ has: page.getByText(/^Marketplace$/) }).last();
  await panel.getByText(/^Marketplace$/).first().click({ timeout: 15_000 });
  await page.waitForTimeout(4000);
  return panel;
}

export async function lasMarketplaceLista(page: Page, maxRader = 40): Promise<ListRad[]> {
  const panel = await oppnaMarketplacePanel(page);
  const rader = new Map<string, ListRad>();
  for (let i = 0; i < 6 && rader.size < maxRader; i++) {
    const fore = rader.size;
    const ratt = await panel.locator('a[href^="/messages/t/"]').evaluateAll((as) => as.map((a) => [a.getAttribute("href") ?? "", (a as HTMLElement).innerText] as const));
    for (const [h, t] of ratt) {
      const r = tolkaListrad(h, t);
      if (r && !rader.has(r.tradId)) rader.set(r.tradId, r);
    }
    if (i > 0 && rader.size === fore) break;
    await panel.locator('a[href^="/messages/t/"]').last().scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(2000);
  }
  return [...rader.values()];
}

export interface LastTrad {
  url: string;
  etiketter: string[];
  lankar: string[];
  arSaljare: boolean;
  /** "Gira · Mio Remo matbord …" ur skrivfältets etikett. */
  rubrikrad: string | null;
  ejTillgänglig: boolean;
}

const ETIKETT = '[aria-label*="Meddelandet skickades "]';
const SKRIVFALT = '[role=textbox][contenteditable=true][aria-label^="Skriv till"]';

/**
 * Tråden som litet chattfönster, öppnat från panelen — vägen för att SKRIVA. På helsidan /messages/t/<id>
 * lägger Messenger rutan "Ange din pinkod för att återställa chattar" (de krypterade privata chattarna) över
 * allt, och varken krysset eller Escape stänger den (uppmätt 2026-12-02). Chattfönstret har ingen sådan ruta;
 * dess skrivfält och meddelandeetiketter är desamma. Ingen pinkod anges någonsin.
 *
 * Webbläsaren är färsk, så fönstret är det enda på sidan: dess etiketter läses sidbrett.
 */
async function oppnaChattfonster(page: Page, tradId: string): Promise<string[]> {
  const panel = await oppnaMarketplacePanel(page);
  const rad = panel.locator(`a[href="/messages/t/${tradId}/"]`).first();
  for (let i = 0; i < 8 && !(await rad.count()); i++) {
    await panel.locator('a[href^="/messages/t/"]').last().scrollIntoViewIfNeeded().catch(() => undefined);
    await page.waitForTimeout(2000);
  }
  if (!(await rad.count())) throw new Error("Tråden finns inte i Marketplace-listan — inget skickat.");
  await rad.click();
  await page.locator(SKRIVFALT).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 20_000 });
  let etiketter: string[] = [];
  for (let i = 0; i < 5; i++) {
    await page.waitForTimeout(2000);
    const igen = await page.locator(ETIKETT).evaluateAll((e) => e.map((x) => x.getAttribute("aria-label") ?? ""));
    if (igen.length && igen.length === etiketter.length) break;
    etiketter = igen;
  }
  return etiketter;
}

async function oppnaTrad(page: Page, tradId: string): Promise<LastTrad> {
  await page.goto(fbUrl(`/messages/t/${tradId}/`), { waitUntil: "domcontentloaded", timeout: 45_000 });
  await assertNoInterrupt(page, "facebook-svar: tråd");
  const main = page.locator("[role=main]").first();
  await main.locator('[aria-label*="Meddelandet skickades "]').first().waitFor({ state: "attached", timeout: 25_000 }).catch(() => undefined);
  // Tråden fylls på efter hand; en första läsning utan meddelanden gav "inga meddelanden" på en tråd som
  // hade tre (uppmätt 2026-12-02). Läs om tills etiketterna slutat växa.
  let trad = await lasTrad(page);
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(2000);
    const igen = await lasTrad(page);
    if (igen.etiketter.length && igen.etiketter.length === trad.etiketter.length) return igen;
    trad = igen;
  }
  return trad;
}

async function lasTrad(page: Page): Promise<LastTrad> {
  const main = page.locator("[role=main]").first();
  const etiketter = await main.locator('[aria-label*="Meddelandet skickades "]').evaluateAll((e) => e.map((x) => x.getAttribute("aria-label") ?? ""));
  const lankar = await main.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  const text = await main.innerText().catch(() => "");
  const falt = await main.locator("[role=textbox][contenteditable=true]").first().getAttribute("aria-label").catch(() => null);
  return {
    url: page.url(),
    etiketter,
    lankar,
    arSaljare: /Visa köparens profil|View buyer's profile/i.test(text),
    rubrikrad: falt?.replace(/^Skriv till\s+/i, "").trim() ?? null,
    ejTillgänglig: /No longer available|Inte längre tillgänglig|har markerats som såld|Marked as sold/i.test(text),
  };
}

// ─── Körningen: läs, föreslå, mejla ──────────────────────────────────────────────────────────────

export interface Korning {
  nya: SvarForslag[];
  hoppade: Array<{ tradId: string; skal: string }>;
  fel: string[];
}

export async function korFacebookSvar(opts: { mejla?: boolean; logg?: (s: string) => void; endast?: string } = {}): Promise<Korning> {
  const logg = opts.logg ?? ((s: string) => console.info(`[facebook-svar] ${s}`));
  if (!facebookConfigured()) throw new Error("Facebook är inte konfigurerat (FACEBOOK_ENABLED).");
  const ut: Korning = { nya: [], hoppade: [], fel: [] };
  const hoppa = (tradId: string, skal: string) => ut.hoppade.push({ tradId, skal });

  const jobb = await listJobs();
  const perJobb = new Map(jobb.map((j) => [j.id, j]));
  const vara = varaAnnonser(await allMarketplace(), await allGroupPublications(), jobb);
  const butik = new Map((await butikStore().all()).filter((r) => r.jobId).map((r) => [r.jobId as string, r]));
  const sedda = await lasSedda();

  // Läses med webbläsaren öppen; förslagen skrivs först när den är stängd (samma skäl som Blocket:
  // Chromium och en lokal modell ska aldrig dela serverns minne).
  const lasta: Array<{ rad: ListRad; trad: LastTrad; annons: VarAnnons; meddelanden: FbMeddelande[] }> = [];
  await withFacebookBrowser("svar", async ({ page }) => {
    const lista = await lasMarketplaceLista(page);
    for (const rad of lista) {
      if (opts.endast && rad.tradId !== opts.endast) continue;
      if (!opts.endast) {
        if (/^(du|you):/i.test(rad.forhandsvisning)) { hoppa(rad.tradId, "vi skrev sist"); continue; }
        if (alderDagar(rad.alder) > maxDagar()) { hoppa(rad.tradId, `äldre än ${maxDagar()} dagar`); continue; }
        // Rubriken avgör om tråden ens öppnas — en tråd om något annat än våra annonser rörs aldrig.
        if (!vara.perRubrik.has(normaliseraRubrik(rad.rubrik))) { hoppa(rad.tradId, `"${rad.rubrik}" är inte vår annons`); continue; }
        if (sedda[rad.tradId] === `${rad.forhandsvisning}|${rad.alder}`) continue;
      }
      try {
        const trad = await oppnaTrad(page, rad.tradId);
        sedda[rad.tradId] = `${rad.forhandsvisning}|${rad.alder}`;
        const hittad = hittaAnnons(vara, annonsIdnUrLankar(trad.lankar), trad.rubrikrad?.split(" · ").slice(1).join(" · ") || rad.rubrik);
        if (!trad.arSaljare) { hoppa(rad.tradId, "kontot är inte säljaren"); continue; }
        if (!hittad) { hoppa(rad.tradId, "annonsen är inte vår"); continue; }
        const meddelanden = tradUrEtiketter(trad.etiketter);
        const sista = meddelanden.at(-1);
        if (!sista) { hoppa(rad.tradId, "inga meddelanden gick att läsa"); continue; }
        if (sista.fran === "vi") { hoppa(rad.tradId, "vi skrev sist"); continue; }
        if (sista.ms !== null && Date.now() - sista.ms > maxDagar() * 86_400_000) { hoppa(rad.tradId, `äldre än ${maxDagar()} dagar`); continue; }
        const tidigare = await lasForslag(rad.tradId);
        if (tidigare && tidigare.senasteKopareId === sista.id) continue;
        lasta.push({ rad, trad, annons: hittad.annons, meddelanden });
        if (lasta.length >= 10) break;
      } catch (err) {
        if (err instanceof FacebookInterrupt) throw err;
        ut.fel.push(`${rad.tradId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  });
  await sparaSedda(sedda);
  logg(`${lasta.length} obesvarade köpartrådar om våra annonser`);

  for (const { rad, trad, annons, meddelanden } of lasta) {
    try {
      const job = perJobb.get(annons.jobId);
      const lage = butik.get(annons.jobId)?.state;
      const status = trad.ejTillgänglig ? "inte längre tillgänglig på Facebook" : lage && lage !== "live" && lage !== "draft" ? (lage === "reserved" ? "Reserverad" : "Såld") : null;
      const fakta = faktaFor(annons, job, status);
      const tradRader: TradRad[] = meddelanden.map((m) => ({ fran: m.fran, text: m.text, sent: m.sent }));
      fakta.annonsStatus ??= await saldEnligtSaljaren(annons.jobId);
      const ai = await skrivForslag(fakta, tradRader);
      if (ai.typ === "tack_eller_avslut" && !ai.svar) continue;
      const varningar = kontrolleraFacebookSvar(ai.svar, fakta);
      const sista = meddelanden.at(-1)!;
      const f: SvarForslag = {
        conversationId: rad.tradId,
        annonsId: annons.facebookId ?? annons.loopaId ?? annons.jobId,
        jobId: annons.jobId,
        rubrik: fakta.rubrik,
        kopare: { namn: rad.namn || sista.avsandare, bankId: null, betyg: null, antalBetyg: null },
        senasteKopareId: sista.id,
        trad: tradRader,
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
      if (opts.mejla !== false) f.saljare = await fragaSaljaren(job, "Facebook", { typ: f.typ, annonsStatus: fakta.annonsStatus });
      await sparaForslag(f);
      ut.nya.push(f);
      logg(`förslag till ${f.kopare.namn ?? "köpare"} om "${f.rubrik}" (${f.typ}${f.behoverManniska ? ", behöver människa" : ""})`);
    } catch (err) {
      ut.fel.push(`${rad.tradId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (opts.mejla !== false && ut.nya.length) await mejlaForslag(ut.nya);
  return ut;
}

export function mottagare(): string[] {
  const egna = (process.env.FACEBOOK_SVAR_EPOST ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  return egna.length ? egna : blocketMottagare();
}

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function brevText(nya: SvarForslag[]): string {
  return nya
    .map((f) => {
      const lank = godkannLank(f, FACEBOOK_KANAL);
      return [
        `━━ ${f.rubrik} — ${f.kopare.namn ?? "köpare"} (Facebook Marketplace)`,
        `Pris i annonsen: ${f.fakta.annonsprisSek ?? "?"} kr · golv: ${f.fakta.golvSek ?? "?"} kr${f.fakta.annonsStatus ? ` · status: ${f.fakta.annonsStatus}` : ""}`,
        "",
        ...f.trad.slice(-6).map((r) => `  ${r.fran === "vi" ? "Vi" : "Köparen"}: ${r.text.replace(/\n+/g, " ")}`),
        "",
        ...(f.saljare ? [f.saljare] : []),
        `FÖRSLAG (${f.typ}): ${f.svar || "(inget svar — hantera själv)"}`,
        f.behoverManniska ? `⚠ Behöver en människa. ${f.motivering}${f.varningar.length ? ` Kontroller: ${f.varningar.join("; ")}.` : ""}` : `Motivering: ${f.motivering}`,
        "",
        `Skicka: cd /opt/loopa/server && npm run facebook:svar -- --skicka ${f.conversationId} --skarpt`,
        `Eller svara själv: https://www.facebook.com/messages/t/${f.conversationId}/`,
        ...(lank ? ["", `▶ GRANSKA, SKICKA ELLER SVARA INTE: ${lank}`] : []),
      ].join("\n");
    })
    .join("\n\n");
}

export function brevHtml(nya: SvarForslag[]): string {
  return nya
    .map((f) => {
      const lank = godkannLank(f, FACEBOOK_KANAL);
      const trad = f.trad
        .slice(-4)
        .map((r) => `<p style="margin:4px 0"><b>${r.fran === "vi" ? "Du" : escHtml(f.kopare.namn ?? "Köparen")}:</b> ${escHtml(r.text)}</p>`)
        .join("");
      const knappar = lank
        ? `<p><a href="${lank}" style="background:#0a7d3b;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600">Granska och skicka</a>
&nbsp; <a href="${lank}" style="background:#e9e9e9;color:#333;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600">Svara inte</a></p>`
        : `<p>Skicka: <code>npm run facebook:svar -- --skicka ${f.conversationId} --skarpt</code></p>`;
      return `<div style="font-family:system-ui,sans-serif;border:1px solid #ddd;border-radius:8px;padding:14px;margin:12px 0">
<h3 style="margin:0 0 4px">${escHtml(f.rubrik)}</h3>
<p style="color:#666;margin:0 0 8px">${escHtml(f.kopare.namn ?? "Köpare")} · Facebook Marketplace · ${f.fakta.annonsprisSek ?? "?"} kr i annonsen</p>
${trad}
<p style="background:#f2f8f4;border-left:4px solid #0a7d3b;padding:8px 10px"><b>Förslag:</b> ${escHtml(f.svar || "(inget svar — hantera själv)")}</p>
${f.behoverManniska ? `<p style="color:#9a6700">⚠ ${escHtml(f.motivering)}</p>` : ""}
${f.saljare ? `<p style="color:#555">${escHtml(f.saljare)}</p>` : ""}
${knappar}</div>`;
    })
    .join("");
}

async function mejlaForslag(nya: SvarForslag[]): Promise<void> {
  const subject = `Facebook: ${nya.length === 1 ? `svarsförslag till ${nya[0].kopare.namn ?? "köpare"}` : `${nya.length} svarsförslag väntar`}`;
  const body = `${brevText(nya)}\n\nInget skickas förrän du trycker "Skicka svaret" på sidan.\n`;
  const html = `${brevHtml(nya)}<p style="color:#888;font-family:system-ui,sans-serif;font-size:13px">Inget skickas förrän du trycker "Skicka svaret" på sidan som knappen öppnar.</p>`;
  for (const to of mottagare()) await sender().send({ to, subject, body, html, kind: "facebook-svar" });
}

// ─── Skicka ett godkänt förslag ──────────────────────────────────────────────────────────────────

export interface Skickat {
  skarpt: boolean;
  text: string;
  skarmbild?: string | null;
}

const jamfor = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Skickar förslaget (eller `text`) i tråden. Utan `skarpt`: texten fylls i, en skärmbild tas och fältet
 * töms — Retur trycks aldrig. Har köparen skrivit något nytt, eller någon svarat för hand, skickas inget.
 */
export async function skickaForslag(tradId: string, opts: { skarpt: boolean; text?: string }): Promise<Skickat> {
  const f = await lasForslag(tradId);
  if (!f) throw new Error(`Inget förslag för ${tradId}.`);
  if (f.status !== "forslag") throw new Error(`Förslaget är redan ${f.status}.`);
  const text = (opts.text ?? f.svar).replace(/\r\n/g, "\n").trim();
  if (!text) throw new Error('Förslaget har ingen text — skicka med --text "…".');

  return withFacebookBrowser("svar-skicka", async ({ page }) => {
    const sista = tradUrEtiketter(await oppnaChattfonster(page, tradId)).at(-1);
    if (!sista || sista.fran === "vi" || sista.id !== f.senasteKopareId) {
      if (opts.skarpt) await sparaForslag({ ...f, status: "inaktuellt" });
      throw new Error(sista?.fran === "vi" ? "Någon har redan svarat i tråden." : "Köparen har skrivit något nytt sedan förslaget — vänta på nästa förslag.");
    }
    const falt = page.locator(SKRIVFALT).filter({ visible: true }).first();
    await falt.click();
    const rader = text.split("\n");
    for (let i = 0; i < rader.length; i++) {
      if (i > 0) await page.keyboard.press("Shift+Enter");
      if (rader[i]) await page.keyboard.insertText(rader[i]);
    }
    if (jamfor(await falt.innerText()) !== jamfor(text)) {
      await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
      await page.keyboard.press("Delete");
      throw new Error("Texten hamnade inte rätt i meddelandefältet — inget skickat.");
    }
    if (!opts.skarpt) {
      const skarmbild = await screenshot(page, `svar_prov_${tradId}`);
      await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
      await page.keyboard.press("Delete");
      return { skarpt: false, text, skarmbild };
    }
    await page.keyboard.press("Enter");
    // Syns svaret? Först i chattfönstret i upp till en minut, sedan på trådens helsida. 18 sekunder räckte
    // inte: svaret gick fram men markerades som inaktuellt (uppmätt 2026-12-02).
    const borjan = jamfor(text).slice(0, 60);
    const syns = (etiketter: string[]) => tradUrEtiketter(etiketter).some((m) => m.fran === "vi" && jamfor(m.text).startsWith(borjan));
    const klart = async () => {
      await sparaForslag({ ...f, status: "skickat", skickatAt: new Date().toISOString(), skickadText: text });
      return { skarpt: true, text };
    };
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(1500);
      if (syns(await page.locator(ETIKETT).evaluateAll((e) => e.map((x) => x.getAttribute("aria-label") ?? "")))) return klart();
    }
    if (syns((await oppnaTrad(page, tradId).catch(() => ({ etiketter: [] as string[] }))).etiketter)) return klart();
    // Spärras: ett andra försök kunde ge ett dubbelt meddelande om det första ändå gick fram.
    await sparaForslag({ ...f, status: "inaktuellt" });
    throw new Error("Retur trycktes, men svaret syns inte i tråden — kontrollera i Messenger innan något görs om.");
  });
}

// ─── Godkännandesidan och serverprocessen ────────────────────────────────────────────────────────

export const FACEBOOK_KANAL: SvarKanal = {
  namn: "Facebook",
  vag: "facebook-svar",
  salt: "facebook:",
  las: (id) => lasForslag(id),
  spara: (f) => sparaForslag(f),
  skicka: (id, opts) => skickaForslag(id, opts),
};

export function hanteraFacebookSvar(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL): Promise<boolean> {
  return hanteraSvar(FACEBOOK_KANAL, req, res, url);
}

/** FACEBOOK_SVAR=forslag slår på roboten, var FACEBOOK_SVAR_MINUTER:e minut (15). Av som förval. */
export function startFacebookSvar(): void {
  const lage = (process.env.FACEBOOK_SVAR ?? "av").trim().toLowerCase();
  if (lage !== "forslag") {
    console.info(`[facebook-svar] avstängd (FACEBOOK_SVAR=${lage})`);
    return;
  }
  if (!facebookConfigured()) {
    console.info("[facebook-svar] Facebook är inte konfigurerat — av");
    return;
  }
  const minuter = Math.max(5, Number(process.env.FACEBOOK_SVAR_MINUTER ?? 15) || 15);
  const varv = () => korFacebookSvar().catch((err) => console.warn(`[facebook-svar] körningen föll: ${err instanceof Error ? err.message : String(err)}`));
  setTimeout(() => void varv(), 7 * 60_000).unref();
  setInterval(() => void varv(), minuter * 60_000).unref();
  console.info(`[facebook-svar] förslagsläge, var ${minuter}:e minut (lokal modell)`);
}

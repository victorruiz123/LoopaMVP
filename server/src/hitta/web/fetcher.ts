/**
 * Hämtningen av marknadsplatsernas egna söksidor.
 *
 * MARKNADSPLATSERNA HAR INTE GETT OSS NÅGOT API, MEN TILLÅTIT OSS VISA ANNONSERNA FRÅN WEBBEN. Därför
 * läser vi deras vanliga söksidor, som en besökare, och översätter dem till `Listing`. Varje sida vi
 * hämtar blir en länk tillbaka till deras annons — köpet sker hos dem.
 *
 * HÄR GÖRS DET HÖVLIGT OCH IDENTIFIERBART, och inget mer:
 *  - Egen, tydlig användaragent (`LoopaBot`, med adress). Aldrig en låtsas-webbläsare.
 *  - Högst en hämtning åt gången per värd, med paus emellan (förval 1,5 s), och en cache på fem minuter.
 *  - Sidor som byggs i webbläsaren (Sellpy) ritas i en riktig webbläsare och läses som en besökare ser dem.
 *    Vi anropar aldrig en sajts interna söktjänst direkt.
 *  - BLIR VI BLOCKERADE (403, 429, 503) försöker vi INTE ta oss förbi. Källan rapporteras som blockerad,
 *    med en mening som ni kan skicka till er kontakt hos marknadsplatsen: släpp igenom `LoopaBot`.
 *    Ingen bot-skyddsomgång, inga roterande adresser, ingen låtsad inloggning.
 *
 * TILLSTÅNDET: ÄGARENS BESKED GÄLLER. Loopas ägare har bekräftat (2026-12-12) att marknadsplatserna gett
 * tillstånd att visa deras annonser från webben. Källor som konfigureras med `ownerPermission` hämtas därför
 * utan att robots.txt stoppar dem. Det kan återkallas per källa med `HITTA_PERMISSION_<KÄLLA>=0` (en
 * marknadsplats som ändrar sig ska gå att stänga av utan ny kod). Källor UTAN det beskedet följer
 * robots.txt, och ett uttalat krav på skriftligt tillstånd kräver `HITTA_PERMISSION_<KÄLLA>=1`.
 */

import type { SourceId } from "../types.js";

/** ENDAST ASCII: ett å i ett headervärde fick Traderas server att svara 500 (se affar/linkFetch.ts). */
export const WEB_USER_AGENT = "LoopaBot/1.0 (+https://loopa.nu; buyer-initiated listing analysis)";

const ttlMs = () => Number(process.env.HITTA_WEB_TTL_MS ?? 5 * 60_000);
const minIntervalMs = () => Number(process.env.HITTA_WEB_MIN_INTERVAL_MS ?? 1500);
const timeoutMs = () => Number(process.env.HITTA_WEB_TIMEOUT_MS ?? 20_000);
/** Söksidor är några hundra kB till några MB (Vinted ca 3,7 MB). Mer än så är inte en söksida. */
const MAX_CHARS = 12_000_000;

export type WebFailure = "tillstand" | "robots" | "blockerad" | "natverk" | "format";

export class WebFetchError extends Error {
  constructor(message: string, public kind: WebFailure) {
    super(message);
    this.name = "WebFetchError";
  }
}

export interface FetchOpts {
  /** Rita sidan i en webbläsare i stället för att hämta HTML:en (för sidor som byggs av JavaScript). */
  render?: boolean;
  /** Ägarens besked att marknadsplatsen tillåtit hämtningen. Se filhuvudet. */
  ownerPermission?: boolean;
}

// ---------------------------------------------------------------------------
// robots.txt
// ---------------------------------------------------------------------------

interface Rule {
  allow: boolean;
  pattern: RegExp;
  length: number;
}

export interface Robots {
  /** robots.txt säger uttryckligen att hämtning kräver skriftligt tillstånd. */
  prohibited: boolean;
  allows(pathAndQuery: string): boolean;
}

function toRule(value: string, allow: boolean): Rule {
  const escaped = value.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  const anchored = escaped.endsWith("\\$") ? `${escaped.slice(0, -2)}$` : escaped;
  return { allow, pattern: new RegExp(`^${anchored}`), length: value.length };
}

export function parseRobots(text: string): Robots {
  const prohibited =
    /crawling[^\n]*prohibited|inte tillåtet utan[^\n]*tillstånd|prohibited unless you have written permission/i.test(text);

  const groups: Array<{ agents: string[]; rules: Rule[] }> = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      // Flera user-agent-rader i följd hör till samma grupp.
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if ((key === "disallow" || key === "allow") && current && value !== "") {
      current.rules.push(toRule(value, key === "allow"));
    }
  }

  // Vår egen grupp om det finns en, annars `*`.
  const own = groups.filter((g) => g.agents.includes("loopabot"));
  const chosen = own.length ? own : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);

  return {
    prohibited,
    allows(pathAndQuery: string): boolean {
      let best: Rule | null = null;
      for (const r of rules) {
        if (!r.pattern.test(pathAndQuery)) continue;
        // Längsta träffen vinner; vid lika längd vinner Allow.
        if (!best || r.length > best.length || (r.length === best.length && r.allow)) best = r;
      }
      return best ? best.allow : true;
    },
  };
}

const robotsCache = new Map<string, { at: number; robots: Robots }>();
const ROBOTS_TTL_MS = 60 * 60_000;

async function robotsFor(origin: string): Promise<Robots> {
  const hit = robotsCache.get(origin);
  if (hit && Date.now() - hit.at < ROBOTS_TTL_MS) return hit.robots;
  let robots: Robots = { prohibited: false, allows: () => true };
  try {
    const res = await fetch(`${origin}/robots.txt`, {
      headers: { "User-Agent": WEB_USER_AGENT },
      signal: AbortSignal.timeout(6000),
      redirect: "follow",
    });
    if (res.ok) robots = parseRobots((await res.text()).slice(0, 200_000));
  } catch {
    // Ingen robots.txt att läsa: standardtolkningen är att hämtning är tillåten.
  }
  robotsCache.set(origin, { at: Date.now(), robots });
  return robots;
}

async function checkAccess(id: SourceId, url: URL, ownerPermission: boolean): Promise<void> {
  const key = id.toUpperCase();
  const flag = process.env[`HITTA_PERMISSION_${key}`];
  if (flag === "0") {
    throw new WebFetchError(`Tillståndet för ${url.hostname} är återkallat (HITTA_PERMISSION_${key}=0).`, "tillstand");
  }
  // Ägarens besked väger tyngre än robots.txt — se filhuvudet.
  if (ownerPermission) return;

  const robots = await robotsFor(url.origin);
  if (robots.prohibited && flag !== "1") {
    throw new WebFetchError(
      `${url.hostname}s robots.txt kräver skriftligt tillstånd för automatisk hämtning. Sätt HITTA_PERMISSION_${key}=1 i server/.env när ni har det i skrift.`,
      "tillstand",
    );
  }
  if (!robots.allows(url.pathname + url.search) && process.env[`HITTA_ROBOTS_IGNORE_${key}`] !== "1") {
    throw new WebFetchError(`${url.hostname}s robots.txt förbjuder ${url.pathname}.`, "robots");
  }
}

// ---------------------------------------------------------------------------
// Hämtning och ritning
// ---------------------------------------------------------------------------

interface Loaded {
  status: number;
  html: string;
  finalUrl: string;
}

export type Loader = (url: URL, signal?: AbortSignal) => Promise<Loaded>;

const httpLoader: Loader = async (url, signal) => {
  const timeout = AbortSignal.timeout(timeoutMs());
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": WEB_USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "sv-SE,sv;q=0.9",
      },
      redirect: "follow",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return { status: res.status, html: res.ok ? await res.text() : "", finalUrl: res.url || url.href };
  } catch (err) {
    throw new WebFetchError(`Kunde inte nå ${url.hostname}: ${err instanceof Error ? err.message : err}`, "natverk");
  }
};

/** En delad webbläsare, startad vid första behov och stängd efter en minuts vila. */
type BrowserLike = { newContext(o: object): Promise<any>; close(): Promise<void> };
let browserPromise: Promise<BrowserLike> | null = null;
let idleTimer: NodeJS.Timeout | null = null;

async function getBrowser(): Promise<BrowserLike> {
  browserPromise ??= import("playwright").then(({ chromium }) => chromium.launch({ headless: true }) as Promise<BrowserLike>);
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => void closeBrowser(), 60_000);
  idleTimer.unref();
  return browserPromise;
}

export async function closeBrowser(): Promise<void> {
  if (idleTimer) clearTimeout(idleTimer);
  const b = browserPromise;
  browserPromise = null;
  if (b) await (await b).close().catch(() => {});
}

const renderLoader: Loader = async (url, signal) => {
  let context: any;
  try {
    const browser = await getBrowser();
    context = await browser.newContext({ userAgent: WEB_USER_AGENT, locale: "sv-SE" });
    const page = await context.newPage();
    const work = (async () => {
      const response = await page.goto(url.href, { waitUntil: "networkidle", timeout: timeoutMs() });
      // Sidan har ritat klart när nätverket är tyst; en kort marginal för sena kort.
      await page.waitForTimeout(1500);
      return { status: response?.status() ?? 200, html: await page.content(), finalUrl: page.url() };
    })();
    if (!signal) return await work;
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("avbruten")), { once: true })),
    ]);
  } catch (err) {
    throw new WebFetchError(`Kunde inte rita sidan från ${url.hostname}: ${err instanceof Error ? err.message : err}`, "natverk");
  } finally {
    await context?.close().catch(() => {});
  }
};

let renderer: Loader = renderLoader;

/** Bara för tester: byt ut webbläsaren mot en låtsas-ritare. Utan argument återställs den riktiga. */
export function setRenderer(fn?: Loader): void {
  renderer = fn ?? renderLoader;
}

/** En kö per värd: nästa hämtning väntar på att den förra är klar plus pausen. */
const queueByHost = new Map<string, Promise<void>>();

async function throttle(host: string): Promise<void> {
  const previous = queueByHost.get(host) ?? Promise.resolve();
  queueByHost.set(host, previous.then(() => new Promise<void>((resolve) => setTimeout(resolve, minIntervalMs()))));
  await previous;
}

const pageCache = new Map<string, { at: number; html: string }>();

const rootDomain = (host: string) => host.split(".").slice(-2).join(".");

export async function fetchPage(id: SourceId, rawUrl: string, signal?: AbortSignal, opts: FetchOpts = {}): Promise<string> {
  const url = new URL(rawUrl);
  const hit = pageCache.get(url.href);
  if (hit && Date.now() - hit.at < ttlMs()) return hit.html;

  await checkAccess(id, url, opts.ownerPermission === true);
  await throttle(url.host);

  const loaded = await (opts.render ? renderer : httpLoader)(url, signal);

  if (loaded.status === 403 || loaded.status === 429 || loaded.status === 503) {
    throw new WebFetchError(
      `${url.hostname} svarade ${loaded.status} och blockerade hämtningen. Be er kontakt där släppa igenom användaragenten "LoopaBot" (eller serverns IP-adress). Vi försöker inte ta oss förbi spärren.`,
      "blockerad",
    );
  }
  if (loaded.status < 200 || loaded.status >= 300) {
    throw new WebFetchError(`${url.hostname} svarade ${loaded.status}.`, "natverk");
  }

  const finalHost = new URL(loaded.finalUrl || url.href).hostname;
  if (rootDomain(finalHost) !== rootDomain(url.hostname)) {
    throw new WebFetchError(`${url.hostname} skickade oss vidare till ${finalHost}. Hämtningen avbröts.`, "natverk");
  }
  if (loaded.html.length > MAX_CHARS) {
    throw new WebFetchError(`Sidan från ${url.hostname} är för stor för att vara en söksida.`, "format");
  }

  pageCache.set(url.href, { at: Date.now(), html: loaded.html });
  return loaded.html;
}

/** Bara för tester. */
export function clearWebCaches(): void {
  pageCache.clear();
  robotsCache.clear();
  queueByHost.clear();
}

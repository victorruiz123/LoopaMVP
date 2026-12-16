/**
 * Webbläsaren som läser Facebook åt köpsökningen. LÄSER BARA: öppnar en sökadress, rullar och läser av det som visas.
 * Den klickar aldrig, skriver aldrig och skickar aldrig något.
 *
 * EGEN PROFIL, skild från säljrobotens (integrations/facebook): `server/data/facebook-sok`, inloggad för hand av
 * ägaren med `npm run facebook:login` (FACEBOOK_DATA_DIR pekad dit). Loopa ser aldrig lösenord eller koder.
 *
 * KONTOT ÄR EN MÄNNISKAS, och det är det som styr takten:
 *   - en sidladdning i taget, med paus emellan,
 *   - högst `HITTA_FB_MAX_LOADS_PER_HOUR` sidladdningar per timme (förval 40),
 *   - samma sökning inom tio minuter läses ur minnet,
 *   - visar Facebook en kontrollruta, CAPTCHA, inloggning eller spärr stoppar källan och förblir stoppad
 *     (`blocked.json`) tills någon loggat in på nytt. Ingenting försöker ta sig förbi.
 */

import fs from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import { detectInterrupt } from "../../integrations/facebook/checkpoint.js";

export const facebookDir = (): string =>
  process.env.HITTA_FACEBOOK_DIR || path.resolve(import.meta.dirname, "..", "..", "..", "data", "facebook-sok");

const profileDir = () => path.join(facebookDir(), "profile");
const sessionFile = () => path.join(facebookDir(), "session.json");
const blockedFile = () => path.join(facebookDir(), "blocked.json");

const readJson = <T,>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};

/** null = källan går att använda. Annars en mening till oss om vad som saknas. */
export function facebookMissing(): string | null {
  if (process.env.HITTA_SOURCE_FACEBOOK === "0") return "Facebook-sökningen är avstängd (HITTA_SOURCE_FACEBOOK=0).";
  const session = readJson<{ status?: string; checkedAt?: string }>(sessionFile());
  if (session?.status !== "CONNECTED") return "Ingen inloggad Facebook-session. Kör npm run facebook:login med FACEBOOK_DATA_DIR satt till server/data/facebook-sok.";
  const blocked = readJson<{ at?: string; reason?: string }>(blockedFile());
  // En ny inloggning (nyare session.json) öppnar källan igen. Ingenting annat gör det.
  if (blocked?.at && blocked.at > (session.checkedAt ?? "")) {
    return `Facebook stoppade sökningen (${blocked.reason ?? "kontrollruta eller spärr"}). Kontrollera kontot och logga in på nytt.`;
  }
  return null;
}

export class FacebookStop extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FacebookStop";
  }
}

const CACHE_MS = 10 * 60_000;
const MIN_GAP_MS = 3_000;
const IDLE_CLOSE_MS = 90_000;
const maxPerHour = () => Number(process.env.HITTA_FB_MAX_LOADS_PER_HOUR) || 40;

const cache = new Map<string, { at: number; value: unknown[] }>();
let loads: number[] = [];
let lastLoad = 0;
let context: BrowserContext | null = null;
let idle: NodeJS.Timeout | undefined;
let queue: Promise<unknown> = Promise.resolve();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getContext(): Promise<BrowserContext> {
  if (context) return context;
  context = await chromium.launchPersistentContext(profileDir(), {
    headless: process.env.HITTA_FB_HEADFUL !== "1",
    viewport: { width: 1280, height: 900 },
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
    args: process.platform === "linux" ? ["--no-sandbox"] : [],
  });
  context.on("close", () => {
    context = null;
  });
  return context;
}

export async function closeFacebook(): Promise<void> {
  clearTimeout(idle);
  const c = context;
  context = null;
  await c?.close().catch(() => undefined);
}

function stop(reason: string): never {
  fs.mkdirSync(facebookDir(), { recursive: true });
  fs.writeFileSync(blockedFile(), JSON.stringify({ at: new Date().toISOString(), reason }, null, 2));
  throw new FacebookStop(`Facebook stoppade sökningen: ${reason}`);
}

async function read<T>(url: string, extractScript: string, scrolls: number, signal?: AbortSignal): Promise<T[]> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as T[];
  if (signal?.aborted) throw new Error("Avbrutet.");
  const missing = facebookMissing();
  if (missing) throw new FacebookStop(missing);

  loads = loads.filter((t) => Date.now() - t < 3_600_000);
  if (loads.length >= maxPerHour()) throw new Error(`Taket för Facebook-sidor per timme (${maxPerHour()}) är nått.`);
  const wait = lastLoad + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);

  clearTimeout(idle);
  const ctx = await getContext();
  let page: Page | null = null;
  try {
    page = await ctx.newPage();
    loads.push(Date.now());
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.locator('[role="main"]').first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(3_000);

    // Adressen och en CAPTCHA-ram prövas alltid. Sidans TEXT prövas bara när inget hittades: sökresultaten är
    // andras texter, och en annons som nämner "säkerhetskontroll" ska inte stänga av källan.
    const captcha = (await page.locator('iframe[src*="captcha"], iframe[title*="captcha" i]').count()) > 0;
    const early = detectInterrupt(page.url(), "", captcha);
    if (early) stop(early.reason);

    // Facebook tar bort det man rullat förbi ur sidan, så det läses av EFTER VARJE rullning och slås ihop.
    // Varje post har ett eget id (`id` eller `href`); den rikaste versionen (längst) vinner.
    const merged = new Map<string, T>();
    const collect = async () => {
      for (const item of (await page!.evaluate(extractScript)) as (T & { id?: string; href?: string })[]) {
        const key = item.id ?? item.href ?? JSON.stringify(item);
        const old = merged.get(key);
        if (!old || JSON.stringify(item).length > JSON.stringify(old).length) merged.set(key, item);
      }
    };
    await collect();
    for (let i = 0; i < scrolls && !signal?.aborted; i++) {
      await page.mouse.wheel(0, 1600);
      await page.waitForTimeout(1_200);
      await collect();
    }
    const found = [...merged.values()];
    if (found.length === 0) {
      const text = await page.locator("body").innerText({ timeout: 5_000 }).catch(() => "");
      const det = detectInterrupt(page.url(), text);
      if (det) stop(det.reason);
    }
    cache.set(url, { at: Date.now(), value: found });
    if (cache.size > 100) cache.delete(cache.keys().next().value!);
    return found;
  } catch (err) {
    if (err instanceof FacebookStop) await closeFacebook();
    throw err;
  } finally {
    lastLoad = Date.now();
    await page?.close().catch(() => undefined);
    idle = setTimeout(() => void closeFacebook(), IDLE_CLOSE_MS);
    idle.unref?.();
  }
}

/** Läser en Facebook-sida. Anropen körs ett i taget: en profil, en sida, ingen parallell trafik. */
export function readFacebook<T>(url: string, extractScript: string, opts: { scrolls?: number; signal?: AbortSignal } = {}): Promise<T[]> {
  const run = queue.then(() => read<T>(url, extractScript, opts.scrolls ?? 3, opts.signal));
  queue = run.catch(() => undefined);
  return run;
}

/**
 * PRISPROVET (2026-12-16): ett eget gränssnitt för att prova AI-prissättningen (serpapi/pris.ts) ensam, utan upplagd möbel, bilder eller inloggning.
 *
 *   GET  /pristest              sidan (serpapi/pristest.html)
 *   GET  /api/pristest/status   { searchesToday, dailyCap, … }: kostar ingenting
 *   POST /api/pristest          en prisfråga → de tre priserna, AI-lägets motivering, källorna, svarstiden. `dryRun: true` visar bara frågan och kostar ingenting.
 *                               `lage`: förvalet är SÄLJFLÖDETS väg (prisminne.ts: rutnätsfråga ×N, median, sparat per modell; `farskt: true` hoppar över minnet), `"enkel"` är EN fråga för ETT skick utan minne.
 *
 * LÅST PÅ TRE SÄTT, eftersom varje körning kostar en SerpApi-sökning och sidan saknar inloggning:
 *   1. Av som förval. LOOPA_PRISPROV=1 slår på den (starta-prisprov.cmd gör det); utan flaggan svarar vägarna 404, som om de inte fanns.
 *   2. Bara från den egna datorn: anslutningen ska komma från loopback, mot värdnamnet localhost/127.0.0.1, och utan proxyhuvuden. Bakom en tunnel (cloudflared) syns proxyhuvudena, så
 *      en server som står ute på nätet svarar 404 även om någon satt flaggan av misstag.
 *   3. Samma ursprung: ett anrop från en annan webbplats (Origin som inte är servern själv) och anrop utan huvudet `x-pristest: 1` nekas, så att en sida i webbläsaren inte kan
 *      beställa sökningar åt dig.
 * Sökningarna räknas mot samma dygnstak som resten av SerpApi-flödet (SERPAPI_DAILY_CAP, se session.ts).
 */

import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SerpApiError, serpApiKey } from "./client.js";
import { AiPrisFel, fragaAiPris, prisPrompt, prisRutnatPrompt, type PrisFraga } from "./pris.js";
import { giltighetDygn, hamtaPris, provtagningar } from "./prisminne.js";
import { dailyCap, searchesToday } from "./session.js";
import { estimateWithEngine, priceSource } from "../pricing.js";

type Send = (res: ServerResponse, status: number, body: unknown) => void;
type ReadBody = <T>(req: IncomingMessage, maxBytes?: number) => Promise<T>;

export const prisprovPa = (env: NodeJS.ProcessEnv = process.env): boolean => env.LOOPA_PRISPROV?.trim() === "1";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const PROXYHUVUDEN = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "cf-connecting-ip", "cf-ray", "x-real-ip"];

const huvud = (req: IncomingMessage, namn: string): string | null => {
  const v = req.headers[namn];
  return (Array.isArray(v) ? v[0] : v)?.trim() || null;
};

/** Är anropet från den egna datorn, direkt mot servern? Ren funktion av anslutningen och huvudena. */
export function arLokaltAnrop(req: Pick<IncomingMessage, "headers" | "socket">): boolean {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return false;
  if (PROXYHUVUDEN.some((h) => req.headers[h] !== undefined)) return false;
  const host = (huvud(req as IncomingMessage, "host") ?? "").replace(/:\d+$/, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/** Samma ursprung som servern: ingen Origin (adressfältet, curl) eller exakt den sida vi själva serverar. */
export function arSammaUrsprung(req: Pick<IncomingMessage, "headers">): boolean {
  const origin = huvud(req as IncomingMessage, "origin");
  if (!origin) return true;
  try {
    return new URL(origin).host.toLowerCase() === (huvud(req as IncomingMessage, "host") ?? "").toLowerCase();
  } catch {
    return false;
  }
}

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Kronor per sökning, bara till visningen (SerpApi tar betalt per sökning; ca 0,2 kr på vår plan). */
const krPerSokning = (): number => {
  const n = Number(process.env.SERPAPI_KR_PER_SEARCH);
  return Number.isFinite(n) && n > 0 ? n : 0.2;
};

const sidan = (): string => fs.readFileSync(path.join(import.meta.dirname, "pristest.html"), "utf8");

/** Frågan ur sidans fält. Null när modellen saknas. */
export function fragaUrBody(b: Record<string, unknown>): PrisFraga | null {
  const model = text(b.model, 120);
  if (!model) return null;
  const antal = Number(b.antal);
  return {
    brand: text(b.brand, 80) || null,
    model,
    productType: text(b.productType, 40) || null,
    variant: text(b.variant, 120) || null,
    condition: text(b.condition, 60) || null,
    damages: (Array.isArray(b.damages) ? b.damages : typeof b.damages === "string" ? b.damages.split(/\r?\n/) : [])
      .map((d) => text(d, 200))
      .filter(Boolean)
      .slice(0, 12),
    antal: Number.isFinite(antal) && antal > 1 ? Math.min(20, Math.round(antal)) : null,
    extra: text(b.extra, 300) || null,
  };
}

const status = () => ({
  searchesToday: searchesToday(),
  dailyCap: dailyCap(),
  keySet: !!serpApiKey(),
  krPerSearch: krPerSokning(),
  priceSource: priceSource(),
  provtagningar: provtagningar(),
  giltighetDygn: giltighetDygn(provtagningar()),
  oldEngineConfigured: !!process.env.PRICE_ENGINE_URL?.trim(),
});

/** Svarar true när vägen var vår. Anroparen har inte prövat något: all låsning sker här, och en låst väg svarar 404. */
export async function handlePristest(url: URL, req: IncomingMessage, res: ServerResponse, send: Send, readBody: ReadBody): Promise<boolean> {
  const arSidan = url.pathname === "/pristest" || url.pathname === "/pristest/";
  const arApi = url.pathname === "/api/pristest" || url.pathname === "/api/pristest/status";
  if (!arSidan && !arApi) return false;

  if (!prisprovPa() || !arLokaltAnrop(req)) {
    send(res, 404, { error: "Not found" });
    return true;
  }

  if (arSidan && (req.method === "GET" || req.method === "HEAD")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
    res.end(req.method === "HEAD" ? undefined : sidan());
    return true;
  }
  if (!arApi) return false;

  if (!arSammaUrsprung(req) || huvud(req, "x-pristest") !== "1") {
    send(res, 403, { error: "Anropet måste komma från prisprovets egen sida." });
    return true;
  }

  if (url.pathname === "/api/pristest/status" && req.method === "GET") {
    send(res, 200, status());
    return true;
  }
  if (url.pathname !== "/api/pristest" || req.method !== "POST") return false;

  let body: Record<string, unknown>;
  try {
    body = await readBody<Record<string, unknown>>(req, 32 * 1024);
  } catch {
    send(res, 400, { error: "Förfrågan gick inte att läsa." });
    return true;
  }
  const fraga = fragaUrBody(body);
  if (!fraga) {
    send(res, 400, { error: "Modellen saknas." });
    return true;
  }
  const enkel = body.lage === "enkel";
  const prompt = enkel ? prisPrompt(fraga) : prisRutnatPrompt(fraga);
  if (body.dryRun === true) {
    send(res, 200, { ok: true, dryRun: true, lage: enkel ? "enkel" : "salj", prompt, ...status() });
    return true;
  }

  // Jämförelsen med den gamla motorn startas först så att den går parallellt med sökningen. Den kostar ingen sökning och har en kort tidsgräns: lokalt är motorn oftast inte igång.
  const jamfor = body.jamfor === true ? jamforMedGamla(fraga) : null;

  const fore = searchesToday();
  const lage = enkel ? "enkel" : "salj";
  let svar: Record<string, unknown>;
  try {
    const log = (rad: string) => console.info(`[pristest] ${rad}`);
    const ai = enkel ? await fragaAiPris(fraga, { log }) : await hamtaPris(fraga, { log, farskt: body.farskt === true });
    svar = { ok: true, lage, prompt, result: ai };
  } catch (err) {
    if (err instanceof AiPrisFel) svar = { ok: false, lage, kind: err.kind, error: err.message, answer: err.answer, prompt };
    else if (err instanceof SerpApiError) svar = { ok: false, lage, kind: "nat", error: err.message, answer: null, prompt };
    else {
      console.warn(`[pristest] oväntat fel: ${err instanceof Error ? err.message : String(err)}`);
      svar = { ok: false, lage, kind: "nat", error: "Prisfrågan gick inte att genomföra.", answer: null, prompt };
    }
  }
  // Så många sökningar den här körningen faktiskt förbrukade (0 ur minnet). Räknas på dygnsräknaren; en annan körning samtidigt kan förskjuta talet, men prisprovet körs av en person.
  svar.sokningar = Math.max(0, searchesToday() - fore);
  send(res, 200, { ...svar, ...(jamfor ? { compare: await jamfor } : {}), ...status() });
  return true;
}

/** Den gamla prismotorn på samma möbel, bara om den går att nå. Visas bredvid, ersätter ingenting. */
async function jamforMedGamla(f: PrisFraga): Promise<Record<string, unknown>> {
  try {
    const gammal = await estimateWithEngine({ brand: f.brand, model: f.model }, [], f.condition ?? null, null, AbortSignal.timeout(8_000), f.productType ?? null);
    if (!gammal) return { status: "unavailable", reason: "Ingen modell att fråga om." };
    return { status: gammal.status, low: gammal.low, default: gammal.default, high: gammal.high, matchCount: gammal.matchCount, reason: gammal.unavailableReason, note: gammal.note };
  } catch (err) {
    return { status: "unavailable", reason: err instanceof Error ? err.message : "Gick inte att nå den gamla prismotorn." };
  }
}

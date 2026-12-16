/**
 * Köpsökningens vägar: `POST /api/hitta/sok` och `GET /api/hitta/status`.
 *
 * PUBLIK, som efterlysningens halva: köparen ska se att tjänsten hittar saker innan hen bestämt sig om oss.
 * Det gör vägen till en öppen kran mot två saker som kostar: AI-budgeten och marknadsplatsernas tålamod.
 * Därför tre skydd, alla i den här filen:
 *   - tak per besökare (några sökningar per minut och en timme),
 *   - tak för hur många sökningar som körs samtidigt över alla besökare,
 *   - AI-budgeten (budget.ts), som stoppar betalda anrop oavsett vem som frågar.
 *
 * SVARET STRÖMMAS som en rad JSON per händelse (NDJSON): ett `step` när varje steg är klart och till
 * sist ett `result` (eller `error`). En sökning tar 15–60 sekunder, och en sida som visar vad som
 * händer känns som arbete, inte som ett hängt formulär.
 *
 * Bilder kommer som base64 i JSON. De prövas här (typ, antal, storlek) och hålls i minnet under
 * sökningen — de skrivs aldrig till disk.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { ALL_SOURCES } from "./sources/index.js";
import { hitta, HittaInputError, type HittaInput, type HittaResult } from "./search.js";
import type { AiImage } from "./ai/model.js";

const MAX_BODY_BYTES = 9 * 1024 * 1024;
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 2_000_000;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const PER_MINUTE = 3;
const PER_HOUR = 20;
const MAX_CONCURRENT = Number(process.env.HITTA_MAX_CONCURRENT) || 3;

const hits = new Map<string, number[]>();
let running = 0;

function clientKey(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0]?.trim();
  return first || req.socket.remoteAddress || "okänd";
}

/** null = släpp igenom. En sträng = vad besökaren ska få veta. */
export function rateLimit(key: string, now = Date.now()): string | null {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= PER_HOUR) return "Du har gjort många sökningar den senaste timmen. Försök igen lite senare.";
  if (recent.filter((t) => now - t < 60_000).length >= PER_MINUTE) return "Vänta en minut innan nästa sökning.";
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 1000) for (const [k, v] of hits) if (v.every((t) => now - t > 3_600_000)) hits.delete(k);
  return null;
}

export function resetHittaLimits(): void {
  hits.clear();
  running = 0;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HittaInputError("Bilderna är för stora tillsammans. Använd färre eller mindre bilder.");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
  } catch {
    throw new HittaInputError("Förfrågan var inte giltig.");
  }
}

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

/** Prövar och rensar bodyn. Allt som inte är rätt typ ignoreras eller avvisas — inget går vidare orört. */
export function parseInput(raw: unknown): HittaInput {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const text = typeof b.text === "string" ? b.text.trim().slice(0, 1500) : "";

  const images: AiImage[] = [];
  if (b.images !== undefined && !Array.isArray(b.images)) throw new HittaInputError("Bilderna hade fel format.");
  for (const img of (b.images as unknown[] | undefined) ?? []) {
    const i = (img && typeof img === "object" ? img : {}) as Record<string, unknown>;
    const mimeType = typeof i.mimeType === "string" ? i.mimeType.toLowerCase() : "";
    // Både "data:image/jpeg;base64,..." och ren base64 godtas; webbläsarens FileReader ger det första.
    let base64 = typeof i.base64 === "string" ? i.base64 : "";
    base64 = base64.replace(/^data:[^;]+;base64,/, "");
    if (!IMAGE_TYPES.has(mimeType)) throw new HittaInputError("Bara jpg, png och webp går att ladda upp.");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length === 0) throw new HittaInputError("En bild var skadad.");
    if (Math.floor((base64.length * 3) / 4) > MAX_IMAGE_BYTES) throw new HittaInputError("En bild är för stor (högst 2 MB).");
    images.push({ mimeType, base64 });
    if (images.length > MAX_IMAGES) throw new HittaInputError(`Högst ${MAX_IMAGES} bilder.`);
  }

  const regions = Array.isArray(b.regions)
    ? b.regions.filter((r): r is string => typeof r === "string").map((r) => r.trim().slice(0, 40)).filter(Boolean).slice(0, 10)
    : [];

  return { text, images, minPriceSek: numOrNull(b.minPriceSek), maxPriceSek: numOrNull(b.maxPriceSek), regions };
}

/**
 * Raden besökaren ser för en källa som inte är ansluten. Källans egen `missing()` är skriven till OSS ("be er kontakt
 * släppa igenom LoopaBot", "vilken väg gav Meta?") och ska aldrig nå en köpare.
 */
export const NOT_CONNECTED_PUBLIC = "Inte ansluten än.";

/** Vad som får lämna servern om en källa: status och en generell rad, aldrig våra anteckningar, råa fel eller adresser. */
function publicSources(debug = process.env.HITTA_DEBUG === "1") {
  return ALL_SOURCES.map((s) => {
    const missing = s.missing();
    return { id: s.id, label: s.label, connected: missing === null, note: missing === null ? null : debug ? missing : NOT_CONNECTED_PUBLIC };
  });
}

/**
 * Resultatet som besökaren får. Interna felmeddelanden, kostnader och källornas rå felnoter stannar hos oss:
 * de kan innehålla adresser eller modellens egna ord, och köparen har ingen nytta av dem.
 * `HITTA_DEBUG=1` släpper igenom detaljerna (för oss när vi testar).
 */
export function toPublic(result: HittaResult, debug = process.env.HITTA_DEBUG === "1"): unknown {
  if (debug) return result;
  const { costSek: _cost, steps, sources, degraded, ...rest } = result;
  return {
    ...rest,
    sources: sources.map((s) => ({
      id: s.id,
      label: s.label,
      status: s.status,
      count: s.count,
      // Våra anteckningar om en källa (varför den inte är ansluten, vad vi väntar på) är till oss. Besökaren får en generell rad.
      note: s.status === "ok" ? null : s.status === "ej_ansluten" ? NOT_CONNECTED_PUBLIC : "Svarade inte just nu.",
    })),
    steps: steps.map((s) => ({ id: s.id, ok: s.ok, ms: s.ms, note: s.ok ? s.note : null })),
    degraded: degraded.map((d) => d.replace(/\s*\([^)]*\)/g, "")),
  };
}

export async function handleHitta(segments: string[], req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  if (segments[0] === "status" && req.method === "GET") {
    json(res, 200, { ai: !!process.env.GEMINI_API_KEY?.trim(), sources: publicSources() });
    return true;
  }

  if (segments[0] !== "sok" || req.method !== "POST") return false;

  let input: HittaInput;
  try {
    input = parseInput(await readBody(req));
  } catch (err) {
    json(res, 400, { error: err instanceof HittaInputError ? err.message : "Förfrågan var inte giltig." });
    return true;
  }
  if (!input.text && !input.images?.length) {
    json(res, 400, { error: "Beskriv vad du söker eller ladda upp en bild." });
    return true;
  }

  const limited = rateLimit(clientKey(req));
  if (limited) {
    json(res, 429, { error: limited });
    return true;
  }
  if (running >= MAX_CONCURRENT) {
    json(res, 503, { error: "Många söker just nu. Försök igen om en liten stund." });
    return true;
  }

  running++;
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
  const send = (obj: unknown) => {
    if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(obj) + "\n");
  };

  // Besökaren stänger fliken: avbryt, så att inga fler betalda anrop eller sidhämtningar görs i onödan.
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  try {
    const result = await hitta(input, { signal: abort.signal, onStep: (s) => send({ type: "step", step: { id: s.id, ok: s.ok, ms: s.ms } }) });
    // Källornas status per sökning i serverloggen: en källa som tyst faller ska synas här, inte bara som en rad hos besökaren.
    console.info(
      "[hitta] källor: " +
        result.sources.map((s) => `${s.id}=${s.status}${s.status === "ok" ? `:${s.count}` : ""}(${s.ms}ms)${s.status === "fel" || s.status === "tidsgrans" ? ` ${(s.note ?? "").slice(0, 100)}` : ""}`).join(" ") +
        ` · annonser=${result.totalListings} granskade=${result.reviewed} kr=${result.costSek.toFixed(2)}`,
    );
    send({ type: "result", result: toPublic(result) });
  } catch (err) {
    if (err instanceof HittaInputError) send({ type: "error", error: err.message });
    else {
      console.error("[hitta] sökningen föll:", err);
      send({ type: "error", error: "Något gick fel med sökningen. Försök igen om en stund." });
    }
  } finally {
    running--;
    res.end();
  }
  return true;
}

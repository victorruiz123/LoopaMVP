/**
 * Modellanropet bakom alla AI-steg i köpsökningen — och det enda stället där pengar kan gå åt.
 *
 * VARFÖR EN EGEN LAGER och inte `callGeminiStructured`: den har en fast modell (en dyrare Flash) och
 * bokför i besiktningens jobbkontext. Köpsökningen vill ha en billig modell per steg och en egen bok
 * med ett hårt tak (budget.ts). Besiktningen rörs inte.
 *
 * ORDNINGEN: uppskattning → `assertCanSpend` → anrop → `record` med det verkliga beloppet. Är taket nått
 * kastas `BudgetExceeded` INNAN något skickas. Ett cachat svar kostar ingenting och skrivs inte in.
 *
 * STEGEN VET INTE OM DET ÄR GEMINI. De tar emot ett `AiModel`, så testerna kör hela flödet mot låtsassvar
 * utan nyckel och utan kostnad. Det finns ingen låtsasmodell i produktion: saknas nyckeln eller är taket
 * nått får anroparen ett fel och går över till kodens egen rangordning.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MediaResolution } from "@google/genai";
import { getGeminiClient } from "../../gemini.js";
import { tokenUsd, USD_SEK } from "../../cost/ledger.js";
import { assertCanSpend, dataDir, record } from "../budget.js";

export interface AiImage {
  mimeType: string;
  base64: string;
  /** Text som skickas precis före bilden, så att modellen kan peka ut den ("Annonsbild 2"). */
  label?: string;
}

export interface AiCall {
  /** Kort namn för loggen och budgetboken, t.ex. "profil" eller "bildgranskning". */
  purpose: string;
  system: string;
  user: string;
  images?: AiImage[];
  schema: object;
  /** Taket för svaret (inklusive modellens eventuella tänkande). Styr också kostnadsuppskattningen. */
  maxOutputTokens: number;
  resolution?: "low" | "medium" | "high";
  model?: string;
}

export interface AiResult<T> {
  data: T;
  model: string;
  cached: boolean;
  /** Vad anropet kostade i kronor. 0 för ett cachat svar. */
  costSek: number;
}

export interface AiModel {
  generate<T>(call: AiCall): Promise<AiResult<T>>;
}

/** Förvalet är den billiga modellen. Byts med `HITTA_MODEL` när en mätning visar att en annan behövs. */
export const DEFAULT_MODEL = "gemini-3.5-flash-lite";
export const aiModelName = (): string => process.env.HITTA_MODEL?.trim() || DEFAULT_MODEL;

const RESOLUTION: Record<"low" | "medium" | "high", MediaResolution> = {
  low: MediaResolution.MEDIA_RESOLUTION_LOW,
  medium: MediaResolution.MEDIA_RESOLUTION_MEDIUM,
  high: MediaResolution.MEDIA_RESOLUTION_HIGH,
};

/** Tokens per bild per upplösning (Googles dokumenterade nivåer, avrundat uppåt så att uppskattningen är försiktig). */
const IMAGE_TOKENS = { low: 300, medium: 600, high: 1200 } as const;

/** Grov uppskattning före anropet: tre tecken per token och bildernas fasta kostnad. Hellre för hög än för låg. */
export function estimateSek(call: AiCall, model: string): number {
  const resolution = call.resolution ?? "medium";
  const chars = call.system.length + call.user.length + JSON.stringify(call.schema).length;
  const labels = (call.images ?? []).reduce((n, i) => n + (i.label?.length ?? 0), 0);
  const inputTokens = Math.ceil((chars + labels) / 3) + (call.images?.length ?? 0) * IMAGE_TOKENS[resolution];
  const usd = tokenUsd(model, { inputTokens, outputTokens: call.maxOutputTokens, thoughtTokens: 0 });
  return usd * USD_SEK;
}

const cacheDir = () => path.join(dataDir(), "ai-cache");

function cacheKey(call: AiCall, model: string): string {
  const h = createHash("sha256");
  for (const part of [model, call.resolution ?? "medium", String(call.maxOutputTokens), JSON.stringify(call.schema), call.system, call.user]) {
    h.update(part);
    h.update("\u0000");
  }
  for (const img of call.images ?? []) {
    h.update(img.mimeType);
    h.update(img.label ?? "");
    h.update(createHash("sha256").update(img.base64).digest("hex"));
  }
  return h.digest("hex");
}

function readCache<T>(key: string): T | null {
  try {
    return (JSON.parse(fs.readFileSync(path.join(cacheDir(), `${key}.json`), "utf8")) as { data: T }).data;
  } catch {
    return null;
  }
}

function writeCache(key: string, data: unknown): void {
  fs.mkdirSync(cacheDir(), { recursive: true });
  fs.writeFileSync(path.join(cacheDir(), `${key}.json`), JSON.stringify({ at: new Date().toISOString(), data }));
}

const TRANSIENT = ["503", "UNAVAILABLE", "DEADLINE", "timed out", "timeout", "ECONNRESET", "fetch failed"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Gemini bakom `AiModel`. `HITTA_AI_CACHE=0` stänger av cachen (mätning av verklig kostnad).
 * Ett svar som inte går att tolka som JSON räknas som misslyckat anrop och betalas ändå — det kom från modellen.
 */
export function geminiModel(): AiModel {
  return {
    async generate<T>(call: AiCall): Promise<AiResult<T>> {
      const model = call.model ?? aiModelName();
      const useCache = process.env.HITTA_AI_CACHE !== "0";
      const key = cacheKey(call, model);
      if (useCache) {
        const hit = readCache<T>(key);
        if (hit !== null) return { data: hit, model, cached: true, costSek: 0 };
      }

      const estimate = estimateSek(call, model);
      assertCanSpend(estimate);

      const ai = getGeminiClient();
      const send = () =>
        ai.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                { text: call.user },
                ...(call.images ?? []).flatMap((img) => {
                  const part = { inlineData: { mimeType: img.mimeType, data: img.base64 } };
                  return img.label ? [{ text: img.label }, part] : [part];
                }),
              ],
            },
          ],
          config: {
            systemInstruction: call.system,
            responseMimeType: "application/json",
            responseSchema: call.schema,
            temperature: 0,
            maxOutputTokens: call.maxOutputTokens,
            mediaResolution: RESOLUTION[call.resolution ?? "medium"],
            httpOptions: { timeout: 30_000 },
          },
        });

      let response: Awaited<ReturnType<typeof send>>;
      try {
        try {
          response = await send();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (!TRANSIENT.some((m) => message.includes(m))) throw err;
          await sleep(1500);
          response = await send();
        }
      } catch (err) {
        // Ett anrop som föll kan ändå ha kostat (tidsgräns efter att modellen börjat). Skriv in indatadelen.
        record(`${call.purpose} (föll)`, estimate * 0.3 / USD_SEK);
        throw err;
      }

      const u = response.usageMetadata as
        | { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number }
        | undefined;
      const usage = {
        inputTokens: u?.promptTokenCount ?? 0,
        outputTokens: u?.candidatesTokenCount ?? 0,
        thoughtTokens: u?.thoughtsTokenCount ?? 0,
      };
      // Saknas användningsuppgiften räknas uppskattningen, aldrig noll.
      const usd = u ? tokenUsd(model, usage) : estimate / USD_SEK;
      const costSek = record(call.purpose, usd);

      const text = response.text;
      if (!text) throw new Error(`${call.purpose}: tomt svar från modellen`);
      let data: T;
      try {
        data = JSON.parse(text) as T;
      } catch {
        throw new Error(`${call.purpose}: svaret var inte giltig JSON (${text.slice(0, 80)})`);
      }
      if (useCache) writeCache(key, data);
      return { data, model, cached: false, costSek };
    },
  };
}

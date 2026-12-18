/**
 * SERPER.DEV (google.serper.dev) — Googles bildsök som ersätter SerpApi i steg C när SERPER_API_KEY finns i server/.env.
 * Mätt 2026-12-18 på samma fråga ("Bolia Zyl puff produktbild framifrån"): Serper 1,0 s, SerpApi 85,6 s. Serper ger 40 träffar med originalbild, sajt, sidlänk och storlek.
 * Svaret läggs i SerpApis form (images_results) så att imageRows() och allt efter den är oförändrat. Nyckeln läses vid varje anrop och hamnar ALDRIG i ett felmeddelande, en logg eller en sparad fil.
 */
import type { SerpApiJson } from "./client.js";

export const serperKey = (): string | null => process.env.SERPER_API_KEY?.trim() || null;

export class SerperError extends Error {}

export async function serperBilder(q: string, opts: { timeoutMs?: number } = {}): Promise<SerpApiJson> {
  const key = serperKey();
  if (!key) throw new SerperError("SERPER_API_KEY saknas.");
  const res = await fetch("https://google.serper.dev/images", {
    method: "POST",
    headers: { "X-API-KEY": key, "Content-Type": "application/json" },
    body: JSON.stringify({ q, gl: "se", hl: "sv", num: 40 }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
  });
  if (res.status !== 200) {
    const body = (await res.text().catch(() => "")).replace(key, "").slice(0, 120);
    throw new SerperError(`Serper svarade ${res.status}${body ? `: ${body}` : ""}`);
  }
  const j = (await res.json()) as { images?: Array<Record<string, unknown>>; credits?: number };
  const images = Array.isArray(j.images) ? j.images : [];
  return {
    serper_credits: j.credits ?? null,
    images_results: images.map((x) => ({
      thumbnail: x.thumbnailUrl,
      original: x.imageUrl,
      title: x.title,
      source: x.source,
      link: x.link,
      original_width: x.imageWidth,
      original_height: x.imageHeight,
      thumbnail_width: x.thumbnailWidth,
      thumbnail_height: x.thumbnailHeight,
    })),
  } as SerpApiJson;
}

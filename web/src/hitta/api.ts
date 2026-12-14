/**
 * Köpsökningens anrop: `GET /api/hitta/status` och `POST /api/hitta/sok`.
 *
 * Sökningen strömmas som en rad JSON per händelse (se server/src/hitta/routes.ts): `step` när ett steg är klart,
 * sist `result` eller `error`. Den som läser ström-kroppen här ger varje händelse till `onEvent` i den ordning de kom.
 */

export type SourceId =
  | "loopa" | "tradera" | "blocket" | "vinted" | "sellpy" | "plick" | "auctionet" | "ebay" | "etsy" | "facebook" | "facebook_grupper";

export interface SourceStatus {
  id: SourceId;
  label: string;
  connected: boolean;
  note: string | null;
}

export interface ListingView {
  key: string;
  source: SourceId;
  url: string;
  title: string;
  description: string | null;
  priceSek: number | null;
  shippingSek: number | null;
  location: string | null;
  imageUrls: string[];
  endsAt: string | null;
  isAuction: boolean;
}

export type Verdict = "ratt" | "troligen" | "osakert" | "fel";
export type Condition = "som_ny" | "gott" | "anvant" | "slitet" | "defekt" | "okant";

export interface PickView {
  rank: number;
  listing: ListingView;
  motivation: string;
  caveat: string | null;
  aiMotivation: boolean;
  verdict: Verdict | null;
  identified: string | null;
  condition: Condition | null;
  conditionNote: string | null;
  redFlags: string[];
}

export interface SourceReportView {
  id: SourceId;
  label: string;
  status: "ok" | "ej_ansluten" | "fel" | "tidsgrans";
  count: number;
  note: string | null;
}

export type StepId = "profil" | "kallor" | "sallning" | "textrangordning" | "bildgranskning" | "slutval";

export interface StepView {
  id: StepId;
  ok: boolean;
  ms: number;
}

export interface HittaResultView {
  wanted: string;
  clarification: string | null;
  sources: SourceReportView[];
  totalListings: number;
  reviewed: number;
  picks: PickView[];
  nothingGoodYet: boolean;
  summary: string;
  degraded: string[];
  ms: number;
}

export interface SearchRequest {
  text: string;
  images: { mimeType: string; base64: string }[];
  minPriceSek: number | null;
  maxPriceSek: number | null;
  regions: string[];
}

export type HittaEvent =
  | { type: "step"; step: StepView }
  | { type: "result"; result: HittaResultView }
  | { type: "error"; error: string };

export async function fetchStatus(signal?: AbortSignal): Promise<{ ai: boolean; sources: SourceStatus[] }> {
  const res = await fetch("/api/hitta/status", { signal });
  if (!res.ok) throw new Error("Kunde inte läsa status.");
  return res.json();
}

/** Skickar sökningen och ger varje händelse till `onEvent`. Kastar med ett läsbart meddelande om något går fel. */
export async function search(req: SearchRequest, onEvent: (e: HittaEvent) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch("/api/hitta/sok", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Sökningen misslyckades (${res.status}).`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  const handle = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as HittaEvent;
    if (event.type === "result" || event.type === "error") finished = true;
    onEvent(event);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      handle(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
  }
  if (buffer.trim()) handle(buffer);
  if (!finished) throw new Error("Anslutningen bröts innan sökningen blev klar. Försök igen.");
}

const MAX_SIDE = 1280;

/**
 * Förminskar en uppladdad bild i webbläsaren innan den skickas: längsta sidan högst 1280 px, JPEG.
 * Servern tar högst 2 MB per bild, och en mobilbild är ofta 4–8 MB. Modellen vinner inget på fler pixlar.
 */
export async function fileToJpeg(file: File): Promise<{ mimeType: string; base64: string; preview: string }> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) {
    throw new Error("Bara bilder (jpg, png, webp) går att ladda upp.");
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("Bilden gick inte att läsa. Prova en jpg eller png.");
  });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Bilden gick inte att bearbeta.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
  return { mimeType: "image/jpeg", base64: dataUrl.slice(dataUrl.indexOf(",") + 1), preview: dataUrl };
}

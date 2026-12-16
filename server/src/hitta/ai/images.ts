/**
 * Hämtar annonsbilder TILLFÄLLIGT för bildgranskningen.
 *
 * Bilden hålls i minnet, skickas till modellen och släpps. Den skrivs aldrig till disk, i fixtures eller i
 * cachen (cachen sparar bara modellens svar): Traderas villkor säger att bilder länkas och inte lagras, och
 * köparen ser alltid originalbilden hos marknadsplatsen via länken.
 *
 * ANNONSENS BILDADRESS ÄR OTILLFÖRLITLIG INDATA. Den kommer från en tredje parts sida, och en server som
 * hämtar vad en annons pekar på kan manipuleras att hämta interna adresser (SSRF). Därför: bara https,
 * inga IP-adresser eller interna namn, namnet slås upp och alla svar måste vara publika adresser, varje
 * omdirigering prövas om från början, och storleken har ett tak. Ett misslyckande ger null — bilden
 * saknas i granskningen, den fäller den inte.
 */

import dns from "node:dns/promises";
import net from "node:net";
import { WEB_USER_AGENT } from "../web/fetcher.js";
import type { AiImage } from "./model.js";

const MAX_BYTES = Number(process.env.HITTA_IMAGE_MAX_BYTES) || 3_000_000;
const TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 3;
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp"]);

function privateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || a >= 224
  );
}

function privateV6(ip: string): boolean {
  const s = ip.toLowerCase();
  if (s === "::1" || s === "::") return true;
  if (s.startsWith("::ffff:")) {
    const v4 = s.slice(7);
    return net.isIPv4(v4) ? privateV4(v4) : true;
  }
  return s.startsWith("fc") || s.startsWith("fd") || s.startsWith("fe8") || s.startsWith("fe9") || s.startsWith("fea") || s.startsWith("feb") || s.startsWith("ff");
}

export function isPrivateAddress(ip: string): boolean {
  return net.isIPv4(ip) ? privateV4(ip) : net.isIPv6(ip) ? privateV6(ip) : true;
}

/** true om adressen går att hämta: https, ett riktigt värdnamn och bara publika IP-adresser bakom det. */
export async function isSafeImageUrl(raw: string): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIP(host)) return false;
  if (!host.includes(".") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost") || host === "localhost") return false;
  try {
    const found = await dns.lookup(host, { all: true });
    return found.length > 0 && found.every((a) => !isPrivateAddress(a.address));
  } catch {
    return false;
  }
}

export type ImageFetcher = (url: string, signal?: AbortSignal) => Promise<AiImage | null>;

export const fetchListingImage: ImageFetcher = async (rawUrl, signal) => {
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!(await isSafeImageUrl(current))) return null;
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(current, {
        redirect: "manual",
        headers: { "User-Agent": WEB_USER_AGENT, Accept: "image/webp,image/jpeg,image/png" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      return null;
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      if (!next) return null;
      try {
        current = new URL(next, current).toString();
      } catch {
        return null;
      }
      continue;
    }
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!ALLOWED.has(type)) return null;
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
    try {
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > MAX_BYTES) return null;
      return { mimeType: type, base64: bytes.toString("base64") };
    } catch {
      return null;
    }
  }
  return null;
};

/** Hämtar några bilder parallellt (anroparen skickar högst tre) och ger null för de som inte gick. */
export async function fetchImages(urls: string[], fetcher: ImageFetcher, signal?: AbortSignal): Promise<(AiImage | null)[]> {
  return Promise.all(urls.map((u) => fetcher(u, signal).catch(() => null)));
}

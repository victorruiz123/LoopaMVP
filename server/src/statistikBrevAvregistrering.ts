/**
 * Avregistrering från statistikbrevet, med en länk i brevet.
 *
 * VARFÖR. Tidigare stod det "svara på mejlet så slutar vi skicka", och den som svarade fick läggas in
 * för hand i avregistrerade.json. Ett svar som ingen hann läsa betydde fler brev till någon som bett
 * att slippa — det är så spamanmälningar uppstår, och de sänker avsändarens rykte för alla brev.
 *
 * LÄNKEN är signerad (HMAC över adressen), så ingen kan avregistrera någon annan genom att gissa en
 * adress. Hemligheten är STATISTIK_BREV_HEMLIGHET, annars MEDIA_COOKIE_SECRET. Saknas båda finns ingen
 * länk, och brevet faller tillbaka på "svara på mejlet" — en hemlighet som slumpas vid varje start
 * hade gjort varje länk i redan skickade brev ogiltig vid nästa omstart.
 *
 * GET VISAR, POST AVREGISTRERAR. Säkerhetsfilter i mejlprogram (Outlook, företagsskydd) öppnar
 * länkar i förväg för att leta skadlig kod; hade en GET räckt hade de avregistrerat folk som aldrig
 * klickat. Brevet bär också List-Unsubscribe och List-Unsubscribe-Post (RFC 8058), så Gmail och
 * Apple Mail kan visa sin egen "Avsluta prenumeration"-knapp. Den knappen gör en POST hit.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { DATA_DIR } from "./jobStore.js";

export const AVREGISTRERING_VAG = "/api/butik/statistikbrev/avregistrera";

const KATALOG = () => process.env.STATISTIK_BREV_DIR?.trim() || path.join(DATA_DIR, "statistikbrev");
const AVREGISTRERADE = () => path.join(KATALOG(), "avregistrerade.json");

function normalisera(epost: string): string {
  return epost.trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// Listan
// ---------------------------------------------------------------------------

export function avregistrerade(): Set<string> {
  try {
    const lista: unknown = existsSync(AVREGISTRERADE()) ? JSON.parse(readFileSync(AVREGISTRERADE(), "utf8")) : [];
    return new Set(Array.isArray(lista) ? lista.map((e) => normalisera(String(e))) : []);
  } catch (err) {
    // En trasig fil får inte tyst betyda "ingen är avregistrerad". Kastar, så körningen stannar.
    throw new Error(`avregistrerade.json går inte att läsa: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Lägger till adressen. Sant om den var ny. Skriver via en temporär fil, så listan aldrig blir halv. */
export function laggTillAvregistrerad(epost: string): boolean {
  const e = normalisera(epost);
  const nu = avregistrerade();
  if (nu.has(e)) return false;
  nu.add(e);
  mkdirSync(KATALOG(), { recursive: true });
  const tmp = `${AVREGISTRERADE()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify([...nu].sort(), null, 2), "utf8");
  renameSync(tmp, AVREGISTRERADE());
  return true;
}

// ---------------------------------------------------------------------------
// Signerade länkar
// ---------------------------------------------------------------------------

function hemlighet(): string | null {
  return process.env.STATISTIK_BREV_HEMLIGHET?.trim() || process.env.MEDIA_COOKIE_SECRET?.trim() || null;
}

export function avregistreringToken(epost: string, nyckel = hemlighet()): string | null {
  if (!nyckel) return null;
  return createHmac("sha256", nyckel).update(`statistikbrev:${normalisera(epost)}`).digest("base64url");
}

export function tokenStammer(epost: string, token: string, nyckel = hemlighet()): boolean {
  const ratt = avregistreringToken(epost, nyckel);
  if (!ratt) return false;
  const a = Buffer.from(ratt);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Länken i brevet. Null utan publik adress eller hemlighet — då får brevet säga "svara på mejlet". */
export function avregistreringsLank(epost: string): string | null {
  const base = (process.env.LOOPA_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  const t = avregistreringToken(epost);
  if (!base || !t) return null;
  return `${base}${AVREGISTRERING_VAG}?e=${encodeURIComponent(normalisera(epost))}&t=${t}`;
}

/** Huvudena som ger mejlprogrammets egen avregistreringsknapp. Tomt utan länk. */
export function avregistreringsHuvuden(lank: string | null): Record<string, string> {
  return lank ? { "List-Unsubscribe": `<${lank}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {};
}

// ---------------------------------------------------------------------------
// Sidan
// ---------------------------------------------------------------------------

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function sida(res: ServerResponse, status: number, rubrik: string, innehall: string): void {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
  res.end(`<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(rubrik)} – Loopa</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:440px;margin:15vh auto;padding:0 20px;color:#222;line-height:1.5}
h1{font-size:1.4rem}button{font:inherit;padding:10px 18px;border-radius:8px;border:0;background:#222;color:#fff;cursor:pointer}</style>
</head><body><h1>${esc(rubrik)}</h1>${innehall}</body></html>`);
}

/** Hanterar GET (bekräftelsesidan) och POST (själva avregistreringen). Sant om vägen var vår. */
export async function hanteraAvregistrering(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname.replace(/\/+$/, "") !== AVREGISTRERING_VAG) return false;
  const epost = normalisera(url.searchParams.get("e") ?? "");
  const token = url.searchParams.get("t") ?? "";
  if (!epost.includes("@") || !tokenStammer(epost, token)) {
    sida(res, 400, "Länken fungerar inte", "<p>Länken är ofullständig eller för gammal. Svara på mejlet du fick, så tar vi bort dig för hand.</p>");
    return true;
  }
  if (req.method === "POST") {
    // Kroppen (List-Unsubscribe=One-Click eller formuläret) behövs inte — beviset är signaturen.
    req.resume();
    try {
      if (laggTillAvregistrerad(epost)) console.info(`[statistikbrev] ${epost} avregistrerade sig.`);
    } catch (err) {
      console.warn(`[statistikbrev] avregistreringen av ${epost} föll: ${err instanceof Error ? err.message : String(err)}`);
      sida(res, 500, "Något gick fel", "<p>Det gick inte att spara just nu. Försök igen om en stund, eller svara på mejlet.</p>");
      return true;
    }
    sida(res, 200, "Klart", `<p>${esc(epost)} får inga fler statistikbrev från Loopa.</p><p>Du kan fortfarande se siffrorna för dina annonser i din profil.</p>`);
    return true;
  }
  if (req.method === "GET" || req.method === "HEAD") {
    const redan = (() => {
      try {
        return avregistrerade().has(epost);
      } catch {
        return false;
      }
    })();
    if (redan) {
      sida(res, 200, "Redan avregistrerad", `<p>${esc(epost)} får inga statistikbrev från Loopa.</p>`);
      return true;
    }
    sida(
      res,
      200,
      "Sluta få statistikbrev?",
      `<p>Du får då inga fler mejl med siffrorna för dina annonser till <b>${esc(epost)}</b>.</p>
<form method="post"><button type="submit">Ja, sluta skicka</button></form>`,
    );
    return true;
  }
  res.writeHead(405, { Allow: "GET, POST" });
  res.end();
  return true;
}

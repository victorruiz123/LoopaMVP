/**
 * Säljarens postnummer — det Blocket-annonsen läggs på.
 *
 * VARFÖR INTE EN SERVERINSTÄLLNING. Postnumret satt förut i BLOCKET_POSTNUMMER, ett och samma för
 * varje annons. Men annonsen ligger på ett delat Blocket-konto och möblerna står hos säljarna, spridda
 * över stan: ett fast postnummer placerade varenda möbel på samma adress, och köparen som valde efter
 * avstånd valde efter en adress där möbeln aldrig stått.
 *
 * VAR DET FINNS. Registreringen samlar in adressen (AuthScreen) och lägger den i Supabase som
 * `user_metadata.adress`. Den läses på två sätt, i den ordningen:
 *
 *   1. PÅ JOBBET. När säljaren trycker "Sälj med Loopa" bär anropet deras egen token, och då skrivs
 *      postnumret in på jobbet (`sellerPostalCode`). Ingen hemlighet behövs — det är samma
 *      /auth/v1/user som inloggningen redan frågar.
 *   2. PÅ KONTOT, med servicenyckeln. För jobb som hamnade i kön innan fältet fanns, och för en säljare
 *      som lagt till adressen efteråt. Godkännandet sker i panelen, med ADMINENS token — säljarens
 *      finns inte att tillgå där, så utan nyckeln finns ingen annan väg. Saknas adressen i kontots
 *      metadata läses profilradens `postal_code` (Vips registrering).
 *
 * Saknas båda publiceras inget. En annons utan postnummer vägrar Blocket ändå, och ett gissat är
 * värre än inget: det står utåt, under möbeln, som om det vore sant.
 */

import { ownerIdOf, persist } from "../../jobStore.js";
import { supabaseAnonKey, supabaseUrl } from "../../supabaseAuth.js";
import type { ConditionJob } from "../../types.js";

/** Fem siffror, eller null. "112 23", "11223" och "112-23" är samma postnummer. */
export function normaliseraPostnummer(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const siffror = String(raw).replace(/\D/g, "");
  return siffror.length === 5 ? siffror : null;
}

/** Postnumret ur ett kontos `user_metadata`, som registreringen skrev det. */
export function postnummerUrMetadata(metadata: unknown): string | null {
  const adress = (metadata as { adress?: { postnummer?: unknown } | null } | null | undefined)?.adress;
  return normaliseraPostnummer(adress?.postnummer);
}

/**
 * Postnumret på kontot som äger en token. Används när säljaren själv anropar.
 *
 * Tyst vid fel: ett uteblivet svar från Supabase får aldrig fälla säljarens tryck. Postnumret går att
 * hämta igen vid godkännandet (steg 2 ovan).
 */
export async function postnummerForToken(token: string): Promise<string | null> {
  try {
    const res = await fetch(`${supabaseUrl()}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: supabaseAnonKey() },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { user_metadata?: unknown };
    return postnummerUrMetadata(body.user_metadata);
  } catch {
    return null;
  }
}

/**
 * Postnumret på ett konto, slaget upp med servicenyckeln.
 *
 * TVÅ STÄLLEN, i den ordningen: kontots `user_metadata.adress` (vår egen registrering), och sedan
 * profilradens `postal_code`. Profiltabellen delas med Vips, och konton skapade där — eller hos oss
 * före adressfältet — har postnumret BARA i profilen. Adminpanelen läste det därifrån (admin.ts,
 * `adressUrProfil`) medan Blocket inte gjorde det, så admin såg ett postnummer och fick ändå skriva
 * in det för hand.
 *
 * Utan nyckeln görs inget anrop alls — den publika anon-nyckeln får inte läsa andras konton, och ska
 * inte kunna det.
 */
export async function postnummerForAnvandare(userId: string): Promise<string | null> {
  const nyckel = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!nyckel) return null;
  const headers = { apikey: nyckel, Authorization: `Bearer ${nyckel}` };
  try {
    const res = await fetch(`${supabaseUrl()}/auth/v1/admin/users/${encodeURIComponent(userId)}`, { headers });
    if (res.ok) {
      const body = (await res.json()) as { user_metadata?: unknown };
      const urMetadata = postnummerUrMetadata(body.user_metadata);
      if (urMetadata) return urMetadata;
    }
  } catch {
    // Profilen nedan är en egen väg — ett fel här stänger den inte.
  }
  try {
    const url = `${supabaseUrl()}/rest/v1/profiles?select=postal_code&user_id=eq.${encodeURIComponent(userId)}&limit=1`;
    const res = await fetch(url, { headers });
    if (!res.ok) return null;
    const rader = (await res.json()) as Array<{ postal_code?: unknown }>;
    return Array.isArray(rader) ? normaliseraPostnummer(rader[0]?.postal_code) : null;
  } catch {
    return null;
  }
}

/** Postnumret annonsen ska ligga på: jobbets eget först, annars ägarens konto. */
export async function saljarensPostnummer(job: ConditionJob): Promise<string | null> {
  const paJobbet = normaliseraPostnummer(job.sellerPostalCode);
  if (paJobbet) return paJobbet;
  const agare = ownerIdOf(job);
  return agare ? postnummerForAnvandare(agare) : null;
}

/**
 * Skriver säljarens postnummer på jobbet, medan säljarens token finns.
 *
 * Anropas FÖRE varje grind i beställningen (server.ts, handlePublishTradera). Raden låg förut efter
 * Tradera-grinden, och när Tradera stängdes av nåddes den aldrig: varje jobb saknade postnummer, och
 * Blocket blev "inte redo" utan att någon såg varför.
 *
 * Tyst vid fel, som `postnummerForToken`: ett uteblivet svar från Supabase får inte fälla säljarens
 * tryck, och postnumret går att hämta igen vid godkännandet. Sant när jobbet ändrades.
 *
 * `hamta` och `spara` går att byta ut i testerna — det som ska prövas är ordningen och skrivningen,
 * inte Supabase.
 */
export async function skrivSaljarensPostnummer(
  job: ConditionJob,
  token: string,
  hamta: (token: string) => Promise<string | null> = postnummerForToken,
  spara: (job: ConditionJob) => Promise<void> = persist,
): Promise<boolean> {
  const postnummer = normaliseraPostnummer(await hamta(token));
  if (!postnummer || postnummer === job.sellerPostalCode) return false;
  job.sellerPostalCode = postnummer;
  await spara(job).catch(() => undefined);
  return true;
}

/**
 * Orten möbeln står i — det "Hämtas i …" i annonstexten skriver ut (sedan 2026-12-20, då frakten
 * slutade ingå i priset på Blocket och Facebook och köparen fick välja att hämta själv).
 *
 * SAMMA TVÅ STÄLLEN SOM POSTNUMRET, i samma ordning: kontots `user_metadata.adress.ort` (vår egen
 * registrering) och sedan profilradens `location` (Vips). `location` är fritext ("Enskede, Stockholm"),
 * och den står kvar som den är — den är just ett område.
 *
 * BARA ORTEN, ALDRIG GATUADRESSEN. Annonsen är publik; adressen lämnas till köparen efter köpet.
 *
 * Cachas per konto en timme, även när svaret är null: Facebook-avstämningen bygger annonsen för varje
 * jobb på servern vid varje varv, och ett anrop till Supabase per jobb och varv vore utan nytta.
 */
const ortCache = new Map<string, { ort: string | null; at: number }>();
const ORT_CACHE_MS = 60 * 60 * 1000;

/** Ett ortnamn som går att skriva i en mening: inga siffror (ett postnummer i fältet), högst 40 tecken. */
export function stadaOrt(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const ort = raw.replace(/\d+/g, " ").replace(/\s+/g, " ").replace(/^[\s,]+|[\s,]+$/g, "").trim();
  if (!ort || ort.length > 40) return null;
  // "STOCKHOLM" och "stockholm" skrivs som "Stockholm"; "Enskede, Stockholm" lämnas som det står.
  return ort === ort.toUpperCase() || ort === ort.toLowerCase()
    ? ort.toLowerCase().replace(/(^|[\s,-])(\p{L})/gu, (_, f: string, b: string) => f + b.toUpperCase())
    : ort;
}

export async function ortForAnvandare(userId: string): Promise<string | null> {
  const cachad = ortCache.get(userId);
  if (cachad && Date.now() - cachad.at < ORT_CACHE_MS) return cachad.ort;
  const nyckel = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!nyckel) return null;
  const headers = { apikey: nyckel, Authorization: `Bearer ${nyckel}` };
  let ort: string | null = null;
  let svarade = false;
  try {
    const res = await fetch(`${supabaseUrl()}/auth/v1/admin/users/${encodeURIComponent(userId)}`, { headers, signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      svarade = true;
      const body = (await res.json()) as { user_metadata?: { adress?: { ort?: unknown } | null } | null };
      ort = stadaOrt(body.user_metadata?.adress?.ort);
    }
  } catch {
    // Profilen nedan är en egen väg.
  }
  if (!ort) {
    try {
      const url = `${supabaseUrl()}/rest/v1/profiles?select=location&user_id=eq.${encodeURIComponent(userId)}&limit=1`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        svarade = true;
        const rader = (await res.json()) as Array<{ location?: unknown }>;
        ort = Array.isArray(rader) ? stadaOrt(rader[0]?.location) : null;
      }
    } catch {
      // Ingen ort — texten skriver "Hämtas" utan plats.
    }
  }
  // Ett nätfel cachas inte: nästa varv ska få försöka igen.
  if (svarade) ortCache.set(userId, { ort, at: Date.now() });
  return ort;
}

/** Orten möbeln hämtas i, eller null när den inte går att få fram. */
export async function saljarensOrt(job: ConditionJob): Promise<string | null> {
  const agare = ownerIdOf(job);
  return agare ? ortForAnvandare(agare).catch(() => null) : null;
}

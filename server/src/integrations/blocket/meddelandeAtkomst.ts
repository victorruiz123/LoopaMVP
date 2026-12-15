/**
 * Går köparnas meddelanden att läsa? En egen fråga, skild från om sessionen gäller.
 *
 * UPPMÄTT 2026-12-15: sessionen gällde (Mina annonser, inkorgens lista), men varje enskild konversation
 * gav 403 med `"type":"/errors/eid-verification-required"`. Blocket kräver en BankID-verifiering för
 * meddelandena, och den slutar gälla före inloggningen. Svarsroboten stod still i en vecka utan att
 * någon märkte det, för sessionsvakten tittade bara på Mina annonser och felet kallades "sessionen har
 * gått ut".
 *
 * Bara GET: ingenting markeras som läst och ingenting skickas.
 */

import type { BrowserContext } from "playwright";
import { blocketBaseUrl } from "./blocket.js";

export const BANKID_KRAVS = "Blocket kräver BankID för att läsa meddelandena. Förnya med: npm run blocket:byt-session";

/** "ok", "bankid" (BankID krävs) eller "okand" (gick inte att avgöra, t.ex. nätfel). */
export type MeddelandeLage = "ok" | "bankid" | "okand";

/** Säger Blockets felsvar att BankID krävs? Ren. */
export function kraverBankId(status: number, kropp: string): boolean {
  return status === 403 && /eid-verification-required/i.test(kropp);
}

/** Sidan där BankID-verifieringen görs. Den skickar tillbaka till Mina annonser. */
export function bankIdAdress(): string {
  const till = encodeURIComponent(`${blocketBaseUrl()}/mina-annonser`);
  return `${blocketBaseUrl()}/auth/login/eid?redirectUrl=${till}&cancelUrl=${till}`;
}

/** Prövar att läsa en konversation, samma anrop som svarsroboten gör (svar.ts). Kastar aldrig. */
export async function lasMeddelandeLage(context: BrowserContext, konto: string): Promise<MeddelandeLage> {
  const bas = `${blocketBaseUrl()}/messages/api/conversations/users/${konto}`;
  const hamta = async (url: string) => {
    const r = await context.request.get(url, { headers: { accept: "application/json" }, timeout: 20_000 });
    return { status: r.status(), ok: r.ok(), kropp: await r.text() };
  };
  try {
    const lista = await hamta(`${bas}/conversationgroups?offset=0&limit=5&numberOfConversationsInGroup=1`);
    if (kraverBankId(lista.status, lista.kropp)) return "bankid";
    if (!lista.ok) return "okand";
    const grupper = JSON.parse(lista.kropp) as Array<{ conversations?: Array<{ conversationId?: string }> }>;
    const id = grupper.flatMap((g) => g.conversations ?? [])[0]?.conversationId;
    if (!id) return "ok"; // Tom inkorg: inget att läsa.
    const trad = await hamta(`${bas}/conversations/${encodeURIComponent(id)}/messages?order=desc&size=1`);
    if (trad.ok) return "ok";
    return kraverBankId(trad.status, trad.kropp) ? "bankid" : "okand";
  } catch {
    return "okand";
  }
}

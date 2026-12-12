/**
 * Partnerna: företag som rekommenderar Loopa till sina kunder, med en egen länk.
 *
 * REGELN, i en mening: en annons som läggs upp via en partners länk bär partnerns namn — och säljs
 * utan Loopas provision när avtalet säger det (`utanProvision`).
 *
 * TVÅ SORTERS PARTNER. Global Flytt har lovat sina kunder 0 kr i avgift: startsidan visar deras logga
 * och villkoren blir 0 %. Skandiamäklarna är en SPÅRLÄNK: startsidans topplist visar "loopa × Skandiamäklarna"
 * men samma text och samma villkor som vanligt, och annonserna och besöken räknas i panelen (fliken
 * Skandiamäklarna). Massproductions är också en spårlänk, men på den kampanjlänk som redan låg ute
 * (loopa.nu/k/massproduction, se `kampanj`) — och där står deras märke först i märkesvalet. Allt som
 * ändrar vad säljaren ser eller betalar grindas på `utanProvision`.
 *
 * SKILT FRÅN BÅDA PROGRAMMEN. En inbjudan (referral/) ger EN gratisförsäljning till den som bjöd in,
 * affiliate (affiliate/) ger den som värvade 5 %. En partner ger ingen något — det är säljaren som
 * får 0 %, på varje annons, och partnern får en märkning och en siffra i panelen.
 *
 * SAMMA LÄNKFORM SOM AFFILIATE, loopa.nu/p/<slug>, för att den sökvägen redan är bunden till appen i
 * Cloudflare (deploy/cloudflare/wrangler.toml). De två krockar inte: en affiliate-kod är åtta tecken
 * ur kod-alfabetet med bindestreck, en partner är ett ord med gemener. Klienten provar partnern först
 * (web/src/lib/partner.ts).
 *
 * LISTAN STÅR I KODEN och inte i en tabell. Partner är ett avtal, inte något någon registrerar sig
 * till, och en ny partner är en rad här — samma rad i web/src/lib/partner.ts — och en logga i
 * web/public/partner/.
 */

import { inbjudningsbas } from "../referral/kod.js";

export interface Partner {
  /** Det som står i länken och på möbelns villkor. Byts aldrig — gamla annonser pekar på det. */
  slug: string;
  namn: string;
  /**
   * Sant: partnerns kunder säljer med 0 % provision, och startsidan säger det. Falskt: bara spårning —
   * säljaren ser och betalar exakt som utan länken.
   */
  utanProvision: boolean;
  /**
   * Partnern har redan en tryckt kampanjlänk (loopa.nu/k/<kod>, data/kampanjer.ts) och får ingen ny
   * /p/-länk: klienten känner igen kampanjkoden som partnern, och panelen visar den länken. /p/<slug>
   * fungerar ändå, men det är inte den som delas.
   */
  kampanj?: string;
}

export const PARTNERS: Record<string, Partner> = {
  globalflytt: { slug: "globalflytt", namn: "Global Flytt", utanProvision: true },
  skandiamaklarna: { slug: "skandiamaklarna", namn: "Skandiamäklarna", utanProvision: false },
  massproductions: { slug: "massproductions", namn: "Massproductions", utanProvision: false, kampanj: "massproduction" },
  maklarringen: { slug: "maklarringen", namn: "Mäklarringen", utanProvision: false },
};

/** Partnern bakom en slug, eller null. Förlåtande mot versaler och mellanslag, inte mot något annat. */
export function partnerFor(raw: unknown): Partner | null {
  if (typeof raw !== "string") return null;
  return PARTNERS[raw.trim().toLowerCase()] ?? null;
}

/**
 * Länken partnern delar: loopa.nu/p/<slug>. Samma bas som inbjudnings- och affiliate-länkarna
 * (referral/kod.ts), så att den går att öppna på en telefon också lokalt.
 */
export function partnerLank(slug: string): string {
  const bas = inbjudningsbas() ?? "https://loopa.nu";
  const kampanj = PARTNERS[slug]?.kampanj;
  if (kampanj) return `${bas}/k/${encodeURIComponent(kampanj)}`;
  return `${bas}/p/${encodeURIComponent(slug)}`;
}

/**
 * Mätningens händelsenamn för ett besök via länken: "partner_besok_globalflytt".
 *
 * Ett namn per partner och inte en egenskap på ett gemensamt namn: mätningen räknar händelser utan
 * annons per NAMN (analys/store.ts, globalStatistik), och då blir besöken en siffra utan att
 * mätningen behöver lära sig något nytt.
 */
export function besoksHandelse(slug: string): string {
  return `partner_besok_${slug}`;
}

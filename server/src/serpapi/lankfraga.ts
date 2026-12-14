/**
 * VALFRITT TILLÄGG TILL IDENTIFIERINGSFRÅGAN: be om en annonslänk när produktsida saknas (2026-12-09). AV som förval.
 *
 * Frågan ber redan om "en länk till modellens produktsida" för varje förslag, och det räcker för ungefär två av tre modeller (se lankbilder.ts). De som saknar en är nästan alltid utgångna modeller, och
 * där ger AI-läget ofta en annons- eller auktionslänk av sig själv (Auctionet, Blocket). Tillägget ber om det uttryckligen, så att fler utgångna modeller får en sida att hämta bilden ur (steg M).
 *
 * VARFÖR DET INTE ÄR PÅ SOM FÖRVAL: frågorna är mätta mot rätt modell först i listan (prompts.ts), och ord i frågan flyttar det — "ge också mått och material" tappade Impulse helt i två av tre körningar,
 * och en mening om utgångna modeller gjorde skillnad mellan 2 och 4 av 4. En mening om länkar är mindre än så, men den är inte mätt. Slå på med LOOPA_AIMODE_MARKNADSLANK=1 och jämför först att samma
 * möbel ger samma förslag (och inte tar längre tid) med och utan tillägget.
 */

export const marknadslankPa = (): boolean => process.env.LOOPA_AIMODE_MARKNADSLANK === "1";

export const MARKNADSLANK_TILLAGG =
  "Saknar ett förslag en aktuell produktsida (till exempel en utgången modell), ge i stället en länk till en annons för just den modellen på en marknadsplats eller auktionssajt som Tradera, Blocket eller Auctionet.";

/** Identifieringsfrågan, med tillägget när det är påslaget. Ren utom för miljövariabeln. */
export const medMarknadslank = (fraga: string): string => (marknadslankPa() ? `${fraga} ${MARKNADSLANK_TILLAGG}` : fraga);

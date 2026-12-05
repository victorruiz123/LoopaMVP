/**
 * Förnya Marketplace-inlägg för hand (fornya.ts).
 *
 *   npm run facebook:fornya              visa vad som står under "Att förnya" — klickar inget
 *   npm run facebook:fornya -- --skarpt  förnya alla på riktigt
 *
 * Kör aldrig samtidigt som servern använder Facebook-webbläsaren: båda öppnar samma profil.
 */
try {
  process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname);
} catch {}

const { fornyaInlagg } = await import("./fornya.js");

try {
  const skarpt = process.argv.includes("--skarpt");
  const r = await fornyaInlagg({ skarpt });
  if (!r.rader.length) console.log("Inga inlägg att förnya.");
  for (const x of r.rader) console.log(`${x.status.padEnd(11)} ${x.rubrik}${x.pris ? ` — ${x.pris}` : ""}${x.fel ? ` (${x.fel})` : ""}`);
  if (!skarpt && r.rader.length) console.log("\nProvkörning — inget förnyat. Lägg till --skarpt för att förnya.");
} catch (err) {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}

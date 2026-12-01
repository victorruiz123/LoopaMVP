/**
 * Svar till köpare på Blocket, för hand (svar.ts).
 *
 *   npm run blocket:svar                              läs inkorgen, skriv förslag, mejla dem
 *   npm run blocket:svar -- --utan-mejl               samma, men skriv bara ut förslagen
 *   npm run blocket:svar -- --konversation <id>       bara den konversationen
 *   npm run blocket:svar -- --lista                   visa sparade förslag
 *   npm run blocket:svar -- --skicka <id>             PROVKÖRNING: fyll i fältet, skärmbild, töm — skickar inget
 *   npm run blocket:svar -- --skicka <id> --skarpt    skicka förslaget på riktigt
 *   npm run blocket:svar -- --skicka <id> --skarpt --text "Egen text"
 */
try {
  process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname);
} catch {}

const { allaForslag, brevText, korBlocketSvar, skickaForslag } = await import("./svar.js");

const args = process.argv.slice(2);
const varde = (flagga: string) => {
  const i = args.indexOf(flagga);
  return i >= 0 ? args[i + 1] : undefined;
};

try {
  if (args.includes("--lista")) {
    const alla = await allaForslag();
    if (!alla.length) console.log("Inga sparade förslag.");
    for (const f of alla) console.log(`${f.status.padEnd(10)} ${f.skapatAt.slice(0, 16)}  ${f.conversationId}  ${f.rubrik} — ${f.svar.slice(0, 80)}`);
  } else if (args.includes("--skicka")) {
    const id = varde("--skicka");
    if (!id) throw new Error("Ange konversationens id: --skicka <id>");
    const skarpt = args.includes("--skarpt");
    const r = await skickaForslag(id, { skarpt, text: varde("--text") });
    console.log(skarpt ? `✓ Skickat: ${r.text}` : `Provkörning — inget skickat. Texten fylldes i och tömdes.\n  Text: ${r.text}\n  Skärmbild: ${r.skarmbild}`);
  } else {
    const mejla = !args.includes("--utan-mejl");
    const r = await korBlocketSvar({ mejla, endast: varde("--konversation") });
    if (!r) process.exit(0);
    console.log(r.nya.length ? `\n${brevText(r.nya)}\n` : "Inga nya förslag.");
    if (r.fel.length) console.log(`Fel:\n  ${r.fel.join("\n  ")}`);
    console.log(mejla && r.nya.length ? "Förslagen är mejlade." : "");
  }
} catch (err) {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}

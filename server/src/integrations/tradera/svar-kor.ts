/**
 * Svar till köpare på Tradera, för hand (svar.ts).
 *
 *   npm run tradera:svar                              läs listan, skriv förslag, mejla dem
 *   npm run tradera:svar -- --utan-mejl               samma, men skriv bara ut förslagen
 *   npm run tradera:svar -- --trad <id>               bara den tråden (även om förslag redan finns)
 *   npm run tradera:svar -- --lista                   visa sparade förslag
 *   npm run tradera:svar -- --skicka <id>             PROVKÖRNING: kontrollerar tråden — skickar inget
 *   npm run tradera:svar -- --skicka <id> --skarpt    skicka förslaget på riktigt
 *   npm run tradera:svar -- --skicka <id> --skarpt --text "Egen text"
 *   npm run tradera:svar -- --skicka-automatiska      skicka de automatiska vars ångerfönster gått ut
 *
 * Läser med Tradera-sessionen (server/tradera-session.json); markerar inget som läst.
 */
try {
  process.loadEnvFile(new URL("../../../.env", import.meta.url).pathname);
} catch {}

const { allaForslag, brevText, korTraderaSvar, skickaAutomatiska, skickaForslag } = await import("./svar.js");

const args = process.argv.slice(2);
const varde = (flagga: string) => {
  const i = args.indexOf(flagga);
  return i >= 0 ? args[i + 1] : undefined;
};

try {
  if (args.includes("--skicka-automatiska")) {
    const r = await skickaAutomatiska({ logg: console.log });
    console.log(`${r.skickade.length} skickade${r.fel.length ? `, fel:\n  ${r.fel.join("\n  ")}` : ""}`);
  } else if (args.includes("--lista")) {
    const alla = await allaForslag();
    if (!alla.length) console.log("Inga sparade förslag.");
    for (const f of alla) console.log(`${f.status.padEnd(10)} ${f.skapatAt.slice(0, 16)}  ${f.conversationId}  ${f.rubrik} — ${f.svar.slice(0, 80)}${f.autoEfter && f.status === "forslag" ? `  [auto ${f.autoEfter.slice(11, 16)} UTC]` : ""}`);
  } else if (args.includes("--skicka")) {
    const id = varde("--skicka");
    if (!id) throw new Error("Ange trådens id: --skicka <id>");
    const skarpt = args.includes("--skarpt");
    const r = await skickaForslag(id, { skarpt, text: varde("--text") });
    console.log(skarpt ? `✓ Skickat: ${r.text}` : `Provkörning — inget skickat. Tråden är aktuell och svaret kan skickas.\n  Text: ${r.text}`);
  } else {
    const mejla = !args.includes("--utan-mejl");
    const r = await korTraderaSvar({ mejla, endast: varde("--trad") });
    console.log(r.nya.length ? `\n${brevText(r.nya)}\n` : "Inga nya förslag.");
    if (r.hoppade.length) console.log(`Hoppade över:\n  ${r.hoppade.map((h) => `${h.tradId}: ${h.skal}`).join("\n  ")}`);
    if (r.fel.length) console.log(`Fel:\n  ${r.fel.join("\n  ")}`);
    console.log(mejla && r.nya.length ? "Förslagen är mejlade." : "");
  }
} catch (err) {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}

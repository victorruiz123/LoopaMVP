/**
 * Säljarnas statistikbrev, från terminalen.
 *
 *   npm run statistik:brev                 förhandsgranskar: skriver breven här, skickar inget
 *   npm run statistik:brev -- --prov=du@example.se
 *                                          skickar ETT riktigt brev, byggt av en riktig säljares
 *                                          möbler, till adressen. Ingen kund får något, inget bokförs.
 *   npm run statistik:brev -- --skicka     skickar till dem som är skyldiga ett brev (takt + klockslag + startdag)
 *   npm run statistik:brev -- --skicka --tvinga
 *                                          skickar till alla nu, oavsett takt och klockslag
 *
 * På servern, som bara har server/node_modules: cd /opt/loopa/server && npm run statistik:brev
 * (samma flaggor efter --).
 *
 * Breven byggs ur senaste statistiksvepet; kör `npm run statistik:svep` först för färska siffror.
 * Vart de går styrs av EMAIL_PROVIDER (file = /outbox, smtp/gmail = på riktigt). Se statistikBrev.ts.
 */

try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {
  // Variablerna kan lika gärna komma ur skalet.
}

const skicka = process.argv.includes("--skicka");
const tvinga = process.argv.includes("--tvinga");
const provTill = process.argv.find((a) => a.startsWith("--prov="))?.slice("--prov=".length).trim() || undefined;
const { skickaStatistikBrev } = await import("./statistikBrev.js");
const { sender } = await import("./notify/outbox.js");

const visa = (l: { to: string; subject: string; body: string }) =>
  console.log(`\n================================================\nTill: ${l.to}\nÄmne: ${l.subject}\n\n${l.body}`);

const r = await skickaStatistikBrev({
  tvinga: tvinga || !skicka || !!provTill,
  provTill,
  forhandsgranska: skicka && !provTill ? undefined : visa,
});
for (const v of r.varningar ?? []) console.warn(`\n⚠ ${v}`);
const skickat = skicka || provTill;
console.log(`\n${r.detalj}${skickat ? ` (e-post: ${sender().name})` : " Inget skickades — lägg till --skicka eller --prov=adress."}`);
process.exit(r.fel > 0 ? 1 : 0);

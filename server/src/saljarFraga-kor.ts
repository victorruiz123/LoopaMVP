/**
 * Provmejl för "Finns möbeln kvar?" (saljarFraga.ts). Inga säljare, möbler eller annonser berörs.
 *
 *   npm run saljar:fraga -- --prov <e-post>
 */
try {
  process.loadEnvFile(new URL("../.env", import.meta.url).pathname);
} catch {}

const { skickaProv } = await import("./saljarFraga.js");
const i = process.argv.indexOf("--prov");
const to = i >= 0 ? process.argv[i + 1] : undefined;
if (!to?.includes("@")) {
  console.error("Ange mottagaren: npm run saljar:fraga -- --prov <e-post>");
  process.exitCode = 1;
} else {
  await skickaProv(to);
  console.log(`Provmejlet är skickat till ${to} (EMAIL_PROVIDER=${process.env.EMAIL_PROVIDER ?? "file"}).`);
}

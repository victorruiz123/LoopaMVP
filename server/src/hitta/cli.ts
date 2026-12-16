/**
 * Kör köpsökningens källsteg från terminalen: alla marknadsplatser → sållning → kandidatlista.
 * Ingen AI i det här steget, så det kostar ingenting.
 *
 *   npm run hitta -- --q "grön sammetssoffa" --max 5000
 *   npm run hitta -- --q "iittala kastehelmi" --brand iittala --kw "glas,skål" --exclude "defekt,sprucken"
 *   npm run hitta -- --q "soffa" --max 5000 --record soffa-1     spara källsvaren som testdata
 *   npm run hitta -- --replay soffa-1 --max 4000                  kör om sållningen utan nätet
 *   npm run hitta -- --q "eames stol" --ai --max 5000             hela flödet med AI (kostar, tak enligt HITTA_BUDGET_SEK)
 *   npm run hitta -- --replay eames-stol --ai --img bild1.jpg     AI-stegen mot inspelade annonser (källorna kostar inget)
 *
 * INSPELNINGEN sparar bara annonsernas uppgifter och bildadresser, aldrig själva bilderna: Traderas
 * villkor säger att bilder länkas och inte lagras. Den ligger i server/data/hitta/fixtures, som inte
 * hör hemma i git (annonsdata från tredje part).
 */

import fs from "node:fs";
import path from "node:path";
import { ALL_SOURCES, runSources } from "./sources/index.js";
import { prefilter } from "./prefilter.js";
import { budgetSek, dataDir, spentSek } from "./budget.js";
import { emptySpec, type BuySpec, type Listing, type SourceAdapter, type SourceReport } from "./types.js";
import { hitta, HittaInputError } from "./search.js";
import type { AiImage } from "./ai/model.js";

try {
  process.loadEnvFile(new URL("../../.env", import.meta.url));
} catch {
  /* ingen .env: källor utan nycklar visas som ej anslutna */
}

const args = process.argv.slice(2);
const flag = (name: string): string | null => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};
const list = (name: string): string[] =>
  (flag(name) ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const num = (name: string): number | null => {
  const v = flag(name);
  return v !== null && Number.isFinite(Number(v)) ? Number(v) : null;
};

interface Fixture {
  recordedAt: string;
  spec: BuySpec;
  listings: Listing[];
  reports: SourceReport[];
}

const fixturePath = (name: string) => path.join(dataDir(), "fixtures", `${name.replace(/[^\w-]/g, "_")}.json`);

function specFromFlags(base: BuySpec): BuySpec {
  const spec = { ...base };
  const q = flag("q");
  if (q) spec.query = q;
  if (flag("brand")) spec.brands = list("brand");
  if (flag("model")) spec.models = list("model");
  if (flag("kw")) spec.keywords = list("kw");
  if (flag("phrases")) spec.searchPhrases = list("phrases");
  if (flag("exclude")) spec.excludeWords = list("exclude");
  if (flag("region")) spec.regions = list("region");
  if (flag("min")) spec.minPriceSek = num("min");
  if (flag("max")) spec.maxPriceSek = num("max");
  return spec;
}

const MIME: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };

function readImages(): AiImage[] {
  return list("img").map((p) => {
    const mimeType = MIME[path.extname(p).toLowerCase()];
    if (!mimeType) throw new Error(`--img: ${p} är inte jpg, png eller webp`);
    return { mimeType, base64: fs.readFileSync(p).toString("base64") };
  });
}

/** Hela flödet med AI. Det här steget kostar pengar (taket i budget.ts gäller) — se budgetraden sist. */
async function runAi(): Promise<void> {
  const replay = flag("replay");
  let sources: SourceAdapter[] | undefined;
  if (replay) {
    const fx = JSON.parse(fs.readFileSync(fixturePath(replay), "utf8")) as Fixture;
    sources = [{ id: "loopa", label: "Inspelning", missing: () => null, search: async () => fx.listings }];
    console.log(`Annonserna spelas upp ur "${replay}" — inga anrop till marknadsplatserna.\n`);
  }
  const base = flag("q") ?? "";
  const result = await hitta(
    { text: base, images: readImages(), minPriceSek: num("min"), maxPriceSek: num("max"), regions: list("region") },
    {
      sources,
      onStep: (s) => console.log(`  ${s.ok ? "✔" : "✘"} ${s.id.padEnd(16)} ${String(s.ms).padStart(6)} ms  ${s.costSek.toFixed(3)} kr  ${s.note ?? ""}`),
    },
  );
  console.log(`\nFÖRSTOD: ${result.wanted}`);
  console.log(`FRASER:  ${(result.spec.searchPhrases ?? []).join(" | ") || "–"}   märke: ${result.spec.brands.join(", ") || "–"}   modell: ${result.spec.models.join(", ") || "–"}`);
  if (result.clarification) console.log(`FRÅGA:   ${result.clarification}`);
  console.log(`\nKÄLLOR`);
  for (const r of result.sources) console.log(`  ${r.status === "ok" ? "✔" : "–"} ${r.label.padEnd(18)} ${r.status === "ok" ? `${r.count} annonser` : r.note}`);
  console.log(`\n${result.totalListings} annonser → ${result.stats?.kept ?? 0} efter sållning → ${result.reviewed} bildgranskade`);
  for (const d of result.degraded) console.log(`  ⚠ ${d}`);

  console.log(result.nothingGoodYet && result.picks.length === 0 ? "\nINGET BRA ÄNNU" : "\nFÖRSLAG");
  for (const p of result.picks) {
    const l = p.listing;
    console.log(`\n  ${p.rank}. ${l.title}`);
    console.log(`     ${l.priceSek === null ? "pris saknas" : `${l.priceSek} kr`} · ${l.source} · ${l.location ?? "okänd ort"}${p.verdict ? ` · ${p.verdict}` : ""}${p.condition && p.condition !== "okant" ? ` · skick: ${p.condition}` : ""}`);
    console.log(`     ${p.motivation}${p.aiMotivation ? "" : "  (kodens egen sammanställning)"}`);
    if (p.caveat) console.log(`     Kolla: ${p.caveat}`);
    if (p.redFlags.length) console.log(`     Varning: ${p.redFlags.join("; ")}`);
    console.log(`     ${l.url}`);
  }
  if (result.summary) console.log(`\n${result.summary}`);
  console.log(`\nDen här sökningen kostade ${result.costSek.toFixed(2)} kr i AI (${(result.ms / 1000).toFixed(1)} s).`);
  console.log(`AI-budget: ${spentSek().toFixed(2)} av ${budgetSek()} kr använda.`);
}

async function main() {
  if (args.includes("--ai")) {
    try {
      return await runAi();
    } catch (err) {
      if (err instanceof HittaInputError) {
        console.error(err.message);
        process.exit(1);
      }
      throw err;
    }
  }
  const replay = flag("replay");
  let listings: Listing[];
  let reports: SourceReport[];
  let spec: BuySpec;

  if (replay) {
    const fx = JSON.parse(fs.readFileSync(fixturePath(replay), "utf8")) as Fixture;
    spec = specFromFlags(fx.spec);
    listings = fx.listings;
    reports = fx.reports;
    console.log(`Uppspelning av "${replay}" (inspelad ${fx.recordedAt}) — inga anrop till marknadsplatserna.\n`);
  } else {
    spec = specFromFlags(emptySpec());
    if (!spec.query && !spec.brands.length && !spec.models.length) {
      console.error('Ange minst --q "vad du söker". Se överst i filen för flaggor.');
      process.exit(1);
    }
    const run = await runSources(spec, ALL_SOURCES);
    listings = run.listings;
    reports = run.reports;
    const rec = flag("record");
    if (rec) {
      fs.mkdirSync(path.dirname(fixturePath(rec)), { recursive: true });
      const fx: Fixture = { recordedAt: new Date().toISOString(), spec, listings: listings.filter((l) => !l.source.startsWith("facebook")), reports };
      fs.writeFileSync(fixturePath(rec), JSON.stringify(fx, null, 2));
      console.log(`Sparade ${listings.length} annonser som "${rec}".\n`);
    }
  }

  console.log("KÄLLOR");
  for (const r of reports) {
    const mark = r.status === "ok" ? "✔" : r.status === "ej_ansluten" ? "–" : "✘";
    const what = r.status === "ok" ? `${r.count} annonser (${r.ms} ms)` : `${r.status.replace("_", " ")}: ${r.note}`;
    console.log(`  ${mark} ${r.label.padEnd(18)} ${what}`);
  }

  const { candidates, stats } = prefilter(listings, spec, { limit: num("limit") ?? 150 });
  console.log(
    `\nSÅLLNING  ${stats.considered} annonser → ${stats.kept} kvar` +
      `  (slut ${stats.ended}, över pris ${stats.overPrice}, fel ort ${stats.wrongRegion}, uteslutna ord ${stats.excluded}, dubbletter ${stats.duplicates}, ingen träff ${stats.noMatch})`,
  );

  const show = num("show") ?? 15;
  console.log(`\nTOPP ${Math.min(show, candidates.length)}`);
  candidates.slice(0, show).forEach((c, i) => {
    const l = c.listing;
    const price = l.priceSek === null ? "pris saknas" : `${l.priceSek} kr`;
    console.log(`  ${String(i + 1).padStart(2)}. [${c.score.toFixed(2)}] ${l.source} · ${price} · ${l.title}`);
    console.log(`      träff: ${c.matched.join(", ") || "–"}   ${l.url}`);
  });

  console.log(`\nAI-budget: ${spentSek().toFixed(2)} av ${budgetSek()} kr använda (det här steget kostar 0 kr).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

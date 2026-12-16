// Kör en katalog med foton genom skickanalysen, och mät den.
//
//   npm run photo:run -- ./mina-foton/soffa-1 --brand IKEA --model Söderhamn --runs 3 --out ./mat/soffa-1-foton.json
//   npm run photo:run -- ./mina-foton/soffa-1 --runs 3 --truth ./mina-foton/soffa-1/facit.json
//   npm run photo:run -- --compare ./mat/soffa-1-film.json ./mat/soffa-1-foton.json
//
// VARFÖR DET FINNS. Servern bryr sig inte om var bilderna kommer ifrån, så att byta film mot foton ändrar
// inget i koden — men det säger ingenting om huruvida besiktningen blir LIKA BRA. Det avgörs bara genom att
// köra samma möbel på båda sätten och jämföra, med bruset mätt (en skillnad mindre än bruset är ingen
// skillnad). Det här är foto-halvan av den mätningen; film-halvan är `npm run fixture:add`.
//
// FILNAMN. `01-cover.jpg`, `02-front.jpg`, `03-left.jpg`, `04-back.jpg`, `05-right.jpg`, `06-top.jpg`,
// `07-closeup.jpg`, `08-extra.jpg` — samma etiketter som fotoguiden sätter, se stationFromFilename.
// Bilderna skalas som appen gör (längsta sidan 2048 px, JPEG 0,85) innan de skickas.
//
// ┌ GEMINI-CACHEN. Den nycklas på modell, prompt och BILDBYTES. Skickas samma foton igen svarar den från
// │ disk — i princip noll brus och noll kostnad, och alltså ingen mätning. `--fresh-cache` ändrar JPEG-
// │ kvaliteten med ett steg per körning, så att bytes (och cache-nyckeln) blir olika medan bilderna ser likadana
// │ ut. Det är en svag förändring av indata; ska bruset mätas exakt, starta servern med en egen
// └ LOOPA_GEMINI_CACHE_DIR per körning i stället.
//
// Kräver att servern körs (`npm run server:dev`, port 8799) och CONDITION_SERVICE_KEY i miljön — samma som
// compareFrames. Skickbedömningen kostar riktiga Gemini-anrop.

import { createRequire } from "node:module";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { invalidity, jobState, waitForJob } from "./compareFrames.js";
import {
  activeFindings,
  compareSets,
  scoreAgainstTruth,
  stationFromFilename,
  summariseRun,
  summariseSet,
  type RunSummary,
  type SetSummary,
  type TruthEntry,
} from "./photoRunLib.js";

// sharp ligger i server/node_modules och det här körs från roten — samma upplösning som övriga tester.
const sharp = createRequire(new URL("../server/src/imageIngest.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");

const BASE = "http://localhost:8799";
const AUTH = { "x-api-key": process.env.CONDITION_SERVICE_KEY ?? "" };
const CLIENT_LONG_EDGE = 2048;
const CLIENT_QUALITY = 85;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name: string): boolean => args.includes(`--${name}`);

// ─── --compare a.json b.json ─────────────────────────────────────────────────

interface SavedSet {
  label: string;
  runs: RunSummary[];
}

function fmt(n: number | null, digits = 1): string {
  return n === null ? "-" : n.toFixed(digits);
}

function printSet(label: string, s: SetSummary): void {
  console.log(`  ${label}`);
  console.log(`    körningar:      ${s.validRuns} giltiga av ${s.runs}`);
  console.log(`    betyg:          ${s.grades.join(", ") || "-"}`);
  console.log(`    fynd (medel):   ${fmt(s.meanFindings)}   varav enbildsfynd ${fmt(s.meanSingleImage)} · dold yta ${fmt(s.meanHiddenSurface)}`);
  console.log(`    brus (Jaccard): ${fmt(s.noise, 2)}   (1,00 = identiska fyndlistor mellan körningarna)`);
  console.log(`    mediantid:      ${s.medianMs === null ? "-" : `${(s.medianMs / 1000).toFixed(1)} s`}`);
}

if (has("compare")) {
  const [fa, fb] = args.filter((a) => a.endsWith(".json"));
  if (!fa || !fb) {
    console.error("Använd: --compare <film.json> <foton.json>");
    process.exit(1);
  }
  const A: SavedSet = JSON.parse(readFileSync(fa, "utf-8"));
  const B: SavedSet = JSON.parse(readFileSync(fb, "utf-8"));
  const c = compareSets(A.runs, B.runs);
  console.log("");
  printSet(A.label, summariseSet(A.runs));
  printSet(B.label, summariseSet(B.runs));
  console.log(`\n  Överlapp i konsensusfynd: ${fmt(c.overlap, 2)}`);
  console.log(`  Skillnad i antal fynd (B − A): ${fmt(c.findingsDelta)}  ${c.beyondNoise === null ? "(bruset kan inte bedömas: ≥2 giltiga körningar per sida krävs)" : c.beyondNoise ? "— MER än bruset förklarar" : "— inom bruset"}`);
  for (const k of c.onlyInA) console.log(`    bara i ${A.label}: ${k}`);
  for (const k of c.onlyInB) console.log(`    bara i ${B.label}: ${k}`);
  process.exit(0);
}

// ─── Köra en katalog ─────────────────────────────────────────────────────────

/** Flaggor som tar ett värde — det som står efter dem är inte katalogen. */
const VALUE_FLAGS = new Set(["--brand", "--model", "--runs", "--out", "--truth", "--label"]);
const dir = args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(args[i - 1] ?? ""));
if (!dir) {
  console.error("Använd: npm run photo:run -- <katalog med foton> [--brand X] [--model Y] [--runs N] [--out fil.json] [--truth facit.json] [--fresh-cache] [--label namn]");
  process.exit(1);
}
if (!process.env.CONDITION_SERVICE_KEY) {
  console.error("CONDITION_SERVICE_KEY saknas i miljön — servern släpper inte in mätharnesset utan den.");
  process.exit(1);
}

const files = readdirSync(dir)
  .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
  .sort();
if (files.length === 0) {
  console.error(`Inga bilder i ${dir}.`);
  process.exit(1);
}

const runs = Math.max(1, Number(flag("runs") ?? 1));
const label = flag("label") ?? path.basename(path.resolve(dir));
const truth: TruthEntry[] = flag("truth") ? JSON.parse(readFileSync(flag("truth")!, "utf-8")) : [];

/** Som klienten: längsta sidan 2048 px, JPEG. Rotationen bakas in (EXIF) så att bilden är upprätt som i appen. */
async function prepare(file: string, quality: number): Promise<string> {
  const buf = await sharp(path.join(dir, file))
    .rotate()
    .resize({ width: CLIENT_LONG_EDGE, height: CLIENT_LONG_EDGE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality })
    .toBuffer();
  return `data:image/jpeg;base64,${buf.toString("base64")}`;
}

console.log(`\n${label}: ${files.length} bilder, ${runs} körning${runs > 1 ? "ar" : ""}`);
for (const f of files) {
  const s = stationFromFilename(f);
  console.log(`  ${f.padEnd(28)} → ${s.label ?? "(ingen etikett)"}${s.role ? "  [omslag]" : ""}`);
}
if (runs > 1 && !has("fresh-cache")) {
  console.log("\n  ⚠ Samma bilder skickas flera gånger: Gemini-cachen svarar från disk och bruset blir ~0. Använd --fresh-cache eller se rubriken i filen.");
}

const summaries: RunSummary[] = [];
for (let run = 1; run <= runs; run++) {
  const quality = has("fresh-cache") ? CLIENT_QUALITY - (run - 1) : CLIENT_QUALITY;
  const images = [];
  for (const f of files) {
    const s = stationFromFilename(f);
    images.push({ dataUrl: await prepare(f, quality), viewLabel: s.label, source: "manual" as const, ...(s.role ? { role: s.role } : {}) });
  }
  const started = Date.now();
  const res = await fetch(`${BASE}/api/jobs`, {
    method: "POST",
    headers: { "content-type": "application/json", ...AUTH },
    body: JSON.stringify({ images, brand: flag("brand") ?? null, model: flag("model") ?? null }),
  });
  const created = (await res.json()) as { jobId?: string; error?: string; code?: string; dropped?: number };
  if (!res.ok || !created.jobId) {
    console.error(`  körning ${run}: servern avvisade uppladdningen (${res.status}): ${created.error ?? "okänt fel"}${created.code ? ` [${created.code}]` : ""}`);
    process.exit(1);
  }
  const result = await waitForJob(created.jobId);
  const ms = Date.now() - started;
  const state = await jobState(created.jobId);
  const why = result ? null : invalidity({ progress: state.progress, error: state.error }) ?? "ingen resultat inom tidsgränsen";
  const s = summariseRun(run, created.jobId, ms, result, why);
  summaries.push(s);
  console.log(
    `  körning ${run}: ${s.valid ? `betyg ${s.grade} · ${s.findings} fynd (${s.singleImage} i en enda bild, ${s.hiddenSurface} dold yta) · täckning ${s.coverage} · ${(ms / 1000).toFixed(1)} s` : `OGILTIG — ${why}`}${created.dropped ? `  [${created.dropped} bilder följde inte med]` : ""}`,
  );
  if (result && truth.length) {
    const score = scoreAgainstTruth(activeFindings(result), truth);
    console.log(`           facit: ${score.matched}/${score.truthCount} kända skador hittade (recall ${fmt((score.recall ?? 0) * 100, 0)} %) · ${score.unmatchedFindings} fynd utan motsvarighet i facit${score.missed.length ? ` · missade: ${score.missed.map((m) => m.part).join(", ")}` : ""}`);
  }
}

console.log("");
printSet(label, summariseSet(summaries));

if (flag("out")) {
  writeFileSync(flag("out")!, `${JSON.stringify({ label, runs: summaries } satisfies SavedSet, null, 2)}\n`, "utf-8");
  console.log(`\n  Sparat: ${flag("out")}  (jämför mot en annan uppsättning med --compare)`);
}

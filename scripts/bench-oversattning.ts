/**
 * Översättningen av AI-lägets identifieringssvar till kort: tid och utfall, före och efter det smalare schemat (externalIdentify.ts, `oversattning`).
 *
 * Spelar upp de SPARADE svaren i server/data/serpapi-log (LOOPA_SERPAPI_LOG=1 sparar dem) genom structureExternalAnswer, i tre lägen:
 *   förut    hela specschemat (som före 2026-12-08), tänkande "low"
 *   nu       bara förslagens fält, tänkande "low" (driften)
 *   minimal  bara förslagens fält, tänkande "minimal" (prov, inte i drift)
 * och jämför korten mot det första "förut"-varvet: förslag 1, de övriga förslagen i ordning, säkerheten, möbeltypen. Med --varv 2 eller fler syns också hur mycket
 * "förut" skiljer sig från sig självt (modellen är inte deterministisk), vilket är golvet att jämföra mot.
 *
 * KOSTAR: ett Gemini-anrop per svar, läge och varv (≈0,006 USD styck, inget sökande). Åtta svar, tre lägen, ett varv ≈ 0,15 USD.
 *
 *   npx tsx scripts/bench-oversattning.ts                    # alla sparade svar, alla lägen, ett varv
 *   npx tsx scripts/bench-oversattning.ts --varv 2 --lagen forut,nu
 *   npx tsx scripts/bench-oversattning.ts --antal 3
 *   npx tsx scripts/bench-oversattning.ts --torr             # inga anrop: visa bara svaren som skulle spelas upp
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Nyckeln läses av servern som vanligt; skriptet rör inte filen själv.
if (!process.argv.includes("--torr")) {
  try {
    process.loadEnvFile(path.join(rot, "server", ".env"));
  } catch {
    /* utan fil: miljön får räcka */
  }
}

const { structureExternalAnswer } = await import("../server/src/externalIdentify.js");
const { answerText, collectLinks, referenceSection } = await import("../server/src/serpapi/render.js");

function flagga(namn: string): string | null {
  const i = process.argv.indexOf(`--${namn}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

type Lage = "forut" | "nu" | "minimal";
const LAGEN: Record<Lage, { helSpec?: boolean; thinkingLevel?: "minimal" | "low" }> = {
  forut: { helSpec: true },
  nu: {},
  minimal: { thinkingLevel: "minimal" },
};
const lagen = (flagga("lagen") ?? "forut,nu,minimal").split(",").map((s) => s.trim()) as Lage[];
const varv = Math.max(1, Number(flagga("varv") ?? 1));
const antal = Number(flagga("antal") ?? 1000);

const loggDir = path.join(rot, "server", "data", "serpapi-log");
if (!fs.existsSync(loggDir)) {
  console.error(`Inga sparade svar i ${loggDir}. Kör servern med LOOPA_SERPAPI_LOG=1 och gör några uppladdningar först.`);
  process.exit(1);
}

/** Märket ur frågan: "Stolen på dessa bilder är från IKEA. Ge 4 …" eller "Denna möbel är av varumärket X. Ge 4 …". */
const marke = (q: string): string => (/är från (.+?)\. Ge \d/.exec(q) ?? /av varumärket (.+?)\. Ge \d/.exec(q))?.[1]?.trim() ?? "";

const svar = fs
  .readdirSync(loggDir)
  .map((d) => path.join(loggDir, d, "01-identifiering.json"))
  .filter((f) => fs.existsSync(f))
  .map((f) => JSON.parse(fs.readFileSync(f, "utf8")) as { params: { q: string }; response: Record<string, unknown> | null })
  .filter((j) => j.response)
  .slice(0, antal)
  .map((j, i) => {
    const resp = j.response!;
    const text = answerText(resp);
    const sources = referenceSection(resp);
    // Samma text och länkar som webben skickar till servern (aimode.ts: withSources och collectLinks).
    return { nr: i + 1, brand: marke(j.params.q), answer: sources ? `${text}\n\n${sources}` : text, links: collectLinks(resp, text).slice(0, 60) };
  });

interface Kort {
  forslag: string[];
  sakerhet: string[];
  typ: string | null;
  ms: number;
  usd: number;
}
const kortet = (s: Awaited<ReturnType<typeof structureExternalAnswer>>): Kort => {
  const id = (s.spec.identity ?? {}) as { category?: unknown };
  return {
    forslag: [s.model, ...s.alternatives.map((a) => a.model)],
    sakerhet: [s.confidence, ...s.alternatives.map((a) => a.confidence)],
    typ: typeof id.category === "string" ? id.category : null,
    ms: s.latencyMs,
    usd: s.costUsd,
  };
};
const lika = (a: Kort, b: Kort) => ({
  forsta: a.forslag[0]?.toLowerCase() === b.forslag[0]?.toLowerCase(),
  ordning: a.forslag.join("|").toLowerCase() === b.forslag.join("|").toLowerCase(),
  sakerhet: a.sakerhet.join("|") === b.sakerhet.join("|"),
  typ: (a.typ ?? "") === (b.typ ?? ""),
});

console.log(`${svar.length} sparade svar, lägen: ${lagen.join(", ")}, ${varv} varv. ${svar.length * lagen.length * varv} anrop.\n`);
// --torr: visa bara vad som skulle skickas, utan ett enda anrop.
if (process.argv.includes("--torr")) {
  for (const s of svar) console.log(`#${s.nr} märke "${s.brand}", svar ${s.answer.length} tecken, ${s.links.length} länkar, måttavsnitt: ${/MÅTT OCH MATERIAL/i.test(s.answer) ? "ja" : "nej"}`);
  process.exit(0);
}
const utfall: Record<string, Array<{ nr: number; k: Kort }>> = {};
const facit = new Map<number, Kort>();

for (const s of svar) {
  for (let v = 1; v <= varv; v++) {
    for (const lage of lagen) {
      try {
        const k = kortet(await structureExternalAnswer(s.answer, s.links, s.brand, LAGEN[lage]));
        (utfall[lage] ??= []).push({ nr: s.nr, k });
        if (lage === "forut" && !facit.has(s.nr)) {
          facit.set(s.nr, k);
          console.log(`#${s.nr} ${s.brand}: ${k.forslag.join(", ")} (${k.sakerhet.join("/")}, ${k.typ ?? "ingen typ"})`);
        }
        const f = facit.get(s.nr);
        const l = f && f !== k ? lika(k, f) : null;
        console.log(
          `   ${lage.padEnd(8)} varv ${v}: ${String(k.ms).padStart(6)} ms  $${k.usd.toFixed(4)}` +
            (l ? `  förslag1=${l.forsta ? "lika" : "OLIKA"} ordning=${l.ordning ? "lika" : "OLIKA"} säkerhet=${l.sakerhet ? "lika" : "OLIKA"} typ=${l.typ ? "lika" : "OLIKA"}` : "") +
            (l && !l.ordning ? `  → ${k.forslag.join(", ")}` : ""),
        );
      } catch (err) {
        console.log(`   ${lage.padEnd(8)} varv ${v}: FÖLL — ${err instanceof Error ? err.message.slice(0, 120) : err}`);
      }
    }
  }
}

const median = (xs: number[]) => {
  const t = [...xs].sort((a, b) => a - b);
  return t.length ? t[Math.floor(t.length / 2)] : 0;
};
console.log("\nSammanfattning, jämfört med första förut-varvet för samma svar (förut-raden med --varv 2+ visar modellens eget brus):");
for (const lage of lagen) {
  const rader = utfall[lage] ?? [];
  const jamforda = rader.flatMap(({ nr, k }) => {
    const f = facit.get(nr);
    return f && f !== k ? [lika(k, f)] : [];
  });
  const andel = (nyckel: keyof ReturnType<typeof lika>) => (jamforda.length ? `${jamforda.filter((l) => l[nyckel]).length}/${jamforda.length}` : "–");
  console.log(
    `  ${lage.padEnd(8)} median ${String(median(rader.map((r) => r.k.ms))).padStart(6)} ms över ${rader.length} anrop  ` +
      `förslag 1 lika ${andel("forsta")}, ordning lika ${andel("ordning")}, säkerhet lika ${andel("sakerhet")}, typ lika ${andel("typ")}`,
  );
}

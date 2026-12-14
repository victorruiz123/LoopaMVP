// Ren logik bakom tests/photoRun.ts: ingen nätverksanvändning och inga filer, så den går att testa.
//
// Frågan photoRun besvarar är: "ger foton ur fotoguiden en lika bra skickbedömning som den gamla filmen?".
// Det går inte att avgöra med ett jobb. Tre saker behövs som det här biblioteket räknar fram:
//
//   1. BRUSET — samma foton, flera körningar. Gemini svarar inte identiskt två gånger, och en skillnad
//      mindre än bruset är ingen skillnad (samma resonemang som tests/compareFrames.ts).
//   2. ÖVERLAPPET — vilka fynd som finns i båda av två uppsättningar körningar, och vilka som bara finns i en.
//   3. FACIT — när en människa har listat de skador som faktiskt finns: hur många hittades, hur många
//      fynd var falsklarm.

import type { ConditionResult, Damage } from "../server/src/types.js";

// ─── Filnamn → etikett ───────────────────────────────────────────────────────

export interface Station {
  label: string | null;
  role?: "cover";
}

/**
 * Filerna heter `01-cover.jpg`, `02-front.jpg` … och får samma etiketter som fotoguiden sätter
 * (web/src/lib/photoStations.ts). Etiketten följer med in i besiktningsprompten ("Bild 2: foto (Vänster
 * sida)"), så ett harnesk som hittar på egna etiketter mäter något annat än appen skickar.
 *
 * Både engelska och svenska namn går bra. Ett okänt namn ger en bild UTAN etikett — det är också vad appen
 * skickar för en uppladdad bild som inte hör till ett steg.
 */
const STATIONS: Array<[string[], Station]> = [
  [["cover", "omslag", "omslagsbild"], { label: "Omslagsbild", role: "cover" }],
  [["front", "fram", "framifran", "framifrån"], { label: "Framifrån" }],
  [["left", "vanster", "vänster"], { label: "Vänster sida" }],
  [["back", "bak", "bakifran", "bakifrån", "baksida", "baksidan"], { label: "Bakifrån" }],
  [["right", "hoger", "höger"], { label: "Höger sida" }],
  [["top", "topp", "ovanifran", "ovanifrån"], { label: "Ovanifrån" }],
  [["closeup", "close", "narbild", "närbild"], { label: "Närbild" }],
  [["extra"], { label: "Extra bild" }],
];

export function stationFromFilename(file: string): Station {
  const stem = file
    .replace(/^.*[\\/]/, "")
    .replace(/\.[a-z0-9]+$/i, "")
    .toLowerCase()
    // "01-cover", "2_front", "03 left" → "cover", "front", "left"; "closeup-2" → "closeup"
    .replace(/^\d+[\s._-]*/, "")
    .replace(/[\s._-]*\d+$/, "");
  const hit = STATIONS.find(([names]) => names.includes(stem));
  return hit ? { ...hit[1] } : { label: null };
}

// ─── Fynd ────────────────────────────────────────────────────────────────────

/** Ett fynds identitet över körningar. Id:n är slumpade per körning, så de duger inte. */
export function findingKey(d: Damage): string {
  return `${d.type}|${d.part}|${d.semanticLocation}`.toLowerCase();
}

/** Fynden säljaren ser: inte avvisade, varken av granskningen eller av säljaren. */
export function activeFindings(result: ConditionResult | null | undefined): Damage[] {
  return (result?.damages ?? []).filter((d) => d.sellerAction !== "rejected" && d.verification !== "REJECTED");
}

/** Ett fynd som bara EN bild visar. Med glesa foton är det här det som riskerar att missas. */
export function isSingleImage(d: Damage): boolean {
  return new Set(d.evidence.map((e) => e.imageId)).size <= 1;
}

const HIDDEN_SURFACE = /(bak|rygg|under|nedre|insida|baksid|undersid)/i;
export function isHiddenSurface(d: Damage): boolean {
  return HIDDEN_SURFACE.test(`${d.part} ${d.semanticLocation}`);
}

// ─── En körning och en uppsättning körningar ─────────────────────────────────

export interface RunSummary {
  run: number;
  jobId: string;
  ms: number;
  /** Null för en körning som föll (503, timeout) — den ska aldrig räknas med i en jämförelse. */
  grade: string | null;
  coverage: string | null;
  findings: number;
  keys: string[];
  singleImage: number;
  hiddenSurface: number;
  valid: boolean;
  invalidReason: string | null;
}

export function summariseRun(
  run: number,
  jobId: string,
  ms: number,
  result: ConditionResult | null,
  invalidReason: string | null,
): RunSummary {
  const found = activeFindings(result);
  return {
    run,
    jobId,
    ms,
    grade: result?.grade?.grade ?? null,
    coverage: result?.coverage ?? null,
    findings: found.length,
    keys: [...new Set(found.map(findingKey))].sort(),
    singleImage: found.filter(isSingleImage).length,
    hiddenSurface: found.filter(isHiddenSurface).length,
    valid: result !== null && invalidReason === null,
    invalidReason,
  };
}

/** Jaccard-likhet: andelen gemensamma av alla olika. Två tomma mängder är identiska. */
export function jaccard(a: Iterable<string>, b: Iterable<string>): number {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 && B.size === 0) return 1;
  let both = 0;
  for (const x of A) if (B.has(x)) both++;
  return both / (A.size + B.size - both);
}

/** Medelvärdet av Jaccard över alla par av GILTIGA körningar — bruset. Null med färre än två. */
export function noise(runs: RunSummary[]): number | null {
  const ok = runs.filter((r) => r.valid);
  if (ok.length < 2) return null;
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < ok.length; i++) {
    for (let j = i + 1; j < ok.length; j++) {
      sum += jaccard(ok[i].keys, ok[j].keys);
      pairs++;
    }
  }
  return sum / pairs;
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export interface SetSummary {
  runs: number;
  validRuns: number;
  grades: string[];
  meanFindings: number | null;
  /** Fynd som fanns i MINST HÄLFTEN av de giltiga körningarna — det en säljare mest sannolikt får se. */
  consensusKeys: string[];
  noise: number | null;
  medianMs: number | null;
  meanSingleImage: number | null;
  meanHiddenSurface: number | null;
}

export function summariseSet(runs: RunSummary[]): SetSummary {
  const ok = runs.filter((r) => r.valid);
  const counts = new Map<string, number>();
  for (const r of ok) for (const k of r.keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  const mean = (f: (r: RunSummary) => number) => (ok.length ? ok.reduce((s, r) => s + f(r), 0) / ok.length : null);
  return {
    runs: runs.length,
    validRuns: ok.length,
    grades: ok.map((r) => r.grade ?? "-"),
    meanFindings: mean((r) => r.findings),
    consensusKeys: [...counts.entries()].filter(([, n]) => n >= ok.length / 2).map(([k]) => k).sort(),
    noise: noise(runs),
    medianMs: median(ok.map((r) => r.ms)),
    meanSingleImage: mean((r) => r.singleImage),
    meanHiddenSurface: mean((r) => r.hiddenSurface),
  };
}

export interface ArmComparison {
  /** Likheten mellan de två uppsättningarnas konsensusfynd. */
  overlap: number;
  onlyInA: string[];
  onlyInB: string[];
  /** Skillnaden i medelantal fynd, B minus A. */
  findingsDelta: number | null;
  /** Är skillnaden i antal fynd större än vad bruset förklarar? Null om bruset inte mätts. */
  beyondNoise: boolean | null;
}

/**
 * Två uppsättningar körningar, till exempel film (A) mot foton (B). En skillnad mindre än bruset är ingen
 * skillnad: `beyondNoise` säger om skillnaden i fyndantal är större än den största av de två uppsättningarnas
 * egen spridning, mätt som skillnaden mellan deras flest och minst fynd.
 */
export function compareSets(a: RunSummary[], b: RunSummary[]): ArmComparison {
  const A = summariseSet(a);
  const B = summariseSet(b);
  const setA = new Set(A.consensusKeys);
  const setB = new Set(B.consensusKeys);
  const spread = (runs: RunSummary[]): number | null => {
    const ok = runs.filter((r) => r.valid).map((r) => r.findings);
    return ok.length < 2 ? null : Math.max(...ok) - Math.min(...ok);
  };
  const delta = A.meanFindings !== null && B.meanFindings !== null ? B.meanFindings - A.meanFindings : null;
  const sa = spread(a);
  const sb = spread(b);
  const noiseSpread = sa === null || sb === null ? null : Math.max(sa, sb);
  return {
    overlap: jaccard(setA, setB),
    onlyInA: [...setA].filter((k) => !setB.has(k)).sort(),
    onlyInB: [...setB].filter((k) => !setA.has(k)).sort(),
    findingsDelta: delta,
    beyondNoise: delta === null || noiseSpread === null ? null : Math.abs(delta) > noiseSpread,
  };
}

// ─── Facit ───────────────────────────────────────────────────────────────────

/** En skada en människa har sett på möbeln. `type` kan utelämnas om det bara är platsen som är säker. */
export interface TruthEntry {
  /** Del av möbeln, till exempel "framben" — matchas mot fyndets `part` och `semanticLocation`. */
  part: string;
  type?: string;
}

export interface TruthScore {
  truthCount: number;
  matched: number;
  /** Andelen kända skador som hittades. Null utan facit. */
  recall: number | null;
  /** Fynd som inte motsvarar någon känd skada. Det är en UNDRE gräns på falsklarm: facit kan ha missat något verkligt. */
  unmatchedFindings: number;
  missed: TruthEntry[];
}

export function scoreAgainstTruth(findings: Damage[], truth: TruthEntry[]): TruthScore {
  const hits = (d: Damage, t: TruthEntry): boolean =>
    `${d.part} ${d.semanticLocation}`.toLowerCase().includes(t.part.toLowerCase()) && (!t.type || d.type === t.type);
  const missed = truth.filter((t) => !findings.some((d) => hits(d, t)));
  const unmatched = findings.filter((d) => !truth.some((t) => hits(d, t)));
  return {
    truthCount: truth.length,
    matched: truth.length - missed.length,
    recall: truth.length ? (truth.length - missed.length) / truth.length : null,
    unmatchedFindings: unmatched.length,
    missed,
  };
}

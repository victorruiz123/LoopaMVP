// ─── Prisförslaget i statistikbrevet, hela vägen ─────────────────────────────
//
// Säljaren trycker på knappen i mejlet → `besluta` med de RIKTIGA beroendena (jobblagret, prisstegen,
// butikslagret) → prisstegens riktiga veckovarv → Blocket-attrappen läggs om. Bara brevet till admin
// är utbytt. Samma uppsättning som blocketOmlaggning.test.ts.

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// En tappad bild väntas in i 15 s i drift; här räcker det med en kort stund.
process.env.BLOCKET_BILD_VANTA_MS = "2500";

process.env.LOOPA_JOBS_DIR = mkdtempSync(path.join(tmpdir(), "loopa-omlagg-jobs-"));
process.env.BUTIK_DATA_DIR = mkdtempSync(path.join(tmpdir(), "loopa-omlagg-butik-"));
process.env.BLOCKET_DATA_DIR = mkdtempSync(path.join(tmpdir(), "loopa-omlagg-data-"));
const SESSIONSFIL = path.join(process.env.BLOCKET_DATA_DIR, "blocket-session.json");
writeFileSync(SESSIONSFIL, JSON.stringify({ cookies: [], origins: [] }));
process.env.BLOCKET_SESSION = SESSIONSFIL;
process.env.BLOCKET_TA_BORT_ROBOT = "1";
process.env.BLOCKET_PUBLICERA = "1";
delete process.env.BLOCKET_SYNLIG;
delete process.env.TRADERA_APP_ID;
delete process.env.PRIS_OMLAGGNING;
process.env.STATISTIK_BREV_DIR = mkdtempSync(path.join(tmpdir(), "loopa-prisforslag-vag-"));
process.env.STATISTIK_BREV_HEMLIGHET = "provhemlighet";
process.env.LOOPA_PUBLIC_URL = "https://loopa.nu";
process.on("exit", () => {
  for (const d of [process.env.LOOPA_JOBS_DIR!, process.env.BUTIK_DATA_DIR!, process.env.BLOCKET_DATA_DIR!, process.env.STATISTIK_BREV_DIR!]) rmSync(d, { recursive: true, force: true });
});

const { startaAttrapp } = await import("./blocketAttrapp.js");
const { skrivJobb } = await import("./facebookFixtur.js");
const { nyttKanalPris, tickPriceLadders } = await import("../server/src/priceLadder.js");
const { getJob, persist } = await import("../server/src/jobStore.js");
import type { Attrapp, AttrappOptions } from "./blocketAttrapp.js";
import type { ConditionJob } from "../server/src/types.js";
import type { KanalPrisLage } from "../server/src/priceLadder.js";
const pris = await import("../server/src/statistikBrevPris.js");

const RUBRIK = "Sweef Cloud 3-sits soffa i grå sammet";
const GAMMALT_ID = "21946768";
const FRAKT = 600;
const WEEK = 7 * 24 * 60 * 60 * 1000;
const DAG = 24 * 60 * 60 * 1000;
let lopnummer = 0;

const skapade: ConditionJob[] = [];
let attrapp: Attrapp | null = null;
afterEach(async () => {
  for (const j of skapade) {
    j.removedAt = new Date().toISOString();
    await persist(j);
  }
  skapade.length = 0;
  await attrapp?.stang();
  attrapp = null;
});

/** Ett jobb vars Blocket-annons ligger uppe på 2 400 kr + frakt, med nästa sänkning `omDagar` bort. */
async function upplagt(omDagar: number, attrappOpts: AttrappOptions = {}): Promise<{ job: ConditionJob; attrapp: Attrapp }> {
  attrapp = await startaAttrapp({ annonser: [{ id: GAMMALT_ID, rubrik: RUBRIK, pris: 2400 + FRAKT }], ...attrappOpts });
  process.env.BLOCKET_BAS_URL = attrapp.bas;
  const nu = Date.now();
  lopnummer += 1;
  const id = `0000000${lopnummer}-2222-4333-8444-555555555555`;
  skrivJobb(process.env.LOOPA_JOBS_DIR!, { id, title: RUBRIK });
  const job = (await getJob(id))!;
  Object.assign(job, {
    sellerPostalCode: "11234",
    priceLadder: {
      startPrice: 2400,
      floorPrice: 1500,
      weeklyDropPct: 0.15,
      currentPrice: 2400,
      nextDropAt: new Date(nu + omDagar * DAG).toISOString(),
      drops: [],
      floorReachedAt: null,
      lastError: null,
      chosenAt: new Date(nu - 2 * WEEK).toISOString(),
      listingMode: "fixed",
    },
    blocket: {
      status: "published",
      url: `${attrapp.bas}/${GAMMALT_ID}`,
      receiptUrl: null,
      dryRun: false,
      error: null,
      startedAt: new Date(nu - WEEK).toISOString(),
      publishedAt: new Date(nu - WEEK).toISOString(),
      steps: [],
      shippingSek: FRAKT,
      pris: nyttKanalPris(2400, "publicering", nu - WEEK),
    },
  });
  await persist(job);
  skapade.push(job);
  return { job, attrapp };
}

function brevlada() {
  const manuella: Array<{ lage: KanalPrisLage; annonspris: number }> = [];
  const nere: string[] = [];
  return {
    manuella,
    nere,
    beroenden: {
      larma: async (_j: ConditionJob, lage: KanalPrisLage, annonspris: number) => {
        manuella.push({ lage, annonspris });
      },
      larmaNere: async (_j: ConditionJob, _k: string, fel: string) => {
        nere.push(fel);
      },
    },
  };
}


const inget = { exponering: 0, kontakter: 0, sparade: 0, bud: 0 };
const adminbrev: string[] = [];
/** Allt riktigt utom brevet till admin. */
const ejBrev = { meddelaAdmin: async (amne: string) => void adminbrev.push(amne) };

/** Ett förslag som det brevet skapar och sparar, för jobbet som det ser ut nu. */
function forslagFor(job: ConditionJob, nytt: typeof inget, nu: Date) {
  const r = pris.prisRekommendation(pris.prisLageFor(job), nytt, 0, nu);
  assert.ok(r, "jobbet ska få ett förslag");
  const f = pris.nyttForslag(job.id, "saljare@example.se", r, nu, false, { titel: RUBRIK });
  pris.sparaForslag([f]);
  return f;
}

test("HELA VÄGEN, ja till sänkning: veckovarvet sänker direkt och Blocket läggs om med det nya priset", async () => {
  const { job, attrapp } = await upplagt(5);
  const nu = new Date();
  const f = forslagFor(job, { ...inget, exponering: 60 }, nu);
  assert.equal(f.typ, "sank");
  assert.equal(f.tillPris, 2040);

  // Före svaret: varvet rör ingenting, sänkningen ligger fem dagar bort.
  await tickPriceLadders(nu.getTime(), brevlada().beroenden);
  assert.equal(job.priceLadder!.currentPrice, 2400);
  assert.deepEqual(attrapp.lage.borttagna, []);

  const u = await pris.besluta(f.id, "ja", nu, ejBrev);
  assert.equal(u.ok, true, u.text);
  assert.match(adminbrev.at(-1)!, /godkände sänkning till 2\s040 kr/);

  // Prisstegens nästa varv (var 15:e minut i drift).
  const post = brevlada();
  const varv = nu.getTime() + 60_000;
  await tickPriceLadders(varv, post.beroenden);
  assert.equal(job.priceLadder!.currentPrice, 2040, "priset sänktes");
  assert.equal(job.priceLadder!.drops.length, 1);
  assert.deepEqual({ from: job.priceLadder!.drops[0].from, to: job.priceLadder!.drops[0].to }, { from: 2400, to: 2040 });
  assert.equal(attrapp.lage.formular?.pris, "2040", "Blocket fick det nya priset (bara möbeln sedan 2026-12-20)");
  assert.equal(attrapp.lage.publicerad, true);
  assert.equal(job.blocket!.pris!.bekraftat, 2040);
  assert.deepEqual(post.nere, []);
  assert.equal(job.priceLadder!.lastError, null);
  // Klockan räknar en vecka från sänkningen, inte från den gamla dagen.
  const nasta = Date.parse(job.priceLadder!.nextDropAt!);
  assert.ok(Math.abs(nasta - (nu.getTime() + WEEK)) < 2 * 60_000, `nästa sänkning en vecka fram, var ${job.priceLadder!.nextDropAt}`);

  // Ett andra klick gör ingenting, och ett nytt varv sänker inte igen.
  assert.equal((await pris.besluta(f.id, "ja", nu, ejBrev)).ok, false);
  await tickPriceLadders(varv + 15 * 60_000, brevlada().beroenden);
  assert.equal(job.priceLadder!.currentPrice, 2040);
  assert.equal(job.priceLadder!.drops.length, 1);
});

test("HELA VÄGEN, ja till att behålla: den planerade sänkningen uteblir, och kommer en vecka senare", async () => {
  const { job, attrapp } = await upplagt(2);
  const nu = new Date();
  const planerad = Date.parse(job.priceLadder!.nextDropAt!);
  const f = forslagFor(job, { ...inget, kontakter: 1 }, nu);
  assert.equal(f.typ, "behall");
  assert.equal((await pris.besluta(f.id, "ja", nu, ejBrev)).ok, true);

  await tickPriceLadders(planerad + 60_000, brevlada().beroenden);
  assert.equal(job.priceLadder!.currentPrice, 2400, "ingen sänkning den planerade dagen");
  assert.deepEqual(attrapp.lage.borttagna, []);

  await tickPriceLadders(planerad + WEEK + 60_000, brevlada().beroenden);
  assert.equal(job.priceLadder!.currentPrice, 2040, "en vecka senare går stegen vidare som vanligt");
});

test("HELA VÄGEN, nej: ingenting ändras, sänkningen kommer som planerat", async () => {
  const { job } = await upplagt(5);
  const nu = new Date();
  const fore = job.priceLadder!.nextDropAt;
  const f = forslagFor(job, { ...inget, exponering: 60 }, nu);
  assert.equal((await pris.besluta(f.id, "nej", nu, ejBrev)).ok, true);
  assert.equal(job.priceLadder!.nextDropAt, fore);
  await tickPriceLadders(nu.getTime() + 60_000, brevlada().beroenden);
  assert.equal(job.priceLadder!.currentPrice, 2400);
});

test("HELA VÄGEN, veckans sänkning hann före säljarens klick: ingen dubbelsänkning", async () => {
  const { job } = await upplagt(5);
  const nu = new Date();
  const f = forslagFor(job, { ...inget, exponering: 60 }, nu);
  // Säljaren svarar inte förrän efter den planerade sänkningen.
  const efter = Date.parse(f.nastaSankning) + 60_000;
  await tickPriceLadders(efter, brevlada().beroenden);
  assert.equal(job.priceLadder!.currentPrice, 2040);
  const u = await pris.besluta(f.id, "ja", new Date(efter + 60_000), ejBrev);
  assert.equal(u.ok, false);
  assert.match(u.text, /ändrats/);
  await tickPriceLadders(efter + 15 * 60_000, brevlada().beroenden);
  assert.equal(job.priceLadder!.currentPrice, 2040, "bara en sänkning");
});

test("HELA VÄGEN, borttagen möbel: ett ja ändrar ingenting", async () => {
  const { job } = await upplagt(5);
  const nu = new Date();
  const f = forslagFor(job, { ...inget, exponering: 60 }, nu);
  job.removedAt = nu.toISOString();
  await persist(job);
  const u = await pris.besluta(f.id, "ja", nu, ejBrev);
  assert.equal(u.ok, false);
  assert.match(u.text, /ligger inte ute/);
});

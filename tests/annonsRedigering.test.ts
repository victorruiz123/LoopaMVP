// ─── Redigeringsrobotarna mot attrapperna ────────────────────────────────────
//
// En annons som ligger ute ändras — rubrik, text, mått, pris — och robotarna ska föra ut ändringen.
// Körs mot attrapperna (tests/blocketAttrapp.ts, tests/facebookAttrapp.ts) med Spara PÅ: det enda
// sättet att se att rätt sak skickas. Det som låses fast:
//
// RÄTT SAK I RÄTT FÄLT. Blocket får rubrik, beskrivning och mått; Facebook rubrik, pris och text.
// RUBRIKVAKTEN. En annan annons i formuläret rörs inte.
// BARA DET SOM ÄNDRATS. Står det redan så öppnas ingen webbläsare och ingenting sparas.
// SÄLJINLÄGG ÄR MARKETPLACE-ANNONSER. Delar ett gruppinlägg id med Marketplace ändras annonsen en gång.
// RÄTT KANALER. Ett nytt pris går bara till Facebook; Tradera läggs inte om när texten där är densamma.
// FEL FÖRSÖKS IGEN — en bit. Sedan står felet kvar för admin.
//
// VAD TESTERNA INTE BEVISAR: att Facebooks redigeringssida och inläggsmeny ser ut som attrappen. Det
// avgör en torrkörning på servern (npm run annons:visa).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const rot = mkdtempSync(path.join(tmpdir(), "loopa-redigering-"));
const JOBS = path.join(rot, "jobs");
process.env.LOOPA_JOBS_DIR = JOBS;
process.env.BUTIK_DATA_DIR = path.join(rot, "butik");
process.env.BLOCKET_DATA_DIR = path.join(rot, "blocket");
process.env.FACEBOOK_DATA_DIR = path.join(rot, "facebook");
process.env.FACEBOOK_PROFILE_DIR = path.join(rot, "facebook", "profile");
process.env.FACEBOOK_MODE = "mock";
process.env.FACEBOOK_ENABLED = "1";
process.env.FACEBOOK_MIN_SECONDS_BETWEEN_WRITES = "0";
process.env.LOOPA_PUBLIC_URL = "https://loopa.nu";
process.env.ANNONS_UPPDATERING = "1";
process.env.ANNONS_UPPDATERING_OMFORSOK_MS = String(24 * 3600_000); // omförsöken körs för hand nedan
process.env.ANNONS_UPPDATERING_DAGLIGT_MS = String(48 * 3600_000);
process.env.FACEBOOK_AVSTAMNING = "0"; // begärda avstämningar körs för hand nedan
const SESSION = path.join(rot, "blocket-session.json");
writeFileSync(SESSION, JSON.stringify({ cookies: [], origins: [] }));
process.env.BLOCKET_SESSION = SESSION;
for (const k of ["TRADERA_APP_ID", "TRADERA_APP_KEY", "TRADERA_USER_ID", "TRADERA_USER_TOKEN", "BLOCKET_STORAGE_STATE_GZIP", "BLOCKET_STORAGE_STATE"]) delete process.env[k];
process.on("exit", () => rmSync(rot, { recursive: true, force: true }));

const { startaAttrapp } = await import("./blocketAttrapp.js");
const { startaFbAttrapp } = await import("./facebookAttrapp.js");
const { skrivJobb } = await import("./facebookFixtur.js");
const { getJob, persist } = await import("../server/src/jobStore.js");
const { loopaIdFor } = await import("../server/src/loopaId.js");
const overrides = await import("../server/src/butik/overrides.js");
const { blocketInnehall, buildBlocketDescription, planBlocketPublish } = await import("../server/src/integrations/blocket/publish.js");
const { redigeraBlocketAnnons } = await import("../server/src/integrations/blocket/redigera.js");
const { annonsIdUrAdress, prisetIFaltet, redigeraFacebook, rubrikenArVar } = await import("../server/src/integrations/facebook/redigera.js");
const { facebookListingFor, groupListingSnapshot, groupSnapshot, marketplaceSnapshot } = await import("../server/src/integrations/facebook/mapping.js");
const store = await import("../server/src/integrations/facebook/store.js");
const { korAnnonsUppdatering, schemalaggAnnonsUppdatering, MAX_FORSOK, MAX_DAGLIGA } = await import("../server/src/integrations/annonsUppdatering.js");
const avstamning = await import("../server/src/integrations/facebook/avstamning.js");
const { planTraderaPublish, traderaAdBlocks } = await import("../server/src/integrations/tradera/publish.js");
import type { ConditionJob } from "../server/src/types.js";

const NY_MENING = "Liten repa på ena armstödet, syns på bild 2.";
let lopnr = 0;

/** Ett nytt, färdigt jobb med eget id. Lagret cachar jobb, så varje test får sitt. */
async function nyttJobb(): Promise<ConditionJob> {
  lopnr += 1;
  const id = `11111111-2222-4333-8444-${String(lopnr).padStart(12, "0")}`;
  skrivJobb(JOBS, { id });
  const job = (await getJob(id))!;
  job.sellerPostalCode = "11122";
  await persist(job);
  return job;
}

/** Säljarens rättelse: en mening till i beskrivningen, som den riktiga vägen (rättelselagret). */
async function rattaBeskrivningen(job: ConditionJob): Promise<void> {
  const text = job.result!.listing!.result!.listing.description;
  await overrides.satt(loopaIdFor(job.id), { description: `${text} ${NY_MENING}` }, "test");
}

// ── Blocket ──────────────────────────────────────────────────────────────────

async function blocketUppe(job: ConditionJob, rubrikPaBlocket?: string) {
  const plan = await planBlocketPublish(job);
  assert.ok(plan.ok, plan.ok ? "" : plan.reason);
  const fore = blocketInnehall(plan.plan, buildBlocketDescription(await overrides.medRattelser(job), plan.plan.shippingSek));
  const attrapp = await startaAttrapp({
    annonser: [{ id: "24720589", rubrik: rubrikPaBlocket ?? fore.rubrik, pris: 6500, beskrivning: fore.beskrivning, matt: { hojd: 82, bredd: 230, djup: 98 } }],
  });
  process.env.BLOCKET_BAS_URL = attrapp.bas;
  job.blocket = {
    status: "published",
    url: `${attrapp.bas}/24720589`,
    receiptUrl: null,
    dryRun: false,
    error: null,
    startedAt: "2026-10-01T00:00:00Z",
    publishedAt: "2026-10-01T00:00:00Z",
    steps: [],
    shippingSek: plan.plan.shippingSek,
    innehall: fore,
  };
  await persist(job);
  return attrapp;
}

test("Blocket: en möbel som är såld i butiken läggs inte upp", async () => {
  const job = await nyttJobb();
  const butik = await import("../server/src/butik/store.js");
  const id = loopaIdFor(job.id);
  await butik.ensureRecord(id, job.id, "loopa", new Date().toISOString());
  await butik.publish(id, { kind: "system" } as never);
  assert.ok((await planBlocketPublish(job)).ok, "osåld möbel går att lägga upp");
  assert.ok(await butik.claimForSale(id, "tradera", { kind: "system" } as never));
  const plan = await planBlocketPublish(job);
  assert.equal(plan.ok, false);
  assert.match(plan.ok ? "" : plan.reason, /redan såld \(tradera/);
});

test("Blocket: rättad beskrivning och rubrik sparas i rätt fält, och ögonblicksbilden följer med", async () => {
  const job = await nyttJobb();
  const attrapp = await blocketUppe(job);
  await rattaBeskrivningen(job);
  await overrides.satt(loopaIdFor(job.id), { title: "Sweef Cloud soffa, grå sammet" }, "test");
  process.env.BLOCKET_REDIGERA = "1";
  try {
    const utfall = await redigeraBlocketAnnons(job);
    assert.equal(utfall.status, "klar", utfall.detalj);
    assert.equal(attrapp.lage.redigeringar.length, 1);
    const sparat = attrapp.lage.redigeringar[0];
    assert.ok(sparat.beskrivning?.includes(NY_MENING), "den nya meningen står i beskrivningen");
    assert.equal(sparat.rubrik, "Sweef Cloud soffa, grå sammet, inkl. hemleverans");
    assert.equal(sparat.hojd, "82");
    assert.equal(sparat.bredd, "230");
    assert.equal(sparat.djup, "98");
    assert.equal(sparat.pris, "6500", "priset rörs inte — det är prisrobotens");
    assert.ok(job.blocket?.innehall?.beskrivning.includes(NY_MENING));

    // En andra gång: ingenting har ändrats sedan, så ingen webbläsare och inget sparat.
    const igen = await redigeraBlocketAnnons(job);
    assert.equal(igen.status, "oforandrad");
    assert.equal(attrapp.lage.redigeringar.length, 1);
  } finally {
    delete process.env.BLOCKET_REDIGERA;
    await attrapp.stang();
  }
});

test("Blocket: rubrikvakten stoppar en annan annons i formuläret — ingenting sparas", async () => {
  const job = await nyttJobb();
  const attrapp = await blocketUppe(job, "IKEA Ektorp tresits i beige");
  await rattaBeskrivningen(job);
  process.env.BLOCKET_REDIGERA = "1";
  try {
    const utfall = await redigeraBlocketAnnons(job);
    assert.equal(utfall.status, "fel");
    assert.match(utfall.detalj, /annan annons/);
    assert.deepEqual(attrapp.lage.redigeringar, []);
  } finally {
    delete process.env.BLOCKET_REDIGERA;
    await attrapp.stang();
  }
});

test("Blocket utan Spara-brytaren: allt ifyllt, ingenting sparat", async () => {
  const job = await nyttJobb();
  const attrapp = await blocketUppe(job);
  await rattaBeskrivningen(job);
  try {
    const utfall = await redigeraBlocketAnnons(job);
    assert.equal(utfall.status, "torrkord", utfall.detalj);
    assert.deepEqual(attrapp.lage.redigeringar, []);
  } finally {
    await attrapp.stang();
  }
});

// ── Facebook ─────────────────────────────────────────────────────────────────

const INLAGG = "/groups/444/posts/9001/";

/** Marketplace-annons 111, ett säljinlägg i grupp 555 som ÄR samma annons, och ett textinlägg i 444. */
async function facebookUppe(job: ConditionJob) {
  const redo = await facebookListingFor(job);
  assert.ok(redo.ok, redo.ok ? "" : redo.reason);
  const l = redo.listing;
  const mpFore = marketplaceSnapshot(l, "Möbler");
  const textFore = groupSnapshot(l);
  const attrapp = await startaFbAttrapp({
    redigerbart: { marketplace: { "111": { title: mpFore.title, description: mpFore.description, price: mpFore.price } }, inlagg: { [INLAGG]: textFore.text } },
  });
  process.env.FACEBOOK_BASE_URL = attrapp.bas;
  const id = l.loopaId;
  await store.enqueueMarketplace(id, job.id, false);
  await store.updateMarketplace(id, (p) => ({ ...p, status: "PUBLISHED", facebookListingId: "111", facebookUrl: `${attrapp.bas}/marketplace/item/111/`, contentSnapshot: mpFore }));
  await store.enqueueGroupPublication(id, "555", job.id, false);
  await store.updateGroupPublication(id, "555", (p) => ({ ...p, status: "PUBLISHED", composer: "listing", facebookPostUrl: `${attrapp.bas}/commerce/listing/111/`, contentSnapshot: groupListingSnapshot(l) }));
  await store.enqueueGroupPublication(id, "444", job.id, false);
  await store.updateGroupPublication(id, "444", (p) => ({ ...p, status: "PUBLISHED", composer: "post", facebookPostUrl: `${attrapp.bas}${INLAGG}`, contentSnapshot: textFore }));
  return attrapp;
}

test("Facebook: ny text till Marketplace och textinlägget; säljinlägget är samma annons och ändras en gång", async () => {
  const job = await nyttJobb();
  const attrapp = await facebookUppe(job);
  await rattaBeskrivningen(job);
  process.env.FACEBOOK_REDIGERA = "1";
  try {
    const utfall = await redigeraFacebook(job);
    assert.equal(utfall.status, "klar", utfall.detalj);
    const annons = attrapp.lage.redigeringar.filter((r) => r.var === "annons 111");
    const text = attrapp.lage.redigeringar.filter((r) => r.var === INLAGG);
    assert.equal(annons.length, 1, "Marketplace-annonsen och säljinlägget är samma annons");
    assert.ok(annons[0].text.includes(NY_MENING));
    assert.equal(annons[0].pris, "6500", "bara möbeln — frakten står i texten");
    assert.equal(text.length, 1);
    assert.ok(text[0].text.includes(NY_MENING));
    assert.ok(text[0].text.includes("loopa.nu"), "Loopa-länken står kvar i inlägget");

    const id = loopaIdFor(job.id);
    assert.ok((await store.getMarketplace(id))?.contentSnapshot?.description.includes(NY_MENING));
    assert.ok((await store.getGroupPublication(id, "555"))?.contentSnapshot?.text.includes(NY_MENING));
    assert.ok((await store.getGroupPublication(id, "444"))?.contentSnapshot?.text.includes(NY_MENING));

    const igen = await redigeraFacebook(job);
    assert.equal(igen.status, "oforandrad", igen.detalj);
    assert.equal(attrapp.lage.redigeringar.length, 2);
  } finally {
    delete process.env.FACEBOOK_REDIGERA;
    await attrapp.stang();
  }
});

test("Facebook: en prissänkning når Marketplace-priset och textinläggets första rad", async () => {
  const job = await nyttJobb();
  const attrapp = await facebookUppe(job);
  job.priceLadder = { startPrice: 6500, floorPrice: 4000, weeklyDropPct: 0.1, currentPrice: 5850, nextDropAt: null, drops: [] } as never;
  await persist(job);
  process.env.FACEBOOK_REDIGERA = "1";
  try {
    const utfall = await redigeraFacebook(job);
    assert.equal(utfall.status, "klar", utfall.detalj);
    assert.equal(attrapp.lage.redigeringar.find((r) => r.var === "annons 111")?.pris, "5850");
    assert.match(attrapp.lage.redigeringar.find((r) => r.var === INLAGG)?.text ?? "", /5\s?850/);
  } finally {
    delete process.env.FACEBOOK_REDIGERA;
    await attrapp.stang();
  }
});

test("Facebook: ett säljinlägg som tagits bort slutar räknas som uppe, och de andra ändras ändå", async () => {
  const job = await nyttJobb();
  const attrapp = await facebookUppe(job);
  // Ett andra säljinlägg i en annan grupp, med ett eget id som Facebook inte längre har (uppmätt 2026-11-16:
  // redigeringsadressen visar då "Skapa ett nytt säljinlägg").
  const l = await facebookListingFor(job);
  assert.ok(l.ok);
  const id = loopaIdFor(job.id);
  await store.enqueueGroupPublication(id, "666", job.id, false);
  await store.updateGroupPublication(id, "666", (p) => ({ ...p, status: "PUBLISHED", composer: "listing", facebookListingId: "999", facebookPostUrl: `${attrapp.bas}/commerce/listing/999/`, contentSnapshot: groupListingSnapshot(l.listing) }));
  job.priceLadder = { startPrice: 6500, floorPrice: 4000, weeklyDropPct: 0.1, currentPrice: 5850, nextDropAt: null, drops: [] } as never;
  await persist(job);
  process.env.FACEBOOK_REDIGERA = "1";
  try {
    const utfall = await redigeraFacebook(job);
    assert.equal(utfall.status, "klar", utfall.detalj);
    assert.match(utfall.detalj, /Grupp 666: annonsen finns inte längre på Facebook.*räknas inte längre som uppe/);
    const borta = await store.getGroupPublication(id, "666");
    assert.equal(borta?.status, "FAILED", "posten räknas inte längre som uppe");
    assert.match(borta?.failureReason ?? "", /Borttagen på Facebook/);
    assert.equal(attrapp.lage.redigeringar.find((r) => r.var === "annons 111")?.pris, "5850", "den levande annonsen fick priset");
    assert.match(attrapp.lage.redigeringar.find((r) => r.var === INLAGG)?.text ?? "", /5\s?850/);
  } finally {
    delete process.env.FACEBOOK_REDIGERA;
    await attrapp.stang();
  }
});

test("Facebook: beskrivningen hittas både utfälld (i dag) och bakom en hopfälld Mer information (förut)", async () => {
  for (const hopfalld of [false, true]) {
    const job = await nyttJobb();
    const l = await facebookListingFor(job);
    assert.ok(l.ok);
    const mpFore = marketplaceSnapshot(l.listing, "Möbler");
    const attrapp = await startaFbAttrapp({ redigerbart: { hopfalld, marketplace: { "111": { title: mpFore.title, description: mpFore.description, price: mpFore.price } } } });
    process.env.FACEBOOK_BASE_URL = attrapp.bas;
    const id = l.listing.loopaId;
    await store.enqueueMarketplace(id, job.id, false);
    await store.updateMarketplace(id, (p) => ({ ...p, status: "PUBLISHED", facebookListingId: "111", contentSnapshot: mpFore }));
    await rattaBeskrivningen(job);
    process.env.FACEBOOK_REDIGERA = "1";
    try {
      const utfall = await redigeraFacebook(job);
      assert.equal(utfall.status, "klar", `hopfalld=${hopfalld}: ${utfall.detalj}`);
      assert.ok(attrapp.lage.redigeringar.find((r) => r.var === "annons 111")?.text.includes(NY_MENING), `hopfalld=${hopfalld}`);
    } finally {
      delete process.env.FACEBOOK_REDIGERA;
      await attrapp.stang();
    }
  }
});

test("Facebook: ett Uppdatera som inte tog räknas inte som sparat — nästa varv försöker igen", async () => {
  const job = await nyttJobb();
  const attrapp = await facebookUppe(job);
  job.priceLadder = { startPrice: 6500, floorPrice: 4000, weeklyDropPct: 0.1, currentPrice: 5850, nextDropAt: null, drops: [] } as never;
  await persist(job);
  process.env.FACEBOOK_REDIGERA = "1";
  try {
    attrapp.sparaInte(true);
    const utfall = await redigeraFacebook(job);
    assert.equal(utfall.status, "fel", utfall.detalj);
    assert.match(utfall.detalj, /sparades inte/);
    const id = loopaIdFor(job.id);
    assert.equal((await store.getMarketplace(id))?.contentSnapshot?.price, 6500, "ögonblicksbilden står kvar på det gamla priset");

    attrapp.sparaInte(false);
    const igen = await redigeraFacebook(job);
    assert.equal(igen.status, "klar", igen.detalj);
    assert.equal((await store.getMarketplace(id))?.contentSnapshot?.price, 5850);
  } finally {
    delete process.env.FACEBOOK_REDIGERA;
    await attrapp.stang();
  }
});

test("Facebook: prisfältets kronor", () => {
  assert.equal(prisetIFaltet("1 000 kr"), 1000);
  assert.equal(prisetIFaltet("5\u00a0850 kr"), 5850);
  assert.equal(prisetIFaltet("360 kr"), 360, "så som riktiga Facebook visar det (uppmätt 2026-11-20)");
  assert.equal(prisetIFaltet("900"), 900);
  assert.equal(prisetIFaltet("1 000,00 kr"), 1000);
  assert.equal(prisetIFaltet("1.000 kr"), 1000);
  assert.equal(prisetIFaltet(""), null);
});

test("Facebook: rubrikvakten och id ur adressen", () => {
  assert.equal(rubrikenArVar("Sweef Cloud 3-sits soffa i grå sammet", ["Sweef Cloud 3-sits soffa i grå sammet"]), true);
  assert.equal(rubrikenArVar("Sweef Cloud 3-sits soffa i grå", [null, "Sweef Cloud 3-sits soffa i grå sammet"]), true, "kapad rubrik");
  assert.equal(rubrikenArVar("IKEA Ektorp tresits", ["Sweef Cloud 3-sits soffa"]), false);
  assert.equal(rubrikenArVar("", ["Sweef"]), false);
  assert.equal(rubrikenArVar("Mio .", ["Mio .", "Brun läderfåtölj från Mio"]), true, "kort men exakt samma rubrik");
  assert.equal(rubrikenArVar("Mio", ["Mio ."]), false, "kort och inte exakt samma");
  assert.equal(annonsIdUrAdress("https://www.facebook.com/commerce/listing/123456/?ref=x"), "123456");
  assert.equal(annonsIdUrAdress("https://www.facebook.com/marketplace/item/987/"), "987");
  assert.equal(annonsIdUrAdress("https://www.facebook.com/groups/1/posts/2/"), null);
});

// ── Styrningen ───────────────────────────────────────────────────────────────

test("ett nytt pris går bara till Facebook; en textändring i samma omgång lägger till de andra", async () => {
  const job = await nyttJobb();
  job.tradera = { ...job.tradera!, status: "published", itemId: 42, url: null };
  await persist(job);
  await schemalaggAnnonsUppdatering(job, 60_000, "pris");
  assert.deepEqual((await getJob(job.id))?.annonsUppdatering?.vantande, ["facebook"]);
  await schemalaggAnnonsUppdatering(job, 60_000, "text");
  assert.deepEqual((await getJob(job.id))?.annonsUppdatering?.vantande, ["tradera", "blocket", "facebook"]);
});

test("Tradera läggs inte om när texten där är densamma", async () => {
  const job = await nyttJobb();
  const plan = await planTraderaPublish(job);
  assert.ok(plan.ok, plan.ok ? "" : plan.reason);
  const block = traderaAdBlocks(await overrides.medRattelser(job), plan.plan.shippingSek);
  job.tradera = {
    ...job.tradera!,
    status: "published",
    itemId: 42,
    url: null,
    adBlocks: block,
    rubrik: plan.plan.title,
    shippingSek: plan.plan.shippingSek,
    fraktSeparat: true,
  };
  job.annonsUppdatering = { begard: new Date().toISOString(), status: "vantar", klar: null, kanaler: {}, vantande: ["tradera"] };
  await persist(job);
  await korAnnonsUppdatering(job.id);
  const u = (await getJob(job.id))?.annonsUppdatering;
  assert.equal(u?.kanaler.tradera?.status, "oforandrad", u?.kanaler.tradera?.detalj);
  assert.equal(u?.status, "klar");
});

/**
 * En Tradera-annons från före 2026-11-19 har frakten i priset och texten "ingår i priset". Den nya
 * texten ("tillkommer i kassan") får inte räknas som en ändring — då hade varje sådan annons lagts om
 * nästa gång en uppdatering kördes, med ett nytt pris den inte bad om.
 */
test("en äldre Tradera-annons, med frakten i priset, läggs inte om för att texten om frakten ändrats", async () => {
  const job = await nyttJobb();
  const plan = await planTraderaPublish(job);
  assert.ok(plan.ok, plan.ok ? "" : plan.reason);
  const gamla = traderaAdBlocks(await overrides.medRattelser(job), plan.plan.shippingSek, false);
  job.tradera = { ...job.tradera!, status: "published", itemId: 42, url: null, adBlocks: gamla, rubrik: plan.plan.title, shippingSek: plan.plan.shippingSek };
  job.annonsUppdatering = { begard: new Date().toISOString(), status: "vantar", klar: null, kanaler: {}, vantande: ["tradera"] };
  await persist(job);
  await korAnnonsUppdatering(job.id);
  const u = (await getJob(job.id))?.annonsUppdatering;
  assert.equal(u?.kanaler.tradera?.status, "oforandrad", u?.kanaler.tradera?.detalj);
});

test("Tradera-planen skickar bara möbelpriset; köparens summa står kvar för förhandsvisningen", async () => {
  const job = await nyttJobb();
  const plan = await planTraderaPublish(job);
  assert.ok(plan.ok, plan.ok ? "" : plan.reason);
  assert.equal(plan.plan.listingPrice, plan.plan.itemPrice);
  assert.equal(plan.plan.price, plan.plan.itemPrice + plan.plan.shippingSek);
});

test(`ett fel försöks igen ${MAX_FORSOK} gånger snabbt, sedan en gång om dygnet i ${MAX_DAGLIGA} dygn, och står sedan kvar`, async () => {
  const job = await nyttJobb();
  const attrapp = await blocketUppe(job);
  await attrapp.stang(); // Blocket "ligger nere": varje försök faller
  await rattaBeskrivningen(job);
  job.annonsUppdatering = { begard: new Date().toISOString(), status: "vantar", klar: null, kanaler: {}, vantande: ["blocket"] };
  await persist(job);
  const sista = MAX_FORSOK + MAX_DAGLIGA;
  for (let i = 1; i <= sista; i++) {
    await korAnnonsUppdatering(job.id);
    const u = (await getJob(job.id))!.annonsUppdatering!;
    assert.equal(u.kanaler.blocket?.status, "fel");
    assert.equal(u.forsok?.blocket, i);
    if (i < sista) {
      assert.deepEqual(u.vantande, ["blocket"], `försök ${i} väntar på ett till`);
      if (i >= MAX_FORSOK) assert.match(u.kanaler.blocket!.detalj, /försöker igen om ett dygn/);
    } else {
      assert.deepEqual(u.vantande, []);
      assert.equal(u.status, "klar");
      assert.match(u.kanaler.blocket!.detalj, /gav upp/);
    }
  }
});

// ── Adminens provkörning ─────────────────────────────────────────────────────

const { synonymByte, startaProv } = await import("../server/src/integrations/provRedigering.js");

test("synonymbytet: första ordet med en synonym, hela ord, versalen bevarad", () => {
  assert.equal(synonymByte("Rymlig och stabil soffa.")?.text, "Stor och stabil soffa.");
  assert.equal(synonymByte("En fin stol.")?.text, "En snygg stol.");
  assert.equal(synonymByte("Finsk design, fint skick.")?.text, "Finsk design, snyggt skick.", "inte inuti ett annat ord");
  assert.equal(synonymByte("Säljes billigt."), null);
});

test("provet: ett ord byts på Blocket och Facebook, Tradera rörs inte, och ångra lägger tillbaka det", async () => {
  const job = await nyttJobb();
  const blocket = await blocketUppe(job);
  const face = await facebookUppe(job);
  job.tradera = { ...job.tradera!, status: "published", itemId: 42, url: null };
  await persist(job);
  const vanta = async () => {
    for (let i = 0; i < 240 && (await getJob(job.id))?.provRedigering?.status === "pagar"; i++) await new Promise((r) => setTimeout(r, 250));
  };
  try {
    const prov = await startaProv(job, "andra", "admin-1");
    assert.equal(prov.fran, "Rymlig");
    assert.equal(prov.till, "Stor");
    await vanta();
    const efter = (await getJob(job.id))!.provRedigering!;
    assert.equal(efter.kanaler.blocket?.status, "klar", efter.kanaler.blocket?.detalj);
    assert.equal(efter.kanaler.facebook?.status, "klar", efter.kanaler.facebook?.detalj);
    assert.match(blocket.lage.redigeringar.at(-1)?.beskrivning ?? "", /Stor tresitssoffa/);
    assert.match(face.lage.redigeringar.find((r) => r.var === "annons 111")?.text ?? "", /Stor tresitssoffa/);
    assert.equal(job.tradera?.itemId, 42, "Tradera ligger kvar orörd");
    assert.match((await overrides.hamta(loopaIdFor(job.id)))?.description ?? "", /^Stor tresitssoffa/, "ändringen gäller hos Loopa också");

    await startaProv(job, "angra", "admin-1");
    await vanta();
    const angrat = (await getJob(job.id))!.provRedigering!;
    assert.equal(angrat.riktning, "angra");
    assert.equal(angrat.kanaler.blocket?.status, "klar", angrat.kanaler.blocket?.detalj);
    assert.match(blocket.lage.redigeringar.at(-1)?.beskrivning ?? "", /Rymlig tresitssoffa/);
    assert.match(face.lage.redigeringar.filter((r) => r.var === "annons 111").at(-1)?.text ?? "", /Rymlig tresitssoffa/);
    assert.equal((await overrides.hamta(loopaIdFor(job.id)))?.description ?? null, null, "rättelsen är borta igen");
  } finally {
    await blocket.stang();
    await face.stang();
  }
});

// ── Avstämningen mot "Dina inlägg" (facebook/avstamning.ts) ─────────────────

test("avstämningen: korten och textinläggen tolkas som Facebook skrev dem 2026-11-22", () => {
  const k = avstamning.tolkaSaljkort("IKEA Ektorp, 1 950 kr, Aktiv, Publicerad 27/9, Publicerad i Köp, Sälj, Byt och Bortskänk i Stockholm Stad");
  assert.deepEqual(
    { rubrik: k?.rubrik, pris: k?.pris, status: k?.status, grupp: k?.grupp },
    { rubrik: "IKEA Ektorp", pris: 1950, status: "Aktiv", grupp: "Köp, Sälj, Byt och Bortskänk i Stockholm Stad" },
  );
  const s = avstamning.tolkaSaljkort("Mio Remo matbord med marmormönstrad skiva, 1 250 kr, ursprungligt pris 1 470 kr, I lager, Publicerad 16/11, Publicerad i Köp & sälj allt möjligt");
  assert.equal(s?.pris, 1250, "det sänkta priset, inte det överstrukna");
  assert.equal(s?.status, "I lager");
  const m = avstamning.tolkaSaljkort("Mio ., 700 kr, ursprungligt pris 900 kr, Aktiv, Publicerad 29/9, Publicerad på Marketplace, 0 klick på säljinlägg");
  assert.equal(m?.grupp, null, "Marketplace");
  assert.equal(m?.rubrik, "Mio .");
  const kommatecken = avstamning.tolkaSaljkort("IKEA Sultan Slåstad Madrass Resårbotten, medium fast beige, 90x200 cm, 450 kr, Såld, Publicerad 2025-11-22, Publicerad på Marketplace, 0 klick på säljinlägg");
  assert.equal(kommatecken?.rubrik, "IKEA Sultan Slåstad Madrass Resårbotten, medium fast beige, 90x200 cm");
  const hart = avstamning.tolkaSaljkort("IKEA Nordviken barstol 75 cm, 360\u00a0kr, Aktiv, Publicerad 19/11, Publicerad i Köp och Sälj Heminredning i Norrort. Inga regler");
  assert.equal(hart?.pris, 360, "hårt mellanslag före kr, som på riktiga sidan");
  assert.equal(avstamning.tolkaSaljkort("IKEA Ektorp, 1\u00a0950\u00a0kr, Aktiv, Publicerad 27/9, Publicerad på Marketplace")?.pris, 1950);
  assert.equal(avstamning.tolkaTextinlagg("Mio . säljes – 900\u00a0kr\nSkön")?.pris, 900);
  assert.equal(k?.publicerad, avstamning.kortDatum("27/9"));
  const nov = new Date("2026-11-22T12:00:00Z");
  assert.equal(avstamning.kortDatum("27/9", nov), "2026-09-27");
  assert.equal(avstamning.kortDatum("28/12", nov), "2025-12-28", "ett datum i framtiden är förra året");
  assert.equal(avstamning.kortDatum("2025-12-18", nov), "2025-12-18");
  assert.equal(avstamning.tolkaSaljkort("För barn/ungdom: Black Crows topptursskida, 4 000 US$, Slut i lager, Publicerad 2025-01-21, Publicerad på Marketplace"), null, "inte kronor");
  assert.deepEqual(avstamning.tolkaTextinlagg("Piranha ATTACK V2 Cloth Edition säljes – 1 190 kr\n\nSäljer en bekväm…"), { rubrik: "Piranha ATTACK V2 Cloth Edition", pris: 1190 });
});

test("avstämningen: bara sänkningar, bara entydiga rubriker", () => {
  const mobel = { jobId: "a", loopaId: "LP-A", pris: 700, taket: 1000 } as never;
  const agare = new Map([["stol", new Set(["a"])], ["bord", new Set(["a", "b"])], ["lampa", new Set(["c"])]]);
  const levande = new Map([["a", mobel]]);
  assert.equal(avstamning.bedom("Stol", 900, agare, levande).slag, "ratta");
  assert.equal(avstamning.bedom("Stol", 700, agare, levande).slag, "ratt");
  assert.equal(avstamning.bedom("Stol", 500, agare, levande).slag, "lagre", "ett lägre pris kan vara säljarens eget");
  assert.equal(avstamning.bedom("Stol", 1500, agare, levande).slag, "over_taket", "över möbelns högsta pris är inte vår stege");
  assert.equal(avstamning.bedom("Bord", 900, agare, levande).slag, "tvetydig");
  assert.equal(avstamning.bedom("Lampa", 900, agare, levande).slag, "inte_uppe", "såld eller borttagen möbel rörs inte");
  assert.equal(avstamning.bedom("Soffa", 900, agare, levande).slag, "okand");
  // Sedan 2026-12-20 står frakten utanför priset. Ett inlägg vars rubrik säger att frakten ingår har den
  // inbakad i det pris som står, och skrivs alltid om — rubrik, pris och text.
  const f = new Map([["a", { jobId: "a", loopaId: "LP-A", pris: 700, taket: 1000, frakt: 600 } as never]]);
  const gratis = "Stol (Gratis Frakt)";
  const inkl = "Stol, inkl. hemleverans";
  agare.set(gratis.toLowerCase(), new Set(["a"]));
  agare.set(inkl.toLowerCase(), new Set(["a"]));
  assert.equal(avstamning.bedom(gratis, 1300, agare, f).slag, "ratta", "möbel + frakt med tillägget: frakten ska ut ur priset");
  assert.equal(avstamning.bedom(inkl, 1300, agare, f).slag, "ratta", "det äldre tillägget likaså");
  assert.equal(avstamning.bedom(gratis, 1500, agare, f).slag, "ratta", "en sänkning som inte nått ut");
  assert.equal(avstamning.bedom(gratis, 900, agare, f).slag, "lagre", "under möbel + frakt kan vara satt för hand");
  assert.equal(avstamning.bedom(gratis, 700, agare, f).slag, "ratta", "priset redan möbelns men rubriken gammal: texten skrivs om");
  assert.equal(avstamning.bedom(gratis, 1700, agare, f).slag, "over_taket");
  assert.equal(avstamning.bedom("Stol", 700, agare, f).slag, "ratt", "möbelpriset utan tillägg är det som gäller");
  assert.equal(avstamning.bedom("Stol", 900, agare, f).slag, "ratta");
  assert.equal(avstamning.bedom("Stol", 500, agare, f).slag, "lagre");
  assert.equal(avstamning.bedom("Stol", 1300, agare, f).slag, "over_taket");
  assert.equal(avstamning.bedom("Stol", 1300, agare, f, "Stol säljes – 1 300 kr (Gratis Frakt)").slag, "ratta", "textinläggets tillägg står efter priset");
  assert.equal(avstamning.bedom("Stol", 700, agare, f, "Stol säljes – 700 kr").slag, "ratt");
});

test("avstämningen: hittar säljinlägg och textinlägg som saknar id, sänker priset, skriver in vad den hittade och märker det som är borta", async () => {
  const job = await nyttJobb();
  const id = loopaIdFor(job.id);
  await overrides.satt(id, { title: `Avstämningssoffa ${job.id.slice(-4)}` }, "test");
  job.blocket = { status: "published", url: "https://www.blocket.se/1", steps: [] } as never; // ligger ute
  job.priceLadder = { startPrice: 6500, floorPrice: 4000, weeklyDropPct: 0.1, currentPrice: 5850, nextDropAt: null, drops: [{ at: "2026-11-15T00:00:00Z", from: 6500, to: 5850 }] } as never;
  await persist(job);
  const redo = await facebookListingFor(job);
  assert.ok(redo.ok, redo.ok ? "" : redo.reason);
  const l = redo.listing;
  assert.equal(l.price, 5850, "bara möbeln — frakten står i texten");
  // Så som inläggen såg ut före 2026-12-15: möbelpriset, utan "inkl. hemleverans".
  const fore = { ...l, price: 6500, deliveryFeeSek: null };
  const mp = marketplaceSnapshot(fore, "Möbler");
  const text = groupSnapshot(fore).text;
  const T = mp.title;

  for (const [gid, namn] of [["5550", "Grupp Femfemfem"], ["7770", "Grupp Sjusjusju"], ["8880", "Grupp Åttaåttaåtta"], ["4440", "Grupp Fyrfyrfyr"], ["6060", "Grupp Utan Kort"], ["6070", "Grupp Handsatt"]]) {
    await store.putGroup({ id: gid, facebookGroupId: gid, name: namn, canonicalUrl: `https://www.facebook.com/groups/${gid}/` } as never);
  }
  const attrapp = await startaFbAttrapp({
    redigerbart: {
      marketplace: {
        "1110": { title: T, description: mp.description, price: 6500 },
        "2220": { title: T, description: mp.description, price: 6500 },
        "3330": { title: "Annan möbel", description: "x", price: 900 },
        "6660": { title: `${T} (Gratis Frakt)`, description: mp.description, price: 6550 },
        "6670": { title: T, description: mp.description, price: 4000 },
      },
      saljsida: [
        { etikett: `${T}, 6 500 kr, Aktiv, Publicerad 27/9, Publicerad på Marketplace, 0 klick på säljinlägg`, id: "1110" },
        { etikett: `${T}, 6 500 kr, Aktiv, Publicerad 27/9, Publicerad i Grupp Femfemfem`, id: "2220" },
        { etikett: "Annan möbel, 900 kr, Aktiv, Publicerad 27/9, Publicerad i Grupp Femfemfem", id: "3330" },
        { etikett: `${T}, 6 500 kr, Såld, Publicerad 1/9, Publicerad i Grupp Femfemfem`, id: "9990" },
      ],
      gruppinnehall: { "4440": [{ postId: "90020", text }] },
      inlagg: { "/groups/4440/posts/90020/": text },
    },
  });
  process.env.FACEBOOK_BASE_URL = attrapp.bas;
  // Posterna: Marketplace utan id, säljinlägg i 5550 och 7770 utan id (7770 har inget kort), textinlägg i 4440 utan adress.
  await store.enqueueMarketplace(id, job.id, false);
  await store.updateMarketplace(id, (p) => ({ ...p, status: "PUBLISHED", contentSnapshot: mp }));
  await store.enqueueGroupPublication(id, "5550", job.id, false);
  await store.updateGroupPublication(id, "5550", (p) => ({ ...p, status: "PUBLISHED", composer: "listing", contentSnapshot: groupListingSnapshot(fore) }));
  await store.enqueueGroupPublication(id, "7770", job.id, false);
  await store.updateGroupPublication(id, "7770", (p) => ({ ...p, status: "PUBLISHED", composer: "listing", publishedAt: "2026-10-01T10:00:00Z", contentSnapshot: groupListingSnapshot(fore) }));
  // Äldre än det äldsta kortet (1/9): kan ha legat i den del av listan som inte laddades — rörs inte.
  await store.enqueueGroupPublication(id, "8880", job.id, false);
  await store.updateGroupPublication(id, "8880", (p) => ({ ...p, status: "PUBLISHED", composer: "listing", publishedAt: "2026-08-15T10:00:00Z", contentSnapshot: groupListingSnapshot(fore) }));
  await store.enqueueGroupPublication(id, "4440", job.id, false);
  await store.updateGroupPublication(id, "4440", (p) => ({ ...p, status: "PUBLISHED", composer: "post", contentSnapshot: groupSnapshot(fore) }));

  try {
    // Den vanliga redigeringen ser hålen: inget id, ingen adress → fel (försöks igen), ingenting ändras.
    process.env.FACEBOOK_REDIGERA = "1";
    const forst = await redigeraFacebook(job);
    assert.equal(forst.status, "fel", forst.detalj);
    assert.match(forst.detalj, /avstämningen letar upp/);

    // Id:t är känt men kortet laddades aldrig på Dina inlägg: rättas ändå — utom ett handsatt lägre pris.
    // Så som de stod 2026-12-15–20: "(Gratis Frakt)" och frakten (700 kr) inbakad i priset.
    const medFrakt = { ...groupListingSnapshot(fore), title: `${T} (Gratis Frakt)`, price: 6550 };
    for (const [gid, fid] of [["6060", "6660"], ["6070", "6670"]]) {
      await store.enqueueGroupPublication(id, gid, job.id, false);
      await store.updateGroupPublication(id, gid, (p) => ({ ...p, status: "PUBLISHED", composer: "listing", facebookListingId: fid, publishedAt: "2026-08-15T10:00:00Z", contentSnapshot: medFrakt }));
    }
    const res = await avstamning.stamAvFacebook({ skarp: true });
    assert.equal(attrapp.lage.redigeringar.find((r) => r.var === "annons 6660")?.pris, "5850", res.rader.join("\n"));
    assert.doesNotMatch((await store.getGroupPublication(id, "6060"))?.contentSnapshot?.title ?? "", /Gratis Frakt/);
    assert.equal(attrapp.lage.redigeringar.find((r) => r.var === "annons 6670"), undefined, "handsatt lägre pris rörs inte");
    assert.equal(res.fel, 0, res.rader.join("\n"));
    assert.equal(attrapp.lage.redigeringar.find((r) => r.var === "annons 1110")?.pris, "5850", "Marketplace sänkt");
    assert.equal(attrapp.lage.redigeringar.find((r) => r.var === "annons 2220")?.pris, "5850", "säljinlägget i gruppen sänkt");
    assert.match(attrapp.lage.redigeringar.find((r) => r.var === "/groups/4440/posts/90020/")?.text ?? "", /5\s?850/, "textinlägget sänkt");
    assert.equal(attrapp.lage.redigeringar.find((r) => r.var === "annons 3330"), undefined, "en okänd möbel rörs inte");
    assert.equal(attrapp.lage.redigeringar.find((r) => r.var === "annons 9990"), undefined, "ett sålt kort rörs inte");

    assert.equal((await store.getMarketplace(id))?.facebookListingId, "1110", "id:t skrevs in");
    assert.equal((await store.getGroupPublication(id, "5550"))?.facebookListingId, "2220");
    assert.match((await store.getGroupPublication(id, "4440"))?.facebookPostUrl ?? "", /\/groups\/4440\/posts\/90020\/$/);
    const borta = await store.getGroupPublication(id, "7770");
    assert.equal(borta?.status, "FAILED", "säljinlägget utan kort räknas inte längre som uppe");
    assert.match(borta?.failureReason ?? "", /finns inte bland Dina inlägg/);
    assert.equal((await store.getGroupPublication(id, "8880"))?.status, "PUBLISHED", "äldre än det äldsta inlästa kortet: rörs inte");

    // Nästa varv av den vanliga redigeringen: det som hittades är redan rätt. Bara 8880 (inget kort,
    // för gammal för att avgöra) saknar fortfarande id och väntar på nästa avstämning.
    const sen = await redigeraFacebook(job);
    assert.match(sen.detalj, /Marketplace: redan aktuell/);
    assert.match(sen.detalj, /Grupp 5550: redan aktuellt/);
    assert.match(sen.detalj, /Grupp 4440: redan aktuellt/);
    assert.doesNotMatch(attrapp.lage.redigeringar.find((r) => r.var === "annons 1110")?.text ?? "x", /Gratis Frakt|ingår i priset\./);
    assert.doesNotMatch((await store.getMarketplace(id))?.contentSnapshot?.title ?? "", /Gratis Frakt/);
    assert.match((await store.getMarketplace(id))?.contentSnapshot?.description ?? "", /fraktas för 700 kr\. Frakten ingår inte i priset\./);
    assert.match(sen.detalj, /Grupp 8880: säljinläggets annons-id saknas/);
    assert.doesNotMatch(sen.detalj, /7770/, "den borttagna räknas inte längre");
  } finally {
    delete process.env.FACEBOOK_REDIGERA;
    await attrapp.stang();
  }
});

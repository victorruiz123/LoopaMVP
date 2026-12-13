// ─── Statistikbrevet: prisförslaget som säljaren godkänner eller nekar i mejlet ─────────────────

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";

const TMP = mkdtempSync(path.join(tmpdir(), "loopa-prisforslag-"));
process.env.STATISTIK_BREV_DIR = TMP;
process.env.STATISTIK_BREV_HEMLIGHET = "provhemlighet";
process.env.LOOPA_PUBLIC_URL = "https://loopa.nu/";

const pris = await import("../server/src/statistikBrevPris.js");
const { byggBrev, prisRekommendationer } = await import("../server/src/statistikBrev.js");
import type { Mobel } from "../server/src/statistikBrev.js";
import type { PrisLage } from "../server/src/statistikBrevPris.js";
import type { ConditionJob, PriceLadder } from "../server/src/types.js";

const NU = new Date("2026-12-10T17:00:00.000Z");
const DAG = 86_400_000;
const om = (dagar: number) => new Date(NU.getTime() + dagar * DAG).toISOString();

function lage(p: Partial<PrisLage> = {}): PrisLage {
  return { currentPrice: 2400, floorPrice: 1200, weeklyDropPct: 0.15, nextDropAt: om(5), floorReachedAt: null, omlaggningPagar: false, ...p };
}
const inget = { exponering: 0, kontakter: 0, sparade: 0, bud: 0 };

test("sänk nu: många tittar, ingen nappar, sänkningen långt bort", () => {
  const r = pris.prisRekommendation(lage(), { ...inget, exponering: 60 }, 0, NU);
  assert.equal(r?.typ, "sank");
  assert.equal(r?.franPris, 2400);
  assert.equal(r?.tillPris, 2040);
  assert.match(r!.skal, /60 personer har tittat/);
});

test("inget sänkförslag när sänkningen ändå är nära, för få tittat, eller intresse finns", () => {
  assert.equal(pris.prisRekommendation(lage({ nextDropAt: om(1) }), { ...inget, exponering: 60 }, 0, NU), null);
  assert.equal(pris.prisRekommendation(lage(), { ...inget, exponering: 10 }, 0, NU), null);
  assert.equal(pris.prisRekommendation(lage(), { ...inget, exponering: 60, sparade: 1, bud: 1 }, 0, NU), null);
});

test("behåll: nytt intresse och sänkningen nära", () => {
  const r = pris.prisRekommendation(lage({ nextDropAt: om(2) }), { ...inget, kontakter: 1 }, 0, NU);
  assert.equal(r?.typ, "behall");
  assert.match(r!.skal, /en köpare har hört av sig/);
  assert.equal(pris.prisRekommendation(lage({ nextDropAt: om(6) }), { ...inget, kontakter: 1 }, 0, NU), null, "sänkningen långt bort");
});

test("aldrig förslag vid bud, golv, omläggning eller stoppad klocka", () => {
  const mycket = { ...inget, exponering: 100 };
  assert.equal(pris.prisRekommendation(lage(), mycket, 1, NU), null);
  assert.equal(pris.prisRekommendation(lage({ floorReachedAt: om(-1) }), mycket, 0, NU), null);
  assert.equal(pris.prisRekommendation(lage({ currentPrice: 1200 }), mycket, 0, NU), null);
  assert.equal(pris.prisRekommendation(lage({ omlaggningPagar: true }), mycket, 0, NU), null);
  assert.equal(pris.prisRekommendation(lage({ nextDropAt: null }), mycket, 0, NU), null);
  assert.equal(pris.prisRekommendation(null, mycket, 0, NU), null);
});

function mobel(pl: PrisLage): Mobel {
  return {
    jobId: "j1",
    titel: "Sjuan",
    pris: pl,
    statistik: {
      tradera: {
        at: NU.toISOString(),
        igar: null,
        historik: [],
        annonser: [
          { itemId: 1, aktiv: true, status: "Active", visningar: 90, bevakare: 0, bud: 0, prisSek: 2400, slutar: null, typ: null, url: null, aktuell: true, konversationer: null },
        ],
      },
      blocket: null,
    },
  };
}

test("brevet visar rekommendationen med godkänn- och nekaknapp", () => {
  const m = mobel(lage());
  const fore = { at: om(-4), perMobel: { j1: { traderaVisningar: 30, traderaBevakare: 0, traderaBud: 0, blocketKlick: null, blocketKontakter: null, blocketFavoriter: null } } };
  const rek = prisRekommendationer([m], fore, NU, 4);
  assert.equal(rek.get("j1")?.typ, "sank");
  const f = pris.nyttForslag("j1", "anna@example.se", rek.get("j1")!, NU);
  const brev = byggBrev("anna@example.se", [m], fore, null, NU, 4, { j1: f });
  assert.match(brev.body, /PRISFÖRSLAG: Sänk till 2\s040 kr nu\?/);
  assert.match(brev.subject, /ett prisförslag väntar/);
  assert.match(brev.body, new RegExp(`Ja, sänk till 2\\s040 kr: https://loopa\\.nu/api/butik/statistikbrev/pris\\?f=${f.id}&t=[\\w-]+&val=ja`));
  assert.match(brev.body, /Nej, följ planen: .*val=nej/);
  assert.match(brev.html!, /Prisförslag · ditt svar behövs/);
  assert.match(brev.html!, /Vi har ett prisförslag för Sjuan/);
  assert.match(brev.html!, /val=ja/);
  assert.doesNotMatch(byggBrev("anna@example.se", [m], fore, null, NU, 4).html!, /Prisförslag/, "utan förslag inget block");
});

function jobb(pl: Partial<PriceLadder> = {}): ConditionJob {
  const ladder: PriceLadder = {
    startPrice: 2400,
    floorPrice: 1200,
    weeklyDropPct: 0.15,
    currentPrice: 2400,
    nextDropAt: om(5),
    drops: [],
    floorReachedAt: null,
    lastError: null,
    chosenAt: om(-10),
    listingMode: null,
    ...pl,
  };
  return { id: "j1", priceLadder: ladder } as unknown as ConditionJob;
}

function beroenden(job: ConditionJob, lever = true, bud = false) {
  const sparade: ConditionJob[] = [];
  const admin: string[] = [];
  return {
    sparade,
    admin,
    d: {
      getJob: async () => job,
      persist: async (j: ConditionJob) => void sparade.push(j),
      annonsenLever: async () => lever,
      intervallMs: () => 7 * DAG,
      harBud: async () => bud,
      meddelaAdmin: async (amne: string) => void admin.push(amne),
    },
  };
}

test("godkänt sänkförslag tidigarelägger sänkningen till nu, en gång", async () => {
  const job = jobb();
  const f = pris.nyttForslag("j1", "anna@example.se", pris.prisRekommendation(lage(), { ...inget, exponering: 60 }, 0, NU)!, NU);
  pris.sparaForslag([f]);
  const { d, sparade, admin } = beroenden(job);
  const u = await pris.besluta(f.id, "ja", NU, d);
  assert.equal(u.ok, true);
  assert.deepEqual(admin, ["j1: säljaren godkände sänkning till 2\u00a0040 kr"]);
  assert.match(u.text, /sänks till 2\s040 kr/);
  assert.equal(job.priceLadder!.nextDropAt, NU.toISOString());
  assert.equal(sparade.length, 1);
  const igen = await pris.besluta(f.id, "ja", NU, d);
  assert.equal(igen.ok, false, "redan besvarat");
  assert.equal(sparade.length, 1);
});

test("godkänt behållförslag flyttar sänkningen en takt framåt", async () => {
  const job = jobb({ nextDropAt: om(2) });
  const f = pris.nyttForslag("j1", "anna@example.se", pris.prisRekommendation(lage({ nextDropAt: om(2) }), { ...inget, kontakter: 2 }, 0, NU)!, NU);
  pris.sparaForslag([f]);
  const { d } = beroenden(job);
  assert.equal((await pris.besluta(f.id, "ja", NU, d)).ok, true);
  assert.equal(job.priceLadder!.nextDropAt, om(9));
});

test("ingenting verkställs när priset ändrats, möbeln är borta, förslaget nekats, gått ut eller är ett prov", async () => {
  const rek = pris.prisRekommendation(lage(), { ...inget, exponering: 60 }, 0, NU)!;
  const forsok = async (job: ConditionJob, opt: { lever?: boolean; val?: "ja" | "nej"; nu?: Date; prov?: boolean } = {}) => {
    const f = pris.nyttForslag("j1", "anna@example.se", rek, NU, opt.prov);
    pris.sparaForslag([f]);
    const { d, sparade } = beroenden(job, opt.lever ?? true);
    const u = await pris.besluta(f.id, opt.val ?? "ja", opt.nu ?? NU, d);
    return { u, sparade };
  };
  const andrat = await forsok(jobb({ currentPrice: 2040 }));
  assert.equal(andrat.u.ok, false);
  assert.match(andrat.u.text, /ändrats/);
  assert.equal((await forsok(jobb(), { lever: false })).u.ok, false);
  const nej = await forsok(jobb(), { val: "nej" });
  assert.equal(nej.u.ok, true);
  assert.equal(nej.sparade.length, 0);
  assert.equal((await forsok(jobb(), { nu: new Date(NU.getTime() + 8 * DAG) })).u.ok, false);
  const prov = await forsok(jobb(), { prov: true });
  assert.match(prov.u.text, /provbrev/);
  assert.equal(prov.sparade.length, 0);
});

test("sidan: fel signatur avvisas, GET ändrar ingenting, POST verkställer", async () => {
  const job = jobb();
  const f = pris.nyttForslag("j1", "anna@example.se", pris.prisRekommendation(lage(), { ...inget, exponering: 60 }, 0, NU)!, NU);
  pris.sparaForslag([f]);
  const { d, sparade } = beroenden(job);
  const server: Server = createServer((req, res) => {
    void pris.hanteraPrisforslag(req, res, new URL(req.url!, "http://x"), d);
  });
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  const lank = pris.forslagLankar(f.id)!.ja.replace("https://loopa.nu", `http://127.0.0.1:${port}`);
  try {
    assert.equal((await fetch(lank.replace(/t=[^&]+/, "t=fel"))).status, 400);
    const get = await fetch(lank);
    assert.equal(get.status, 200);
    const sidan = await get.text();
    assert.match(sidan, /Sänk till 2\s040 kr nu\?/);
    assert.match(sidan, /val=nej/, "båda svaren går att ge på sidan");
    assert.equal(sparade.length, 0, "GET rör inget");
    const post = await fetch(lank, { method: "POST" });
    assert.equal(post.status, 200);
    assert.match(await post.text(), /Klart!/);
    assert.equal(sparade.length, 1);
  } finally {
    server.close();
  }
});

test("bud som kommit efter brevet: ett ja sänker inte", async () => {
  const job = jobb();
  const f = pris.nyttForslag("j1", "anna@example.se", pris.prisRekommendation(lage(), { ...inget, exponering: 60 }, 0, NU)!, NU);
  pris.sparaForslag([f]);
  const { d, sparade } = beroenden(job, true, true);
  const u = await pris.besluta(f.id, "ja", NU, d);
  assert.equal(u.ok, false);
  assert.match(u.text, /bud/);
  assert.equal(sparade.length, 0);
  assert.equal(job.priceLadder!.nextDropAt, om(5));
});

test("ett svar raderar inte förslag som sparats under tiden (kvällens utskick)", async () => {
  const job = jobb();
  const rek = pris.prisRekommendation(lage(), { ...inget, exponering: 60 }, 0, NU)!;
  const f = pris.nyttForslag("j1", "anna@example.se", rek, NU);
  pris.sparaForslag([f]);
  const annan = pris.nyttForslag("j2", "bo@example.se", rek, NU);
  const { d } = beroenden(job);
  // Ett annat förslag sparas medan svaret väntar på jobbet.
  const u = await pris.besluta(f.id, "ja", NU, {
    ...d,
    getJob: async () => {
      pris.sparaForslag([annan]);
      return job;
    },
  });
  assert.equal(u.ok, true);
  assert.ok(pris.hamtaForslag(annan.id), "det andra förslaget finns kvar");
  assert.ok(pris.hamtaForslag(f.id)?.beslut, "svaret är bokfört");
});

// ─── Golvet nått: förslag att gå under det lägsta priset ─────────────────────────────────────────

const golvLage = (p: Partial<PrisLage> = {}) => lage({ currentPrice: 1200, floorPrice: 1200, nextDropAt: null, floorReachedAt: om(-5), ...p });

test("golv: priset har legat på lägsta priset i dagar utan intresse — föreslå ett steg under", () => {
  const r = pris.prisRekommendation(golvLage(), { ...inget, exponering: 40 }, 0, NU);
  assert.equal(r?.typ, "golv");
  assert.equal(r?.franPris, 1200);
  assert.equal(r?.tillPris, 1020);
  assert.equal(r?.nastaSankning, om(-5));
  assert.match(r!.varfor, /legat på ditt lägsta pris i 5 dagar/);
  assert.match(r!.varfor, /40 personer har tittat/);
  assert.match(pris.forslagRubrik(r!), /Ett sista steg ner till 1\s020 kr\?/);
  assert.deepEqual(pris.knappText(r!), { ja: "Ja, sänk till 1 020 kr", nej: "Nej, behåll 1 200 kr" });
});

test("golv: inget förslag för tidigt, vid kontakt, bud, omläggning eller när steget blir för litet", () => {
  assert.equal(pris.prisRekommendation(golvLage({ floorReachedAt: om(-1) }), inget, 0, NU), null);
  assert.equal(pris.prisRekommendation(golvLage(), { ...inget, kontakter: 1 }, 0, NU), null);
  assert.equal(pris.prisRekommendation(golvLage(), inget, 1, NU), null);
  assert.equal(pris.prisRekommendation(golvLage({ omlaggningPagar: true }), inget, 0, NU), null);
  assert.equal(pris.prisRekommendation(golvLage({ currentPrice: 50, floorPrice: 50 }), inget, 0, NU), null);
});

test("golv: brevet visar förslaget och säger att priset ligger kvar om man inte svarar", () => {
  const m = mobel(golvLage());
  const rek = prisRekommendationer([m], null, NU, 4);
  assert.equal(rek.get("j1")?.typ, "golv");
  const f = pris.nyttForslag("j1", "anna@example.se", rek.get("j1")!, NU);
  const brev = byggBrev("anna@example.se", [m], null, null, NU, 4, { j1: f });
  assert.match(brev.body, /PRISFÖRSLAG: Ett sista steg ner till 1\s020 kr\?/);
  assert.match(brev.body, /Nej, behåll 1\s200 kr: .*val=nej/);
  assert.match(brev.html!, /ett steg under ditt lägsta pris/);
  assert.match(brev.html!, /Svarar du inte ligger priset kvar på 1\s200&nbsp;kr/);
});

test("golv: ja sänker golvet och låter prisstegen ta steget; prisstegen landar exakt på det nya priset", async () => {
  const { plannedDrop } = await import("../server/src/priceLadder.js");
  const job = jobb({ currentPrice: 1200, nextDropAt: null, floorReachedAt: om(-5) });
  const f = pris.nyttForslag("j1", "anna@example.se", pris.prisRekommendation(golvLage(), inget, 0, NU)!, NU);
  pris.sparaForslag([f]);
  const { d, admin } = beroenden(job);
  const u = await pris.besluta(f.id, "ja", NU, d);
  assert.equal(u.ok, true);
  assert.match(u.text, /sänks till 1\s020 kr/);
  assert.match(admin[0], /under lägsta priset till 1\s020 kr/);
  const l = job.priceLadder!;
  assert.equal(l.floorPrice, 1020);
  assert.equal(l.floorReachedAt, null);
  assert.equal(l.nextDropAt, NU.toISOString());
  assert.deepEqual(plannedDrop(l, NU.getTime(), 7 * DAG), { to: 1020, nextDropAt: null, weeks: 1 });
});

test("golv: nej ändrar ingenting och samma förslag tjatar inte i nästa brev", async () => {
  const job = jobb({ currentPrice: 1200, nextDropAt: null, floorReachedAt: om(-5) });
  const f = pris.nyttForslag("jgolv", "anna@example.se", pris.prisRekommendation(golvLage(), inget, 0, NU)!, NU);
  pris.sparaForslag([f]);
  assert.equal(pris.golvNekatNyligen("jgolv", NU), false);
  const { d, sparade } = beroenden(job);
  const u = await pris.besluta(f.id, "nej", NU, d);
  assert.match(u.text, /ligger kvar på 1\s200 kr/);
  assert.equal(sparade.length, 0);
  assert.equal(job.priceLadder!.floorPrice, 1200);
  assert.equal(pris.golvNekatNyligen("jgolv", new Date(NU.getTime() + 4 * DAG)), true);
  assert.equal(pris.golvNekatNyligen("jgolv", new Date(NU.getTime() + 15 * DAG)), false);
});

test("golv: priset eller golvet ändrat sedan brevet — ingenting verkställs; bud stoppar", async () => {
  const rek = pris.prisRekommendation(golvLage(), inget, 0, NU)!;
  const forsok = async (job: ConditionJob, bud = false) => {
    const f = pris.nyttForslag("j1", "anna@example.se", rek, NU);
    pris.sparaForslag([f]);
    const { d, sparade } = beroenden(job, true, bud);
    return { u: await pris.besluta(f.id, "ja", NU, d), sparade };
  };
  const ny = await forsok(jobb({ currentPrice: 1500, nextDropAt: om(3), floorReachedAt: null }));
  assert.equal(ny.u.ok, false);
  assert.equal(ny.sparade.length, 0);
  const annatGolv = await forsok(jobb({ currentPrice: 1200, nextDropAt: null, floorReachedAt: om(-1) }));
  assert.equal(annatGolv.u.ok, false);
  const bud = await forsok(jobb({ currentPrice: 1200, nextDropAt: null, floorReachedAt: om(-5) }), true);
  assert.equal(bud.u.ok, false);
  assert.match(bud.u.text, /bud/);
  assert.equal(bud.sparade.length, 0);
});

// ─── Statistikbrevet till säljaren ───────────────────────────────────────────
//
// Brevet byggs ur samma siffror som annonsvyn, ett per säljare, och visar förändringen sedan förra
// brevet. Takten och tidsfönstret prövas som rena funktioner.

import { test } from "node:test";
import assert from "node:assert/strict";

const { arDags, byggBrev, harStartat, inomSkickfonstret, summaFor, titelFor } = await import("../server/src/statistikBrev.js");
import type { Mobel } from "../server/src/statistikBrev.js";
import type { ConditionJob } from "../server/src/types.js";

const AT = "2026-11-23T08:00:00.000Z";

function mobel(jobId: string, titel: string, visningar: number, klick: number): Mobel {
  return {
    jobId,
    titel,
    statistik: {
      tradera: {
        at: AT,
        igar: null,
        historik: [],
        annonser: [
          {
            itemId: 1,
            aktiv: true,
            status: "Active",
            visningar,
            bevakare: 3,
            bud: 0,
            prisSek: 1200,
            slutar: null,
            typ: null,
            url: null,
            aktuell: true,
            konversationer: 2,
          },
        ],
      },
      blocket: {
        at: AT,
        annonser: [
          {
            adId: "26757853",
            aktuell: true,
            url: null,
            dagarKvar: 12,
            status: null,
            klick,
            kontakter: 1,
            favoriter: 8,
            klickOkadSynlighet: null,
            mejlnotiser: null,
            pushnotiser: null,
            besokare: 40,
            besokFordelning: null,
            perDag: [],
          },
        ],
      },
    },
  };
}

test("ett brev per säljare med ett avsnitt per möbel", () => {
  const brev = byggBrev("anna@example.se", [mobel("a", "Sjuan", 340, 80), mobel("b", "Soffbord", 12, 5)], null);
  assert.equal(brev.to, "anna@example.se");
  assert.equal(brev.subject, "Morgonrapport: så går försäljningen av dina 2 möbler");
  assert.match(brev.body, /── Sjuan ──/);
  assert.match(brev.body, /── Soffbord ──/);
  assert.match(brev.body, /Visningar: 340 totalt\n/, "ingen historik → bara totalen");
  assert.match(brev.body, /Klick: 80 totalt\n/);
  assert.match(brev.body, /Ligger ute, 1\s200 kr/);
  assert.match(brev.body, /12 dagar kvar/);
  assert.match(brev.html!, /12 dagar kvar/);
  assert.match(brev.html!, /2 personer har sparat|hört av sig/);
  assert.match(brev.body, /Köpare som skrivit: 2/);
  assert.doesNotMatch(brev.body, /totalt, /, "utan historik finns inget att jämföra med");
});

test("andra brevet visar förändringen sedan förra", () => {
  const m = mobel("a", "Sjuan", 340, 80);
  const fore = { at: "2026-11-16T08:00:00.000Z", perMobel: { a: { ...summaFor(mobel("a", "Sjuan", 288, 80).statistik) } } };
  const brev = byggBrev("anna@example.se", [m], fore);
  assert.equal(brev.subject, "Morgonrapport: så går försäljningen av Sjuan");
  assert.match(brev.body, /Visningar: 340 totalt, \+52 sedan 16 nov/);
  assert.match(brev.body, /Klick: 80 totalt, ±0 sedan 16 nov/);
  assert.match(brev.body, /sedan förra rapporten/);
});

test("takten: dags efter rätt antal dagar, aldrig när avstängt", () => {
  const nu = new Date(AT);
  assert.equal(arDags(null, nu, 7), true);
  assert.equal(arDags("2026-11-20T08:00:00.000Z", nu, 7), false);
  assert.equal(arDags("2026-11-16T09:00:00.000Z", nu, 7), true, "en timmes marginal");
  assert.equal(arDags(null, nu, 0), false);
});

test("skickfönstret: från 18:00 svensk tid och två timmar framåt", () => {
  assert.equal(inomSkickfonstret(new Date("2026-11-23T16:59:00.000Z"), "18:00"), false); // 17:59 i Stockholm
  assert.equal(inomSkickfonstret(new Date("2026-11-23T17:00:00.000Z"), "18:00"), true); // 18:00
  assert.equal(inomSkickfonstret(new Date("2026-11-23T18:50:00.000Z"), "18:00"), true); // 19:50
  assert.equal(inomSkickfonstret(new Date("2026-11-23T19:00:00.000Z"), "18:00"), false); // 20:00
  assert.equal(inomSkickfonstret(new Date("2026-06-23T16:10:00.000Z"), "18:00"), true); // sommartid: 18:10
  assert.equal(inomSkickfonstret(new Date("2026-11-23T02:00:00.000Z"), "18:00"), false); // 03
});

test("startdagen: inget före STATISTIK_BREV_FORST, svensk dag", () => {
  assert.equal(harStartat(new Date("2026-12-01T22:59:00.000Z"), "2026-12-02"), false); // 23:59 1 dec
  assert.equal(harStartat(new Date("2026-12-01T23:00:00.000Z"), "2026-12-02"), true); // 00:00 2 dec
  assert.equal(harStartat(new Date("2026-11-28T12:00:00.000Z"), null), true);
});

test("takten glider inte: brevet 18:05 är dags igen 18:00 fyra dagar senare", () => {
  assert.equal(arDags("2026-12-02T17:05:00.000Z", new Date("2026-12-06T17:00:00.000Z"), 4), true);
  assert.equal(arDags("2026-12-02T17:05:00.000Z", new Date("2026-12-05T17:00:00.000Z"), 4), false);
});

test("titeln: annonsrubrik, annars märke och modell", () => {
  assert.equal(titelFor({ identity: { brand: "Fritz Hansen", model: "Sjuan" } } as unknown as ConditionJob), "Fritz Hansen Sjuan");
  assert.equal(titelFor({} as unknown as ConditionJob), "Din möbel");
});

test("EMAIL_PROVIDER=smtp ger one.com-avsändaren, inte filen", async () => {
  const { sender } = await import("../server/src/notify/outbox.js");
  const fore = process.env.EMAIL_PROVIDER;
  process.env.EMAIL_PROVIDER = "smtp";
  try {
    assert.equal(sender().name, "smtp");
  } finally {
    if (fore === undefined) delete process.env.EMAIL_PROVIDER;
    else process.env.EMAIL_PROVIDER = fore;
  }
});

test("gamla siffror utelämnas och varje kanal visar sin avläsning", async () => {
  const { farskaSiffror, behallForra } = await import("../server/src/statistikBrev.js");
  const m = mobel("a", "Sjuan", 340, 80);
  m.statistik.blocket!.at = "2026-11-19T16:43:00.000Z";
  const s = farskaSiffror(m.statistik, new Date("2026-11-23T18:00:00.000Z"));
  assert.ok(s.tradera, "Tradera från i dag står kvar");
  assert.equal(s.blocket, null, "Blocket från fyra dagar sedan tas bort");
  const brev = byggBrev("anna@example.se", [{ ...m, statistik: s }], null);
  assert.doesNotMatch(brev.body, /Blocket —|Klick:/);
  assert.match(brev.body, /på Tradera: totalt/);
  assert.match(brev.body, /\(avläst 23 november/);
  const behallen = behallForra(summaFor(s), summaFor(m.statistik));
  assert.equal(behallen.blocketKlick, 80, "nästa jämförelse utgår från senast visade Blocket-tal");
});

test("HTML-versionen: rubrik, bild, knapp, gröna lappar och escapad titel", () => {
  const m = { ...mobel("a", "Bord <med> & \"citat\"", 340, 80), bildUrl: "https://loopa.nu/api/cards/LP-X/cover", kortUrl: "https://loopa.nu/c/LP-X" };
  const fore = { at: "2026-11-19T08:00:00.000Z", perMobel: { a: summaFor(mobel("a", "x", 288, 80).statistik) } };
  const brev = byggBrev("anna@example.se", [m], fore);
  assert.ok(brev.html);
  assert.match(brev.html!, /Så går försäljningen av din möbel/);
  assert.match(brev.html!, /Bord &lt;med&gt; &amp; &quot;citat&quot;/);
  assert.doesNotMatch(brev.html!, /<med>/);
  assert.match(brev.html!, /src="https:\/\/loopa\.nu\/api\/cards\/LP-X\/cover"/);
  assert.match(brev.html!, /href="https:\/\/loopa\.nu\/c\/LP-X"[^>]*>Se annonsen/);
  assert.match(brev.html!, />\+52</);
  assert.match(brev.html!, />Totalt</);
  assert.match(brev.html!, /Sedan 19 nov/);
  assert.match(brev.body, /Annonsen: https:\/\/loopa\.nu\/c\/LP-X/);
});

test("förnamnet hälsar, och dagsdiagrammet räknas ur Traderas dagspunkter och Blockets historik", async () => {
  const { perDag } = await import("../server/src/statistikBrevHtml.js");
  const m = mobel("a", "Sjuan", 340, 80);
  m.statistik.tradera!.historik = [
    { at: "2026-11-20T10:00:00.000Z", visningar: 10, bevakare: 0, bud: 0 },
    { at: "2026-11-21T10:00:00.000Z", visningar: 16, bevakare: 0, bud: 0 },
    { at: "2026-11-22T10:00:00.000Z", visningar: 4, bevakare: 0, bud: 0 }, // omlagd: ny annons, ny räkning
  ];
  m.statistik.blocket!.annonser[0].perDag = [{ datum: "2026-11-22", klick: 5 } as never];
  const dagar = perDag(m, new Date("2026-11-23T12:00:00.000Z"));
  assert.deepEqual(dagar.map((d) => [d.datum, d.antal]), [["2026-11-21", 6], ["2026-11-22", 9], ["2026-11-23", 0]]);
  const brev = byggBrev("anna@example.se", [m], null, "Anna");
  assert.match(brev.html!, /God morgon Anna!/);
  assert.match(brev.body, /^MORGONRAPPORT – .+\n\nGod morgon Anna!/);
});

test("första brevet räknar 'sedan senast' ur historiken, och en omläggning ger inga negativa visningar", async () => {
  const { summaVid, jamforelseFor, okning } = await import("../server/src/statistikBrev.js");
  const m = mobel("a", "Sjuan", 30, 20);
  m.statistik.tradera!.historik = [
    { at: "2026-11-18T10:00:00.000Z", visningar: 10, bevakare: 1, bud: 0 },
    { at: "2026-11-19T10:00:00.000Z", visningar: 14, bevakare: 2, bud: 0 },
    { at: "2026-11-23T10:00:00.000Z", visningar: 30, bevakare: 3, bud: 0 },
  ];
  m.statistik.blocket!.annonser[0].perDag = [
    { datum: "2026-11-18", klick: 4, chattsvar: 0, mejlsvar: 0, favoriter: 5 },
    { datum: "2026-11-19", klick: 6, chattsvar: 0, mejlsvar: 0, favoriter: 6 },
    { datum: "2026-11-21", klick: 7, chattsvar: 1, mejlsvar: 0, favoriter: 7 },
    { datum: "2026-11-23", klick: 3, chattsvar: 0, mejlsvar: 0, favoriter: 8 },
  ] as never;
  const vid = summaVid(m, new Date("2026-11-19T12:00:00.000Z"));
  assert.equal(vid.traderaVisningar, 14);
  assert.equal(vid.traderaBevakare, 2);
  assert.equal(vid.blocketKlick, 10, "20 totalt minus 7 + 3 efter den 19:e");
  assert.equal(vid.blocketKontakter, 0);
  assert.equal(vid.blocketFavoriter, 6);
  const j = jamforelseFor([m], null, new Date("2026-11-23T12:00:00.000Z"), 4);
  assert.equal(j.kalla, "historik");
  assert.equal(j.perMobel.a.traderaVisningar, 14);
  assert.equal(summaVid(m, new Date("2026-11-10T12:00:00.000Z")).traderaVisningar, null, "före historiken: okänt, inte noll");
  assert.equal(okning(4, 22, true), 4, "omlagd annons: allt den nya fått är nytt");
  assert.equal(okning(1, 3, false), -2, "bevakare kan gå ner på riktigt");
  const brev = byggBrev("anna@example.se", [m], null, "Anna", new Date("2026-11-23T12:00:00.000Z"), 4);
  assert.match(brev.body, /Visningar: 30 totalt, \+16 sedan 19 nov/);
  assert.match(brev.html!, /Senaste 4 dagarna/);
  assert.match(brev.html!, />\+26</, "summan överst: 16 visningar + 10 klick");
});

test("Traderas totala visningar räknas över omläggningar", async () => {
  const { traderaVisningarTotalt } = await import("../server/src/statistikBrev.js");
  const h = [
    { at: "2026-11-18T10:00:00.000Z", visningar: 20 },
    { at: "2026-11-19T10:00:00.000Z", visningar: 35 },
    { at: "2026-11-22T10:00:00.000Z", visningar: 4 }, // omlagd
    { at: "2026-11-23T10:00:00.000Z", visningar: 26 },
  ];
  assert.equal(traderaVisningarTotalt(h), 35 + 4 + 22);
  assert.equal(traderaVisningarTotalt(h, new Date("2026-11-19T12:00:00.000Z")), 35);
  assert.equal(traderaVisningarTotalt([]), null);
});

test("en Blocket-annons som lades upp efter jämförelsedagen räknas som helt ny", async () => {
  const { summaVid } = await import("../server/src/statistikBrev.js");
  const m = mobel("a", "Sjuan", 30, 15);
  m.statistik.blocket!.annonser[0].perDag = [{ datum: "2026-11-23", klick: 15, chattsvar: 0, mejlsvar: 0, favoriter: 1 }] as never;
  const vid = summaVid(m, new Date("2026-11-19T12:00:00.000Z"));
  assert.equal(vid.blocketKlick, 0);
  assert.equal(vid.blocketFavoriter, 0);
});

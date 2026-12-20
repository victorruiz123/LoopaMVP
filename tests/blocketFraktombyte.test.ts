// Omställningen av äldre Blocket-annonser till frakt utanför priset (blocket/fraktombyte.ts), och de
// små byggstenarna runt den: vilken sort en annons är, orten i "Hämtas i …" och leveransmeningen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fraktombyteVantar, godkant, nastaSteg, prisEfterOmbyte, publiktSynlig } from "../server/src/integrations/blocket/fraktombyte.js";
import { blocketFraktIPris } from "../server/src/hemleverans.js";
import { stadaOrt } from "../server/src/integrations/blocket/saljare.js";
import { hamtaEllerFrakt } from "../server/src/adContent.js";
import type { ConditionJob } from "../server/src/types.js";

const NU = Date.parse("2026-12-20T12:00:00Z");

function jobb(id: string, blocket: Record<string, unknown> | null, ladder?: number): ConditionJob {
  return {
    id,
    blocket: blocket ? { status: "published", url: `https://www.blocket.se/${id.slice(0, 4)}`, steps: [], ...blocket } : undefined,
    priceLadder: ladder ? { currentPrice: ladder } : undefined,
  } as unknown as ConditionJob;
}

test("en publicerad annons utan flaggan har frakten i priset; en ny eller omställd har det inte", () => {
  assert.equal(blocketFraktIPris(jobb("a", {})), true);
  assert.equal(blocketFraktIPris(jobb("a", { fraktUtanfor: true })), false);
  assert.equal(blocketFraktIPris(jobb("a", { status: "publishing" })), false, "på väg upp blir den nya sorten");
  assert.equal(blocketFraktIPris(jobb("a", null)), false);
});

test("BLOCKET_FRAKTOMBYTE styr vilka annonser som ställs om", () => {
  const gammal = jobb("993b08eb-0000", {});
  delete process.env.BLOCKET_FRAKTOMBYTE;
  assert.equal(fraktombyteVantar(gammal), false, "av som förval");
  process.env.BLOCKET_FRAKTOMBYTE = "alla";
  assert.equal(fraktombyteVantar(gammal), true);
  assert.equal(fraktombyteVantar(jobb("993b08eb-0000", { fraktUtanfor: true })), false, "redan omställd");
  process.env.BLOCKET_FRAKTOMBYTE = "993b08eb";
  assert.equal(fraktombyteVantar(gammal), true);
  assert.equal(fraktombyteVantar(jobb("35d112ba-0000", {})), false);
  process.env.BLOCKET_FRAKTOMBYTE = "0";
  assert.equal(fraktombyteVantar(gammal), false);
  delete process.env.BLOCKET_FRAKTOMBYTE;
});

test("en i taget: nästa ställs om först när den förra är Aktiv, och en Nekad stoppar allt", () => {
  process.env.BLOCKET_FRAKTOMBYTE = "alla";
  try {
    const a = jobb("aaaaaaaa-1", {});
    const b = jobb("bbbbbbbb-1", {});
    assert.deepEqual(nastaSteg([a, b], NU), { slag: "stall_om", job: a });

    const omstalld = (lage: string | null, lastAt: string | null) =>
      jobb("cccccccc-1", { fraktUtanfor: true, fraktombyte: { at: "2026-12-20T11:00:00Z", lage, lastAt, fel: null, nastaForsokAt: null } });
    assert.equal(nastaSteg([omstalld("Granskas", "2026-12-20T11:50:00Z"), a], NU).slag, "vanta", "nyss läst: vänta");
    assert.equal(nastaSteg([omstalld("Granskas", "2026-12-20T11:00:00Z"), a], NU).slag, "las", "dags att läsa läget igen");
    assert.equal(nastaSteg([omstalld(null, null), a], NU).slag, "las", "läget okänt: läs det först");
    assert.deepEqual(nastaSteg([omstalld("Aktiv", "2026-12-20T11:50:00Z"), a], NU), { slag: "stall_om", job: a }, "godkänd: nästa");
    assert.equal(nastaSteg([omstalld("Nekad", "2026-12-20T11:50:00Z"), a], NU).slag, "stopp");

    const vantar = jobb("dddddddd-1", { fraktombyte: { at: null, lage: null, lastAt: null, fel: "x", nastaForsokAt: "2026-12-20T18:00:00Z" } });
    assert.equal(nastaSteg([vantar], NU).slag, "klart", "ett fel försöks igen först efter omförsökstiden");
    assert.equal(nastaSteg([jobb("e", { fraktUtanfor: true })], NU).slag, "klart");
  } finally {
    delete process.env.BLOCKET_FRAKTOMBYTE;
  }
});

test("priset efter omställningen är möbelpriset annonsen bekräftats ligga på, utan frakten", () => {
  assert.equal(prisEfterOmbyte(jobb("a", { pris: { bekraftat: 1200 } }, 1000)), 1200);
  assert.equal(prisEfterOmbyte(jobb("a", {}, 999.6)), 1000);
  assert.equal(prisEfterOmbyte(jobb("a", {})), null);
});

test("orten städas till något som går att skriva i en mening", () => {
  assert.equal(stadaOrt("Solna"), "Solna");
  assert.equal(stadaOrt("STOCKHOLM"), "Stockholm");
  assert.equal(stadaOrt("upplands väsby"), "Upplands Väsby");
  assert.equal(stadaOrt("Enskede, Stockholm"), "Enskede, Stockholm");
  assert.equal(stadaOrt("113 59 Stockholm"), "Stockholm", "inget postnummer i texten");
  assert.equal(stadaOrt("  "), null);
  assert.equal(stadaOrt(12345), null);
});

test("leveransmeningen: hämtas i orten eller fraktas för beloppet, aldrig en gissad plats", () => {
  assert.deepEqual(hamtaEllerFrakt("Solna", 600), [
    "Hämtas i Solna eller fraktas för 600 kr.",
    "Du kan hämta möbeln själv i Solna, eller få den hemkörd av en budfirma för 600 kr — då väljer du leveranstid via SMS. Frakten ingår inte i priset.",
  ]);
  assert.equal(hamtaEllerFrakt(null, 700)[0], "Hämtas eller fraktas för 700 kr.");
});

test("Aktiv på Mina annonser räcker inte: den publika sidan måste svara (uppmätt 2026-12-20)", async () => {
  assert.equal(godkant("Aktiv", true), "Aktiv");
  assert.equal(godkant("Aktiv", false), "Granskas", "publik 404 = ändringen granskas");
  assert.equal(godkant("Aktiv", null), "Granskas", "går det inte att avgöra väntar vi");
  assert.equal(godkant("Nekad", false), "Nekad");
  const svar = (status: number) => (async () => new Response(null, { status })) as unknown as typeof fetch;
  assert.equal(await publiktSynlig("https://www.blocket.se/1", svar(404)), false);
  assert.equal(await publiktSynlig("https://www.blocket.se/1", svar(301)), true);
  assert.equal(await publiktSynlig("https://www.blocket.se/1", svar(503)), null);
  assert.equal(await publiktSynlig(null, svar(200)), null);
});

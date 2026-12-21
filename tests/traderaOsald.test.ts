import { test } from "node:test";
import assert from "node:assert/strict";
import { classify } from "../server/src/integrations/tradera/mail.js";
import { laggUppOsaldIgen, type OsaltBeroenden } from "../server/src/integrations/tradera/osald.js";
import type { ConditionJob } from "../server/src/types.js";

const job = (itemId: number | null, status = "published") => ({ id: "j1", tradera: { status, itemId } }) as unknown as ConditionJob;

function beroenden(over: Partial<OsaltBeroenden> = {}): OsaltBeroenden & { publicerade: number } {
  const d = {
    publicerade: 0,
    butiksLage: async () => "live",
    traderaLage: async () => ({ totalBids: 0, maxBidSek: 750, ended: true, gotBidders: false, gotWinner: false, endDate: "2026-12-21" }),
    publicera: async () => {
      d.publicerade++;
      return { status: "uppe" as const };
    },
    nyttItemId: async () => 999,
    ...over,
  };
  return d;
}

test("ämnesraden 'Osålt objekt' känns igen — och är inte en försäljning", () => {
  const body = "Din annons är avslutad Den blev inte såld tyvärr, men om du filar lite på den kan nästa omstart bli en fullträff!";
  assert.equal(classify("Osålt objekt: IKEA Rosentorp bänkhöjd stol i svart (751378929)", body), "osald");
  assert.equal(classify("Sålt objekt: IKEA Ektorp (762183782)", "Grattis, din vara är såld"), "sald");
});

test("en osåld annons läggs upp igen som en ny annons", async () => {
  const d = beroenden();
  const ut = await laggUppOsaldIgen(job(123), "LP-1", 123, d);
  assert.equal(ut.outcome, "upplagd-igen");
  assert.equal(ut.nyttItemId, 999);
  assert.equal(d.publicerade, 1);
});

test("mejl om en äldre annons lägger inte upp en till", async () => {
  const d = beroenden();
  const ut = await laggUppOsaldIgen(job(456), "LP-1", 123, d);
  assert.equal(ut.outcome, "noterad");
  assert.equal(d.publicerade, 0);
});

test("en såld eller reserverad möbel läggs inte upp igen", async () => {
  for (const lage of ["sold", "reserved", "delivered"]) {
    const d = beroenden({ butiksLage: async () => lage });
    assert.equal((await laggUppOsaldIgen(job(123), "LP-1", 123, d)).outcome, "noterad");
    assert.equal(d.publicerade, 0);
  }
});

test("Traderas API måste bekräfta: avslutad och utan vinnare", async () => {
  const lever = beroenden({ traderaLage: async () => ({ totalBids: 0, maxBidSek: 1, ended: false, gotBidders: false, gotWinner: false, endDate: null }) });
  assert.equal((await laggUppOsaldIgen(job(123), "LP-1", 123, lever)).outcome, "noterad");
  const vinnare = beroenden({ traderaLage: async () => ({ totalBids: 1, maxBidSek: 1, ended: true, gotBidders: true, gotWinner: true, endDate: null }) });
  assert.equal((await laggUppOsaldIgen(job(123), "LP-1", 123, vinnare)).outcome, "noterad");
  const tyst = beroenden({ traderaLage: async () => null });
  assert.equal((await laggUppOsaldIgen(job(123), "LP-1", 123, tyst)).outcome, "noterad");
  assert.equal(lever.publicerade + vinnare.publicerade + tyst.publicerade, 0);
});

test("en annons som redan är på väg upp rörs inte", async () => {
  const d = beroenden();
  assert.equal((await laggUppOsaldIgen(job(123, "publishing"), "LP-1", 123, d)).outcome, "noterad");
  assert.equal(d.publicerade, 0);
});

test("kommer den nya annonsen inte upp står det i utfallet", async () => {
  const d = beroenden({ publicera: async () => ({ status: "fel" as const, fel: "Tradera svarade 500" }) });
  const ut = await laggUppOsaldIgen(job(123), "LP-1", 123, d);
  assert.equal(ut.outcome, "noterad");
  assert.match(ut.outcomeNote ?? "", /kom inte upp: Tradera svarade 500/);
});

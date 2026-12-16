// ─── Köpsökningen: källor, sållning, budget och Traderas nya anrop ───────────────────────────────────
//
// Inga nätanrop och ingen AI. Tradera-svaret är en minimal kopia av formen i butik-tradera.test.ts,
// och fetch ersätts så att vi kan läsa exakt vad som skickas.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Läses vid modulens laddning, så det måste sättas före importen.
process.env.HITTA_SOURCE_TIMEOUT_MS = "60";

const { prefilter } = await import("../server/src/hitta/prefilter.js");
const { runSources } = await import("../server/src/hitta/sources/index.js");
const { phrasesFor } = await import("../server/src/hitta/sources/tradera.js");
const { assertCanSpend, BudgetExceeded, record, remainingSek, spentSek } = await import("../server/src/hitta/budget.js");
const { searchTraderaWide, searchTradera, clearTraderaCache } = await import("../server/src/integrations/tradera/search.js");
const { emptySpec } = await import("../server/src/hitta/types.js");
import type { Listing, SourceAdapter } from "../server/src/hitta/types.js";

function L(over: Partial<Listing> & { title: string }): Listing {
  const id = over.key ?? over.title;
  return {
    key: id,
    source: "tradera",
    url: `https://exempel.se/${encodeURIComponent(id)}`,
    description: null,
    priceSek: 1000,
    shippingSek: null,
    location: null,
    imageUrls: ["https://exempel.se/a.jpg"],
    sellerCondition: null,
    endsAt: null,
    listedAt: null,
    isAuction: false,
    ...over,
  };
}

const spec = (over: Partial<ReturnType<typeof emptySpec>> = {}) => ({ ...emptySpec("soffa"), ...over });

// ─── Sållningen ──────────────────────────────────────────────────────────────────────────────────

test("sållningen tar bort slutade annonser och annonser över taket men behåller okänt pris", () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const { candidates, stats } = prefilter(
    [
      L({ title: "Soffa grön", key: "a", priceSek: 4000 }),
      L({ title: "Soffa röd", key: "b", priceSek: 9000 }),
      L({ title: "Soffa blå", key: "c", priceSek: null }),
      L({ title: "Soffa gul", key: "d", endsAt: past }),
    ],
    spec({ maxPriceSek: 5000 }),
  );
  assert.deepEqual(candidates.map((c) => c.listing.key).sort(), ["a", "c"]);
  assert.equal(stats.overPrice, 1);
  assert.equal(stats.ended, 1);
});

test("modellträff i rubriken går före märke, och rubrik före beskrivning", () => {
  const { candidates } = prefilter(
    [
      L({ title: "Fåtölj Eames", key: "brand-only" }),
      L({ title: "Eames lounge chair", key: "model", priceSek: 5000 }),
      L({ title: "Fin fåtölj", key: "desc", description: "Liknar lounge chair" }),
    ],
    { ...emptySpec("fåtölj"), brands: ["Eames"], models: ["lounge chair"] },
  );
  assert.deepEqual(candidates.map((c) => c.listing.key), ["model", "brand-only", "desc"]);
});

test("ord matchas som hela ord: 'ek' träffar inte 'kontor'", () => {
  const { candidates } = prefilter(
    [L({ title: "Kontorsstol", key: "a" }), L({ title: "Matbord i ek", key: "b" })],
    { ...emptySpec(""), keywords: ["ek"] },
  );
  assert.deepEqual(candidates.map((c) => c.listing.key), ["b"]);
});

test("uteslutna ord tar bort annonsen oavsett hur bra den träffar", () => {
  const { candidates, stats } = prefilter(
    [L({ title: "Soffa defekt", key: "a" }), L({ title: "Soffa hel", key: "b" })],
    spec({ excludeWords: ["defekt"] }),
  );
  assert.deepEqual(candidates.map((c) => c.listing.key), ["b"]);
  assert.equal(stats.excluded, 1);
});

test("samma annons på två sajter slås ihop, men inte när priset skiljer", () => {
  const { candidates, stats } = prefilter(
    [
      L({ title: "IKEA Söderhamn 3-sits soffa grå", key: "tradera:1", source: "tradera", priceSek: 3000 }),
      L({ title: "IKEA Söderhamn 3-sits soffa grå", key: "blocket:9", source: "blocket", priceSek: 3050 }),
      L({ title: "IKEA Söderhamn 3-sits soffa grå", key: "vinted:5", source: "vinted", priceSek: 6000 }),
    ],
    spec({ keywords: ["söderhamn"] }),
  );
  assert.equal(candidates.length, 2);
  assert.equal(stats.duplicates, 1);
});

test("2-sits och 3-sits soffa till samma pris är två annonser, inte en dubblett", () => {
  const { candidates, stats } = prefilter(
    [
      L({ title: "Soffa 2-sits grå", key: "a", priceSek: 2000 }),
      L({ title: "Soffa 3-sits grå", key: "b", priceSek: 2000 }),
    ],
    spec(),
  );
  assert.equal(candidates.length, 2);
  assert.equal(stats.duplicates, 0);
});

test("okänd ort behålls, fel ort tas bort", () => {
  const { candidates, stats } = prefilter(
    [
      L({ title: "Soffa", key: "a", location: "Göteborg" }),
      L({ title: "Soffa 2", key: "b", location: "Stockholm" }),
      L({ title: "Soffa 3", key: "c", location: null }),
    ],
    spec({ regions: ["stockholm"] }),
  );
  assert.deepEqual(candidates.map((c) => c.listing.key).sort(), ["b", "c"]);
  assert.equal(stats.wrongRegion, 1);
});

test("utan sökord behålls allt som klarar hårda krav", () => {
  const { candidates } = prefilter([L({ title: "Vad som helst", key: "a" })], emptySpec(""));
  assert.equal(candidates.length, 1);
});

test("sållningen lämnar högst `limit` kandidater", () => {
  const many = Array.from({ length: 40 }, (_, i) => L({ title: `Soffa nr ${i} unik${i}x`, key: `k${i}`, priceSek: 1000 + i * 100 }));
  assert.equal(prefilter(many, spec(), { limit: 10 }).candidates.length, 10);
});

// ─── Källregistret ───────────────────────────────────────────────────────────────────────────────

const okSource = (id: "loopa" | "tradera", items: Listing[]): SourceAdapter => ({
  id, label: id, missing: () => null, search: async () => items,
});

test("en källa utan åtkomst rapporteras som ej ansluten och fäller inget", async () => {
  const waiting: SourceAdapter = { id: "blocket", label: "Blocket", missing: () => "väntar", search: async () => { throw new Error("ska inte köras"); } };
  const run = await runSources(spec(), [okSource("tradera", [L({ title: "Soffa" })]), waiting]);
  assert.equal(run.listings.length, 1);
  const blocket = run.reports.find((r) => r.id === "blocket")!;
  assert.equal(blocket.status, "ej_ansluten");
  assert.equal(run.reports.find((r) => r.id === "tradera")!.status, "ok");
});

test("en källa som kastar eller hänger fäller inte de andra", async () => {
  const broken: SourceAdapter = { id: "vinted", label: "Vinted", missing: () => null, search: async () => { throw new Error("500 från källan"); } };
  const slow: SourceAdapter = { id: "sellpy", label: "Sellpy", missing: () => null, search: () => new Promise(() => {}) };
  const run = await runSources(spec(), [okSource("tradera", [L({ title: "Soffa" })]), broken, slow]);
  assert.equal(run.listings.length, 1);
  assert.equal(run.reports.find((r) => r.id === "vinted")!.status, "fel");
  assert.match(run.reports.find((r) => r.id === "vinted")!.note ?? "", /500/);
  assert.equal(run.reports.find((r) => r.id === "sellpy")!.status, "tidsgrans");
});

test("Tradera-fraserna går från snävast till bredast utan dubbletter", () => {
  const phrases = phrasesFor({ ...emptySpec("eames lounge chair"), brands: ["Eames"], models: ["Lounge"], keywords: ["fåtölj", "läder"] });
  assert.deepEqual(phrases, ["Eames Lounge", "eames lounge chair", "Eames fåtölj läder"]);
  assert.deepEqual(phrasesFor(emptySpec("soffa")), ["soffa"]);
  assert.deepEqual(phrasesFor(emptySpec("")), []);
});

// ─── Budgeten ────────────────────────────────────────────────────────────────────────────────────

test("budgeten stoppar före ett steg som inte ryms och överlever omstart", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hitta-budget-"));
  process.env.HITTA_DATA_DIR = dir;
  process.env.HITTA_BUDGET_SEK = "1";
  try {
    assert.equal(spentSek(), 0);
    assertCanSpend(0.5);
    record("test", 0.05); // 0,55 kr
    assert.ok(Math.abs(spentSek() - 0.55) < 1e-9);
    assert.ok(Math.abs(remainingSek() - 0.45) < 1e-9);
    assertCanSpend(0.4);
    assert.throws(() => assertCanSpend(0.5), BudgetExceeded);
    // En ny "process" läser samma fil.
    assert.ok(fs.existsSync(path.join(dir, "budget.json")));
  } finally {
    delete process.env.HITTA_DATA_DIR;
    delete process.env.HITTA_BUDGET_SEK;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── Traderas anrop ──────────────────────────────────────────────────────────────────────────────

const ITEM =
  `<Items><Id>111</Id><ShortDescription>Eames lounge chair</ShortDescription><BuyItNowPrice>4500</BuyItNowPrice>` +
  `<MaxBid xsi:nil="true"/><ThumbnailLink>https://img.tradera.net/thumbs/1/a.jpg</ThumbnailLink>` +
  `<EndDate>2099-09-05T20:26:14.404+02:00</EndDate><IsEnded>false</IsEnded><ItemType>PureBuyItNow</ItemType>` +
  `<ItemUrl>http://www.tradera.com/item/1/111/eames</ItemUrl><CategoryId>302538</CategoryId></Items>`;

async function withFakeTradera<T>(run: (bodies: string[]) => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const bodies: string[] = [];
  process.env.TRADERA_APP_ID = "test";
  process.env.TRADERA_APP_KEY = "test";
  clearTraderaCache();
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    return new Response(`<soap:Envelope>${ITEM}</soap:Envelope>`, { status: 200 });
  }) as typeof fetch;
  try {
    return await run(bodies);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.TRADERA_APP_ID;
    delete process.env.TRADERA_APP_KEY;
    clearTraderaCache();
  }
}

test("köpsökningen frågar Tradera i hela Sverige, alla kategorier, med beskrivningssök och prisgränser", async () => {
  await withFakeTradera(async (bodies) => {
    const products = await searchTraderaWide("eames", { minPriceSek: 1000, maxPriceSek: 5000 });
    assert.equal(products.length, 1);
    assert.equal(products[0].id, "tradera:111");
    const body = bodies[0];
    assert.match(body, /<CountyId>0<\/CountyId>/);
    assert.match(body, /<CategoryId>0<\/CategoryId>/);
    assert.match(body, /<SearchInDescription>true<\/SearchInDescription>/);
    assert.match(body, /<PriceMinimum>1000<\/PriceMinimum>/);
    assert.match(body, /<PriceMaximum>5000<\/PriceMaximum>/);
  });
});

test("butikens Tradera-sökning är oförändrad: Stockholm och bara rubriker", async () => {
  await withFakeTradera(async (bodies) => {
    await searchTradera("soffa", []);
    const body = bodies[0];
    assert.match(body, /<CountyId>1<\/CountyId>/);
    assert.match(body, /<SearchInDescription>false<\/SearchInDescription>/);
    assert.match(body, /<PriceMinimum xsi:nil="true"\/>/);
  });
});

// ─── Facebook-kontoräcket ────────────────────────────────────────────────────────────────────────

test("FACEBOOK_ACCOUNT_ID: ett id gäller, tomt och '-' betyder ingen kontroll", async () => {
  const { facebookAccountId } = await import("../server/src/integrations/facebook/config.js");
  const before = process.env.FACEBOOK_ACCOUNT_ID;
  try {
    process.env.FACEBOOK_ACCOUNT_ID = " 100090024781765 ";
    assert.equal(facebookAccountId(), "100090024781765");
    process.env.FACEBOOK_ACCOUNT_ID = "-";
    assert.equal(facebookAccountId(), null);
    process.env.FACEBOOK_ACCOUNT_ID = "  ";
    assert.equal(facebookAccountId(), null);
    delete process.env.FACEBOOK_ACCOUNT_ID;
    assert.equal(facebookAccountId(), null);
  } finally {
    if (before === undefined) delete process.env.FACEBOOK_ACCOUNT_ID;
    else process.env.FACEBOOK_ACCOUNT_ID = before;
  }
});

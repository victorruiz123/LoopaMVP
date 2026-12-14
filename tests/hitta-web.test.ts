// ─── Webbkällorna: läsarna, den hövliga hämtningen och källan som knyter ihop dem ─────────────────────
//
// Fixturerna nedan är MINIMALA kopior av den STRUKTUR som uppmättes på riktiga söksidor 2026-12-12
// (Blocket JSON-LD, Auctionets react-prop, Vinteds Next-data, Plicks kort) — inte av sidornas innehåll.
// Testerna går aldrig mot nätet.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.HITTA_WEB_MIN_INTERVAL_MS = "0";

const P = await import("../server/src/hitta/web/parsers.js");
const F = await import("../server/src/hitta/web/fetcher.js");
const { createWebSource } = await import("../server/src/hitta/web/source.js");
const { emptySpec } = await import("../server/src/hitta/types.js");

// ─── Läsarna ─────────────────────────────────────────────────────────────────────────────────────

test("Blocket: annonserna läses ur schema.org-listan och brödsmulan hoppas över", () => {
  const crumbs = JSON.stringify({ "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", item: "https://www.blocket.se" }] }).replace(/\//g, "\\u002F");
  const collection = {
    "@type": "CollectionPage",
    mainEntity: {
      "@type": "ItemList",
      itemListElement: [
        { "@type": "ListItem", position: 1, item: { "@type": "Product", name: "Eames Lounge Chair & Ottoman", description: "Eames Lounge Chair & Ottoman", offers: { "@type": "Offer", price: "59000", priceCurrency: "SEK", itemCondition: "https://schema.org/UsedCondition" }, image: "https://images.blocketcdn.se/a", url: "https://www.blocket.se/recommerce/forsale/item/28739202" } },
        { "@type": "ListItem", position: 2, item: { "@type": "Product", name: "Gungstol RAR", description: "Original i nyskick", brand: { "@type": "Brand", name: "Vitra" }, offers: { price: "3800", priceCurrency: "SEK" }, image: ["https://images.blocketcdn.se/b"], url: "https://www.blocket.se/recommerce/forsale/item/28884093" } },
        { "@type": "ListItem", position: 3, item: { "@type": "Product", name: "Utan länk" } },
      ],
    },
  };
  const html = `<script type="application/ld+json">${crumbs}</script><script type="application/ld+json">${JSON.stringify(collection)}</script>`;
  const listings = P.parseBlocket(html);
  assert.equal(listings.length, 2);
  assert.equal(listings[0].key, "blocket:28739202");
  assert.equal(listings[0].priceSek, 59000);
  assert.equal(listings[0].sellerCondition, "Begagnad");
  assert.equal(listings[0].description, null); // samma som rubriken: ingen dubblett
  assert.match(listings[1].description!, /Märke: Vitra/);
  assert.match(listings[1].description!, /Original i nyskick/);
  assert.deepEqual(listings[1].imageUrls, ["https://images.blocketcdn.se/b"]);
});

test("Blocket: en sida utan annonslista är ett fel, inte ett tomt lager", () => {
  assert.throws(() => P.parseBlocket("<html>ingen data</html>"), /ändrat form/);
});

const escAttr = (o: unknown) => JSON.stringify(o).replace(/&/g, "&amp;").replace(/"/g, "&quot;");

test("Auctionet: annonserna läses ur react-propen, med pris, bud och sluttid", () => {
  const props = {
    translations: { shared: { generic_error: { title: "Något blev fel!" } } },
    items: [
      { id: 5577544, shortTitle: "RAY &amp; CHARLES EAMES …", longTitle: "5577544. RAY & CHARLES EAMES. för Vitra, set Eames Plastic Chairs (5).", url: "/sv/5577544-ray-charles-eames", mainImageUrl: "https://images.auctionet.com/m.jpg", imageUrls: ["https://images.auctionet.com/1.jpg", "https://images.auctionet.com/2.jpg"], amountLabel: "2 bud", amountValue: "823 SEK", amountTitle: "Värdering: 2 254 SEK", auctionEndTime: "9 tim 36 min" },
      { id: 1, shortTitle: "Utan pris", url: "/sv/1-x", mainImageUrl: "https://images.auctionet.com/x.jpg", amountValue: "12 EUR" },
    ],
  };
  const now = Date.parse("2026-12-12T12:00:00Z");
  const listings = P.parseAuctionet(`<div data-controller="react-root" data-react-root-props-value="${escAttr(props)}"></div>`, now);
  assert.equal(listings.length, 2);
  assert.equal(listings[0].key, "auctionet:5577544");
  assert.equal(listings[0].url, "https://auctionet.com/sv/5577544-ray-charles-eames");
  assert.equal(listings[0].title, "RAY & CHARLES EAMES. för Vitra, set Eames Plastic Chairs (5).");
  assert.equal(listings[0].priceSek, 823);
  assert.equal(listings[0].isAuction, true);
  assert.equal(listings[0].imageUrls.length, 2);
  assert.match(listings[0].description!, /Värdering: 2 254 SEK/);
  assert.equal(listings[0].endsAt, new Date(now + (9 * 60 + 36) * 60_000).toISOString());
  assert.equal(listings[1].priceSek, null); // EUR blir inte ett påhittat kronbelopp
});

test("Auctionet: en söksida utan träffar är tom, en sida utan söksideform är ett fel", () => {
  assert.deepEqual(P.parseAuctionet(`<div data-react-root-props-value="${escAttr({ translations: {} })}"></div>`), []);
  assert.throws(() => P.parseAuctionet("<html>annat</html>"), /ändrat form/);
});

/** Bygger en Next.js-flödesbit så som sidan skriver den: en JS-sträng i self.__next_f.push. */
const nextChunk = (text: string) => `<script>self.__next_f.push([1,${JSON.stringify(text)}])</script>`;

test("Vinted: annonserna läses ur Next-datan, även när listan är delad över två bitar", () => {
  const items = [
    { id: 111, productItem: { id: 111, title: "Eames DSW stol", url: "/items/111-eames-dsw", price: { amount: "127.72", currencyCode: "SEK" }, totalItemPrice: { amount: "141.61", currencyCode: "SEK" }, thumbnailUrl: "https://images1.vinted.net/t/a.webp", photos: [{ url: "https://images1.vinted.net/f/a.webp" }, { url: "https://images1.vinted.net/f/b.webp" }], itemBox: { firstLine: "Eames", secondLine: "Mycket bra" } } },
    { id: 222, productItem: { id: 222, title: "Annan stol", url: "/items/222-annan", price: { amount: "50", currencyCode: "PLN" }, thumbnailUrl: "https://images1.vinted.net/t/c.webp", photos: [] } },
  ];
  const json = JSON.stringify({ catalog: { items } });
  const cut = json.indexOf("Annan") - 20;
  const html = nextChunk("0:[\"$\",\"div\"]\n") + nextChunk(`1:${json.slice(0, cut)}`) + nextChunk(json.slice(cut));
  const listings = P.parseVinted(html);
  assert.equal(listings.length, 2);
  assert.equal(listings[0].key, "vinted:111");
  assert.equal(listings[0].url, "https://www.vinted.se/items/111-eames-dsw");
  assert.equal(listings[0].priceSek, 128);
  assert.equal(listings[0].sellerCondition, "Mycket bra");
  assert.match(listings[0].description!, /Märke: Eames/);
  assert.match(listings[0].description!, /141 kr|142 kr/);
  assert.equal(listings[0].imageUrls.length, 2);
  assert.equal(listings[1].priceSek, null); // PLN blir inte ett påhittat kronbelopp
  assert.deepEqual(listings[1].imageUrls, ["https://images1.vinted.net/t/c.webp"]);
});

test("Vinted: kategoriträdet (items utan productItem) tas inte för annonser", () => {
  const html = nextChunk(JSON.stringify({ menu: { items: [{ id: 1, title: "Kläder", url: "/catalog/1" }] } }));
  assert.throws(() => P.parseVinted(html), /ändrat form/);
});

const PLICK_CARD = (href: string, alt: string, price: string) => `<div class="listing-card-component">
  <div class="listing-card-component__header"><a href="/profiler/x"><span>Alice</span></a></div>
  <div class="listing-card-component__media"> <a href="${href}"> <div class="listing-card-component__image">
    <img class="listing-card-component__card-image" alt="${alt}" src="https://p-cdn.plick.se/item_image/abc/w300_q90.webp" /></div></a></div>
  <div class="listing-card-component__footer"><div><div class="listing-card-component__title">ODK EAM</div>
  <div class="listing-card-component__details">M · Mycket bra skick</div></div>
  <div><div class="listing-card-component__price">${price}</div></div></div></div>`;

test("Plick: korten läses med titel, pris, skick och bild", () => {
  const html = `<turbo-frame id="listing_index">${PLICK_CARD("/trenchcoats/morkgra-trenchcoat-med-skarp-rA2mbE7RQz1mAly1BM34", "Mörkgrå trenchcoat med skärp - : Elegant &amp; varm", "1 180 SEK")}</turbo-frame>`;
  const [l] = P.parsePlick(html);
  assert.equal(l.key, "plick:rA2mbE7RQz1mAly1BM34");
  assert.equal(l.url, "https://www.plick.se/trenchcoats/morkgra-trenchcoat-med-skarp-rA2mbE7RQz1mAly1BM34");
  assert.equal(l.title, "Mörkgrå trenchcoat med skärp");
  assert.equal(l.priceSek, 1180);
  assert.equal(l.sellerCondition, "Mycket bra skick");
  assert.match(l.description!, /Elegant & varm/);
  assert.match(l.description!, /Storlek: M/);
});

test("Plick: en söksida utan kort är tom, en annan sida är ett fel", () => {
  assert.deepEqual(P.parsePlick('<turbo-frame id="listing_index"></turbo-frame>'), []);
  assert.throws(() => P.parsePlick("<html>annat</html>"), /ändrat form/);
});

test("parseSek läser kronor och ingenting annat", () => {
  assert.equal(P.parseSek("2 254 SEK"), 2254);
  assert.equal(P.parseSek("1 234,50 kr"), 1234);
  assert.equal(P.parseSek("12 EUR"), null);
  assert.equal(P.parseSek(null), null);
});

// ─── robots.txt och hämtningen ───────────────────────────────────────────────────────────────────

test("robots: längsta regeln vinner, jokertecken och Allow fungerar", () => {
  const r = F.parseRobots(`User-agent: *\nDisallow: /search*q=\nDisallow: /admin\nAllow: /admin/public\n`);
  assert.equal(r.allows("/search?q=soffa"), false);
  assert.equal(r.allows("/catalog?search_text=x"), true);
  assert.equal(r.allows("/admin/hemligt"), false);
  assert.equal(r.allows("/admin/public/x"), true);
});

test("robots: vår egen grupp går före *, och ett uttalat förbud märks", () => {
  const r = F.parseRobots(`# Notice: Crawling x.se is prohibited unless you have written permission.\nUser-agent: *\nDisallow: /\n\nUser-agent: LoopaBot\nDisallow: /privat\n`);
  assert.equal(r.prohibited, true);
  assert.equal(r.allows("/search?q=1"), true);
  assert.equal(r.allows("/privat/x"), false);
});

type Route = (url: string) => Response | Promise<Response>;

async function withFetch<T>(route: Route, run: (calls: string[]) => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const calls: string[] = [];
  F.clearWebCaches();
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    return route(url);
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = real;
    F.clearWebCaches();
    delete process.env.HITTA_PERMISSION_BLOCKET;
  }
}

const text = (body: string, status = 200) => new Response(body, { status });

beforeEach(() => F.clearWebCaches());

test("hämtningen identifierar sig som LoopaBot och cachar sidan", async () => {
  const seen: string[] = [];
  const real = globalThis.fetch;
  F.clearWebCaches();
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (!url.endsWith("/robots.txt")) seen.push(String((init?.headers as Record<string, string>)["User-Agent"]));
    return url.endsWith("/robots.txt") ? text("User-agent: *\nDisallow: /nej\n") : text("<html>ok</html>");
  }) as typeof fetch;
  try {
    assert.equal(await F.fetchPage("plick", "https://www.plick.se/produkter?query=a"), "<html>ok</html>");
    await F.fetchPage("plick", "https://www.plick.se/produkter?query=a");
    assert.equal(seen.length, 1); // andra anropet kom ur cachen
    assert.match(seen[0], /^LoopaBot\/1\.0 /);
    assert.ok(/^[\x20-\x7e]*$/.test(seen[0]), "användaragenten måste vara ren ASCII");
  } finally {
    globalThis.fetch = real;
  }
});

test("ett robots-förbud mot sökvägen stoppar hämtningen innan sidan frågas", async () => {
  await withFetch((url) => (url.endsWith("/robots.txt") ? text("User-agent: *\nDisallow: /sch/\n") : text("<html></html>")), async (calls) => {
    await assert.rejects(() => F.fetchPage("ebay", "https://www.ebay.com/sch/i.html?_nkw=x"), (e: InstanceType<typeof F.WebFetchError>) => e.kind === "robots");
    assert.equal(calls.filter((u) => !u.endsWith("/robots.txt")).length, 0);
  });
});

test("ett uttalat krav på skriftligt tillstånd kräver att ni slagit på HITTA_PERMISSION_<KÄLLA>", async () => {
  const route: Route = (url) =>
    url.endsWith("/robots.txt")
      ? text("# Notice: Crawling blocket.se is prohibited unless you have written permission.\nUser-agent: *\nDisallow: /saved-searches\n")
      : text("<html>söksida</html>");
  await withFetch(route, async (calls) => {
    await assert.rejects(
      () => F.fetchPage("blocket", "https://www.blocket.se/recommerce/forsale/search?q=a"),
      (e: InstanceType<typeof F.WebFetchError>) => e.kind === "tillstand" && /HITTA_PERMISSION_BLOCKET=1/.test(e.message),
    );
    assert.equal(calls.filter((u) => !u.endsWith("/robots.txt")).length, 0);
    process.env.HITTA_PERMISSION_BLOCKET = "1";
    assert.equal(await F.fetchPage("blocket", "https://www.blocket.se/recommerce/forsale/search?q=a"), "<html>söksida</html>");
  });
});

test("blir vi blockerade försöker vi inte ta oss förbi: ett anrop, ett tydligt fel", async () => {
  await withFetch((url) => (url.endsWith("/robots.txt") ? text("") : text("Forbidden", 403)), async (calls) => {
    await assert.rejects(
      () => F.fetchPage("vinted", "https://www.vinted.se/catalog?search_text=a"),
      (e: InstanceType<typeof F.WebFetchError>) => e.kind === "blockerad" && /LoopaBot/.test(e.message),
    );
    assert.equal(calls.filter((u) => !u.endsWith("/robots.txt")).length, 1);
  });
});

test("en omdirigering till en annan sajt avbryter hämtningen", async () => {
  await withFetch(
    (url) => {
      if (url.endsWith("/robots.txt")) return text("");
      const res = text("<html>annan sajt</html>");
      Object.defineProperty(res, "url", { value: "https://annan-sajt.example/x" });
      return res;
    },
    async () => {
      await assert.rejects(() => F.fetchPage("plick", "https://www.plick.se/produkter?query=a"), /skickade oss vidare/);
    },
  );
});

// ─── Källan ──────────────────────────────────────────────────────────────────────────────────────

const L = (key: string) => ({ key, source: "plick" as const, url: `https://x.se/${key}`, title: key, description: null, priceSek: 1, shippingSek: null, location: null, imageUrls: [], sellerCondition: null, endsAt: null, listedAt: null, isAuction: false });

test("faller en fras men inte alla returneras det som hämtades; faller alla kastas det första felet", async () => {
  const route: Route = (url) => (url.endsWith("/robots.txt") ? text("") : url.includes("query=bra") ? text("ok") : text("nej", 500));
  await withFetch(route, async () => {
    const src = createWebSource({ id: "plick", label: "Plick", searchUrl: (p) => `https://www.plick.se/produkter?query=${encodeURIComponent(p)}`, parse: () => [L("a")] });
    const spec = { ...emptySpec("fel"), brands: ["bra"] }; // fraser: "bra", "fel", "bra"→(brand+kw)
    const found = await src.search(spec);
    assert.deepEqual(found.map((l) => l.key), ["a"]);
    await assert.rejects(() => src.search(emptySpec("bara fel")), /svarade 500/);
  });
});

test("HITTA_SOURCE_<KÄLLA>=0 stänger en källa", () => {
  const src = createWebSource({ id: "plick", label: "Plick", searchUrl: () => "https://www.plick.se/", parse: () => [] });
  assert.equal(src.missing(), null);
  process.env.HITTA_SOURCE_PLICK = "0";
  try {
    assert.match(src.missing() ?? "", /HITTA_SOURCE_PLICK=0/);
  } finally {
    delete process.env.HITTA_SOURCE_PLICK;
  }
});

// ─── Sellpy och ägarens tillstånd ────────────────────────────────────────────────────────────────

const SELLPY_ARTICLE = (id: string, name: string, price: number, extra = "") =>
  `<article><a href="/item/${id}" aria-label="${name}"><img src="x"></a><a href="/item/${id}"><h3>${name}</h3></a><a href="/item/${id}"><p>${price} SEK</p></a></article>` +
  `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org/", "@type": "Product", name, image: `https://prod.images.sellpy.net/${id}.jpg`, brand: { "@type": "Brand", name: "Eames Office" }, itemCondition: "https://schema.org/UsedCondition", offers: { "@type": "Offer", price, priceCurrency: "SEK" }, ...JSON.parse(extra || "{}") })}</script>`;

test("Sellpy: varje kort parkopplas med sitt Product, och länken byggs ur /item/-id:t", () => {
  const html = "<html>" + "x".repeat(21_000) + SELLPY_ARTICLE("DcyHqQXyNG", "Eames Office, Blyertspennor", 110) + SELLPY_ARTICLE("Abc123XyZ9", "Eames Office, Affisch", 250) +
    `<script type="application/ld+json">{"@type":"WebSite"}</script></html>`;
  const listings = P.parseSellpy(html);
  assert.equal(listings.length, 2);
  assert.equal(listings[0].key, "sellpy:DcyHqQXyNG");
  assert.equal(listings[0].url, "https://www.sellpy.se/item/DcyHqQXyNG");
  assert.equal(listings[0].priceSek, 110);
  assert.equal(listings[0].sellerCondition, "Begagnad");
  assert.equal(listings[0].description, null); // märket står redan i rubriken
  assert.equal(listings[1].key, "sellpy:Abc123XyZ9");
  assert.equal(listings[1].priceSek, 250);
});

test("Sellpy: det oritade skalet är ett fel, en ritad sida utan träffar är tom", () => {
  assert.throws(() => P.parseSellpy("<html><body><div id='root'></div></body></html>"), /ändrat form/);
  assert.deepEqual(P.parseSellpy("<html>" + "x".repeat(30_000) + "</html>"), []);
});

test("ägarens tillstånd går före robots.txt, och kan återkallas per källa", async () => {
  const route: Route = (url) =>
    url.endsWith("/robots.txt")
      ? text("# Notice: Crawling x.se is prohibited unless you have written permission.\nUser-agent: *\nDisallow: /search\n")
      : text("<html>söksida</html>");
  await withFetch(route, async (calls) => {
    // Utan beskedet stoppas den, med beskedet går den igenom och robots.txt läses inte ens.
    await assert.rejects(() => F.fetchPage("sellpy", "https://www.sellpy.se/search?query=a"), (e: InstanceType<typeof F.WebFetchError>) => e.kind === "tillstand");
    F.clearWebCaches();
    assert.equal(await F.fetchPage("sellpy", "https://www.sellpy.se/search?query=a", undefined, { ownerPermission: true }), "<html>söksida</html>");
    assert.equal(calls.filter((u) => u.endsWith("/robots.txt")).length, 1); // bara från det första försöket

    process.env.HITTA_PERMISSION_SELLPY = "0";
    try {
      F.clearWebCaches();
      await assert.rejects(
        () => F.fetchPage("sellpy", "https://www.sellpy.se/search?query=a", undefined, { ownerPermission: true }),
        (e: InstanceType<typeof F.WebFetchError>) => e.kind === "tillstand" && /återkallat/.test(e.message),
      );
    } finally {
      delete process.env.HITTA_PERMISSION_SELLPY;
    }
  });
});

test("render-läget går via webbläsaren och blockeringar rapporteras som blockerade", async () => {
  const rendered: string[] = [];
  F.setRenderer(async (url) => {
    rendered.push(url.href);
    return url.search.includes("blockad")
      ? { status: 403, html: "", finalUrl: url.href }
      : { status: 200, html: "<html>ritad</html>", finalUrl: url.href };
  });
  try {
    await withFetch(() => text(""), async (calls) => {
      assert.equal(await F.fetchPage("sellpy", "https://www.sellpy.se/search?query=ok", undefined, { render: true, ownerPermission: true }), "<html>ritad</html>");
      await assert.rejects(
        () => F.fetchPage("sellpy", "https://www.sellpy.se/search?query=blockad", undefined, { render: true, ownerPermission: true }),
        (e: InstanceType<typeof F.WebFetchError>) => e.kind === "blockerad",
      );
      assert.equal(rendered.length, 2);
      assert.equal(calls.filter((u) => !u.endsWith("/robots.txt")).length, 0, "ritade sidor ska inte hämtas två gånger");
    });
  } finally {
    F.setRenderer();
  }
});

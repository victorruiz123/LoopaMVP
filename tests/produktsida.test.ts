// ─── Allmän produktsideläsning (server/src/produktsida.ts), 2026-12-17 ─────────────────────────────────────────────────────────────────────────────────────────────────
//
// Strukturerna i proven är de som mättes på riktiga butiker 2026-12-17 (IKEA, Mio, Furniturebox, Jotex, Ellos, Chilli, Bolia, Sofacompany, Soffadirekt): en kategorisida som lämnade sex bilder på andra soffor,
// relaterade kort med länk, tygrutor i etiketter, ett galleri där en bild bara heter "Studio". Inga nätanrop.

import { test } from "node:test";
import assert from "node:assert/strict";

const P = await import("../server/src/produktsida.js");
const R = await import("../server/src/referensbild.js");

const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;
const sida = (huvud: string, kropp = "") => `<html><head>${huvud}</head><body>${kropp}</body></html>`;

// --- JSON-LD: bara sidans egen produkt ------------------------------------------------------------------------------------------------------------------------------------------------------------

test("lasStrukturerat: en kategorisida (ItemList) har ingen egen produkt och lämnar inga bilder — Chillis Helsinki-fall", () => {
  const kategori = ld({
    "@type": "ItemList",
    name: "3 sits soffa",
    itemListElement: ["Rossita Lyx", "Havana", "Valencia", "Elise", "Menard"].map((n, i) => ({ "@type": "ListItem", position: i, name: `${n} 3-sits soffa`, image: { "@type": "ImageObject", url: `https://cdn.test/${n}.jpg` } })),
  });
  const s = P.lasStrukturerat(sida(kategori), "https://shop.test/soffor");
  assert.equal(s.lista, true);
  assert.deepEqual(s.produkter, []);
  const full = R.lasSida(sida(`<title>3 sits soffa - Köp billigt</title>${kategori}`, "<h1>3 sits soffa</h1>"), "https://shop.test/soffor/helsinki-3-sits");
  assert.equal(full.bilder.length, 0, "ingen av listans produkter blir en kandidatbild");
  assert.equal(full.lista, true);
});

test("lasStrukturerat: sidans egen Product ger sina bilder, en lista med relaterade produkter på samma sida ger inga", () => {
  const s = P.lasStrukturerat(
    sida(
      ld({ "@type": "Product", name: "Bryn Soffa 3-sits", sku: "SYN1", brand: { "@type": "Brand", name: "Rowico" }, image: ["https://cdn.test/bryn-1.jpg", { "@type": "ImageObject", url: "https://cdn.test/bryn-2.jpg" }] }) +
        ld({ "@type": "ItemList", itemListElement: [1, 2, 3].map((i) => ({ "@type": "ListItem", item: { "@type": "Product", name: `Annan ${i}`, image: `https://cdn.test/annan-${i}.jpg` } })) }),
    ),
    "https://shop.test/p/bryn",
  );
  assert.equal(s.lista, false, "en sida med egen produkt är ingen lista");
  assert.deepEqual(s.produkter.flatMap((p) => p.bilder), ["https://cdn.test/bryn-1.jpg", "https://cdn.test/bryn-2.jpg"]);
  assert.equal(s.marke, "Rowico");
});

test("lasStrukturerat: @graph med ProductGroup och flera Product (Jotex, Ellos) — alla varianter av samma produkt räknas; isRelatedTo och isSimilarTo gör det inte", () => {
  const s = P.lasStrukturerat(
    sida(
      ld({
        "@graph": [
          { "@type": "ProductGroup", name: "ROSSY soffa 3-sits", hasVariant: [{ "@type": "Product", name: "ROSSY soffa 3-sits", sku: "1983252-01", image: "https://cdn.test/rossy-01.jpg" }] },
          { "@type": "Product", name: "ROSSY soffa 3-sits", sku: "1983252-02", image: ["https://cdn.test/rossy-02a.jpg", "https://cdn.test/rossy-02b.jpg"], isRelatedTo: { "@type": "Product", name: "Annan soffa", image: "https://cdn.test/annan.jpg" } },
        ],
      }),
    ),
    "https://shop.test/rossy",
  );
  const bilder = s.produkter.flatMap((p) => p.bilder);
  assert.ok(bilder.includes("https://cdn.test/rossy-01.jpg") && bilder.includes("https://cdn.test/rossy-02a.jpg"));
  assert.ok(!bilder.some((b) => b.includes("annan")), "relaterade produkter ger inga bilder");
  assert.ok(s.produkter.every((p) => /rossy/i.test(p.namn)));
});

test("lasStrukturerat: brödsmulan ger kategorin, ogiltig JSON-LD och bilder utan adress kraschar inte", () => {
  const s = P.lasStrukturerat(
    `<script type="application/ld+json">{inte json</script>` +
      ld({ "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", name: "Soffor" }, { "@type": "ListItem", item: { name: "3-sits soffor" } }] }) +
      ld({ "@type": "Product", name: "Dakota 3-sits soffa", image: [{ "@type": "ImageObject" }, ""] }),
    "https://shop.test/dakota",
  );
  assert.deepEqual(s.typ.slice(0, 3).sort(), ["3-sits soffor", "Dakota 3-sits soffa", "Soffor"]);
  assert.deepEqual(s.produkter.flatMap((p) => p.bilder), []);
});

test("lasSida: samma bildfil i två storlekar blir en bild (Mio: ?width=1200 och ?width=1920)", () => {
  const html = sida(
    ld({ "@type": "Product", name: "Dakota 3-sits soffa", image: ["https://mcdn.test/products/1.jpg?width=1200&height=2400&output=webp", "https://mcdn.test/products/2.jpg?width=1200", "https://mcdn.test/products/1.jpg?width=1920&height=1920&crop=false"] }),
  );
  const s = R.lasSida(html, "https://shop.test/dakota");
  assert.equal(s.bilder.length, 2);
  assert.equal(P.bildNyckel("https://x.test/a.jpg?width=100"), P.bildNyckel("https://x.test/a.jpg?width=900&crop=false"));
  assert.notEqual(P.bildNyckel("https://x.test/a.jpg?id=1"), P.bildNyckel("https://x.test/a.jpg?id=2"), "en frågeparameter som väljer bild är inte storlek");
});

// --- Identiteten ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test("sidansIdentitet: modellen ska stå i produktnamnet eller rubriken — en omdirigering till en kategori faller (Soffadirekt: '2-sits soffor' för Djursholm)", () => {
  assert.equal(P.sidansIdentitet("Djursholm", { rubriker: ["2-sits soffor"] }).ok, false);
  assert.equal(P.sidansIdentitet("Djursholm", { rubriker: ["DJURSHOLM 3-sits Vitgrå"] }).ok, true);
  assert.equal(P.sidansIdentitet("Kivik", { produktnamn: ["KIVIK 3-sitssoffa - Tibbleby beige/grå"], rubriker: ["KIVIK 3-sitssoffa, Tibbleby beige/grå"] }).ok, true);
  assert.equal(P.sidansIdentitet("Valen", { produktnamn: ["Elefanten rak"], rubriker: ["Elefanten"] }).ok, false);
});

test("sidansIdentitet: en lista är aldrig en produktsida; en sida utan egna uppgifter lämnas åt de övriga kontrollerna; storleken i kortnamnet spelar ingen roll", () => {
  assert.equal(P.sidansIdentitet("Valen", { lista: true, rubriker: ["Valen"] }).ok, false);
  assert.equal(P.sidansIdentitet("Valen", {}).ok, true);
  assert.equal(P.sidansIdentitet("Zyl Puff Ø70 cm", { produktnamn: ["Zyl Puff"] }).ok, true);
  assert.equal(P.sidansIdentitet("Val", { rubriker: ["Valen"] }).ok, false, "ett kortare namn som bara börjar likadant är inte samma ord");
});

// --- Galleriet ur den ritade sidan --------------------------------------------------------------------------------------------------------------------------------------------------------

type Dom = import("../server/src/produktsida.js").DomBild;
const bild = (o: Partial<Dom> & { src: string }): Dom => ({ alt: "", w: 626, h: 414, y: 380, nw: 560, href: null, forf: ["button.kf.b3.j", "li.", "ul.m.n.kc"], val: false, ...o });
const GAL = (n: number, alt = "Bryn Soffa 3-sits - Beige - Möbler") => Array.from({ length: n }, (_, i) => bild({ src: `https://cdn.test/bryn/${i}.jpg`, alt }));

test("galleriUrDom (Chilli, Furniturebox): galleribilder som bär modellens namn tas, en rad med andra modeller längre ned tas inte", () => {
  const relaterade = ["Torpo 3-sits", "Havana 3-sits", "Copenhagen 3-sits"].map((n, i) =>
    bild({ src: `https://cdn.test/rel/${i}.jpg`, alt: `${n} Soffa i Tyg, Beige`, w: 286, h: 424, y: 2168, forf: ["div.r6.ee.au", "div.tb.tc.td", "article.vr.de.vs"] }),
  );
  const v = P.galleriUrDom([...GAL(4), ...relaterade], "Bryn", "https://shop.test/soffor/bryn-soffa-3-sits");
  assert.equal(v.bilder.length, 4);
  assert.ok(v.bilder.every((b) => b.includes("/bryn/")));
  assert.equal(v.genomNamn, 4);
});

test("galleriUrDom (Sofacompany): en galleribild som bara heter 'Studio' tas när den ligger i samma galleri och har samma storlek; relaterade kort med länk till en annan produkt tas inte", () => {
  const galleri = ["Paula, 3-sits soffa - Maya Cream", "Studio", "Paula, 3-sits soffa - Maya Cream (inspiration)"].map((alt, i) =>
    bild({ src: `https://cdn.test/g/${i}.png`, alt, w: 774, h: 876, y: 221, forf: ["div.relative.w-full.h-full", "div.absolute.inset-0", "section.ProductGallery"] }),
  );
  const kort = bild({ src: "https://cdn.test/aya/1.png", alt: "Aya, 3,5-sits soffa - Free Dune", w: 331, h: 331, y: 1610, href: "https://shop.test/sv-se/aya-3-5-sits-soffa", forf: ["span.ProductCard-Slide", "a.ProductCard-FigureLink"] });
  const v = P.galleriUrDom([...galleri, kort], "Paula", "https://shop.test/sv-se/paula-3-sits-soffa");
  assert.equal(v.bilder.length, 3);
  assert.ok(v.bilder.includes("https://cdn.test/g/1.png"), "'Studio' är med");
  assert.equal(v.genomNamn, 2);
  assert.equal(v.genomGalleri, 1);
  assert.ok(!v.bilder.some((b) => b.includes("aya")));
});

test("galleriUrDom: en bild med en annan produkts namn tas aldrig, inte ens i samma galleri och med samma storlek", () => {
  const galleri = [bild({ src: "https://cdn.test/valen/1.jpg", alt: "Valen 3-sits soffa", forf: ["li.gallery-item", "ul.gallery"] }), bild({ src: "https://cdn.test/elefanten/1.jpg", alt: "Elefanten rak soffa i linne och sammet", forf: ["li.gallery-item", "ul.gallery"] })];
  const v = P.galleriUrDom(galleri, "Valen", "https://shop.test/valen");
  assert.deepEqual(v.bilder, ["https://cdn.test/valen/1.jpg"]);
});

test("galleriUrDom (Soffadirekt): zoomlänken till bildfilen hör till galleriet, länken till en annan produkt (en fotpall) gör det inte", () => {
  const zoom = bild({ src: "https://cdn.test/rawlins/219400.jpg", alt: "RAWLINS Soffa 3-Sits Grön i gruppen Vardagsrum", w: 924, h: 559, y: 247, href: "https://cdn.test/zoom/219400_1.jpg?m=1", forf: ["picture.", "a#productzoom.ProduktBild", "div#carousel"] });
  const fotpall = bild({ src: "https://cdn.test/rawlins/219401_S.jpg", alt: "RAWLINS Fotpall Grön", w: 318, h: 192, y: 1129, href: "https://shop.test/sv/artiklar/rawlins-fotpall-gron.html", forf: ["a.", "div.slider-slide", "div.slider"] });
  const v = P.galleriUrDom([zoom, fotpall], "Rawlins", "https://shop.test/sv/artiklar/rawlins-soffa-3-sits-gron.html");
  assert.deepEqual(v.bilder, ["https://cdn.test/rawlins/219400.jpg"]);
});

test("galleriUrDom (Bolia): tygrutor och val i etiketter är inga produktbilder, inte ens när bildtexten råkar nämna modellen", () => {
  const rutor = Array.from({ length: 4 }, (_, i) => bild({ src: `https://cdn.test/s_london_${i}.webp`, alt: `Scandinavia - London - Smooth weave ${i}`, w: 200, h: 160, y: 488, val: true, forf: ["span.relative", "label.block.overflow-hidden"] }));
  assert.deepEqual(P.galleriUrDom(rutor, "Scandinavia", "https://shop.test/produkter/01-402-03").bilder, []);
});

test("galleriUrDom: för små bilder, bilder långt ned på sidan, reklam, logotyper och svg tas inte; en bild utan bevis tas inte; dubbletter slås ihop", () => {
  const v = P.galleriUrDom(
    [
      bild({ src: "https://cdn.test/valen/liten.jpg", alt: "Valen", w: 90, h: 90 }),
      bild({ src: "https://cdn.test/valen/langtned.jpg", alt: "Valen", y: 4000 }),
      bild({ src: "https://cdn.test/valen/logo.jpg", alt: "Valen logo" }),
      bild({ src: "https://cdn.test/valen/ikon.svg", alt: "Valen" }),
      bild({ src: "https://cdn.test/valen/reklam.jpg", alt: "Valen", forf: ["div.campaign-banner"] }),
      bild({ src: "https://cdn.test/nagot/okant.jpg", alt: "Soffa i vardagsrum" }),
      bild({ src: "https://cdn.test/valen/bra.jpg?width=800", alt: "Valen 3-sits" }),
      bild({ src: "https://cdn.test/valen/bra.jpg?width=1600", alt: "Valen 3-sits" }),
    ],
    "Valen",
    "https://shop.test/valen",
  );
  assert.deepEqual(v.bilder, ["https://cdn.test/valen/bra.jpg?width=800"]);
});

test("galleriUrDom: modellens namn i filnamnet räcker som bevis när bildtexten saknas; en tom ritad sida ger ingenting", () => {
  assert.deepEqual(P.galleriUrDom([bild({ src: "https://cdn.test/assets/valen-soffa-front.jpg", alt: "" })], "Valen", "https://shop.test/x").bilder, ["https://cdn.test/assets/valen-soffa-front.jpg"]);
  assert.deepEqual(P.galleriUrDom([], "Valen", "https://shop.test/x").bilder, []);
});

// ─── Facebook som källa: tolkning, personuppgifter och spärren ──────────────────────────────────────
//
// Ingen webbläsare och inget nät. Raderna efterliknar formen som lästes 2026-12-14, med påhittade namn och varor.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hitta-fb-"));
process.env.HITTA_FACEBOOK_DIR = dir;
delete process.env.HITTA_SOURCE_FACEBOOK;

const { location, price, parseGroupPosts, parseMarketplaceCards } = await import("../server/src/hitta/facebook/parse.js");
const { facebookMissing } = await import("../server/src/hitta/facebook/browser.js");
const { marketplaceUrl } = await import("../server/src/hitta/facebook/sources.js");
const { emptySpec } = await import("../server/src/hitta/types.js");
import type { RawPost } from "../server/src/hitta/facebook/parse.js";

const NOW = Date.UTC(2026, 11, 14, 12);

test("price och location", () => {
  assert.equal(price("1 500 kr"), 1500);
  assert.equal(price("1 500 KR"), 1500);
  assert.equal(price("Gratis"), 0);
  assert.equal(price("250:-"), 250);
  assert.equal(price("Soffa 3-sits"), null);
  assert.equal(price("2 st stolar 500 kr/st"), null, "en mening med ett pris i är inte en prisrad");
  assert.equal(location("· HANDEN, AB"), "Handen, Stockholms län");
  assert.equal(location("Älvsjö, AB"), "Älvsjö, Stockholms län");
  assert.equal(location("· KUNGÄLV, O"), "Kungälv, Västra Götalands län");
  assert.equal(location("Stockholm"), "Stockholm");
  assert.equal(location("·"), null);
});

test("Marketplace-kort: rubrikrad och gammalt pris hoppas över, sålt tas bort", () => {
  const img = "https://scontent.example/a.jpg";
  const l = parseMarketplaceCards([
    { href: "/marketplace/item/11/", text: "Nyligen publicerat\n599 kr\nTvå vita stolar\nÄlvsjö, AB", img },
    { href: "/marketplace/item/12/", text: "600 kr\n1 000 kr\nStol i ek\nSolna, AB", img: "" },
    { href: "/marketplace/item/11/", text: "599 kr\nDubblett\nSolna, AB", img },
    { href: "/marketplace/item/13/", text: "100 kr\nSåld: lampa\nSolna, AB", img },
    { href: "/marketplace/item/14/", text: "Sponsrad\nKöp nu", img },
    { href: "/någon/annan/länk", text: "1 kr\nx\ny", img },
  ]);
  assert.deepEqual(l.map((x) => [x.key, x.priceSek, x.title]), [["facebook:11", 599, "Två vita stolar"], ["facebook:12", 600, "Stol i ek"]]);
  assert.equal(l[0].url, "https://www.facebook.com/marketplace/item/11/");
  assert.equal(l[0].location, "Älvsjö, Stockholms län");
  assert.deepEqual(l[1].imageUrls, []);
});

const post = (over: Partial<RawPost> = {}, lines?: string[]): RawPost => ({
  id: "900",
  lines: lines ?? [
    "Köp och sälj i Exempelstad",
    "Förnamn Efternamn",
    "Torsdag 10 december 2026 kl. 19:34",
    "Fin soffa, hämtas på plats.",
    "Har",
    "Längd 200 cm… Visa mer",
    "+4",
    "1 000 KR",
    "· HANDEN, AB",
    "Soffa 3-sits",
    "Meddelande",
  ],
  imgs: [{ src: "https://scontent.example/big.jpg", w: 700 }, { src: "https://scontent.example/avatar.jpg", w: 40 }],
  audience: ["Delat med Offentlig grupp"],
  ...over,
});

test("gruppinlägg: titel, pris, ort, text och datum — utan säljarens namn eller gruppens rubrik", () => {
  const [l] = parseGroupPosts([post()], { now: NOW });
  assert.equal(l.title, "Soffa 3-sits");
  assert.equal(l.priceSek, 1000);
  assert.equal(l.location, "Handen, Stockholms län");
  assert.equal(l.description, "Fin soffa, hämtas på plats. Längd 200 cm…");
  assert.equal(l.listedAt, new Date(Date.UTC(2026, 11, 10, 19, 34)).toISOString());
  assert.equal(l.url, "https://www.facebook.com/commerce/listing/900/");
  assert.deepEqual(l.imageUrls, ["https://scontent.example/big.jpg"], "avatarbilden är inte en varubild");
  assert.ok(!JSON.stringify(l).includes("Efternamn"), "inga namn följer med");
});

test("bara offentliga grupper, om inte ägaren uttryckligen slår på privata", () => {
  const priv = post({ audience: ["Delat med Privat grupp"] });
  const unknown = post({ id: "901", audience: [] });
  assert.equal(parseGroupPosts([priv, unknown], { now: NOW }).length, 0, "okänd publik räknas som privat");
  assert.equal(parseGroupPosts([priv, unknown], { now: NOW, includePrivate: true }).length, 2);
});

test("sålda, gamla och prislösa inlägg tas bort", () => {
  const sold = post({}, ["G", "N", "Måndag 30 november 2026 kl. 13:59", "text", "500 KR", "· SOLNA, AB", "(SÅLD) Matbord"]);
  const old = post({}, ["G", "N", "Lördag 1 augusti 2026 kl. 10:00", "text", "500 KR", "· SOLNA, AB", "Matbord"]);
  const noPrice = post({}, ["G", "N", "Måndag 30 november 2026 kl. 13:59", "Någon som vet var man köper stolar?"]);
  assert.equal(parseGroupPosts([sold], { now: NOW }).length, 0);
  assert.equal(parseGroupPosts([old], { now: NOW }).length, 0);
  assert.equal(parseGroupPosts([old], { now: NOW, maxAgeDays: 365 }).length, 1);
  assert.equal(parseGroupPosts([noPrice], { now: NOW }).length, 0);
});

test("datum utan år tolkas bakåt, och utan datumrad tas ingen brödtext (den kan vara ett namn)", () => {
  const short = post({}, ["G", "N", "11 november", "text", "500 KR", "· SOLNA, AB", "Bord"]);
  assert.equal(parseGroupPosts([short], { now: NOW })[0].listedAt?.slice(0, 10), "2026-11-11");
  const noDate = post({}, ["G", "Förnamn Efternamn", "2 d", "500 KR", "· SOLNA, AB", "Bord"]);
  const [l] = parseGroupPosts([noDate], { now: NOW });
  assert.equal(l.description, null);
  assert.ok(!JSON.stringify(l).includes("Efternamn"));
});

test("Marketplace-adressen bär prisgränser och stad", () => {
  const spec = { ...emptySpec("soffa"), minPriceSek: 100, maxPriceSek: 3000, regions: ["Göteborg"] };
  const u = new URL(marketplaceUrl("grön soffa", spec));
  assert.equal(u.pathname, "/marketplace/goteborg/search");
  assert.equal(u.searchParams.get("query"), "grön soffa");
  assert.equal(u.searchParams.get("maxPrice"), "3000");
  assert.equal(u.searchParams.get("minPrice"), "100");
  assert.equal(new URL(marketplaceUrl("x", emptySpec("x"))).pathname, "/marketplace/stockholm/search");
});

test("spärren: utan inloggning ingen läsning, efter en kontrollruta stängt tills någon loggat in igen", () => {
  assert.match(facebookMissing()!, /Ingen inloggad/);
  const session = (at: string) => fs.writeFileSync(path.join(dir, "session.json"), JSON.stringify({ status: "CONNECTED", checkedAt: at }));
  session("2026-12-12T11:00:00.000Z");
  assert.equal(facebookMissing(), null);
  fs.writeFileSync(path.join(dir, "blocked.json"), JSON.stringify({ at: "2026-12-13T09:00:00.000Z", reason: "CAPTCHA" }));
  assert.match(facebookMissing()!, /stoppade.*CAPTCHA/);
  session("2026-12-14T08:00:00.000Z");
  assert.equal(facebookMissing(), null, "en ny inloggning öppnar källan");
  process.env.HITTA_SOURCE_FACEBOOK = "0";
  assert.match(facebookMissing()!, /avstängd/);
  delete process.env.HITTA_SOURCE_FACEBOOK;
});

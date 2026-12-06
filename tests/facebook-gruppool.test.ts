// Gruppoolen (2026-12-07): målet är att varje annons kommer ut i minst 20 grupper. Före ändringen var
// 116 av kontots 122 medlemsgrupper aldrig validerade, så varje annons kom ut i högst 3. Här bevisas:
//   - medlemsgrupper valideras före alla andra (validationOrder)
//   - grupper om annat än möbler blir aldrig postbara när de väl valideras (topicMismatch)
//   - landskap och riktnummer räknas som annan region (detectGeography)
//   - medlemsvakten validerar medlemsgrupper och varnar när poolen är under målet (validateMemberGroups)

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.FACEBOOK_DATA_DIR = mkdtempSync(path.join(tmpdir(), "loopa-fbpool-"));
process.env.FACEBOOK_MODE = "mock";
process.env.FACEBOOK_ENABLED = "1";
process.on("exit", () => rmSync(process.env.FACEBOOK_DATA_DIR!, { recursive: true, force: true }));

const { newGroup } = await import("../server/src/integrations/facebook/groups.js");
const { validationOrder } = await import("../server/src/integrations/facebook/discovery.js");
const { topicMismatch, computePostEligibility, selectGroupsForListing } = await import("../server/src/integrations/facebook/membership.js");
const { detectGeography } = await import("../server/src/integrations/facebook/ranking.js");
const { facebookLimits } = await import("../server/src/integrations/facebook/config.js");
const store = await import("../server/src/integrations/facebook/store.js");
const { validateMemberGroups } = await import("../server/src/integrations/facebook/queue.js");
import type { FacebookGroup, GroupCategory } from "../server/src/integrations/facebook/types.js";

const NU = Date.parse("2026-12-07T12:00:00Z");
const H = 3_600_000;

function grupp(id: string, over: Partial<FacebookGroup> = {}): FacebookGroup {
  return { ...newGroup({ key: id, name: `Grupp ${id}`, canonicalUrl: `https://www.facebook.com/groups/${id}/` }), ...over };
}

test("validationOrder: medlemsgrupper först, aldrig validerade före gamla, sedan relevans", () => {
  const groups = [
    grupp("ej-medlem-hog", { membershipStatus: "NOT_MEMBER", relevanceScore: 100 }),
    grupp("medlem-gammal", { membershipStatus: "MEMBER", relevanceScore: 90, lastValidatedAt: new Date(NU - 100 * H).toISOString() }),
    grupp("medlem-lag", { membershipStatus: "MEMBER", relevanceScore: 10 }),
    grupp("okand", { membershipStatus: "UNKNOWN", relevanceScore: 95 }),
    grupp("medlem-farsk", { membershipStatus: "MEMBER", relevanceScore: 99, lastValidatedAt: new Date(NU - 1 * H).toISOString() }),
  ];
  const ordning = validationOrder(groups, { now: NU, staleMs: 72 * H }).map((g) => g.id);
  assert.deepEqual(ordning, ["medlem-lag", "medlem-gammal", "ej-medlem-hog", "okand"]); // färsk hoppas över
  assert.deepEqual(validationOrder(groups, { now: NU, staleMs: 72 * H, onlyMembers: true }).map((g) => g.id), ["medlem-lag", "medlem-gammal"]);
});

const amne = (name: string, category: GroupCategory) => topicMismatch({ name, category });

test("topicMismatch: köp/sälj- och möbelgrupper är ja", () => {
  for (const [name, cat] of [
    ["Köp & Sälj - Stockholm", "FURNITURE_BUY_SELL"],
    ["Säljes, Köpes i Stockholm", "LOCAL_BUY_SELL"],
    ["Köp/sälj/byt INGA KLÄDER Nacka/Värmdö", "LOCAL_BUY_SELL"],
    ["Loppis Stockholm/Söderort", "SECONDHAND"],
    ["Täbys Anslagstavla", "GENERAL"],
    ["Marketplace Stockholm", "GENERAL"],
    ["SWEEF möbler | köp och sälj Stockholm", "BRAND_COMMUNITY"],
    ["Skinnmöbler säljes", "FURNITURE_BUY_SELL"],
    ["Skinnsoffor köp och sälj", "LOCAL_BUY_SELL"],
    ["Skattkammaren köp & sälj", "LOCAL_BUY_SELL"],
  ] as const) assert.equal(amne(name, cat), null, name);
});

test("topicMismatch: annat ämne, OTHER och allmänna grupper utan köp/sälj är nej", () => {
  for (const [name, cat] of [
    ["Surfboard Santa Teresa", "OTHER"],
    ["Santa Teresa Surfboards (Buy & Sell)", "LOCAL_BUY_SELL"],
    ["Köp/Sälj begagnade Vågsurfbrädor samt tillbehör", "SECONDHAND"],
    ["PUMP FUN CRYPTO MEME COINS", "OTHER"],
    ["Aktie, Fonder Och PPM Sverige", "OTHER"],
    ["Nordic skibums: Verbier", "OTHER"],
    ["Topptur Köp Och Sälj", "LOCAL_BUY_SELL"],
    ["Husbilsprylar Köp & Sälj samt tips", "LOCAL_BUY_SELL"],
    ["Högtalar_Ljud köp/Sälj.", "LOCAL_BUY_SELL"],
    ["Bostad Sökes / Säljes / Bytes / Köpes / uthyres", "LOCAL_BUY_SELL"],
    ["Lägenheter i Stockholm", "GENERAL"],
    ["Restaurangtips Stockholm", "GENERAL"],
    ["Vi som bor i Bromma", "GENERAL"],
    ["Föräldrasnack", "OTHER"],
    ["Barnkläder köp och sälj", "LOCAL_BUY_SELL"],
  ] as const) assert.notEqual(amne(name, cat), null, name);
});

test("computePostEligibility: en validerad surfgrupp där kontot är medlem är inte postbar", () => {
  const surf = { membershipStatus: "MEMBER", adsStatus: "LIKELY_ALLOWED", composerKind: "listing", rulesLastCheckedAt: "2026-12-07T00:00:00Z", name: "Surfmarknad", category: "OTHER" } as const;
  const e = computePostEligibility(surf);
  assert.equal(e.eligible, false);
  assert.match(e.reasons.join(" "), /annat än möbler/);
  const mobel = computePostEligibility({ ...surf, name: "Köp & Sälj Stockholm", category: "FURNITURE_BUY_SELL" });
  assert.equal(mobel.eligible, true);
});

test("detectGeography: landskap och riktnummer räknas som annan region", () => {
  for (const n of ["Köp och Sälj/Skänkes Möbler jämtland", "Köp, sälj & byt i Västmanland", "Köp & Sälj MÖBLER i 0451-området", "Möbler i Skåne"]) assert.equal(detectGeography(n).score, 0, n);
  for (const n of ["Köp & Sälj Stockholm", "Köp och Sälj Heminredning i Norrort", "Köp & Sälj Nacka Värmdö", "Möbler från 2004 säljes Stockholm"]) assert.ok(detectGeography(n).score > 0, n);
});

test("målet 20 och 20 valideringar per varv är förval; taket per annons (50) ligger över målet", () => {
  const l = facebookLimits();
  assert.equal(l.minGroupsPerListing, 20);
  assert.equal(l.memberValidationsPerRun, 20);
  assert.ok(l.maxGroupsPerListing >= l.minGroupsPerListing);
});

function postbar(id: string, name: string): FacebookGroup {
  return grupp(id, {
    name,
    category: "LOCAL_BUY_SELL",
    geography: "Stockholm",
    membershipStatus: "MEMBER",
    adsStatus: "LIKELY_ALLOWED",
    composerKind: "post",
    rulesLastCheckedAt: "2026-12-07T00:00:00Z",
    lastValidatedAt: new Date().toISOString(),
    postEligible: true,
    enabledForDistribution: true,
    enabledForDistributionSetBy: "auto",
    relevanceScore: 80,
  });
}

test("urvalet: med 25 postbara grupper får en annons alla 25 (inget tak under 20)", () => {
  const groups = Array.from({ length: 25 }, (_, i) => postbar(`g${i}`, `Köp och sälj Stockholm ${i}`));
  const r = selectGroupsForListing(groups, { brand: null, category: null } as never, { max: facebookLimits().maxGroupsPerListing, defaultCooldownHours: 24 });
  assert.equal(r.selected.length, 25);
});

test("validateMemberGroups: inget att validera, poolen under målet → varning i loggen", async () => {
  for (let i = 0; i < 5; i++) await store.putGroup(postbar(`p${i}`, `Köp & sälj Stockholm ${i}`));
  const r = await validateMemberGroups();
  assert.deepEqual(r, { validated: 0, pool: 5, goal: 20 });
  const e = (await store.recentEvents(5)).find((x) => x.action === "FÖR FÅ GRUPPER");
  assert.ok(e, "varningen saknas");
  assert.match(e!.detail, /5 postbara grupper, målet är minst 20/);
  assert.match(e!.detail, /fler grupper behöver gås med i/);
});

test("validateMemberGroups: poolen når målet → ok i loggen", async () => {
  for (let i = 5; i < 20; i++) await store.putGroup(postbar(`p${i}`, `Köp & sälj Stockholm ${i}`));
  const r = await validateMemberGroups();
  assert.equal(r?.pool, 20);
  assert.ok((await store.recentEvents(5)).some((x) => x.action === "GRUPPOOL"));
});

test("validateMemberGroups: står still när grupp-publiceringen är pausad", async () => {
  await store.writeSettings({ groupPublishingPaused: true }, null);
  assert.equal(await validateMemberGroups(), null);
  await store.writeSettings({ groupPublishingPaused: false }, null);
});

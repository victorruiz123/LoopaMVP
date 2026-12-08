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
const { topicMismatch, computePostEligibility, selectGroupsForListing, runnableGroupPosts, vintageMismatch, otherBrandGroup, blockingGroupIds, retryableGroupPublications } = await import("../server/src/integrations/facebook/membership.js");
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

// ─── Bara relevanta grupper ──────────────────────────────────────────────────────────────────────

test("bortskänkesgrupper får inga försäljningsannonser — köp/sälj-grupper som också skänker får", () => {
  for (const n of ["BORTSKÄNKES Sundbyberg", "Bortskänkes i Norrort ♻️", "Bortskänkes i Stockholm", "Ge bort möbler Södermalm"]) assert.match(amne(n, "LOCAL_BUY_SELL") ?? "", /skänks bort/, n);
  for (const n of ["Köp/Sälj/Bytes/Bortskänkes Sundbyberg", "Säljes Köpes Bytes Bortskänkes i STOCKHOLM", "Vasastan Byt, ge bort, köp och sälj."]) assert.equal(amne(n, "LOCAL_BUY_SELL"), null, n);
});

test("vintagegrupper bara för vintagemöbler", () => {
  const modern = { brand: "Bellus", text: "Bellus Infinity 4-sits soffa i ljusbeige, modern design" };
  const retro = { brand: null, text: "Teakbyrå från 60-talet" };
  const klassiker = { brand: "String", text: "String hylla i vitt" };
  for (const n of ["Antikt & Design Stockholm", "Retro Marknaden Stockholm", "50-60 tals möbler säljes", "Antika/vintagesaker om minst 50 år. köpes, säljes.", "♡ Retro & Vintage ♡ - Köp & sälj"]) {
    assert.equal(vintageMismatch(n, modern), true, `modern soffa i ${n}`);
    assert.equal(vintageMismatch(n, retro), false, `teakbyrå i ${n}`);
    assert.equal(vintageMismatch(n, klassiker), false, `String i ${n}`);
  }
  assert.equal(vintageMismatch("Köp & Sälj Stockholm", modern), false, "vanlig grupp tar allt");
  assert.equal(vintageMismatch("Loppis Stockholm/Söderort", modern), false, "loppis är inte vintage");
});

test("märkesgrupper bara för sitt märke — även när kategorin inte säger märke", () => {
  assert.equal(otherBrandGroup("IkeaFyndet - SÖK - Sälj - Skänk", "LOCAL_BUY_SELL", "Bellus"), true);
  assert.equal(otherBrandGroup("IkeaFyndet - SÖK - Sälj - Skänk", "LOCAL_BUY_SELL", "IKEA"), false);
  assert.equal(otherBrandGroup("IKEA köp och sälj sverige", "BRAND_COMMUNITY", null), true);
  assert.equal(otherBrandGroup("SWEEF möbler | köp och sälj Stockholm", "BRAND_COMMUNITY", "Sweef"), false);
  assert.equal(otherBrandGroup("Köp & Sälj Stockholm", "LOCAL_BUY_SELL", "Bellus"), false);
  assert.equal(otherBrandGroup("Möbler i Stockholm", "FURNITURE_BUY_SELL", null), false);
});

test("urvalet: en modern soffa hamnar inte i vintage-, märkes- eller bortskänkesgrupper", () => {
  const grupper = [
    postbar("vanlig", "Köp & Sälj Stockholm"),
    postbar("retro", "Retro Marknaden Stockholm"),
    postbar("ikea", "IkeaFyndet - SÖK - Sälj - Skänk"),
    { ...postbar("skank", "Bortskänkes i Stockholm"), ...{} },
  ];
  // bortskänkesgruppen blir aldrig postbar när reglerna räknas om
  grupper[3] = { ...grupper[3], postEligible: computePostEligibility(grupper[3]).eligible, enabledForDistribution: computePostEligibility(grupper[3]).eligible };
  const r = selectGroupsForListing(grupper, { categorySlug: "soffa", brand: "Bellus", location: "Stockholm", text: "Bellus Infinity soffa" }, { max: 50, defaultCooldownHours: 24 });
  assert.deepEqual(r.selected.map((x) => x.group.id), ["vanlig"]);
});

// ─── Kön: pausen per grupp när inlägget körs, nya uppladdningar först ──────────────────────────

const q = (listingId: string, groupId: string, queuedAt: string) => ({ listingId, groupId, queuedAt });

test("runnableGroupPosts: nio annonser köade mot samma grupp — bara en släpps", () => {
  const queued = Array.from({ length: 9 }, (_, i) => q(`LP-${i}`, "g1", `2026-12-07T10:0${i}:00Z`));
  const r = runnableGroupPosts(queued, new Map([["g1", { lastPostedAt: null, postCooldownHours: null }]]), new Map(), { defaultCooldownHours: 24, now: NU });
  assert.equal(r.length, 1);
});

test("runnableGroupPosts: grupp som fått ett inlägg för mindre än 24 h sedan hoppas över, efter 24 h släpps den", () => {
  const groups = new Map([["g1", { lastPostedAt: new Date(NU - 23 * H).toISOString(), postCooldownHours: null }]]);
  assert.equal(runnableGroupPosts([q("LP-1", "g1", "2026-12-07T10:00:00Z")], groups, new Map(), { defaultCooldownHours: 24, now: NU }).length, 0);
  assert.equal(runnableGroupPosts([q("LP-1", "g1", "2026-12-07T10:00:00Z")], groups, new Map(), { defaultCooldownHours: 24, now: NU + 2 * H }).length, 1);
});

test("runnableGroupPosts: gruppens egen regel (en gång i veckan) vinner över förvalet", () => {
  const groups = new Map([["g1", { lastPostedAt: new Date(NU - 48 * H).toISOString(), postCooldownHours: 168 }]]);
  assert.equal(runnableGroupPosts([q("LP-1", "g1", "x")], groups, new Map(), { defaultCooldownHours: 24, now: NU }).length, 0);
});

test("runnableGroupPosts: en ny uppladdning (0 grupper ute) går före äldre annonsers påfyllnad", () => {
  const queued = [q("LP-GAMMAL", "g1", "2026-12-01T10:00:00Z"), q("LP-GAMMAL", "g2", "2026-12-01T10:00:00Z"), q("LP-NY", "g1", "2026-12-07T11:00:00Z"), q("LP-NY", "g2", "2026-12-07T11:00:00Z")];
  const groups = new Map([["g1", { lastPostedAt: null, postCooldownHours: null }], ["g2", { lastPostedAt: null, postCooldownHours: null }]]);
  const r = runnableGroupPosts(queued, groups, new Map([["LP-GAMMAL", 12]]), { defaultCooldownHours: 24, now: NU });
  assert.deepEqual(r.map((x) => `${x.listingId}/${x.groupId}`), ["LP-NY/g1", "LP-NY/g2"]);
});

test("en ny uppladdning med 21 grupper: alla 21 släpps i samma varv när grupperna är lediga", () => {
  const groups = new Map(Array.from({ length: 21 }, (_, i) => [`g${i}`, { lastPostedAt: null, postCooldownHours: null }] as const));
  const queued = Array.from({ length: 21 }, (_, i) => q("LP-NY", `g${i}`, "2026-12-07T11:00:00Z"));
  assert.equal(runnableGroupPosts(queued, groups, new Map(), { defaultCooldownHours: 24, now: NU }).length, 21);
});

test("runnableGroupPosts: i torrkörning släpps allt i köordning — inget publiceras ändå", () => {
  const groups = new Map([["g1", { lastPostedAt: new Date(NU - 1 * H).toISOString(), postCooldownHours: null }]]);
  const queued = [q("LP-1", "g1", "a"), q("LP-2", "g1", "b")];
  assert.equal(runnableGroupPosts(queued, groups, new Map(), { defaultCooldownHours: 24, now: NU, dryRun: true }).length, 2);
});

test("topicMismatch: namnet vinner även när valideringen klassat gruppen som möbelgrupp (2026-12-07)", () => {
  for (const n of ["Santa Teresa Surfboards (Buy & Sell)", "Restaurangbranschen köp & sälj Sverige", "Bostad Sökes / Säljes / Bytes / Köpes / uthyres", "Topptur Köp Och Sälj", "Husbilsprylar Köp & Sälj samt tips", "Högtalar_Ljud köp/Sälj.", "BORTSKÄNKES Sundbyberg", "Bortskänkes i Norrort ♻️"])
    assert.notEqual(amne(n, "FURNITURE_BUY_SELL"), null, n);
  assert.equal(amne("Köp och Sälj Heminredning i Norrort. Inga regler", "FURNITURE_BUY_SELL"), null);
});

// ─── att alltid nå alla grupper (2026-12-08) ───────────────────────────────

test("en okänd skrivning pausar gruppen i 48 h, ett avbrott spärrar tills det lösts", () => {
  const NU = Date.parse("2026-12-08T00:00:00Z");
  const h = (n: number) => new Date(NU - n * 3_600_000).toISOString();
  const ids = blockingGroupIds(
    [
      { kind: "UNVERIFIED_WRITE", at: h(24 * 60), resolvedAt: null, context: { groupId: "gammal" } },
      { kind: "UNVERIFIED_WRITE", at: h(2), resolvedAt: null, context: { groupId: "farsk" } },
      { kind: "UNVERIFIED_WRITE", at: h(2), resolvedAt: h(1), context: { groupId: "lost" } },
      { kind: "RESTRICTED", at: h(24 * 60), resolvedAt: null, context: { groupId: "begransad" } },
      { kind: "UNVERIFIED_WRITE", at: h(2), resolvedAt: null, context: {} },
    ],
    NU,
  );
  assert.deepEqual([...ids].sort(), ["begransad", "farsk"]);
});

test("svepningen köar om torrkörningar och fel där inget publicerades — aldrig det som kan ligga ute", () => {
  const NU = Date.parse("2026-12-08T12:00:00Z");
  const h = (n: number) => new Date(NU - n * 3_600_000).toISOString();
  const bas = { phase: null as string | null, publishedAt: null as string | null, facebookPostUrl: null as string | null, updatedAt: h(10) };
  const pubs = [
    { ...bas, groupId: "torr", status: "WOULD_PUBLISH" },
    { ...bas, groupId: "skrivruta", status: "FAILED" },
    { ...bas, groupId: "nyss", status: "FAILED", updatedAt: h(1) },
    { ...bas, groupId: "trott", status: "FAILED", autoRetries: 3 },
    { ...bas, groupId: "borttagen", status: "FAILED", phase: "verified", publishedAt: h(20) },
    { ...bas, groupId: "efterklick", status: "FAILED", phase: "publish_clicked" },
    { ...bas, groupId: "atgard", status: "NEEDS_MANUAL_ACTION", phase: "publish_clicked" },
    { ...bas, groupId: "ute", status: "PUBLISHED", phase: "verified" },
    { ...bas, groupId: "ovald", status: "FAILED" },
  ];
  const wanted = new Set(pubs.map((p) => p.groupId).filter((id) => id !== "ovald"));
  const r = retryableGroupPublications(pubs, wanted, { now: NU, dryRun: false });
  assert.deepEqual(r.map((x) => `${x.pub.groupId}:${x.kind}`), ["torr:WOULD_PUBLISH", "skrivruta:FAILED"]);
  assert.deepEqual(retryableGroupPublications(pubs, wanted, { now: NU, dryRun: true }), [], "torrkörning: rör ingenting");
});

test("kön köar även till grupper i paus — pausen prövas först när inlägget körs", () => {
  const nu = new Date(NU);
  const g = { ...postbar("p", "Köp & Sälj Stockholm"), lastPostedAt: new Date(NU - 1 * H).toISOString() };
  const profil = { categorySlug: "soffa", brand: null, location: "Stockholm" };
  assert.equal(selectGroupsForListing([g], profil, { max: 10, defaultCooldownHours: 24, now: nu }).selected.length, 0, "utan flaggan: pausad grupp hoppas över");
  assert.deepEqual(selectGroupsForListing([g], profil, { max: 10, defaultCooldownHours: 24, now: nu, cooldownAtRunTime: true }).selected.map((x) => x.group.id), ["p"]);
});

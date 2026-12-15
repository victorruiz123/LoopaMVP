// ─── Svar till köpare på Facebook Marketplace (integrations/facebook/svar.ts) ────────────────────
//
// Det som MÅSTE hålla: vilka trådar roboten rör (bara våra annonser, bara där köparen skrev sist), att
// Facebooks egna rader inte läses som köparens, och att en Blocket-länk aldrig gäller för Facebook.
// Etiketterna och listraderna är ordagrant som Facebook visade dem 2026-12-02.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alderDagar,
  annonsIdnUrLankar,
  facebookTid,
  faktaFor,
  kontrolleraFacebookSvar,
  hittaAnnons,
  tolkaListrad,
  tradUrEtiketter,
  varaAnnonser,
} from "../server/src/integrations/facebook/svar.ts";
import { BLOCKET_KANAL, signatur } from "../server/src/integrations/blocket/svarGodkann.ts";
import { skrivStegvis, type JsonAnrop } from "../server/src/integrations/blocket/svarStegvis.ts";
import type { ConditionJob } from "../server/src/types.ts";
import type { GroupPublication, MarketplacePublication } from "../server/src/integrations/facebook/types.ts";

const NU = Date.parse("2026-11-18T12:00:00Z");

const GIRA = [
  "Skriv, Meddelandet skickades 16 november 2026 15:11 av Gira: Gira har startat den här chatten.",
  "Skriv, Meddelandet skickades 16 november 2026 15:11 av Gira: För att identifiera och minska mängden bluffar och bedrägerier kan det hända att Meta använder sig av teknik för att granska Marketplace-meddelanden.",
  "Skriv, Meddelandet skickades 16 november 2026 15:11 av Gira: Är den här varan fortfarande till salu?",
  "Skriv, Meddelandet skickades 16 november 2026 15:12 av Gira: Var ?",
  "Skriv, Meddelandet skickades 16 november 2026 15:45 av Du: Hej, ja varan är fortfarande till salu. Den är i Huddinge, Stockholm. Vi erbjuder frakt för 600kr tilläg på priset.",
  "Skriv, Meddelandet skickades 16 november 2026 21:59 av Gira: Tack för svaret .  Det är för stort",
  "Skriv, Meddelandet skickades 17 november 2026 03:17 av Du: Yes 🙌",
];

test("etiketterna blir en tråd utan Facebooks egna rader, med rätt avsändare", () => {
  const t = tradUrEtiketter(GIRA, NU);
  assert.deepEqual(t.map((m) => m.fran), ["kopare", "kopare", "vi", "kopare", "vi"]);
  assert.equal(t[0].text, "Är den här varan fortfarande till salu?");
  assert.equal(t.at(-1)!.text, "Yes 🙌");
  assert.equal(t[0].avsandare, "Gira");
});

test("samma etikett två gånger i rad räknas en gång; id:t är stabilt", () => {
  const a = tradUrEtiketter([GIRA[2], GIRA[2], GIRA[3]], NU);
  assert.equal(a.length, 2);
  assert.equal(a[0].id, tradUrEtiketter([GIRA[2]], NU)[0].id);
});

test("tiden läses som svensk tid, både vinter och sommar", () => {
  assert.equal(new Date(facebookTid("16 november 2026 15:11")!).toISOString(), "2026-11-16T14:11:00.000Z");
  assert.equal(new Date(facebookTid("1 juli 2026 15:11")!).toISOString(), "2026-07-01T13:11:00.000Z");
  assert.equal(facebookTid("i morgon 10:00"), null);
  assert.equal(new Date(facebookTid("i dag 09:30", NU)!).toISOString(), "2026-11-18T08:30:00.000Z");
  // Dagens meddelanden har bara klockslaget; veckans har veckodagen (NU är en onsdag).
  assert.equal(new Date(facebookTid("23:01", NU)!).toISOString(), "2026-11-18T22:01:00.000Z");
  assert.equal(new Date(facebookTid("mån 14:02", NU)!).toISOString(), "2026-11-16T13:02:00.000Z");
  assert.equal(new Date(facebookTid("ons 10:00", NU)!).toISOString(), "2026-11-11T09:00:00.000Z");
});

test("panelens rader: namn, rubrik, senaste rad och ålder", () => {
  const r = tolkaListrad("/messages/t/1675300184255941/", "Gira · Mio Remo matbord med marmormönstrad skiva\nGira: Erbjuder ni frakt?\n \n·\n2 v");
  assert.deepEqual(r, { tradId: "1675300184255941", namn: "Gira", rubrik: "Mio Remo matbord med marmormönstrad skiva", forhandsvisning: "Gira: Erbjuder ni frakt?", alder: "2 v" });
  assert.equal(tolkaListrad("/messages/e2ee/t/1410848064465245/", "Milla\nHej"), null, "krypterade privata chattar rörs aldrig");
  assert.equal(tolkaListrad("/messages/t/", "Visa alla i Messenger"), null);
  // En oläst tråd där köparen är inloggad, ordagrant 2026-12-02.
  assert.deepEqual(
    tolkaListrad("/messages/t/1460315116253617/", "Aktiv nu\nBenjamin · Mio Nevada 3-sits soffa i grått tyg\nOläst meddelande:\nBenjamin: Finns den här soffa fortfarande kvar?\n \n·\n3 m"),
    { tradId: "1460315116253617", namn: "Benjamin", rubrik: "Mio Nevada 3-sits soffa i grått tyg", forhandsvisning: "Benjamin: Finns den här soffa fortfarande kvar?", alder: "3 m" },
  );
  assert.equal(alderDagar("3 m"), 0);
  assert.equal(alderDagar("2 v"), 14);
  assert.equal(alderDagar("5 d"), 5);
  assert.equal(alderDagar("12 min"), 0);
  assert.equal(alderDagar("1å"), 365);
});

function jobb(over: Partial<ConditionJob> = {}): ConditionJob {
  return { id: "j1", adText: "Fint bord.", priceLadder: { floorPrice: 570, currentPrice: 900 }, ...over } as unknown as ConditionJob;
}

const mp = (over: Partial<MarketplacePublication> = {}): MarketplacePublication =>
  ({
    listingId: "LP-1",
    jobId: "j1",
    facebookListingId: "1706921704123978",
    facebookUrl: "https://www.facebook.com/marketplace/item/1706921704123978/",
    contentSnapshot: { title: "Bellus Infinity 4-sits soffa", price: 10950, description: "Mått: B 284 cm\nHemleverans i Stockholm: 700 kr (läggs till i kassan på Loopa)" },
    ...over,
  }) as unknown as MarketplacePublication;

const grp = (over: Partial<GroupPublication> = {}): GroupPublication =>
  ({
    listingId: "LP-1",
    groupId: "g",
    jobId: "j1",
    facebookPostUrl: "https://www.facebook.com/commerce/listing/2144844079479910/",
    contentSnapshot: { kind: "listing", title: "Bellus Infinity 4-sits soffa", price: 10950, text: "Gruppens text" },
    ...over,
  }) as unknown as GroupPublication;

test("våra annonser hittas på Marketplace-id, gruppinläggets id och rubrik — inget annat", () => {
  const v = varaAnnonser([mp()], [grp()], [jobb()]);
  assert.equal(hittaAnnons(v, ["1706921704123978"], "x")?.via, "id");
  assert.equal(hittaAnnons(v, ["2144844079479910"], "x")?.via, "id");
  assert.equal(hittaAnnons(v, [], "bellus infinity 4-sits  soffa")?.via, "rubrik");
  assert.equal(hittaAnnons(v, ["999"], "För barn/ungdom: Black Crows topptursskida"), null, "kontots privata försäljning");
});

test("ett borttaget jobb är inte längre vår annons", () => {
  const v = varaAnnonser([mp()], [grp()], [jobb({ removedAt: "2026-11-30T00:00:00Z" } as Partial<ConditionJob>)]);
  assert.equal(hittaAnnons(v, ["1706921704123978"], "Bellus Infinity 4-sits soffa"), null);
});

test("en hand-upplagd annons (ingen post i loggen) känns igen på jobbets rubrik", () => {
  const job = jobb({ id: "j2", result: { listing: { result: { listing: { title: "Mio Remo matbord med marmormönstrad skiva" } } } } } as Partial<ConditionJob>);
  const v = varaAnnonser([], [], [job]);
  const r = hittaAnnons(v, ["1698812488470202"], "Mio Remo matbord med marmormönstrad skiva");
  assert.equal(r?.annons.jobId, "j2");
  assert.equal(r?.via, "rubrik");
  const viaBlocket = varaAnnonser([], [], [jobb({ id: "j3", blocket: { innehall: { rubrik: "Bord från Mio" } } } as Partial<ConditionJob>)]);
  assert.equal(hittaAnnons(viaBlocket, [], "Bord från Mio")?.annons.jobId, "j3");
});

test("trådens länkar ger annons-id:n, också när annonsen är borta", () => {
  assert.deepEqual(
    annonsIdnUrLankar([
      "https://www.facebook.com/marketplace/similar_items/1698812488470202/?ref=messenger_banner",
      "https://www.facebook.com/marketplace/search/?query=Mio",
      "https://www.facebook.com/marketplace/profile/548064628/",
      "/marketplace/item/1706921704123978/",
    ]),
    ["1698812488470202", "1706921704123978"],
  );
});

test("fakta: säger annonsen inkl. hemleverans ingår den, i priset och i golvet", () => {
  const ny = mp({ contentSnapshot: { title: "Bellus Infinity 4-sits soffa, inkl. hemleverans", price: 11650, description: "Hemleverans i Stockholm ingår i priset." } as never });
  const v = varaAnnonser([ny], [], [jobb()]);
  const f = faktaFor(v.perFacebookId.get("1706921704123978")!, jobb(), null);
  assert.equal(f.annonsprisSek, 11650);
  assert.equal(f.hemleverans, true);
  assert.ok(f.golvSek === 570 + 600 || f.golvSek === 570 + 700, String(f.golvSek));
  assert.equal(hittaAnnons(v, [], "Bellus Infinity 4-sits soffa")?.annons.loopaId, "LP-1", "chattar med den gamla rubriken hittas");
});

test("fakta: ett inlägg från före tillägget bär möbelns pris, och hemleveransen sägs inte ingå", () => {
  const v = varaAnnonser([mp()], [], [jobb()]);
  const f = faktaFor(v.perFacebookId.get("1706921704123978")!, jobb(), null);
  assert.equal(f.annonsprisSek, 10950);
  assert.equal(f.golvSek, 570);
  assert.equal(f.hemleverans, false);
  assert.match(f.beskrivning, /Hemleverans i Stockholm: 700 kr/);
});

test("en Blocket-länk gäller aldrig för en Facebook-tråd, och Blockets länkar är oförändrade", async () => {
  process.env.BLOCKET_SVAR_HEMLIGHET = "en-hemlighet-som-ar-lang-nog";
  const { FACEBOOK_KANAL } = await import("../server/src/integrations/facebook/svar.ts");
  const f = { conversationId: "1675300184255941", senasteKopareId: "abc" };
  const b = signatur(f, undefined, BLOCKET_KANAL);
  const fb = signatur(f, undefined, FACEBOOK_KANAL);
  assert.ok(b && fb && b !== fb);
  // Samma som före kanalerna: HMAC av "<konversation>:<senaste>".
  const { createHmac } = await import("node:crypto");
  assert.equal(b, createHmac("sha256", "en-hemlighet-som-ar-lang-nog").update("1675300184255941:abc").digest("base64url"));
});

test("leveransavgiften ur annonsen flaggas inte som ett lägre pris — ett riktigt lägre pris gör det", () => {
  const v = varaAnnonser([mp()], [], [jobb()]);
  const f = faktaFor(v.perFacebookId.get("1706921704123978")!, jobb(), null);
  assert.deepEqual(kontrolleraFacebookSvar("Hemleverans i Stockholm kostar 700 kr och läggs till i kassan.", f), []);
  assert.equal(kontrolleraFacebookSvar("Du kan få den för 9000 kr.", f).length, 1);
});

test("en fråga efter vårt svar besvaras utan att 'finns kvar' upprepas", async () => {
  const fakta = { rubrik: "Mio Nevada 3-sits soffa", beskrivning: "Skick: Mycket gott skick", annonsprisSek: 3150, golvSek: 1260, hemleverans: false, annonsStatus: null };
  const anropa = (async (system: string) =>
    /analyserar/.test(system)
      ? { typ: "fraga", fragor: [{ fraga: "Vad har den för skick?", citat: "Skick: Mycket gott skick" }] }
      : { svar: "Den är i mycket gott skick." }) as JsonAnrop;
  const r = await skrivStegvis(
    fakta,
    [
      { fran: "kopare", text: "Finns den här soffa fortfarande kvar?", sent: "1" },
      { fran: "vi", text: "Ja, soffan finns fortfarande kvar!", sent: "2" },
      { fran: "kopare", text: "Vad har den för skick?", sent: "3" },
    ],
    anropa,
  );
  assert.equal(r.svar, "Hej! Den är i mycket gott skick.");
});

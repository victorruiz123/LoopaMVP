// ─── Svar till köpare på Tradera (integrations/tradera/svar.ts) ──────────────────────────────────
//
// Det som MÅSTE hålla: vilka trådar roboten rör (bara våra annonser, bara där köparen skrev sist med
// text, aldrig kundtjänsten eller stängda trådar), att tråden läses i rätt ordning (API:t ger nyast
// först), och att en Blocket- eller Facebook-länk aldrig gäller för Tradera. Trådarna har formen
// Traderas webbklient-API svarade med 2026-12-05.

import { test } from "node:test";
import assert from "node:assert/strict";
import { autoRegler, autoSkal, kvittoBrev, faktaFor, inomTider, jobbForAnnons, kopareId, skalAttHoppa, tradUrApi, valjAutoUtskick, type TrMeddelande, type TrTrad } from "../server/src/integrations/tradera/svar.ts";
import type { SvarForslag } from "../server/src/integrations/blocket/svar.ts";
import { BLOCKET_KANAL, signatur } from "../server/src/integrations/blocket/svarGodkann.ts";
import { FACEBOOK_KANAL } from "../server/src/integrations/facebook/svar.ts";
import { TRADERA_KANAL } from "../server/src/integrations/tradera/svar.ts";
import type { ConditionJob } from "../server/src/types.ts";

const JAG = "6557094";
const NU = Date.parse("2026-12-05T12:00:00Z");

function trad(over: Partial<TrTrad> = {}, sista: Partial<TrMeddelande> = {}): TrTrad {
  return {
    threadId: "u4024453_u6557094_l764047124",
    lastMessageAt: "2026-12-04T11:11:34.567Z",
    lastMessage: { messageId: "m2", senderId: "4024453", type: "TEXT", createdAt: "2026-12-04T11:11:34.567Z", data: { message: "Finns den kvar?" }, ...sista },
    listingInfo: { listingId: "764047124", sellerId: JAG, state: "ACTIVE", title: "Mio Remo matbord med marmormönstrad skiva" },
    members: { [JAG]: { participating: true } as never, "4024453": { username: "MisterJapan", suspendedState: "NONE" } },
    ...over,
  };
}

test("en köparfråga om en aktiv annons besvaras", () => {
  assert.equal(skalAttHoppa(trad(), JAG, NU), null);
});

test("tråden hoppas över när vi skrev sist, när det är ett prisförslag eller när den är gammal", () => {
  assert.equal(skalAttHoppa(trad({}, { senderId: JAG }), JAG, NU), "vi skrev sist");
  assert.match(skalAttHoppa(trad({}, { type: "PURCHASE_OFFER_CREATED", data: null }), JAG, NU)!, /PURCHASE_OFFER_CREATED/);
  assert.match(skalAttHoppa(trad({}, { createdAt: "2026-11-20T10:00:00Z" }), JAG, NU)!, /äldre än 7 dagar/);
});

test("kundtjänsten, andras annonser och stängda trådar rörs aldrig", () => {
  assert.equal(skalAttHoppa(trad({ threadId: "xcs_u6557094_l684061442" }), JAG, NU), "Traderas kundtjänst");
  assert.equal(skalAttHoppa(trad({ listingInfo: { listingId: "1", sellerId: "999" } }), JAG, NU), "kontot är inte säljaren");
  const stangd = trad({ members: { [JAG]: { messagePermission: "ENDED" }, "4024453": { username: "X" } } });
  assert.match(skalAttHoppa(stangd, JAG, NU)!, /ENDED/);
});

test("en avslutad annons får inget förslag — den som skriver är oftast köparen", () => {
  const sald = trad({ listingInfo: { listingId: "751514068", sellerId: JAG, state: "ENDED", title: "3-sitssoffa Bergholm" } }, { data: { message: "Absolut!" } });
  assert.match(skalAttHoppa(sald, JAG, NU)!, /avslutad/);
});

test("köparen är den andra i tråden, oavsett ordningen i trådens id", () => {
  assert.equal(kopareId(trad(), JAG), "4024453");
  assert.equal(kopareId({ threadId: "u6557094_u6781143_l709216235", members: null }, JAG), "6781143");
  assert.equal(kopareId({ threadId: "xcs_u6557094_l1", members: null }, JAG), null);
});

test("tråden läses äldst först och bara med text — API:t ger nyast först", () => {
  const m: TrMeddelande[] = [
    { messageId: "b", senderId: "5570449", type: "TEXT", createdAt: "2026-01-03T21:23:32.852Z", data: { message: "En fråga till, vad är färgen på soffan? Tack," } },
    { messageId: "x", senderId: "5570449", type: "IMAGE", createdAt: "2026-01-03T21:22:50.000Z", data: null },
    { messageId: "a", senderId: "5570449", type: "TEXT", createdAt: "2026-01-03T21:22:22.165Z", data: { message: "Hej, \nJag vill köpa soffan" } },
    { messageId: "c", senderId: JAG, type: "TEXT", createdAt: "2026-01-03T22:00:00.000Z", data: { message: "Den är grå." } },
  ];
  const t = tradUrApi(m, JAG);
  assert.deepEqual(t.map((r) => r.fran), ["kopare", "kopare", "vi"]);
  assert.equal(t[0].text, "Hej, \nJag vill köpa soffan");
});

const JOBB = [
  { id: "j1", tradera: { status: "published", itemId: 764047124 } },
  { id: "j2", tradera: { status: "published", itemId: 800000001 }, priceLadder: { omlaggningar: [{ at: "x", kanal: "tradera", fran: "758688309", till: "800000001", pris: 1 }] } },
  { id: "j3", tradera: { status: "published", itemId: 800000002 }, kvarlamnadeAnnonser: [{ kanal: "tradera", itemId: 751514068 }] },
  { id: "j4", removedAt: "2026-11-01", tradera: { status: "published", itemId: 709216235 } },
] as unknown as ConditionJob[];

test("annonsen kopplas till jobbet på id — aktuell, omlagd eller kvarlämnad, aldrig ett borttaget jobb", () => {
  assert.equal(jobbForAnnons("764047124", JOBB)?.id, "j1");
  assert.equal(jobbForAnnons("758688309", JOBB)?.id, "j2");
  assert.equal(jobbForAnnons(751514068, JOBB)?.id, "j3");
  assert.equal(jobbForAnnons("709216235", JOBB), null);
  assert.equal(jobbForAnnons("123", JOBB), null);
  assert.equal(jobbForAnnons(undefined, JOBB), null);
});

test("fakta: frakten i kassan står som en rad, inbakad frakt räknas in i priset", () => {
  const separat = { id: "a", adText: "Fin soffa.", priceLadder: { currentPrice: 4000, floorPrice: 3000 }, tradera: { status: "published", itemId: 1, shippingSek: 700, fraktSeparat: true } } as unknown as ConditionJob;
  const f = faktaFor(separat, trad(), null);
  assert.equal(f.annonsprisSek, 4000);
  assert.equal(f.golvSek, 3000);
  assert.equal(f.hemleverans, false);
  assert.match(f.beskrivning, /Hemleverans i Stockholm: 700 kr, väljs som frakt i Traderas kassa\./);
  assert.equal(f.rubrik, "Mio Remo matbord med marmormönstrad skiva");

  const inbakad = { ...separat, tradera: { status: "published", itemId: 1, shippingSek: 600 } } as unknown as ConditionJob;
  const g = faktaFor(inbakad, trad(), "avslutad på Tradera");
  assert.equal(g.annonsprisSek, 4600);
  assert.equal(g.hemleverans, true);
  assert.equal(g.annonsStatus, "avslutad på Tradera");
});

test("en Blocket- eller Facebook-länk gäller aldrig för Tradera", () => {
  process.env.BLOCKET_SVAR_HEMLIGHET = "en-hemlighet-som-ar-lang-nog";
  const f = { conversationId: "u4024453_u6557094_l764047124", senasteKopareId: "m2" };
  const tr = signatur(f, undefined, TRADERA_KANAL);
  assert.ok(tr);
  assert.notEqual(tr, signatur(f, undefined, BLOCKET_KANAL));
  assert.notEqual(tr, signatur(f, undefined, FACEBOOK_KANAL));
  assert.equal(TRADERA_KANAL.vag, "tradera-svar");
});

// ─── Automatläget ────────────────────────────────────────────────────────────────────────────────

function forslag(over: Partial<SvarForslag> = {}): SvarForslag {
  return {
    conversationId: "u1_u6557094_l1",
    annonsId: "1",
    jobId: "j1",
    rubrik: "Mio Nevada",
    kopare: { namn: "K", bankId: null, betyg: null, antalBetyg: null },
    senasteKopareId: "m1",
    trad: [{ fran: "kopare", text: "Finns den kvar?", sent: "x" }],
    svar: "Hej! Ja, den finns kvar! Priset är 4 000 kr.",
    typ: "finns_kvar",
    behoverManniska: false,
    motivering: "Köparen frågar om möbeln finns kvar; annonsen är aktiv.",
    varningar: [],
    fakta: { rubrik: "Mio Nevada", beskrivning: "", annonsprisSek: 4000, golvSek: 3000, hemleverans: false, annonsStatus: null },
    modell: "lokal:x",
    status: "forslag",
    skapatAt: "2026-12-05T10:00:00Z",
    ...over,
  };
}

const R = autoRegler({});

test("förvalda regler: 10 min ångerfönster, 2 per tråd, 20 per dygn, 07–22", () => {
  assert.deepEqual(R, { typer: ["finns_kvar"], fordrojningMin: 10, perTrad: 2, perDygn: 20, fran: 7, till: 22 });
  assert.deepEqual(autoRegler({ TRADERA_SVAR_AUTO_TYPER: "finns_kvar, fraga_om_mobeln, bud" }).typer, ["finns_kvar", "fraga_om_mobeln"]);
  assert.deepEqual(autoRegler({ TRADERA_SVAR_AUTO_TIDER: "8-20", TRADERA_SVAR_AUTO_MINUTER: "0" }).fran, 8);
  assert.equal(autoRegler({ TRADERA_SVAR_AUTO_MINUTER: "0" }).fordrojningMin, 0);
  assert.equal(autoRegler({ TRADERA_SVAR_AUTO_MINUTER: "nej" }).fordrojningMin, 10);
});

test("bara mallsvar och belagda svar utan anmärkning får skickas automatiskt", () => {
  assert.equal(autoSkal(forslag(), R), null);
  // Modellformulerade svar bara när de slagits på — språket i dem är inte kontrollerat.
  assert.match(autoSkal(forslag({ typ: "fraga_om_mobeln", svar: "Hej! Den är 200 cm bred." }), R)!, /fraga_om_mobeln/);
  assert.equal(autoSkal(forslag({ typ: "fraga_om_mobeln", svar: "Hej! Den är 200 cm bred." }), { ...R, typer: ["finns_kvar", "fraga_om_mobeln"] }), null);
  assert.ok(autoSkal(forslag({ behoverManniska: true, motivering: "Bud — priset bestäms av en människa.", typ: "bud" }), R));
  assert.match(autoSkal(forslag({ typ: "kop" }), R)!, /kop skickas inte/);
  assert.match(autoSkal(forslag({ typ: "ovrigt" }), R)!, /ovrigt/);
  assert.match(autoSkal(forslag({ varningar: ["svaret innehåller en länk"] }), R)!, /länk/);
  assert.match(autoSkal(forslag({ fakta: { ...forslag().fakta, annonsStatus: "Reserverad" } }), R)!, /Reserverad/);
  assert.match(autoSkal(forslag({ fakta: { ...forslag().fakta, annonsprisSek: null } }), R)!, /priset/);
  assert.match(autoSkal(forslag({ svar: "" }), R)!, /inget svar/);
  assert.match(autoSkal(forslag({ svar: "x".repeat(401) }), R)!, /400/);
});

test("efter två automatiska svar i tråden tar en människa över", () => {
  assert.equal(autoSkal(forslag({ autoAntal: 1 }), R), null);
  assert.match(autoSkal(forslag({ autoAntal: 2 }), R)!, /människa/);
});

test("tiderna gäller svensk tid, även över midnatt", () => {
  // 2026-12-05 är vintertid: UTC+1.
  assert.equal(inomTider(Date.parse("2026-12-05T05:59:00Z"), R), false); // 06:59
  assert.equal(inomTider(Date.parse("2026-12-05T06:00:00Z"), R), true); // 07:00
  assert.equal(inomTider(Date.parse("2026-12-05T20:59:00Z"), R), true); // 21:59
  assert.equal(inomTider(Date.parse("2026-12-05T21:00:00Z"), R), false); // 22:00
  assert.equal(inomTider(Date.parse("2026-12-05T23:30:00Z"), { fran: 22, till: 6 }), true);
});

test("bara förslag vars ångerfönster gått ut skickas — och aldrig ett avböjt", () => {
  const nu = Date.parse("2026-12-05T12:00:00Z");
  const alla = [
    forslag({ conversationId: "klar", autoEfter: "2026-12-05T11:55:00Z" }),
    forslag({ conversationId: "vantar", autoEfter: "2026-12-05T12:05:00Z" }),
    forslag({ conversationId: "avbojt", status: "avbojt", autoEfter: "2026-12-05T11:00:00Z" }),
    forslag({ conversationId: "manuell", autoEfter: null }),
  ];
  assert.deepEqual(valjAutoUtskick(alla, nu, R).map((f) => f.conversationId), ["klar"]);
  assert.deepEqual(valjAutoUtskick(alla, Date.parse("2026-12-05T22:30:00Z"), R), []);
});

test("dygnstaket räknar automatiska svar det senaste dygnet", () => {
  const nu = Date.parse("2026-12-05T12:00:00Z");
  const skickade = Array.from({ length: 2 }, (_, i) => forslag({ conversationId: `s${i}`, status: "skickat", autoSkickat: true, skickatAt: "2026-12-05T09:00:00Z" }));
  const vantande = Array.from({ length: 3 }, (_, i) => forslag({ conversationId: `v${i}`, autoEfter: `2026-12-05T11:0${i}:00Z` }));
  assert.deepEqual(valjAutoUtskick([...skickade, ...vantande], nu, { ...R, perDygn: 3 }).map((f) => f.conversationId), ["v0"]);
  const gamla = skickade.map((f) => ({ ...f, skickatAt: "2026-12-04T09:00:00Z" }));
  assert.equal(valjAutoUtskick([...gamla, ...vantande], nu, { ...R, perDygn: 3 }).length, 3);
});

// ─── Kvittot ─────────────────────────────────────────────────────────────────────────────────────

test("kvittot säger ordagrant vad som skickades, och av vem", () => {
  const f = forslag({ kopare: { namn: "MisterJapan", bankId: null, betyg: null, antalBetyg: null } });
  const auto = kvittoBrev(f, "Hej! Ja, den finns kvar! Priset är 4 000 kr.", "skickat", true);
  assert.equal(auto.subject, "Tradera: svar skickat till MisterJapan (automatiskt)");
  assert.match(auto.body, /automatiskt av roboten/);
  assert.match(auto.body, /Svaret: Hej! Ja, den finns kvar! Priset är 4 000 kr\./);
  assert.match(auto.body, /MisterJapan: Finns den kvar\?/);
  assert.match(auto.body, /tradera\.com\/messaging\/threads\/u1_u6557094_l1/);
  const manuell = kvittoBrev(f, "Egen text", "skickat", false);
  assert.equal(manuell.subject, "Tradera: svar skickat till MisterJapan");
  assert.match(manuell.body, /av dig/);
});

test("osäkra och stoppade sändningar får egna rubriker", () => {
  const f = forslag();
  assert.match(kvittoBrev(f, "x", "osakert", true, "Tradera svarade 500").subject, /OSÄKERT/);
  assert.match(kvittoBrev(f, "x", "osakert", true, "Tradera svarade 500").body, /Fel: Tradera svarade 500/);
  const stopp = kvittoBrev(f, "x", "ej-skickat", true, "Någon har redan svarat i tråden.");
  assert.match(stopp.subject, /skickades inte/);
  assert.match(stopp.body, /Någon har redan svarat/);
  assert.doesNotMatch(kvittoBrev(f, "<b>", "skickat", false).html, /<b>&/);
  assert.match(kvittoBrev(f, "<b>", "skickat", false).html, /&lt;b&gt;/);
});

// ─── Godkännandesidan och mejlet, på riktigt över http ───────────────────────────────────────────

test("sidan: rätt länk visar förslaget, fel länk nekas, 'Svara inte' stänger, 'Skicka' utan session skickar inget", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const http = await import("node:http");
  const path = await import("node:path");
  const dir = await mkdtemp(path.join(tmpdir(), "tradera-svar-"));
  const env = { ...process.env };
  Object.assign(process.env, {
    TRADERA_SVAR_DIR: dir,
    BLOCKET_SVAR_HEMLIGHET: "en-hemlighet-som-ar-lang-nog",
    BLOCKET_SVAR_LANK_BAS: "https://app.loopa.nu",
    TRADERA_SESSION: path.join(dir, "finns-inte.json"),
    TRADERA_USER_ID: JAG,
  });
  const { sparaForslag, lasForslag, hanteraTraderaSvar, brevText, TRADERA_KANAL: K } = await import("../server/src/integrations/tradera/svar.ts");
  const { godkannLank } = await import("../server/src/integrations/blocket/svarGodkann.ts");
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!(await hanteraTraderaSvar(req, res, url))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const bas = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const a = forslag({ conversationId: "u4024453_u6557094_l762183782" });
    const b = forslag({ conversationId: "u5555555_u6557094_l762183782", senasteKopareId: "m9" });
    await sparaForslag(a);
    await sparaForslag(b);

    const lankA = godkannLank(a, K)!;
    assert.match(lankA, /^https:\/\/app\.loopa\.nu\/tradera-svar\/u4024453_u6557094_l762183782\?t=/);
    assert.match(brevText([a]), /GRANSKA, SKICKA ELLER SVARA INTE: https:\/\/app\.loopa\.nu\/tradera-svar\//);
    const ta = new URL(lankA).searchParams.get("t")!;

    const get = await fetch(`${bas}/tradera-svar/${a.conversationId}?t=${ta}`);
    const html = await get.text();
    assert.equal(get.status, 200);
    assert.match(html, /Skicka svaret/);
    assert.match(html, /Ja, den finns kvar! Priset är 4 000 kr\./);
    assert.equal((await lasForslag(a.conversationId))!.status, "forslag", "att öppna sidan får inte göra något");

    assert.equal((await fetch(`${bas}/tradera-svar/${a.conversationId}?t=fel`)).status, 403);
    assert.equal((await fetch(`${bas}/tradera-svar/${b.conversationId}?t=${ta}`)).status, 403, "A:s länk gäller inte B");
    const blocketT = new URL(godkannLank(a)!).searchParams.get("t")!;
    assert.equal((await fetch(`${bas}/tradera-svar/${a.conversationId}?t=${blocketT}`)).status, 403, "en Blocket-länk gäller inte");

    const skicka = await fetch(`${bas}/tradera-svar/${a.conversationId}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ t: ta, atgard: "skicka", text: "Hej! Ja, den finns kvar." }),
    });
    assert.equal(skicka.status, 500);
    assert.match(await skicka.text(), /Ingen Tradera-session/);
    assert.equal((await lasForslag(a.conversationId))!.status, "forslag", "inget skickat, förslaget ligger kvar");

    const tb = new URL(godkannLank(b, K)!).searchParams.get("t")!;
    const nej = await fetch(`${bas}/tradera-svar/${b.conversationId}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ t: tb, atgard: "avvisa" }),
    });
    assert.equal(nej.status, 200);
    assert.equal((await lasForslag(b.conversationId))!.status, "avbojt");
    assert.match(await (await fetch(`${bas}/tradera-svar/${b.conversationId}?t=${tb}`)).text(), /valde att inte svara/);
  } finally {
    srv.close();
    process.env = env;
    await rm(dir, { recursive: true, force: true });
  }
});

// ─── Svar till köpare på Blocket (integrations/blocket/svar.ts) ──────────────────────────────────
//
// Det som MÅSTE hålla är vilka konversationer roboten rör, vilket pris den tror står i annonsen, och
// att kontrollerna fångar en AI-text som lovar ett lägre pris eller lämnar ut kontaktuppgifter.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blocketTid,
  faktaFor,
  kontrolleraSvar,
  tradUrApi,
  valjKonversationer,
  type ApiGrupp,
  type ApiKonversation,
} from "../server/src/integrations/blocket/svar.ts";
import type { ConditionJob } from "../server/src/types.ts";

const NU = Date.parse("2026-12-01T12:00:00Z");

function jobb(over: Partial<ConditionJob> = {}): ConditionJob {
  return {
    id: "j1",
    blocket: {
      status: "published",
      url: "https://www.blocket.se/28480218",
      shippingSek: 600,
      pris: { bekraftat: 1060 },
      innehall: { rubrik: "Mio Remo matbord", beskrivning: "Fint bord. Hemleverans ingår i priset." },
    },
    priceLadder: { floorPrice: 570, currentPrice: 900 },
    ...over,
  } as unknown as ConditionJob;
}

function konv(over: Partial<ApiKonversation> = {}): ApiKonversation {
  return {
    conversationId: "c1",
    itemId: "28480218",
    lastMessageDate: "2026-11-30T10:00:00",
    lastMessagePreview: "finns den kvar?",
    lastMessageOutgoing: false,
    partnerName: "jeanette_d",
    unseenCounter: 1,
    ...over,
  };
}

const grupp = (k: ApiKonversation[], isOwner = true, status: string | null = null): ApiGrupp => ({
  groupBasis: { itemInfo: { itemId: k[0]?.itemId ?? "1", title: "x", status, isOwner } },
  conversations: k,
});

test("väljer en obesvarad köparfråga om en Loopa-annons", () => {
  const { kandidater } = valjKonversationer([grupp([konv()])], [jobb()], NU);
  assert.equal(kandidater.length, 1);
  assert.equal(kandidater[0].annonsId, "28480218");
});

test("rör inte konversationer där vi skrev sist, andras annonser, okända annonser eller gamla trådar", () => {
  const { kandidater, hoppade } = valjKonversationer(
    [
      grupp([konv({ conversationId: "a", lastMessageOutgoing: true })]),
      grupp([konv({ conversationId: "b" })], false),
      grupp([konv({ conversationId: "c", itemId: "99999999" })]),
      grupp([konv({ conversationId: "d", lastMessageDate: "2026-10-17T10:00:00" })]),
    ],
    [jobb()],
    NU,
  );
  assert.equal(kandidater.length, 0);
  assert.deepEqual(hoppade.map((h) => h.conversationId), ["a", "b", "c", "d"]);
});

test("en borttagen möbel besvaras inte", () => {
  const { kandidater } = valjKonversationer([grupp([konv()])], [jobb({ removedAt: "2026-11-30T00:00:00Z" })], NU);
  assert.equal(kandidater.length, 0);
});

test("en kvarlämnad äldre Blocket-annons hör till jobbet", () => {
  const j = jobb({ kvarlamnadeAnnonser: [{ kanal: "blocket", itemId: null, url: "https://www.blocket.se/28386598", pris: 1200, lamnadAt: "", skal: "" }] });
  const { kandidater } = valjKonversationer([grupp([konv({ itemId: "28386598" })])], [j], NU);
  assert.equal(kandidater.length, 1);
  assert.equal(faktaFor(j, "28386598", null).annonsprisSek, 1800);
});

test("annonspriset är kanalens bekräftade pris plus hemleveransen, och golvet likaså", () => {
  const f = faktaFor(jobb(), "28480218", null);
  assert.equal(f.annonsprisSek, 1660);
  assert.equal(f.golvSek, 1170);
  assert.equal(f.hemleverans, true);
  assert.equal(f.rubrik, "Mio Remo matbord");
});

test("kontrollerna fångar lägre pris, kontaktuppgifter, länkar och AI", () => {
  const f = faktaFor(jobb(), "28480218", null);
  assert.deepEqual(kontrolleraSvar("Ja, den finns kvar! Välkommen att köpa den.", f), []);
  assert.deepEqual(kontrolleraSvar("Priset är 1 660 kr med hemleverans.", f), []);
  assert.match(kontrolleraSvar("Du får den för 1 200 kr.", f).join(), /1200 kr/);
  assert.match(kontrolleraSvar("Ring mig på 070-123 45 67", f).join(), /telefon/);
  assert.match(kontrolleraSvar("Mejla a.b@exempel.se", f).join(), /e-post/);
  assert.match(kontrolleraSvar("Läs mer på app.loopa.nu", f).join(), /länk/);
  assert.match(kontrolleraSvar("Jag är en AI-assistent", f).join(), /AI/);
});

test("tråden: riktning, bilder och tomma meddelanden", () => {
  const t = tradUrApi([
    { id: "1", body: "Hej", sent: "2026-08-29T11:11:45", outgoing: true },
    { id: "2", body: "", sent: "2026-08-29T11:12:08", outgoing: true, attachments: [{}] },
    { id: "3", body: "", sent: "2026-08-29T11:13:00", outgoing: false },
    { id: "4", body: " Intresserad? ", sent: "2026-08-29T11:22:50", outgoing: false },
  ]);
  assert.deepEqual(t.map((r) => [r.fran, r.text]), [["vi", "Hej"], ["vi", "[bild]"], ["kopare", "Intresserad?"]]);
});

test("Blockets tider utan zon läses som UTC", () => {
  assert.equal(blocketTid("2026-08-29T11:22:50.460674"), Date.parse("2026-08-29T11:22:50.460Z"));
});

// ─── Stegvis kedja för en lokal modell (svarStegvis.ts) ──────────────────────────────────────────

import { harBelagg, kronor, skrivStegvis, tvatta, type JsonAnrop } from "../server/src/integrations/blocket/svarStegvis.ts";

const ANNONS_TEXT = "Säljer ett matbord.\n\nMått\n• Bredd: 200 cm\n• Djup: 90 cm\n\nHemleverans ingår i priset.";

/** En låtsasmodell: första anropet ger analysen, andra formuleringen. Anropen sparas. */
function lat(analys: unknown, ...formuleringar: unknown[]) {
  const anrop: Array<{ system: string; user: string }> = [];
  const f = (async (system: string, user: string) => {
    anrop.push({ system, user });
    return anrop.length === 1 ? analys : (formuleringar[anrop.length - 2] ?? { svar: "" });
  }) as JsonAnrop;
  return { f, anrop };
}

const fakta2 = () => ({ ...faktaFor(jobb(), "28480218", null), beskrivning: ANNONS_TEXT });
const kopare = (text: string) => [{ fran: "kopare" as const, text, sent: "" }];

test("stegvis: 'finns kvar' får mallen med Blockets pris och hemleverans, utan andra anrop", async () => {
  const { f, anrop } = lat({ typ: "finns_kvar", fragor: [] });
  const r = await skrivStegvis(fakta2(), kopare("hej! finns det kvar?"), f);
  assert.equal(r.svar, "Hej! Ja, den finns kvar! Priset är 1 660 kr och hemleverans ingår.");
  assert.equal(r.behoverManniska, false);
  assert.equal(anrop.length, 1);
});

test("stegvis: ett påhittat citat stryks — frågan går till en människa", async () => {
  const { f, anrop } = lat({ typ: "fraga", fragor: [{ fraga: "Går det att förlänga?", citat: "Bordet går inte att förlänga." }] });
  const r = await skrivStegvis(fakta2(), kopare("Går det att förlänga?"), f);
  assert.match(r.svar, /står tyvärr inte i annonsen/);
  assert.doesNotMatch(r.svar, /inte att förlänga/);
  assert.equal(r.behoverManniska, true);
  assert.equal(anrop.length, 1, "ingen formulering utan belägg");
});

test("stegvis: en fråga med belägg formuleras ur citatet, och hälsning och namn tvättas bort", async () => {
  const { f, anrop } = lat(
    { typ: "fraga", fragor: [{ fraga: "Hur bred är den?", citat: "Bredd: 200 cm" }] },
    { svar: "Hej Jeanette, den är 200 cm bred. Mvh Benjamin" },
  );
  const r = await skrivStegvis(fakta2(), kopare("Hur bred är den?"), f);
  assert.equal(r.svar, "Hej! Den är 200 cm bred.");
  assert.equal(r.behoverManniska, false);
  assert.match(anrop[1].user, /Bredd: 200 cm/);
});

test("stegvis: bud, köp, bedrägeri och såld annons får fasta svar och en människa", async () => {
  for (const [typ, monster] of [["bud", /Tack för budet/], ["kop", /återkommer strax/], ["bedrageri", /^$/]] as const) {
    const r = await skrivStegvis(fakta2(), kopare("x"), lat({ typ, fragor: [] }).f);
    assert.match(r.svar, monster);
    assert.equal(r.behoverManniska, true);
  }
  const sald = await skrivStegvis({ ...fakta2(), annonsStatus: "Såld" }, kopare("finns den kvar?"), lat({ typ: "finns_kvar", fragor: [] }).f);
  assert.match(sald.svar, /inte längre till salu/);
});

test("stegvis: belägg kräver ordagrann text och minst sex tecken", () => {
  assert.equal(harBelagg("• Bredd: 200 cm", ANNONS_TEXT), true);
  assert.equal(harBelagg("hemleverans ingår i priset", ANNONS_TEXT), true);
  assert.equal(harBelagg("Bredd: 220 cm", ANNONS_TEXT), false);
  assert.equal(harBelagg("cm", ANNONS_TEXT), false);
  assert.equal(kronor(1660), "1 660");
  assert.equal(tvatta("Hejsan Carin! Ja, det går bra.\nMed vänliga hälsningar Benjamin"), "Ja, det går bra.");
});

test("stegvis: tappar modellen ett av svaren blir just den frågan obesvarad, och 'finns kvar' är ingen fråga", async () => {
  const { f } = lat(
    {
      typ: "fraga",
      fragor: [
        { fraga: "Finns bordet kvar?", citat: "" },
        { fraga: "Hur bred är den?", citat: "Bredd: 200 cm" },
        { fraga: "Kan ni leverera?", citat: "Hemleverans ingår i priset." },
      ],
    },
    { svar: "Den är 200 cm bred." },
    { svar: "" },
  );
  const r = await skrivStegvis(fakta2(), kopare("Finns bordet kvar? Hur bred är den? Kan ni leverera?"), f);
  assert.equal(r.svar, "Hej! Ja, den finns kvar! Priset är 1 660 kr och hemleverans ingår. Den är 200 cm bred. Det står tyvärr inte i annonsen, så jag kollar upp det och återkommer.");
  assert.equal(r.behoverManniska, true);
});

// ─── Godkännandet från mejlet (svarGodkann.ts) ───────────────────────────────────────────────────

test("godkännande: GET visar bara sidan, fel signatur avvisas, 'Svara inte' sparar valet", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createServer } = await import("node:http");
  process.env.BLOCKET_SVAR_DIR = mkdtempSync(join(tmpdir(), "blocket-svar-"));
  process.env.BLOCKET_SVAR_HEMLIGHET = "test-hemlighet-som-ar-lang-nog";
  process.env.BLOCKET_SVAR_LANK_BAS = "https://exempel.test/";
  const { sparaForslag, lasForslag } = await import("../server/src/integrations/blocket/svar.ts");
  const { godkannLank, hanteraBlocketSvar, signatur } = await import("../server/src/integrations/blocket/svarGodkann.ts");
  const f = {
    conversationId: "konv_ABCDEFGHIJ", annonsId: "28480218", jobId: "j1", rubrik: "Mio Remo matbord",
    kopare: { namn: "jeanette_d", bankId: true, betyg: "9,7", antalBetyg: 23 }, senasteKopareId: "m1",
    trad: [{ fran: "kopare" as const, text: "finns det kvar?", sent: "" }], svar: "Hej! Ja, den finns kvar!",
    typ: "finns_kvar" as const, behoverManniska: false, motivering: "", varningar: [], fakta: faktaFor(jobb(), "28480218", null),
    modell: "test", status: "forslag" as const, skapatAt: new Date().toISOString(),
  };
  await sparaForslag(f);
  const t = signatur(f)!;
  assert.equal(godkannLank(f), `https://exempel.test/blocket-svar/konv_ABCDEFGHIJ?t=${t}`);
  assert.notEqual(signatur({ ...f, senasteKopareId: "m2" }), t, "nytt köparmeddelande = ny signatur");

  const srv = createServer((req, res) => void hanteraBlocketSvar(req, res, new URL(req.url!, "http://x")));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const bas = `http://127.0.0.1:${(srv.address() as { port: number }).port}/blocket-svar/konv_ABCDEFGHIJ`;
  try {
    const get = await fetch(`${bas}?t=${t}`);
    assert.equal(get.status, 200);
    assert.match(await get.text(), /Skicka svaret[\s\S]*Svara inte/);
    assert.equal((await lasForslag(f.conversationId))!.status, "forslag", "GET ändrar ingenting");

    assert.equal((await fetch(`${bas}?t=fel`)).status, 403);
    const felPost = await fetch(bas, { method: "POST", body: new URLSearchParams({ t: "fel", atgard: "skicka" }) });
    assert.equal(felPost.status, 403);

    const nej = await fetch(bas, { method: "POST", body: new URLSearchParams({ t, atgard: "avvisa" }) });
    assert.match(await nej.text(), /inget svar skickas/);
    assert.equal((await lasForslag(f.conversationId))!.status, "avbojt");
    assert.match(await (await fetch(`${bas}?t=${t}`)).text(), /valde att inte svara/);
  } finally {
    srv.close();
    delete process.env.BLOCKET_SVAR_DIR;
    delete process.env.BLOCKET_SVAR_HEMLIGHET;
    delete process.env.BLOCKET_SVAR_LANK_BAS;
  }
});

test("godkännandesidan omdirigeras aldrig till marknadsdomänen", async () => {
  const { flyttadAdress } = await import("../server/src/butik/seo.ts");
  const fore = process.env.LOOPA_PUBLIC_URL;
  process.env.LOOPA_PUBLIC_URL = "https://loopa.nu";
  try {
    assert.equal(flyttadAdress("app.loopa.nu", "/blocket-svar/konv_ABCDEFGHIJ", "?t=x"), null);
    assert.equal(flyttadAdress("app.loopa.nu", "/butik", ""), "https://loopa.nu/butik", "andra sidor flyttas som förut");
  } finally {
    if (fore === undefined) delete process.env.LOOPA_PUBLIC_URL;
    else process.env.LOOPA_PUBLIC_URL = fore;
  }
});

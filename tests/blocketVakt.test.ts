// ─── Sessionsvakten ──────────────────────────────────────────────────────────
//
// Sessionen är det som går sönder oftast och syns senast: först när en robot står på en
// inloggningssida tre minuter in i ett godkännande. Vakten kontrollerar den i förväg, och fyra saker
// måste hålla — alla prövade utan webbläsare, för det är övergångslogiken som är farlig, inte
// Chromium:
//
// BESKEDET SKRIVS VARJE GÅNG, så att panelen alltid har det senaste.
//
// LARMET GÅR VID ÖVERGÅNG, inte vid varje kontroll. Ett mejl var tolfte timme om samma fel lär
// mottagaren att inte läsa dem.
//
// FÖRSTA FELET LARMAR. Utan besked sedan tidigare finns ingen "övergång", men det är ändå nytt.
//
// UNDER EN PUBLICERING HOPPAR VAKTEN ÖVER. Två Chromium på en liten server är ett minnesproblem, och en
// kontroll mitt i en BankID-väntan kan rotera sessionen under fötterna på roboten.

import { test } from "node:test";
import assert from "node:assert/strict";

const { andraKorningar, arUpptagen, korBlocketVakt, markeraUpptagen } = await import("../server/src/integrations/blocket/vakt.js");
import type { BlocketHalsa } from "../server/src/integrations/blocket/blocket.js";

const NU = new Date("2026-09-18T06:00:00.000Z");

function besked(ok: boolean): BlocketHalsa {
  return { kontrolleradAt: "2026-09-17T18:00:00.000Z", ok, url: ok ? "https://www.blocket.se/mina-annonser" : "https://login.vend.se/authn", fel: ok ? null : "Blocket-sessionen har gått ut." };
}

/** En rigg per fall: vad som fanns sedan förut, och vad kontrollen svarar nu. */
function rigg(fore: BlocketHalsa | null, ok: boolean) {
  const skrivet: BlocketHalsa[] = [];
  const larm: BlocketHalsa[] = [];
  let kontroller = 0;
  const beroenden = {
    kontroll: async () => {
      kontroller++;
      return ok
        ? { ok: true, url: "https://www.blocket.se/mina-annonser", fel: null }
        : { ok: false, url: "https://login.vend.se/authn", fel: "Blocket-sessionen har gått ut." };
    },
    las: () => fore,
    skriv: (h: BlocketHalsa) => {
      skrivet.push(h);
    },
    larma: async (h: BlocketHalsa) => {
      larm.push(h);
    },
    nu: () => NU,
  };
  return { beroenden, skrivet, larm, kontroller: () => kontroller };
}

test("första kontrollen som faller larmar, och beskedet skrivs med tidpunkten", async () => {
  const r = rigg(null, false);
  const halsa = await korBlocketVakt(r.beroenden);

  assert.equal(halsa?.ok, false);
  assert.equal(halsa?.kontrolleradAt, NU.toISOString());
  assert.equal(r.skrivet.length, 1, "beskedet skrivs så att panelen kan läsa det");
  assert.equal(r.larm.length, 1, "det finns inget tidigare besked — felet är nytt och ska sägas");
  assert.match(r.larm[0].fel ?? "", /gått ut/);
});

test("ok → fel larmar en gång; fel → fel larmar inte igen", async () => {
  const forsta = rigg(besked(true), false);
  await korBlocketVakt(forsta.beroenden);
  assert.equal(forsta.larm.length, 1, "sessionen gick just ut");

  const andra = rigg(besked(false), false);
  await korBlocketVakt(andra.beroenden);
  assert.equal(andra.larm.length, 0, "samma fel som förra gången — inget nytt att säga");
  assert.equal(andra.skrivet.length, 1, "men beskedet skrivs ändå, med ny tidpunkt");
});

test("fel → ok larmar inte, men skrivs — så panelen slutar säga att sessionen gått ut", async () => {
  const r = rigg(besked(false), true);
  const halsa = await korBlocketVakt(r.beroenden);
  assert.equal(halsa?.ok, true);
  assert.equal(r.larm.length, 0);
  assert.deepEqual(r.skrivet.map((h) => h.ok), [true]);
});

test("under en publicering hoppar vakten över varvet helt", async () => {
  const r = rigg(besked(true), false);
  markeraUpptagen(true);
  try {
    assert.equal(await korBlocketVakt(r.beroenden), null);
    assert.equal(r.kontroller(), 0, "ingen webbläsare startas bredvid en körning");
    assert.equal(r.skrivet.length, 0);
    assert.equal(r.larm.length, 0);
  } finally {
    markeraUpptagen(false);
  }
  // Och när körningen är klar går varvet som vanligt.
  await korBlocketVakt(r.beroenden);
  assert.equal(r.kontroller(), 1);
});

// LÅSET ÄR EN RÄKNARE. Publiceringen väntar inte på låset, så två körningar kan överlappa — och den som
// slutar först får inte släppa låset åt den som fortfarande kör.
test("två överlappande körningar: låset släpps först när båda är klara", () => {
  markeraUpptagen(true); // statistiksvepet
  markeraUpptagen(true); // en publicering som kom under svepet
  try {
    assert.equal(andraKorningar(), 1, "svepet ser att någon annan kört igång");
    markeraUpptagen(false); // svepet slutar först
    assert.equal(arUpptagen(), true, "publiceringen pågår fortfarande");
    assert.equal(andraKorningar(), 0);
  } finally {
    markeraUpptagen(false);
  }
  assert.equal(arUpptagen(), false);
  markeraUpptagen(false); // ett extra släpp får inte göra räknaren negativ
  markeraUpptagen(true);
  assert.equal(arUpptagen(), true);
  markeraUpptagen(false);
  assert.equal(arUpptagen(), false);
});

test("ett larm som inte går iväg fäller inte vakten", async () => {
  const r = rigg(null, false);
  const halsa = await korBlocketVakt({
    ...r.beroenden,
    larma: async () => {
      throw new Error("SMTP nere");
    },
  });
  assert.equal(halsa?.ok, false);
  assert.equal(r.skrivet.length, 1, "beskedet är skrivet innan larmet försöks");
});

test("BankID-kravet för meddelandena larmar en gång, men sessionen räknas som giltig", async () => {
  const kor = async (fore: BlocketHalsa | null, meddelanden: "ok" | "bankid" | "okand") => {
    const r = rigg(fore, true);
    const halsa = await korBlocketVakt({ ...r.beroenden, kontroll: async () => ({ ok: true, url: null, fel: null, meddelanden }) });
    return { halsa, larm: r.larm.length };
  };
  const forsta = await kor(besked(true), "bankid");
  assert.equal(forsta.halsa?.ok, true, "publicering ska inte stoppas");
  assert.equal(forsta.larm, 1);
  assert.equal((await kor(forsta.halsa, "bankid")).larm, 0);
  const natfel = await kor(forsta.halsa, "okand");
  assert.equal(natfel.halsa?.meddelanden, "bankid", "ett nätfel glömmer inte kravet");
  assert.equal((await kor({ ...besked(true), meddelanden: "ok" }, "ok")).larm, 0);
});

test("Blockets eID-svar känns igen, andra 403 gör det inte", async () => {
  const { kraverBankId } = await import("../server/src/integrations/blocket/meddelandeAtkomst.js");
  assert.equal(kraverBankId(403, '{"type":"/errors/eid-verification-required","status":403}'), true);
  assert.equal(kraverBankId(403, "Forbidden"), false);
  assert.equal(kraverBankId(401, "eid-verification-required"), false);
});

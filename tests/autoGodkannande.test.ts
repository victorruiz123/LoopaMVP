// ─── Automatiskt godkännande: av som standard, och aldrig när något talar emot annonsen ──────────
//
// Utåtriktat och svårt att ta tillbaka — därför prövas två saker:
//   1. Flaggan LOOPA_AUTOGODKANN måste vara exakt "1". Utan den görs ingenting.
//   2. Varje skäl att gå till en människa stoppar, ett i taget.

import { test } from "node:test";
import assert from "node:assert/strict";

const { autoGodkannPa, autoGodkannOmSakert, skalForManuellGranskning } = await import("../server/src/autoGodkannande.js");
import type { AnnonsGranskning } from "../server/src/granskning/store.js";
import type { ConditionJob, Damage } from "../server/src/types.js";

function skada(patch: Partial<Damage>): Damage {
  return {
    id: "d1",
    type: "scratch",
    part: "sits",
    severity: "S2",
    verification: "CONFIRMED",
    verificationReason: "",
    sellerAction: null,
    ...patch,
  } as Damage;
}

/** Ett jobb som klarar varje krav. Testerna förstör det ett fält i taget. */
function bra(patch: Partial<ConditionJob> = {}): ConditionJob {
  return {
    id: "job-auto-1",
    createdAt: "2026-12-17T09:00:00.000Z",
    error: null,
    identityStatus: "resolved",
    identity: { model: "Ektorp" },
    tradera: { status: "pending", requestId: null, itemId: null, url: null, error: null, startedAt: "2026-12-17T09:05:00.000Z", publishedAt: null, approvedAt: null, approvedBy: null },
    result: {
      grade: { grade: "B" },
      reviewPending: false,
      damages: [skada({})],
      listing: { status: "ready", result: { title: "Ektorp" }, improving: false },
      price: { status: "ok", default: 2400 },
    },
    ...patch,
  } as unknown as ConditionJob;
}

function granskning(patch: Partial<AnnonsGranskning> = {}): AnnonsGranskning {
  return {
    loopaId: "LP-TEST-0001",
    status: "klar",
    beslut: "godkann",
    sammanfattning: "Ser bra ut.",
    problem: [],
    steg: [],
    fel: null,
    modell: "test",
    tokens: 0,
    startad: "2026-12-17T09:06:00.000Z",
    klar: "2026-12-17T09:07:00.000Z",
    startadAv: "auto",
    ...patch,
  };
}

function medFlagga<T>(varde: string | undefined, f: () => T): T {
  const fore = process.env.LOOPA_AUTOGODKANN;
  if (varde === undefined) delete process.env.LOOPA_AUTOGODKANN;
  else process.env.LOOPA_AUTOGODKANN = varde;
  try {
    return f();
  } finally {
    if (fore === undefined) delete process.env.LOOPA_AUTOGODKANN;
    else process.env.LOOPA_AUTOGODKANN = fore;
  }
}

test("flaggan är av om den inte är exakt 1", () => {
  assert.equal(medFlagga(undefined, autoGodkannPa), false);
  assert.equal(medFlagga("", autoGodkannPa), false);
  assert.equal(medFlagga("0", autoGodkannPa), false);
  assert.equal(medFlagga("true", autoGodkannPa), false);
  assert.equal(medFlagga("1", autoGodkannPa), true);
});

test("avstängt: ingenting godkänns, ens en felfri annons", async () => {
  const fore = process.env.LOOPA_AUTOGODKANN;
  delete process.env.LOOPA_AUTOGODKANN;
  try {
    const ut = await autoGodkannOmSakert(bra(), granskning());
    assert.equal(ut.godkand, false);
  } finally {
    if (fore !== undefined) process.env.LOOPA_AUTOGODKANN = fore;
  }
});

test("en felfri annons har inga skäl att gå till en människa", () => {
  assert.deepEqual(skalForManuellGranskning(bra(), granskning()), []);
});

test("granskaren: saknad, ej klar, nej eller med anmärkningar stoppar", () => {
  assert.ok(skalForManuellGranskning(bra(), null).some((s) => /inte körts/.test(s)));
  assert.ok(skalForManuellGranskning(bra(), granskning({ status: "pagar", beslut: null })).some((s) => /inte klar/.test(s)));
  assert.ok(skalForManuellGranskning(bra(), granskning({ status: "fel", fel: "x" })).some((s) => /inte klar/.test(s)));
  assert.ok(skalForManuellGranskning(bra(), granskning({ beslut: "godkann_inte" })).some((s) => /inte godkänns/.test(s)));
  assert.ok(
    skalForManuellGranskning(bra(), granskning({ problem: [{ omrade: "bilder", vad: "suddig", forslag: "ta om" }] })).some((s) =>
      /anmärkningar/.test(s),
    ),
  );
});

test("obligatoriskt som saknas stoppar: modell, skick, annonstext", () => {
  assert.ok(skalForManuellGranskning(bra({ identityStatus: "pending" } as never), granskning()).some((s) => /bekräftad modell/.test(s)));
  const utanSkick = bra();
  (utanSkick.result as { reviewPending?: boolean }).reviewPending = true;
  assert.ok(skalForManuellGranskning(utanSkick, granskning()).some((s) => /skickbedömning/.test(s)));
  const utanText = bra();
  (utanText.result as { listing?: unknown }).listing = { status: "pending", result: null };
  assert.ok(skalForManuellGranskning(utanText, granskning()).some((s) => /annonstext/.test(s)));
});

test("ofullständig annons och saknat pris stoppar", () => {
  assert.ok(skalForManuellGranskning(bra({ incomplete: { reason: "kostnadstak", at: 1 } } as never), granskning()).some((s) => /ofullständig/.test(s)));
  const utanPris = bra();
  (utanPris.result as { price?: unknown }).price = undefined;
  assert.ok(skalForManuellGranskning(utanPris, granskning()).some((s) => /priset saknas/.test(s)));
});

test("skador: en som säljaren tagit bort eller ändrat, eller en osäker obesvarad, stoppar", () => {
  const borttagen = bra();
  borttagen.result!.damages = [skada({ sellerAction: "rejected", verification: "CONFIRMED" })];
  assert.ok(skalForManuellGranskning(borttagen, granskning()).some((s) => /tagit bort eller ändrat/.test(s)));

  const andrad = bra();
  andrad.result!.damages = [skada({ sellerAction: "corrected" })];
  assert.ok(skalForManuellGranskning(andrad, granskning()).some((s) => /tagit bort eller ändrat/.test(s)));

  const osaker = bra();
  osaker.result!.damages = [skada({ verification: "UNCERTAIN", sellerAction: null })];
  assert.ok(skalForManuellGranskning(osaker, granskning()).some((s) => /osäker skada/.test(s)));
});

test("skador som INTE stoppar: bekräftad av säljaren, besvarad osäker, och en som AI:n själv underkänt", () => {
  const ok = bra();
  ok.result!.damages = [
    skada({ id: "a", sellerAction: "confirmed" }),
    skada({ id: "b", verification: "UNCERTAIN", sellerAction: "confirmed" }),
    skada({ id: "c", verification: "REJECTED", sellerAction: null }),
    skada({ id: "d", verification: "REJECTED", sellerAction: "rejected" }),
  ];
  assert.deepEqual(skalForManuellGranskning(ok, granskning()), []);
});

test("redan godkänd eller inte väntande: auto gör inget", async () => {
  const fore = process.env.LOOPA_AUTOGODKANN;
  process.env.LOOPA_AUTOGODKANN = "1";
  try {
    const godkandRedan = bra();
    godkandRedan.tradera = { ...godkandRedan.tradera!, approvedAt: "2026-12-17T09:30:00.000Z" };
    assert.equal((await autoGodkannOmSakert(godkandRedan, granskning())).godkand, false);

    const publicerad = bra();
    publicerad.tradera = { ...publicerad.tradera!, status: "published" };
    assert.equal((await autoGodkannOmSakert(publicerad, granskning())).godkand, false);

    const utanBestallning = bra({ tradera: undefined } as never);
    assert.equal((await autoGodkannOmSakert(utanBestallning, granskning())).godkand, false);
  } finally {
    if (fore === undefined) delete process.env.LOOPA_AUTOGODKANN;
    else process.env.LOOPA_AUTOGODKANN = fore;
  }
});

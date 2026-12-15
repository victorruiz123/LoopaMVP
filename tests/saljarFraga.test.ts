// ─── "Finns möbeln kvar?" till säljaren när en köpare skriver (server/src/saljarFraga.ts) ────────
//
// Det som MÅSTE hålla: säljaren frågas en gång och inte vid varje meddelande, ett öppnat mejl svarar
// aldrig åt någon, bara en signerad länk räknas, och ett fel stoppar aldrig svaret till köparen.

import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const mapp = mkdtempSync(path.join(tmpdir(), "saljarfraga-"));
process.env.SALJAR_FRAGA_DIR = mapp;
process.env.BLOCKET_SVAR_HEMLIGHET = "en-hemlighet-for-testerna";
process.env.BLOCKET_SVAR_LANK_BAS = "https://app.example.test";
process.env.SALJAR_FRAGA_DAGAR = "3";

const { fragaSaljaren, hanteraSaljarSvar, lasFraga, saldEnligtSaljaren } = await import("../server/src/saljarFraga.ts");
type Letter = import("../server/src/notify/outbox.ts").Letter;
type SaljarFraga = import("../server/src/saljarFraga.ts").SaljarFraga;
type ConditionJob = import("../server/src/types.ts").ConditionJob;

const DAG = 86_400_000;
const NU = Date.now();
const job = (over: object = {}) => ({ id: "jobb-1", ownerEmail: "saljare@example.test", ...over }) as unknown as ConditionJob;
const fraga = { typ: "finns_kvar", annonsStatus: null };

let brev: Letter[] = [];
let lage: string | null = "live";
let nu = NU;
const d = { skicka: async (b: Letter) => void brev.push(b), lage: async () => lage, nu: () => nu };

let meddelat: SaljarFraga[] = [];
const server = createServer((req, res) => {
  void hanteraSaljarSvar(req, res, new URL(req.url!, "http://x"), async (f) => void meddelat.push(f));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const bas = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const lank = (b: Letter, val: string) => b.body.match(new RegExp(`https://\\S+val=${val}`))![0].replace("https://app.example.test", bas);
const svara = (b: Letter, val: string) => {
  const u = new URL(lank(b, val));
  return fetch(`${bas}${u.pathname}`, { method: "POST", body: new URLSearchParams({ t: u.searchParams.get("t")!, val }) });
};

beforeEach(() => {
  rmSync(mapp, { recursive: true, force: true });
  process.env.SALJAR_FRAGA = "pa";
  brev = [];
  meddelat = [];
  lage = "live";
  nu = NU;
});
after(() => {
  server.close();
  rmSync(mapp, { recursive: true, force: true });
});

test("av som förval: inget mejl", async () => {
  delete process.env.SALJAR_FRAGA;
  assert.equal(await fragaSaljaren(job(), "Blocket", fraga, d), null);
  assert.equal(brev.length, 0);
});

test("ett köparmeddelande ger ett mejl, även när Blocket och Facebook frågar samtidigt", async () => {
  await Promise.all([fragaSaljaren(job(), "Blocket", fraga, d), fragaSaljaren(job(), "Facebook", fraga, d)]);
  assert.equal(brev.length, 1);
  assert.equal(brev[0].to, "saljare@example.test");
  assert.match(brev[0].subject, /^Finns .+ kvar\?$/);
});

test("ny fråga först när dagarna gått", async () => {
  await fragaSaljaren(job(), "Blocket", fraga, d);
  nu = NU + 2 * DAG;
  await fragaSaljaren(job(), "Blocket", fraga, d);
  assert.equal(brev.length, 1);
  nu = NU + 3 * DAG;
  await fragaSaljaren(job(), "Blocket", fraga, d);
  assert.equal(brev.length, 2);
});

test("ingen fråga om bedrägeri, tack, sålda, reserverade, borttagna möbler eller testlägesjobb", async () => {
  await fragaSaljaren(job(), "Blocket", { typ: "bedrageri", annonsStatus: null }, d);
  await fragaSaljaren(job(), "Blocket", { typ: "tack_eller_avslut", annonsStatus: null }, d);
  await fragaSaljaren(job(), "Blocket", { typ: "finns_kvar", annonsStatus: "Såld" }, d);
  await fragaSaljaren(job({ removedAt: "2026-12-01" }), "Blocket", fraga, d);
  await fragaSaljaren(job({ testlage: true }), "Blocket", fraga, d);
  lage = "reserved";
  await fragaSaljaren(job(), "Blocket", fraga, d);
  assert.equal(brev.length, 0);
});

test("ett mejl som inte går fram stoppar ingenting och spärrar inte nästa försök", async () => {
  const trasig = { ...d, skicka: async () => { throw new Error("SMTP nere"); } };
  assert.match((await fragaSaljaren(job(), "Blocket", fraga, trasig))!, /kunde inte frågas/);
  await fragaSaljaren(job(), "Blocket", fraga, d);
  assert.equal(brev.length, 1);
});

test("utan e-postadress får teamet veta det", async () => {
  assert.match((await fragaSaljaren(job({ ownerEmail: null }), "Blocket", fraga, d))!, /saknar e-postadress/);
});

test("länken sparar inget i sig, men sidan skickar in svaret själv", async () => {
  await fragaSaljaren(job(), "Blocket", fraga, d);
  const r = await fetch(lank(brev[0], "nej"));
  assert.equal(r.status, 200);
  assert.match(await r.text(), /name="val" value="nej"[\s\S]*fetch\("\/saljar-svar\/jobb-1",\{method:"POST"/);
  assert.equal((await lasFraga("jobb-1"))!.svar, null);

  assert.equal((await svara(brev[0], "nej")).status, 200);
  assert.equal((await lasFraga("jobb-1"))!.svar!.val, "nej");
  assert.equal(await saldEnligtSaljaren("jobb-1"), "Såld enligt säljaren");
  await svara(brev[0], "nej");
  assert.equal(meddelat.length, 1, "ett dubbeltryck ger ett mejl till teamet");
});

test("efter nej frågas säljaren aldrig igen, men kan ändra sig", async () => {
  await fragaSaljaren(job(), "Blocket", fraga, d);
  await svara(brev[0], "nej");
  nu = NU + 30 * DAG;
  await fragaSaljaren(job(), "Blocket", fraga, d);
  assert.equal(brev.length, 1);
  await svara(brev[0], "ja");
  assert.equal(await saldEnligtSaljaren("jobb-1"), null);
});

test("fel signatur och en äldre länk nekas", async () => {
  await fragaSaljaren(job(), "Blocket", fraga, d);
  const fel = await fetch(`${bas}/saljar-svar/jobb-1`, { method: "POST", body: new URLSearchParams({ t: "fel", val: "nej" }) });
  assert.equal(fel.status, 403);
  nu = NU + 4 * DAG;
  await fragaSaljaren(job(), "Blocket", fraga, d);
  assert.equal((await svara(brev[0], "nej")).status, 403);
  assert.equal((await lasFraga("jobb-1"))!.svar, null);
});

test("SALJAR_FRAGA=blocket frågar bara om Blocket-meddelanden", async () => {
  process.env.SALJAR_FRAGA = "blocket";
  assert.equal(await fragaSaljaren(job(), "Facebook", fraga, d), null);
  assert.equal(brev.length, 0);
  await fragaSaljaren(job(), "Blocket", fraga, d);
  assert.equal(brev.length, 1);
});

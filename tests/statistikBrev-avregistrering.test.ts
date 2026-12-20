// ─── Statistikbrevet: avregistrering, sålda möbler och kundbrevstaket i förväg ──────────────────

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";

const TMP = mkdtempSync(path.join(tmpdir(), "loopa-statistikbrev-"));
process.env.STATISTIK_BREV_DIR = TMP;
process.env.KUNDBREV_FIL = path.join(TMP, "kundbrev.json");
process.env.STATISTIK_BREV_HEMLIGHET = "provhemlighet";
process.env.LOOPA_PUBLIC_URL = "https://loopa.nu/";

const av = await import("../server/src/statistikBrevAvregistrering.js");
const { arSald, byggBrev, konfigVarningar } = await import("../server/src/statistikBrev.js");
const { kundbrevVantarTill } = await import("../server/src/notify/outbox.js");
import type { Mobel } from "../server/src/statistikBrev.js";
import type { ConditionJob } from "../server/src/types.js";

function mobel(status = "Active"): Mobel {
  return {
    jobId: "j1",
    titel: "Sjuan",
    statistik: {
      tradera: {
        at: new Date().toISOString(),
        igar: null,
        historik: [],
        annonser: [
          { itemId: 1, aktiv: true, status, visningar: 10, bevakare: 1, bud: 0, prisSek: 500, slutar: null, typ: null, url: null, aktuell: true, konversationer: null },
        ],
      },
      blocket: null,
    },
  };
}

test("token: stämmer för rätt adress, inte för en annan eller en annan nyckel", () => {
  const t = av.avregistreringToken("Anna@Exempel.se")!;
  assert.ok(av.tokenStammer("anna@exempel.se", t), "skiftläge spelar ingen roll");
  assert.ok(!av.tokenStammer("bertil@exempel.se", t));
  assert.ok(!av.tokenStammer("anna@exempel.se", t, "annan"));
  assert.ok(!av.tokenStammer("anna@exempel.se", "kort"));
  assert.equal(av.avregistreringToken("a@b.se", null), null);
});

test("brevet bär länken i text och HTML, och List-Unsubscribe-huvudena", () => {
  const b = byggBrev("anna@exempel.se", [mobel()], null);
  assert.match(b.body, /Avsluta här: https:\/\/loopa\.nu\/api\/butik\/statistikbrev\/avregistrera\?e=anna%40exempel\.se&t=/);
  assert.doesNotMatch(b.body, /Svara på mejlet/);
  assert.match(b.html!, /Sluta skicka morgonrapporten/);
  assert.match(b.headers!["List-Unsubscribe"], /^<https:\/\/loopa\.nu\/api\/butik\/statistikbrev\/avregistrera\?/);
  assert.equal(b.headers!["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
});

test("utan hemlighet: ingen länk, inga huvuden, 'svara på mejlet' och en varning", () => {
  const forra = process.env.STATISTIK_BREV_HEMLIGHET;
  const media = process.env.MEDIA_COOKIE_SECRET;
  delete process.env.STATISTIK_BREV_HEMLIGHET;
  delete process.env.MEDIA_COOKIE_SECRET;
  try {
    const b = byggBrev("anna@exempel.se", [mobel()], null);
    assert.match(b.body, /Svara på mejlet/);
    assert.equal(b.headers, undefined);
    assert.ok(konfigVarningar().some((v) => v.includes("STATISTIK_BREV_HEMLIGHET")));
  } finally {
    process.env.STATISTIK_BREV_HEMLIGHET = forra;
    if (media !== undefined) process.env.MEDIA_COOKIE_SECRET = media;
  }
});

test("sålda möbler: butikslagret eller Traderas status Såld", () => {
  const job = { id: "j1" } as ConditionJob;
  assert.equal(arSald(job, mobel().statistik, new Set()), false);
  assert.equal(arSald(job, mobel().statistik, new Set(["j1"])), true);
  assert.equal(arSald(job, mobel("Sold").statistik, new Set()), true);
});

test("kundbrevstaket i förväg: bara med riktig leverantör och bara för kundbrev", async () => {
  writeFileSync(process.env.KUNDBREV_FIL!, JSON.stringify({ "kund@loopa-prov.se": new Date(Date.now() - 86_400_000).toISOString() }));
  const forra = process.env.EMAIL_PROVIDER;
  try {
    process.env.EMAIL_PROVIDER = "file";
    assert.equal(await kundbrevVantarTill("kund@loopa-prov.se", "puls"), null);
    process.env.EMAIL_PROVIDER = "smtp";
    assert.ok(await kundbrevVantarTill("kund@loopa-prov.se", "puls"));
    // Morgonrapporten går varje morgon och är undantagen från taket (sedan 2026-12-20).
    assert.equal(await kundbrevVantarTill("kund@loopa-prov.se", "statistikbrev"), null);
    assert.equal(await kundbrevVantarTill("kund@loopa-prov.se", "statistikbrev-prov"), null);
    assert.equal(await kundbrevVantarTill("ny@loopa-prov.se", "puls"), null);
    assert.equal(await kundbrevVantarTill("kund@loopa-prov.se", "puls", new Date(Date.now() + 4 * 86_400_000)), null);
  } finally {
    if (forra === undefined) delete process.env.EMAIL_PROVIDER;
    else process.env.EMAIL_PROVIDER = forra;
  }
});

test("vägen: GET visar bara, POST avregistrerar, fel token nekas", async () => {
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!(await av.hanteraAvregistrering(req, res, url))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  const lank = av.avregistreringsLank("cilla@exempel.se")!.replace("https://loopa.nu", `http://localhost:${port}`);
  try {
    const get = await fetch(lank);
    assert.equal(get.status, 200);
    assert.match(await get.text(), /Ja, sluta skicka/);
    assert.ok(!av.avregistrerade().has("cilla@exempel.se"), "en GET (länkskanner) får inte avregistrera");

    const fel = await fetch(lank.replace(/t=[^&]+/, "t=fel"), { method: "POST" });
    assert.equal(fel.status, 400);
    assert.ok(!av.avregistrerade().has("cilla@exempel.se"));

    const post = await fetch(lank, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
    assert.equal(post.status, 200);
    assert.ok(av.avregistrerade().has("cilla@exempel.se"));
    assert.deepEqual(JSON.parse(readFileSync(path.join(TMP, "avregistrerade.json"), "utf8")), ["cilla@exempel.se"]);

    const igen = await fetch(lank);
    assert.match(await igen.text(), /Redan avregistrerad/);
  } finally {
    server.close();
  }
});

test("en trasig avregistreringsfil stoppar i stället för att släppa igenom alla", () => {
  writeFileSync(path.join(TMP, "avregistrerade.json"), "{trasig");
  assert.throws(() => av.avregistrerade(), /går inte att läsa/);
});

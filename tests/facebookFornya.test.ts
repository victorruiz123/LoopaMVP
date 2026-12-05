// Förnyelsen av Marketplace-inlägg (integrations/facebook/fornya.ts) mot en attrapp av dialogen
// "Förnya inlägg" som den mättes upp 2026-12-05: [role=dialog][aria-label="Förnya inlägg"], en rad per
// inlägg med rubrik, pris och [role=button][aria-label="Förnya"] som blir "Förnyad" (aria-disabled)
// efter klicket, plus "Stäng" och "Klart". Raderna kommer en stund efter dialogens ram, som på riktigt.

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

process.env.FACEBOOK_DATA_DIR = mkdtempSync(path.join(tmpdir(), "loopa-fbfornya-"));
process.env.FACEBOOK_PROFILE_DIR = path.join(process.env.FACEBOOK_DATA_DIR, "profile");
process.env.FACEBOOK_MODE = "mock";
process.env.FACEBOOK_ENABLED = "1";
process.env.FACEBOOK_DRY_RUN = "false";
process.on("exit", () => rmSync(process.env.FACEBOOK_DATA_DIR!, { recursive: true, force: true }));

type Lage = "vanlig" | "langsam" | "tyst" | "forsvinner" | "fastnar" | "tom" | "ingen-dialog" | "utloggad" | "sparr-efter-klick";
let lage: Lage = "vanlig";
let klick: string[] = [];
let besok = 0;
const RADER = [
  ["Chilli .", "2 000 kr"],
  ["Piranha Attack V2 Cloth Edition Gamingstol – Grå", "500 kr"],
  ["Jysk SKAUPA", "1 250 kr"],
];

function sida(): string {
  const rader = lage === "tom" ? [] : RADER;
  const radHtml = rader
    .map(([t, p], i) => `<div class="rad"><div><span>${t}</span></div><div><span>${p}</span></div><div role="button" tabindex="0" aria-label="Förnya" data-i="${i}" data-t="${t}">Förnya</div></div>`)
    .join("");
  const dialog =
    lage === "ingen-dialog"
      ? ""
      : `<div role="dialog" aria-label="Förnya inlägg"><div role="button" aria-label="Stäng"></div><h2>Förnya inlägg</h2><div id="rader"></div><div role="button" aria-label="Klart">Klart</div></div>`;
  return `<!doctype html><html><body>
<div role="main"><div>Att förnya ${rader.length}</div><div>Bellus Infinity 4-sits soffa 10 950 kr Markera som såld</div></div>
${dialog}
<style>div{display:block}</style>
<script>
const LAGE = ${JSON.stringify(lage)};
setTimeout(() => {
  const r = document.getElementById("rader"); if (!r || LAGE === "tyst") return;
  r.innerHTML = ${JSON.stringify(lage === "tom" ? "<span>Du har inga fler inlägg som är kvalificerade för att kunna förnyas.</span>" : radHtml)};
  r.addEventListener("click", (ev) => {
    const b = ev.target.closest('[aria-label="Förnya"]'); if (!b) return;
    fetch("/klick?t=" + encodeURIComponent(b.dataset.t), { method: "POST" });
    setTimeout(() => {
      if (LAGE === "fastnar") return;
      if (LAGE === "sparr-efter-klick") { document.body.insertAdjacentHTML("beforeend", "<p>Du går för fort fram. Försök igen senare.</p>"); return; }
      if (LAGE === "forsvinner") { b.closest(".rad").remove(); return; }
      b.setAttribute("aria-label", "Förnyad"); b.setAttribute("aria-disabled", "true"); b.textContent = "Förnyad";
    }, 300);
  });
}, LAGE === "langsam" ? 6000 : 600);
</script></body></html>`;
}

let server: Server;
before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/klick") {
      klick.push(url.searchParams.get("t") ?? "");
      res.end("ok");
      return;
    }
    if (url.pathname === "/marketplace/selling/renew_listings/") {
      besok++;
      if (lage === "utloggad") {
        res.writeHead(302, { location: "/login/?next=renew" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(sida());
      return;
    }
    if (url.pathname.startsWith("/login")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<html><body><div role="main"><form action="/login"><input name="email"><input name="pass"></form>Logga in på Facebook</div></body></html>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  process.env.FACEBOOK_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
beforeEach(async () => {
  klick = [];
  besok = 0;
  lage = "vanlig";
  process.env.FACEBOOK_DRY_RUN = "false";
  await store.writeSettings({ marketplacePaused: false }, null);
});

const { tolkaRad, fornyaInlagg, automatisktVarv, startFacebookFornya, arDags, kollaOchKor, lasTillstand } = await import("../server/src/integrations/facebook/fornya.ts");
const { FacebookInterrupt } = await import("../server/src/integrations/facebook/checkpoint.ts");
const store = await import("../server/src/integrations/facebook/store.ts");

test("tolkaRad plockar rubrik och pris ur dialogens rad", () => {
  assert.deepEqual(tolkaRad("Chilli .\n2 000 kr\nFörnya"), { rubrik: "Chilli .", pris: "2 000 kr" });
  assert.deepEqual(tolkaRad("Piranha Attack V2 Cloth Edition Gamingstol – Grå\n500 kr\nFörnyad"), { rubrik: "Piranha Attack V2 Cloth Edition Gamingstol – Grå", pris: "500 kr" });
  assert.deepEqual(tolkaRad("Jysk SKAUPA\nFörnya"), { rubrik: "Jysk SKAUPA", pris: null });
  assert.deepEqual(tolkaRad("Mio Remo matbord\n900 kr1 470 kr\nFörnya"), { rubrik: "Mio Remo matbord", pris: "900 kr1 470 kr" });
});

test("skarpt: varje rad förnyas en gång, rubrikerna blir rätt — även den sista", async () => {
  const r = await fornyaInlagg({ skarpt: true });
  assert.deepEqual(klick, RADER.map(([t]) => t));
  assert.deepEqual(r.rader, RADER.map(([rubrik, pris]) => ({ rubrik, pris, status: "fornyad" })));
  const handelser = (await store.recentEvents(20)).filter((e) => e.worker === "fornya" && e.action === "FORNYAD");
  assert.equal(handelser.length, 3);
});

test("provkörning: listar alla rader och klickar ingenting", async () => {
  const r = await fornyaInlagg({ skarpt: false });
  assert.equal(klick.length, 0);
  assert.deepEqual(r.rader.map((x) => [x.rubrik, x.pris, x.status]), RADER.map(([t, p]) => [t, p, "att-fornya"]));
});

test("raden försvinner i stället för att bli Förnyad: räknas ändå som förnyad", async () => {
  lage = "forsvinner";
  const r = await fornyaInlagg({ skarpt: true });
  assert.equal(klick.length, 3);
  assert.deepEqual(r.rader.map((x) => x.status), ["fornyad", "fornyad", "fornyad"]);
});

test("knappen byter aldrig läge: ett klick, felet bokförs, sedan stopp (inga upprepade klick)", async () => {
  lage = "fastnar";
  const r = await fornyaInlagg({ skarpt: true });
  assert.deepEqual(klick, ["Chilli ."]);
  assert.equal(r.rader.length, 1);
  assert.equal(r.rader[0].status, "fel");
  assert.ok((await store.recentEvents(20)).some((e) => e.action === "FORNYA_FEL"));
});

test("tom lista: inget klick, inget fel", async () => {
  lage = "tom";
  const r = await fornyaInlagg({ skarpt: true });
  assert.equal(klick.length, 0);
  assert.equal(r.rader.length, 0);
});

test("raderna kommer först efter 6 s: väntar in dem i stället för att tro att listan är tom", async () => {
  lage = "langsam";
  const r = await fornyaInlagg({ skarpt: true });
  assert.equal(klick.length, 3);
  assert.equal(r.rader.length, 3);
});

test("dialogen visar varken rader eller tomtext: inget klick, varning i loggen", async () => {
  lage = "tyst";
  const r = await fornyaInlagg({ skarpt: true });
  assert.equal(klick.length, 0);
  assert.equal(r.rader.length, 0);
  assert.ok((await store.recentEvents(20)).some((e) => e.action === "OKAND_LISTA"));
});

test("ingen dialog: tom körning med varning i loggen", async () => {
  lage = "ingen-dialog";
  const r = await fornyaInlagg({ skarpt: true });
  assert.equal(r.rader.length, 0);
  assert.ok((await store.recentEvents(20)).some((e) => e.action === "INGEN_LISTA"));
});

test("utloggad: stoppar med FacebookInterrupt och en åtgärd väntar på en människa", async () => {
  lage = "utloggad";
  await assert.rejects(fornyaInlagg({ skarpt: true }), (e: unknown) => e instanceof FacebookInterrupt && e.kind === "LOGIN_REQUIRED");
  assert.equal(klick.length, 0);
  assert.ok((await store.listManualActions()).some((a) => a.context.worker === "fornya" && a.kind === "LOGIN_REQUIRED"));
});

test("Facebook säger 'du går för fort fram' efter ett klick: stopp efter det klicket", async () => {
  lage = "sparr-efter-klick";
  await assert.rejects(fornyaInlagg({ skarpt: true }), (e: unknown) => e instanceof FacebookInterrupt && e.kind === "RESTRICTED");
  assert.deepEqual(klick, ["Chilli ."]);
});

test("automatiskt varv: Marketplace pausat i panelen → sidan öppnas inte ens", async () => {
  await store.writeSettings({ marketplacePaused: true }, null); // samma väg som pausknappen i panelen
  assert.equal(await automatisktVarv(), null);
  assert.equal(besok, 0);
  assert.equal(klick.length, 0);
});

test("automatiskt varv: FACEBOOK_DRY_RUN listar bara", async () => {
  process.env.FACEBOOK_DRY_RUN = "true";
  const r = await automatisktVarv();
  assert.equal(r?.skarpt, false);
  assert.equal(r?.rader.length, 3);
  assert.equal(klick.length, 0);
});

test("automatiskt varv: skarpt förnyar allt", async () => {
  const r = await automatisktVarv();
  assert.equal(r?.skarpt, true);
  assert.equal(klick.length, 3);
});

test("två körningar samtidigt köas efter varandra — inget klickas två gånger", async () => {
  const [a, b] = await Promise.all([fornyaInlagg({ skarpt: true }), fornyaInlagg({ skarpt: true })]);
  // Attrappen visar alla tre på nytt vid varje sidladdning, så båda klickar alla tre — men i följd, aldrig blandat.
  assert.deepEqual(klick, [...RADER.map(([t]) => t), ...RADER.map(([t]) => t)]);
  assert.equal(a.rader.length + b.rader.length, 6);
});

test("startFacebookFornya: av som förval, på med FACEBOOK_FORNYA=pa, av utan FACEBOOK_ENABLED", () => {
  delete process.env.FACEBOOK_FORNYA;
  assert.equal(startFacebookFornya(), false);
  process.env.FACEBOOK_FORNYA = "nej";
  assert.equal(startFacebookFornya(), false);
  process.env.FACEBOOK_FORNYA = "pa";
  process.env.FACEBOOK_ENABLED = "0";
  assert.equal(startFacebookFornya(), false);
  process.env.FACEBOOK_ENABLED = "1";
  assert.equal(startFacebookFornya(), true); // timrarna är unref:ade och första varvet om 20 min — testet hänger inte
  delete process.env.FACEBOOK_FORNYA;
});

// ─── Schemat ─────────────────────────────────────────────────────────────────────────────────────

const H = 3_600_000;
const T0 = Date.parse("2026-12-05T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

test("arDags: första gången direkt, sedan var 3:e dag", () => {
  assert.equal(arDags({ senastKlartAt: null, senastForsokAt: null }, T0, 3), true);
  const klart = { senastKlartAt: iso(T0), senastForsokAt: iso(T0) };
  assert.equal(arDags(klart, T0 + 1 * H, 3), false);
  assert.equal(arDags(klart, T0 + 47 * H, 3), false);
  assert.equal(arDags(klart, T0 + 71 * H, 3), false);
  assert.equal(arDags(klart, T0 + 72 * H - 20 * 60_000, 3), true); // timkollen får en halvtimmes marginal
  assert.equal(arDags(klart, T0 + 72 * H, 3), true);
});

test("arDags: efter ett misslyckat försök nytt försök om 6 h, inte om 3 dagar", () => {
  const fel = { senastKlartAt: iso(T0 - 100 * H), senastForsokAt: iso(T0) };
  assert.equal(arDags(fel, T0 + 5 * H, 3), false);
  assert.equal(arDags(fel, T0 + 6 * H, 3), true);
  assert.equal(arDags({ senastKlartAt: null, senastForsokAt: iso(T0) }, T0 + 1 * H, 3), false);
});

const tillstand = (t: object) => writeFileSync(path.join(process.env.FACEBOOK_DATA_DIR!, "fornya.json"), JSON.stringify(t));

test("kollaOchKor: kör när det är dags och bokför klart — nästa koll samma dag kör inte", async () => {
  tillstand({});
  assert.equal(await kollaOchKor(T0), true);
  assert.equal(klick.length, 3);
  assert.deepEqual(await lasTillstand(), { senastKlartAt: iso(T0), senastForsokAt: iso(T0) });
  assert.equal(await kollaOchKor(T0 + 1 * H), false);
  assert.equal(await kollaOchKor(T0 + 48 * H), false);
  assert.equal(besok, 1);
  assert.equal(await kollaOchKor(T0 + 72 * H), true);
  assert.equal(besok, 2);
});

test("kollaOchKor: tillståndet ligger på disk — en omstart nollställer inte räkningen", async () => {
  tillstand({ senastKlartAt: iso(T0 - 24 * H), senastForsokAt: iso(T0 - 24 * H) });
  assert.equal(await kollaOchKor(T0), false); // som en nystartad server: läser filen, inte minnet
  assert.equal(besok, 0);
});

test("kollaOchKor: en knapp som fastnar räknas inte som klart — nytt försök om 6 h", async () => {
  tillstand({ senastKlartAt: iso(T0 - 100 * H) });
  lage = "fastnar";
  assert.equal(await kollaOchKor(T0), true);
  const t = await lasTillstand();
  assert.equal(t.senastKlartAt, iso(T0 - 100 * H));
  assert.equal(t.senastForsokAt, iso(T0));
  assert.equal(await kollaOchKor(T0 + 2 * H), false);
  lage = "vanlig";
  assert.equal(await kollaOchKor(T0 + 6 * H), true);
  assert.equal((await lasTillstand()).senastKlartAt, iso(T0 + 6 * H));
});

test("kollaOchKor: utloggad kastar inte vidare, bokför försöket och försöker igen om 6 h", async () => {
  tillstand({});
  lage = "utloggad";
  assert.equal(await kollaOchKor(T0), true);
  assert.deepEqual(await lasTillstand(), { senastKlartAt: null, senastForsokAt: iso(T0) });
  assert.equal(klick.length, 0);
});

test("kollaOchKor: pausat räknas inte som försök — körs inom en timme efter att pausen hävts", async () => {
  tillstand({});
  await store.writeSettings({ marketplacePaused: true }, null);
  assert.equal(await kollaOchKor(T0), false);
  assert.equal(besok, 0);
  await store.writeSettings({ marketplacePaused: false }, null);
  assert.equal(await kollaOchKor(T0 + 1 * H), true);
  assert.equal(klick.length, 3);
});

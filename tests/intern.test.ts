/**
 * Vår egen trafik och maskinernas: reglerna i server/src/data/intern.ts.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { uteslutnaSessioner, isInternEmail, raknasInte } from "../server/src/data/intern.ts";
import { trafik, type Besok } from "../server/src/data/besok.ts";
import type { FlodesSession } from "../server/src/data/flode.ts";

let n = 0;
function besok(start: string, over: Partial<Besok> = {}): Besok {
  n += 1;
  const sidor = over.sidor ?? [{ sida: "/", at: start, ms: null, djup: null }];
  return {
    sess: `sess${String(n).padStart(6, "0")}`,
    uid: null,
    start,
    slut: start,
    kanal: "Direkt",
    kalla: "direkt",
    kampanj: null,
    kampanjkod: null,
    landning: "/",
    enhet: "mobil",
    sidor,
    handlingar: [],
    sektioner: [],
    klick: [],
    ...over,
  } as Besok;
}
const flode = (sess: string, plattform: string) => ({ sess, plattform }) as unknown as FlodesSession;
const at = (min: number, sek = 0) => new Date(Date.UTC(2026, 10, 25, 14, min, sek)).toISOString();

test("en våg av korta besök på två minuter räknas bort", () => {
  const vag = Array.from({ length: 10 }, (_, i) => besok(at(27, i * 9), { enhet: i % 2 ? "dator" : "mobil" }));
  const ensam = besok(at(50), { enhet: "dator" });
  const bort = uteslutnaSessioner([...vag, ensam], []);
  for (const b of vag) assert.ok(bort.has(b.sess));
  assert.ok(!bort.has(ensam.sess));
});

test("sju korta besök är ingen våg", () => {
  // Olika plattformar, så att det inte heller blir en klunga.
  const sju = Array.from({ length: 7 }, (_, i) => besok(at(27, i * 9)));
  const floden = sju.map((b, i) => flode(b.sess, `p${i}`));
  assert.equal(uteslutnaSessioner(sju, floden).size, 0);
});

test("tre utloggade besök från samma sorts enhet inom tio minuter är en klunga", () => {
  const a = besok(at(0)), b = besok(at(4)), c = besok(at(12));
  const floden = [a, b, c].map((x) => flode(x.sess, "iPhone"));
  const bort = uteslutnaSessioner([a, b, c], floden);
  assert.deepEqual([...bort].sort(), [a.sess, b.sess, c.sess].sort());
});

test("två besök, eller tre med för långt glapp, är ingen klunga", () => {
  const a = besok(at(0)), b = besok(at(4)), c = besok(at(20));
  const floden = [a, b, c].map((x) => flode(x.sess, "iPhone"));
  assert.equal(uteslutnaSessioner([a, b, c], floden).size, 0);
});

test("olika plattformar bildar inte en klunga tillsammans", () => {
  const a = besok(at(0)), b = besok(at(2)), c = besok(at(4));
  const floden = [flode(a.sess, "iPhone"), flode(b.sess, "Android"), flode(c.sess, "iPhone")];
  assert.equal(uteslutnaSessioner([a, b, c], floden).size, 0);
});

test("en klunga där någon var inloggad behålls", () => {
  const a = besok(at(0)), b = besok(at(3), { uid: "kund-1234" }), c = besok(at(6));
  const floden = [a, b, c].map((x) => flode(x.sess, "iPhone"));
  assert.equal(uteslutnaSessioner([a, b, c], floden).size, 0);
});

test("INTERN_EMAILS räknas som våra konton men adminerna ingår alltid", () => {
  const fore = process.env.INTERN_EMAILS;
  process.env.INTERN_EMAILS = " Grundare@Exempel.se ,test@exempel.se";
  try {
    assert.ok(isInternEmail("grundare@exempel.se"));
    assert.ok(isInternEmail("victor@ruiz.se"));
    assert.ok(!isInternEmail("kund@exempel.se"));
    assert.ok(!isInternEmail(null));
  } finally {
    if (fore === undefined) delete process.env.INTERN_EMAILS;
    else process.env.INTERN_EMAILS = fore;
  }
  assert.ok(raknasInte({ isAdmin: false, isIntern: true }));
  assert.ok(!raknasInte({ isAdmin: false }));
});

test("trafiken räknar inte ett internt kontos besök", () => {
  const nu = new Date(Date.UTC(2026, 10, 28, 12));
  const kund = besok(new Date(Date.UTC(2026, 10, 27, 10)).toISOString(), { uid: "kund-aaaa" });
  const vi = besok(new Date(Date.UTC(2026, 10, 27, 11)).toISOString(), { uid: "grundare-b" });
  const konton = [
    { id: "kund-aaaa", name: null, email: null, signedUpAt: null, signupApproximate: false, isAdmin: false },
    { id: "grundare-b", name: null, email: null, signedUpAt: null, signupApproximate: false, isAdmin: false, isIntern: true },
  ];
  const svar = trafik([kund, vi], [], konton, 7, nu);
  assert.equal(svar.summering.besok, 1);
});

test("vår egen annons i kö står som intern, inte som väntande", async () => {
  const { lageAv } = await import("../server/src/adminAnnonser.ts");
  const jobb = { tradera: { status: "pending" } } as never;
  assert.equal(lageAv(jobb, undefined), "vantar");
  assert.equal(lageAv(jobb, undefined, true), "intern");
  assert.equal(lageAv(jobb, { state: "live" } as never, true), "live");
});

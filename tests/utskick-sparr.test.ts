// Påhittade adresser får aldrig ett riktigt brev. På servern låg efterlysningar på xxx@gmail.com och
// exempel@gmail.com — riktiga konton som tillhör någon annan.
import { test } from "node:test";
import assert from "node:assert/strict";

const { arPlatshallare, sender } = await import("../server/src/notify/outbox.js");

test("uppenbart påhittade adresser känns igen", () => {
  for (const a of ["xxx@gmail.com", "x@gmail.com", "exempel@gmail.com", "test@gmail.com", "kopare@example.com", "a@b.test", "anna@exempel.se", "trasig"]) {
    assert.equal(arPlatshallare(a), true, a);
  }
});

test("riktiga adresser släpps igenom", () => {
  for (const a of ["victor@ruiz.se", "johnissa365@gmail.com", "anjelika.karlsson@yahoo.com", "xavier@gmail.com", "testaren.svensson@gmail.com", "info@loopa.nu"]) {
    assert.equal(arPlatshallare(a), false, a);
  }
});

test("smtp skickar inte till en påhittad adress — och försöker inte ens koppla upp", async () => {
  const had = { p: process.env.EMAIL_PROVIDER, h: process.env.SMTP_HOST };
  process.env.EMAIL_PROVIDER = "smtp";
  process.env.SMTP_HOST = "127.0.0.1"; // ingen server här: ett uppkopplingsförsök hade kastat
  try {
    await sender().send({ to: "xxx@gmail.com", subject: "Prov", body: "Prov", kind: "test" });
  } finally {
    process.env.EMAIL_PROVIDER = had.p;
    if (had.h === undefined) delete process.env.SMTP_HOST; else process.env.SMTP_HOST = had.h;
  }
});

// ─── kundbrevstaket: högst ett brev var fjärde dag per kund ─────────────────

import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const TMP = mkdtempSync(path.join(tmpdir(), "loopa-kundbrev-"));
process.env.KUNDBREV_FIL = path.join(TMP, "kundbrev.json");
process.on("exit", () => rmSync(TMP, { recursive: true, force: true }));

const { medKundbrevstak, arKundbrev } = await import("../server/src/notify/outbox.js");

function falsk() {
  const skickat: string[] = [];
  return { skickat, sender: medKundbrevstak({ name: "falsk", async send(l) { skickat.push(`${l.kind}:${l.to}`); } }) };
}
const brev = (to: string, kind: string) => ({ to, subject: "S", body: "B", kind });

test("en kund får ett brev — sedan inget mer på fyra dagar, vilken sort det än är", async () => {
  const { skickat, sender: s } = falsk();
  await s.send(brev("kund1@loopa-prov.se", "statistikbrev"));
  for (const sort of ["puls", "match", "statistikbrev", "tomning", "fornyelse", "deadline", "fortur", "efterlysning-tips"]) {
    await assert.rejects(s.send(brev("kund1@loopa-prov.se", sort)), { name: "KundbrevTaket" }, sort);
  }
  await assert.rejects(s.send(brev("KUND1@loopa-prov.se ", "puls")), { name: "KundbrevTaket" }, "samma adress med andra bokstäver");
  assert.deepEqual(skickat, ["statistikbrev:kund1@loopa-prov.se"]);
});

test("efter fyra dagar går nästa brev", async () => {
  const { skickat, sender: s } = falsk();
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.env.KUNDBREV_FIL!, JSON.stringify({ "kund2@loopa-prov.se": new Date(Date.now() - 4 * 86_400_000).toISOString() }));
  await s.send(brev("kund2@loopa-prov.se", "puls"));
  assert.deepEqual(skickat, ["puls:kund2@loopa-prov.se"]);
});

test("två utskick samma ögonblick ger ändå bara ett brev", async () => {
  const { skickat, sender: s } = falsk();
  const svar = await Promise.allSettled([s.send(brev("kund3@loopa-prov.se", "puls")), s.send(brev("kund3@loopa-prov.se", "statistikbrev"))]);
  assert.equal(skickat.length, 1);
  assert.equal(svar.filter((r) => r.status === "rejected").length, 1);
});

test("teamets brev, kvitton och prov räknas inte — och stoppas inte", async () => {
  const { skickat, sender: s } = falsk();
  const adress = "kund4@loopa-prov.se";
  await s.send(brev(adress, "statistikbrev"));
  for (const sort of ["robothalsa", "pris", "granskning", "tradera-fraga", "ops-kop", "kop-bekraftelse", "saljare-sald", "utbetalning", "statistikbrev-prov"]) {
    await s.send(brev(adress, sort));
  }
  assert.equal(skickat.length, 10);
});

test("varje brevsort i koden är antingen kundbrev eller uttryckligen undantagen", () => {
  // En ny sort ska inte smita förbi taket — och ett nytt adminbrev ska inte fastna i det utan att
  // någon bestämt det. Listan nedan är kundbreven; ändras den, ändra beslutet medvetet.
  const kundbrev = new Set(["deadline", "efterlysning-tips", "fornyelse", "fortur", "match", "puls", "statistikbrev", "tomning"]);
  const rot = path.join(import.meta.dirname, "..", "server", "src");
  const sorter = new Set<string>();
  const las = (dir: string) => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) las(p);
      else if (p.endsWith(".ts")) {
        const text = readFileSync(p, "utf-8");
        if (!/sendLetter\(|sender\(\)\.send\(/.test(text)) continue;
        for (const m of text.matchAll(/kind: "([a-z]+-[a-z-]+|puls|match|tomning|deadline|fornyelse|fortur|pris|granskning|robothalsa|blocket|utbetalning|statistikbrev)"/g)) sorter.add(m[1]);
      }
    }
  };
  las(rot);
  assert.ok(sorter.size > 15, "hittade brevsorterna");
  for (const s of sorter) assert.equal(arKundbrev(s), kundbrev.has(s), s);
});

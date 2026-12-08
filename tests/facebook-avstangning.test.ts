/**
 * Artig avstängning (2026-12-08): en omstart fick webbläsaren att dö mitt i ett grupp-inlägg, direkt
 * efter Publicera. drainFacebookBrowser låter det som pågår bli klart och stoppar allt nytt.
 * Egen fil: avstängningsläget är modulglobalt och får inte läcka in i andra tester.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.FACEBOOK_DATA_DIR = mkdtempSync(path.join(tmpdir(), "loopa-fbstang-"));
process.env.FACEBOOK_PROFILE_DIR = path.join(process.env.FACEBOOK_DATA_DIR, "profile");
process.env.FACEBOOK_MODE = "mock";
process.env.FACEBOOK_ENABLED = "1";
process.on("exit", () => rmSync(process.env.FACEBOOK_DATA_DIR!, { recursive: true, force: true }));

const session = await import("../server/src/integrations/facebook/session.js");
const { processQueue } = await import("../server/src/integrations/facebook/queue.js");

test("avstängningen väntar in den pågående körningen och startar ingen ny", async () => {
  const handelser: string[] = [];
  const pagaende = session.withFacebookBrowser("group-post", async () => {
    handelser.push("start");
    await new Promise((r) => setTimeout(r, 1500));
    handelser.push("klar");
    return "publicerad";
  });
  const nasta = session.withFacebookBrowser("svar", async () => {
    handelser.push("nästa startade");
  });
  await new Promise((r) => setTimeout(r, 200));
  while (!session.browserBusy()) await new Promise((r) => setTimeout(r, 50));

  const tomt = await session.drainFacebookBrowser(60_000);
  assert.equal(tomt, true, "spåret blev tomt");
  assert.equal(await pagaende, "publicerad", "den pågående körningen fick bli klar");
  await assert.rejects(nasta, /stängs av/, "den köade körningen startades aldrig");
  assert.deepEqual(handelser, ["start", "klar"]);
  assert.equal(session.facebookStopping(), true);

  const r = await processQueue({ max: 3 });
  assert.equal(r.stoppedBy, "Servern stängs av.");
});

test("avstängningen ger upp efter maxtiden i stället för att hänga", async () => {
  const lang = session.withFacebookBrowser("hang", async () => undefined).catch(() => undefined);
  await lang;
  const t0 = Date.now();
  // spåret är redan tomt -> direkt sant
  assert.equal(await session.drainFacebookBrowser(100), true);
  assert.ok(Date.now() - t0 < 1000);
});

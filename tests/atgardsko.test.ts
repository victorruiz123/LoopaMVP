import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ATGARDER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "atgarder-"));
const { laggIKo, korEttVarv, listaAtgarder } = await import("../server/src/atgardsko.js");
import type { ConditionJob } from "../server/src/types.js";

const jobb = async (id: string) => ({ id }) as unknown as ConditionJob;

test("en åtgärd körs, och samma väntande åtgärd köas inte två gånger", async () => {
  await laggIKo("a1", "tradera-lagg-om", "prov");
  await laggIKo("a1", "tradera-lagg-om", "prov igen");
  assert.equal((await listaAtgarder()).filter((a) => a.jobId === "a1").length, 1);
  const rad = await korEttVarv({ hamtaJobb: jobb, utfor: async () => ({ status: "klar", resultat: "Omlagd: 1 → 2." }) });
  assert.equal(rad?.status, "klar");
  assert.equal(rad?.resultat, "Omlagd: 1 → 2.");
});

test("'senare' väntar fem minuter, sedan körs den igen", async () => {
  await laggIKo("b1", "blocket-ta-ner", "prov");
  const nu = Date.now();
  const forst = await korEttVarv({ hamtaJobb: jobb, utfor: async () => ({ status: "senare", skal: "upptaget" }) }, nu);
  assert.equal(forst?.status, "vantar");
  assert.equal(await korEttVarv({ hamtaJobb: jobb, utfor: async () => ({ status: "klar", resultat: "x" }) }, nu + 60_000), null);
  const sen = await korEttVarv({ hamtaJobb: jobb, utfor: async () => ({ status: "klar", resultat: "nere" }) }, nu + 6 * 60_000);
  assert.equal(sen?.status, "klar");
});

test("ett fel försöks tre gånger och står sedan kvar som fel", async () => {
  await laggIKo("c1", "blocket-publicera", "prov");
  let t = Date.now();
  let rad = null;
  for (let i = 0; i < 3; i++) {
    rad = await korEttVarv({ hamtaJobb: jobb, utfor: async () => { throw new Error("Blocket nekade"); } }, t);
    t += 60 * 60_000;
  }
  assert.equal(rad?.status, "fel");
  assert.equal(rad?.forsok, 3);
  assert.equal(rad?.resultat, "Blocket nekade");
});

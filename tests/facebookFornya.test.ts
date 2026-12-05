import { test } from "node:test";
import assert from "node:assert/strict";
import { tolkaRad } from "../server/src/integrations/facebook/fornya.ts";

test("tolkaRad plockar rubrik och pris ur dialogens rad", () => {
  assert.deepEqual(tolkaRad("Chilli .\n2 000 kr\nFörnya"), { rubrik: "Chilli .", pris: "2 000 kr" });
  assert.deepEqual(tolkaRad("Piranha Attack V2 Cloth Edition Gamingstol – Grå\n500 kr\nFörnyad"), { rubrik: "Piranha Attack V2 Cloth Edition Gamingstol – Grå", pris: "500 kr" });
  assert.deepEqual(tolkaRad("Jysk SKAUPA\nFörnya"), { rubrik: "Jysk SKAUPA", pris: null });
});

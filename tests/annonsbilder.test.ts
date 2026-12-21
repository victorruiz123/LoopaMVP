import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { presentableImages } from "../server/src/pipeline/cover.js";
import type { CapturedImage } from "../server/src/types.js";

const sharp = createRequire(new URL("../server/src/pipeline/cover.ts", import.meta.url))("sharp") as typeof import("../server/node_modules/sharp");

async function bild(dir: string, namn: string, width: number, height: number): Promise<CapturedImage> {
  // Brus så att bilden inte underkänns som platt.
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = 60 + ((i * 7919) % 120);
  await sharp(raw, { raw: { width, height, channels: 3 } }).jpeg().toFile(path.join(dir, namn));
  return { id: namn, path: namn } as unknown as CapturedImage;
}

test("små bilder och stående remsor faller ur annonsen när tillräckligt många foton finns kvar", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "annonsbilder-"));
  const bilder = [
    await bild(dir, "omslag.jpg", 960, 1280),
    await bild(dir, "a.jpg", 960, 1280),
    await bild(dir, "liten.jpg", 446, 362),
    await bild(dir, "remsa.jpg", 700, 1600),
    await bild(dir, "bred.jpg", 2048, 913),
  ];
  const ut = await presentableImages(bilder, dir, "omslag.jpg");
  assert.deepEqual(ut.map((b) => b.id), ["omslag.jpg", "a.jpg", "bred.jpg"]);
});

test("finns för få hela foton står alla kvar", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "annonsbilder-"));
  const bilder = [await bild(dir, "omslag.jpg", 960, 1280), await bild(dir, "liten.jpg", 446, 362)];
  const ut = await presentableImages(bilder, dir, "omslag.jpg");
  assert.equal(ut.length, 2);
});

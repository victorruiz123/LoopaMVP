import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { serperBilder, serperKey } from "../server/src/serpapi/serper.js";
import { imageRows } from "../server/src/serpapi/render.js";

const orig = { fetch: globalThis.fetch, key: process.env.SERPER_API_KEY };
afterEach(() => {
  globalThis.fetch = orig.fetch;
  if (orig.key === undefined) delete process.env.SERPER_API_KEY;
  else process.env.SERPER_API_KEY = orig.key;
});

test("serper: svaret läggs i SerpApis form och imageRows ger originalbild, sajt och sidlänk", async () => {
  process.env.SERPER_API_KEY = "hemlig-testnyckel";
  let sedd: { url: string; key: string; body: Record<string, unknown> } | null = null;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sedd = { url: String(url), key: String((init.headers as Record<string, string>)["X-API-KEY"]), body: JSON.parse(String(init.body)) };
    return new Response(JSON.stringify({ credits: 2, images: [{ title: "Zyl Puff Ø70 cm", imageUrl: "https://assets.bolia.com/a.png", imageWidth: 1200, imageHeight: 1200, thumbnailUrl: "https://encrypted-tbn0.gstatic.com/t.jpg", thumbnailWidth: 200, thumbnailHeight: 200, source: "BOLIA", link: "https://www.bolia.com/sv-se/produkter/x/" }] }), { status: 200 });
  }) as typeof fetch;
  const r = await serperBilder("Bolia Zyl puff");
  assert.equal(sedd!.url, "https://google.serper.dev/images");
  assert.equal(sedd!.key, "hemlig-testnyckel");
  assert.equal(sedd!.body.gl, "se");
  const rows = imageRows(r);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].original, "https://assets.bolia.com/a.png");
  assert.equal(rows[0].src, "https://encrypted-tbn0.gstatic.com/t.jpg");
  assert.equal(rows[0].source, "BOLIA");
  assert.equal(rows[0].page, "https://www.bolia.com/sv-se/produkter/x/");
});

test("serper: fel ger ett meddelande utan nyckeln, och utan nyckel görs inget anrop", async () => {
  process.env.SERPER_API_KEY = "hemlig-testnyckel";
  globalThis.fetch = (async () => new Response("bad key hemlig-testnyckel", { status: 403 })) as typeof fetch;
  await assert.rejects(serperBilder("x"), (e: Error) => /403/.test(e.message) && !e.message.includes("hemlig-testnyckel"));
  delete process.env.SERPER_API_KEY;
  assert.equal(serperKey(), null);
  let anrop = 0;
  globalThis.fetch = (async () => { anrop++; return new Response("{}"); }) as typeof fetch;
  await assert.rejects(serperBilder("x"));
  assert.equal(anrop, 0);
});

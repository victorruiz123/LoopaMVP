// Gränserna för säljarens pris finns i TVÅ filer med flit (servern avgör, webben ritar reglagen): server/src/priceLimits.ts och web/src/lib/priceLimits.ts. Webben läser inte ur servern, så
// de är en spegel, och det här testet är det som hindrar dem från att glida isär — då hade reglaget tillåtit något servern avvisar, eller tvärtom.

import { test } from "node:test";
import assert from "node:assert/strict";

const server = await import("../server/src/priceLimits.js");
const web = await import("../web/src/lib/priceLimits.js");

test("webbens gränser är identiska med serverns, över ett brett urval av priser", () => {
  assert.equal(web.HOGT_TAK_ANDEL, server.HOGT_TAK_ANDEL);
  assert.equal(web.GOLV_ANDEL_AV_SNABB, server.GOLV_ANDEL_AV_SNABB);
  assert.equal(web.GOLV_MIN_KR, server.GOLV_MIN_KR);

  let jamforda = 0;
  for (const rek of [30, 90, 150, 220, 450, 800, 1000, 1337, 2500, 4990, 6000, 6020, 9990, 18000, 42000]) {
    for (const lag of [0.3, 0.5, 0.7, 0.9, 1]) {
      for (const hog of [1, 1.2, 1.4, 1.8, 3]) {
        const p = { status: "ok", low: Math.round(rek * lag), default: rek, high: Math.round(rek * hog) };
        assert.deepEqual(web.prisGranser(p), server.prisGranser(p), JSON.stringify(p));
        jamforda++;
      }
    }
  }
  for (const p of [null, undefined, { status: "unavailable", low: null, default: null, high: null }, { status: "ok", low: null, default: 900, high: null }]) {
    assert.deepEqual(web.prisGranser(p as never), server.prisGranser(p as never));
  }
  assert.ok(jamforda > 300);
});

test("taket och golvet ligger alltid på steget, aldrig över taket, och ett pris på rekommenderat är alltid tillåtet", () => {
  for (const rek of [30, 90, 150, 220, 450, 800, 1337, 2500, 4990, 6020, 9990, 18000]) {
    const g = server.prisGranser({ status: "ok", low: Math.round(rek * 0.7), default: rek, high: Math.round(rek * 1.4) })!;
    assert.equal(g.startMax % g.step, 0, `${rek}: taket på steget`);
    assert.equal(g.floorMin % g.step, 0, `${rek}: golvet på steget`);
    assert.ok(g.floorMin <= g.startMax, `${rek}: golvet under taket`);
    assert.ok(g.startMax >= Math.floor(rek / g.step) * g.step, `${rek}: rekommenderat är tillåtet`);
    assert.ok(g.startMax <= Math.max(rek * 1.4 + g.step, 10), `${rek}: taket är aldrig mer än 40 % över rekommenderat`);
  }
});

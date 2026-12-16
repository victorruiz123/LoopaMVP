#!/usr/bin/env node
/**
 * Kontrollerar att Cloudflare-routern (loopa-router) stämmer med wrangler.toml och med verkligheten.
 *
 *   node kolla-rutter.mjs          UTIFRÅN, inga uppgifter behövs. Varje /api/-rutt i wrangler.toml ska nå
 *                                  servern. Svarar loopa.nu med marknadssajtens HTML (text/html) på en
 *                                  /api/-adress saknas rutten live. Körs efter deploy och av rulla-ut.sh.
 *   node kolla-rutter.mjs --live   som ovan, och dessutom: jämför wrangler.toml OCH loopa-router.js mot det
 *                                  som faktiskt ligger i Cloudflare. KÖR FÖRE `wrangler deploy`. Kräver
 *                                  CLOUDFLARE_API_TOKEN, eller en wrangler-inloggning på datorn (`wrangler login`).
 *
 * Exit 0 = allt stämmer. Exit 1 = en brist (utskriften säger vilken). Exit 2 = kunde inte avgöra.
 *
 * VARFÖR. 2026-11-19 saknades /api/serpapi/* live. loopa.nu/api/serpapi/status svarade 200 text/html,
 * webbens brygga läste det som "SerpApi av" och uppladdningen föll tyst tillbaka på den gamla
 * identifieringen — inget fel hos säljaren, inget i serverloggen, eftersom förfrågan aldrig nådde servern.
 * Två filer ska alltid beskriva samma sak som Cloudflare kör; det här är kontrollen att de gör det.
 *
 * Inga beroenden (Node 18+). Skriver aldrig ut någon token.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HAR = dirname(fileURLToPath(import.meta.url));
const MARKNAD = (process.env.MARKNAD || "https://loopa.nu").replace(/\/$/, "");
const live = process.argv.includes("--live");

const toml = readFileSync(join(HAR, "wrangler.toml"), "utf8");
// Bara rader som BÖRJAR med `pattern =` räknas: kommentarer (som nämner mönster) börjar med #.
const mönster = [...toml.matchAll(/^\s*pattern\s*=\s*"([^"]+)"/gm)].map((m) => m[1]);
const scriptNamn = /^\s*name\s*=\s*"([^"]+)"/m.exec(toml)?.[1] ?? "loopa-router";
const zonNamn = /^\s*zone_name\s*=\s*"([^"]+)"/m.exec(toml)?.[1] ?? "loopa.nu";

let brister = 0;
let osäkert = 0;
const bristFel = (rad) => {
  brister++;
  console.log(`✗ ${rad}`);
};

// ── 1. Utifrån: når varje API-rutt servern? ──────────────────────────────────
// Servern svarar JSON på allt under /api/ (200, 401, 404 — spelar ingen roll). Marknadssajtens Pages
// svarar appskalet, text/html. Det är skillnaden som avslöjar en rutt som inte är bunden.
const apiRutter = mönster.filter((p) => p.startsWith(`${zonNamn}/api/`));
const provadress = (p) => {
  const väg = p.slice(zonNamn.length);
  if (väg.endsWith("/*")) return `${väg.slice(0, -1)}probe`; // /api/serpapi/* → /api/serpapi/probe
  if (väg.endsWith("*")) return väg.slice(0, -1); // /api/price* → /api/price
  return väg;
};

console.log(`Utifrån: ${apiRutter.length} API-rutter mot ${MARKNAD}`);
for (const p of apiRutter) {
  const väg = provadress(p);
  try {
    const res = await fetch(`${MARKNAD}${väg}`, { redirect: "manual", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    const typ = res.headers.get("content-type") || "";
    await res.arrayBuffer().catch(() => undefined);
    if (/text\/html/i.test(typ)) bristFel(`${p} — ${väg} svarar ${res.status} text/html (marknadssajtens skal). Rutten saknas eller pekar fel i Cloudflare.`);
    else console.log(`✓ ${p.padEnd(34)} ${res.status} ${typ.split(";")[0] || "(ingen typ)"}`);
  } catch (e) {
    osäkert++;
    console.log(`? ${p} — kunde inte nå ${MARKNAD}${väg} (${e instanceof Error ? e.message : e})`);
  }
}

// ── 2. --live: rutter och kod mot Cloudflare ─────────────────────────────────
if (live) {
  const token =
    process.env.CLOUDFLARE_API_TOKEN?.trim() ||
    (() => {
      try {
        return /oauth_token\s*=\s*"([^"]+)"/.exec(readFileSync(join(homedir(), ".wrangler", "config", "default.toml"), "utf8"))?.[1];
      } catch {
        return undefined;
      }
    })();
  if (!token) {
    console.log("? --live kräver CLOUDFLARE_API_TOKEN eller `npx wrangler login`. Inget jämfört mot Cloudflare.");
    process.exit(2);
  }
  const api = async (path, rå = false) => {
    const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Cloudflare API ${path} → ${res.status}`);
    return rå ? res.text() : (await res.json()).result;
  };

  try {
    const zoner = await api(`/zones?name=${encodeURIComponent(zonNamn)}`);
    if (zoner.length !== 1) throw new Error(`väntade en zon ${zonNamn}, fick ${zoner.length}`);
    const liveRutter = (await api(`/zones/${zoner[0].id}/workers/routes`)).filter((r) => r.script === scriptNamn).map((r) => r.pattern);

    const repo = new Set(mönster);
    const liv = new Set(liveRutter);
    const saknasLive = mönster.filter((p) => !liv.has(p));
    const bara_live = liveRutter.filter((p) => !repo.has(p));
    console.log(`\nLive: ${liveRutter.length} rutter på ${scriptNamn}, wrangler.toml: ${mönster.length}`);
    for (const p of saknasLive) bristFel(`${p} står i wrangler.toml men SAKNAS live — en deploy lägger till den, rör den bara om det är meningen.`);
    for (const p of bara_live) bristFel(`${p} ligger live men står INTE i wrangler.toml — lägg in den i filen, annars är den en gissning vid nästa ändring.`);
    if (!saknasLive.length && !bara_live.length) console.log("✓ rutterna är identiska live och i wrangler.toml");

    // Koden: live-Workern levereras med en source map vars sourcesContent är originalfilen.
    const rå = await api(`/accounts/${zoner[0].account.id}/workers/scripts/${scriptNamn}/content/v2`, true);
    const gräns = rå.split("\n", 1)[0].trim().replace(/^--/, "");
    const delar = rå.split(`--${gräns}`).map((d) => d.replace(/^\r?\n/, ""));
    const karta = delar.find((d) => /source-map/i.test(d.split(/\r?\n\r?\n/, 1)[0]));
    if (!karta) {
      osäkert++;
      console.log("? Live-Workern har ingen source map — koden går inte att jämföra automatiskt. Öppna den i Cloudflare och jämför för hand.");
    } else {
      const liveKälla = JSON.parse(karta.split(/\r?\n\r?\n/).slice(1).join("\n\n")).sourcesContent?.[0];
      const norm = (s) => s.replace(/\r\n/g, "\n").trim();
      const lokal = readFileSync(join(HAR, "loopa-router.js"), "utf8");
      if (typeof liveKälla !== "string") {
        osäkert++;
        console.log("? Source map utan originalkälla — koden går inte att jämföra.");
      } else if (norm(liveKälla) === norm(lokal)) console.log("✓ loopa-router.js är identisk med koden som kör live");
      else bristFel("loopa-router.js SKILJER SIG från koden som kör live. En deploy skriver över live-koden. Hämta live-källan (Cloudflare → loopa-router → Edit code, eller source mapen) och för in skillnaden hit först.");
    }
  } catch (e) {
    console.log(`? Kunde inte jämföra mot Cloudflare: ${e instanceof Error ? e.message : e}`);
    process.exit(2);
  }
}

console.log(brister ? `\n✗ ${brister} brist${brister > 1 ? "er" : ""}.` : osäkert ? `\n⚠ Inga brister, men ${osäkert} kontroll(er) gick inte att utföra.` : "\n✓ Allt stämmer.");
process.exit(brister ? 1 : 0);

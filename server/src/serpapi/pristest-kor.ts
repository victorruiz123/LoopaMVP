/**
 * Startar PRISPROVET ensamt (serpapi/pristest.ts) — utan resten av servern. `npm run prisprov`, eller starta-prisprov.cmd.
 *
 * Bara det som prisprovet behöver: SerpApi-nyckeln ur server/.env och en port på den egna datorn. Inga bakgrundsjobb (prisstegar, mejlbevakning, Blocket-vakt), ingen databas och ingen webb — så ett
 * prov kan inte skicka något eller röra något, bara fråga AI-läget om ett pris. Sidan: http://localhost:8800/pristest (PRISPROV_PORT ändrar porten). Sidans förval är samma väg som säljflödet: tre sökningar första gången en modell prissätts, därefter ur minnet utan sökning. "En enda fråga" kostar en sökning.
 */

import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";

try {
  process.loadEnvFile(new URL("../../.env", import.meta.url));
} catch {
  // Ingen server/.env: nyckeln måste då stå i miljön (SERPAPI_API_KEY).
}
process.env.LOOPA_PRISPROV = "1";
// Prisprovets eget prisminne, skilt från säljflödets: ett prov på en påhittad eller halvt ifylld möbel ska inte bli det pris en riktig säljare får. Raderas filen börjar minnet om.
process.env.LOOPA_PRISMINNE_DIR ||= fileURLToPath(new URL("../../data/prisprov/", import.meta.url));

const { handlePristest } = await import("./pristest.js");
const { serpApiKey } = await import("./client.js");

const PORT = Number(process.env.PRISPROV_PORT) || 8800;

const send = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
};

async function readBody<T>(req: IncomingMessage, maxBytes = 32 * 1024): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > maxBytes) throw new Error("För stor förfrågan.");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    if (url.pathname === "/") {
      res.writeHead(302, { Location: "/pristest" });
      return void res.end();
    }
    if (await handlePristest(url, req, res, send, readBody)) return;
    send(res, 404, { error: "Not found" });
  } catch (err) {
    console.warn(`[prisprov] ${err instanceof Error ? err.message : String(err)}`);
    if (!res.headersSent) send(res, 500, { error: "Något gick fel." });
  }
});

// Bara den egna datorn: samma skäl som i pristest.ts. BIND_HOST finns medvetet inte här.
server.listen(PORT, "127.0.0.1", () => {
  console.log(`Prisprovet: http://localhost:${PORT}/pristest`);
  console.log(serpApiKey() ? "SerpApi-nyckeln är satt. Varje körning kostar en sökning (ca 0,2 kr)." : "OBS: SERPAPI_API_KEY saknas (server/.env) — körningarna kommer att nekas.");
});

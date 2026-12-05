/**
 * Godkänn ett svarsförslag från mejlet (svar.ts).
 *
 *   GET  /blocket-svar/<konversation>?t=<signatur>   sidan: tråden, förslaget i en redigerbar ruta,
 *                                                    knapparna "Skicka svaret" och "Svara inte"
 *   POST /blocket-svar/<konversation>                 t, atgard=skicka|avvisa, text — gör det
 *
 * GET GÖR INGENTING. Gmail och virusskannrar öppnar länkar i mejl på egen hand; en länk som skickade
 * direkt hade skickat svaret innan någon läst det. Bara knappen på sidan (POST) skickar.
 *
 * SIGNATUREN är en HMAC av konversationen och köparens senaste meddelande-id med BLOCKET_SVAR_HEMLIGHET.
 * Den som inte har mejlet kan alltså inte skicka, och en länk till ett förslag som blivit inaktuellt
 * (köparen har skrivit något nytt) slutar gälla av sig själv. Utan hemligheten finns inga länkar alls.
 *
 * FLER KANALER. Samma sida tjänar Facebook Marketplace (integrations/facebook/svar.ts) under
 * /facebook-svar/<tråd>. Kanalen bär sin egen väg, sitt eget lager och sin egen sändare, och dess
 * signatur blandar in kanalens namn — en Blocket-länk kan aldrig gälla för en Facebook-tråd.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { lasForslag, skickaForslag, sparaForslag, type SvarForslag } from "./svar.js";

export function hemlighet(): string | null {
  const h = process.env.BLOCKET_SVAR_HEMLIGHET?.trim();
  return h && h.length >= 16 ? h : null;
}

/** Var servern nås utifrån, t.ex. https://app.loopa.nu. Utan den finns inga länkar i mejlet. */
export function lankBas(): string | null {
  const b = process.env.BLOCKET_SVAR_LANK_BAS?.trim();
  return b ? b.replace(/\/+$/, "") : null;
}

/** En kanal som har svarsförslag: var sidan ligger, var förslagen sparas och hur ett svar skickas. */
export interface SvarKanal {
  /** "Blocket", "Facebook" — i texterna på sidan. */
  namn: string;
  /** Första delen av adressen: "blocket-svar" → /blocket-svar/<id>. */
  vag: string;
  /** Blandas in i signaturen. Tom för Blocket, så att redan mejlade Blocket-länkar fortsätter gälla. */
  salt: string;
  las(id: string): Promise<SvarForslag | null>;
  spara(f: SvarForslag): Promise<void>;
  skicka(id: string, opts: { skarpt: boolean; text: string }): Promise<unknown>;
}

export const BLOCKET_KANAL: SvarKanal = {
  namn: "Blocket",
  vag: "blocket-svar",
  salt: "",
  las: (id) => lasForslag(id),
  spara: (f) => sparaForslag(f),
  skicka: (id, opts) => skickaForslag(id, opts),
};

export function signatur(
  f: Pick<SvarForslag, "conversationId" | "senasteKopareId">,
  h = hemlighet(),
  kanal: Pick<SvarKanal, "salt"> = BLOCKET_KANAL,
): string | null {
  if (!h) return null;
  return createHmac("sha256", h).update(`${kanal.salt}${f.conversationId}:${f.senasteKopareId}`).digest("base64url");
}

export function giltig(
  f: Pick<SvarForslag, "conversationId" | "senasteKopareId">,
  t: string | null | undefined,
  kanal: Pick<SvarKanal, "salt"> = BLOCKET_KANAL,
): boolean {
  const ratt = signatur(f, hemlighet(), kanal);
  if (!ratt || !t) return false;
  const a = Buffer.from(ratt);
  const b = Buffer.from(String(t));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Länken i mejlet. Null när hemligheten eller adressen saknas. */
export function godkannLank(f: SvarForslag, kanal: SvarKanal = BLOCKET_KANAL): string | null {
  const bas = lankBas();
  const t = signatur(f, hemlighet(), kanal);
  return bas && t ? `${bas}/${kanal.vag}/${encodeURIComponent(f.conversationId)}?t=${t}` : null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function sida(res: ServerResponse, status: number, titel: string, innehall: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex",
  });
  res.end(`<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(titel)}</title><style>
body{font:16px/1.5 system-ui,-apple-system,sans-serif;max-width:640px;margin:24px auto;padding:0 16px;color:#1a1a1a;background:#fafafa}
h1{font-size:20px;margin:0 0 4px}.sub{color:#666;font-size:14px;margin-bottom:16px}
.trad{background:#fff;border:1px solid #e4e4e4;border-radius:10px;padding:12px 14px;margin:12px 0}
.rad{margin:6px 0}.vi{color:#0a5}.kop{color:#1a1a1a}.lbl{font-weight:600;font-size:13px;color:#666;display:block}
textarea{width:100%;box-sizing:border-box;min-height:110px;font:inherit;padding:10px;border:1px solid #bbb;border-radius:8px}
.knappar{display:flex;gap:10px;margin-top:12px;flex-wrap:wrap}
button{font:inherit;font-weight:600;padding:12px 18px;border-radius:8px;border:0;cursor:pointer}
.ja{background:#0a7d3b;color:#fff}.nej{background:#e9e9e9;color:#333}
.varn{background:#fff6e0;border:1px solid #f0c36d;border-radius:8px;padding:8px 12px;margin:10px 0;font-size:14px}
.ok{background:#e8f7ee;border:1px solid #8fd3a8;border-radius:8px;padding:12px}
.fel{background:#fdecec;border:1px solid #f1a3a3;border-radius:8px;padding:12px}
</style></head><body>${innehall}</body></html>`);
}

function forslagSida(f: SvarForslag, t: string): string {
  const k = f.kopare;
  const vem = [k.namn ?? "Köpare", k.bankId ? "BankID" : null, k.betyg ? `betyg ${k.betyg}` : null].filter(Boolean).join(" · ");
  const trad = f.trad
    .slice(-8)
    .map((r) => `<div class="rad ${r.fran === "vi" ? "vi" : "kop"}"><span class="lbl">${r.fran === "vi" ? "Du" : esc(k.namn ?? "Köparen")}</span>${esc(r.text).replace(/\n/g, "<br>")}</div>`)
    .join("");
  const varn = f.behoverManniska
    ? `<div class="varn">⚠ ${esc(f.motivering)}${f.varningar.length ? ` Kontroller: ${esc(f.varningar.join("; "))}.` : ""}</div>`
    : "";
  return `<h1>${esc(f.rubrik)}</h1>
<div class="sub">${esc(vem)} · ${f.fakta.annonsprisSek ?? "?"} kr i annonsen</div>
<div class="trad">${trad}</div>${varn}${
    f.autoEfter
      ? `<div class="varn">⏱ Skickas automatiskt ${esc(new Date(f.autoEfter).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))} om du inte trycker "Svara inte".</div>`
      : ""
  }
<form method="post" id="svar">
<input type="hidden" name="t" value="${esc(t)}">
<label class="lbl" for="text">Svaret som skickas (går att ändra):</label>
<textarea id="text" name="text">${esc(f.svar)}</textarea>
<div class="knappar">
<button class="ja" name="atgard" value="skicka">Skicka svaret</button>
<button class="nej" name="atgard" value="avvisa">Svara inte</button>
</div><p id="vantar" class="sub" hidden>Skickar… det kan ta upp till en minut. Stäng inte sidan.</p></form>
<script>
// Ett tryck räcker: att skicka tar en minut (webbläsare, Facebook/Blocket, kontroll), och ett andra tryck
// avbröt det första och såg ut som ett fel (uppmätt 2026-12-02). Knappens val bärs i ett dolt fält,
// eftersom en avstängd knapp inte följer med formuläret.
document.getElementById("svar").addEventListener("submit", function (e) {
  var val = document.createElement("input");
  val.type = "hidden"; val.name = "atgard"; val.value = e.submitter ? e.submitter.value : "skicka";
  this.appendChild(val);
  this.querySelectorAll("button").forEach(function (b) { b.disabled = true; });
  if (val.value === "skicka") document.getElementById("vantar").hidden = false;
});
</script>`;
}

async function lasKropp(req: IncomingMessage): Promise<URLSearchParams> {
  let b = "";
  for await (const del of req) {
    b += del;
    if (b.length > 20_000) break;
  }
  return new URLSearchParams(b);
}

/** Förslag som skickas just nu — ett andra tryck under tiden startar inget nytt försök. */
const pagaende = new Set<string>();

/** Svarar på /blocket-svar/<id>. Sant när vägen var vår. */
export function hanteraBlocketSvar(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  return hanteraSvar(BLOCKET_KANAL, req, res, url);
}

/** Svarar på /<kanal.vag>/<id>. Sant när vägen var vår. */
export async function hanteraSvar(kanal: SvarKanal, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const m = url.pathname.match(new RegExp(`^/${kanal.vag}/([\\w-]{10,200})/?$`));
  if (!m) return false;
  const id = decodeURIComponent(m[1]);
  if (!hemlighet()) {
    sida(res, 404, "Saknas", "<p>Svarslänkarna är avstängda.</p>");
    return true;
  }
  const f = await kanal.las(id);
  const kropp = req.method === "POST" ? await lasKropp(req) : null;
  const t = kropp?.get("t") ?? url.searchParams.get("t");
  if (!f || !giltig(f, t, kanal)) {
    sida(res, 403, "Ogiltig länk", `<div class="fel">Länken gäller inte längre — köparen kan ha skrivit något nytt sedan förslaget. Vänta på nästa mejl eller svara direkt på ${kanal.namn}.</div>`);
    return true;
  }
  if (f.status !== "forslag") {
    const vad = f.status === "skickat" ? `Svaret skickades ${f.skickatAt?.slice(0, 16).replace("T", " ") ?? ""}: „${esc(f.skickadText ?? f.svar)}“` : f.status === "avbojt" ? "Du valde att inte svara." : "Förslaget är inaktuellt — köparen har skrivit något nytt eller någon har redan svarat.";
    sida(res, 200, "Redan hanterat", `<h1>${esc(f.rubrik)}</h1><div class="ok">${vad}</div>`);
    return true;
  }

  if (req.method === "GET") {
    sida(res, 200, `Svar: ${f.rubrik}`, forslagSida(f, t!));
    return true;
  }
  if (req.method !== "POST") {
    sida(res, 405, "Fel", "<p>Fel metod.</p>");
    return true;
  }

  const atgard = kropp!.get("atgard");
  if (atgard === "avvisa") {
    await kanal.spara({ ...f, status: "avbojt" });
    sida(res, 200, "Inget svar", `<h1>${esc(f.rubrik)}</h1><div class="ok">Okej — inget svar skickas till ${esc(f.kopare.namn ?? "köparen")}.</div>`);
    return true;
  }
  if (atgard !== "skicka") {
    sida(res, 400, "Fel", "<p>Okänt val.</p>");
    return true;
  }
  const nyckel = `${kanal.vag}/${id}`;
  if (pagaende.has(nyckel)) {
    sida(res, 409, "Skickas", `<h1>${esc(f.rubrik)}</h1><div class="ok">Svaret håller på att skickas. Ladda om sidan om en minut för att se resultatet.</div>`);
    return true;
  }
  const text = (kropp!.get("text") ?? f.svar).replace(/\r\n/g, "\n").trim();
  if (!text || text.length > 1500) {
    sida(res, 400, "Fel", '<div class="fel">Svaret är tomt eller för långt (högst 1500 tecken).</div>');
    return true;
  }
  pagaende.add(nyckel);
  try {
    await kanal.skicka(id, { skarpt: true, text });
    sida(res, 200, "Skickat", `<h1>${esc(f.rubrik)}</h1><div class="ok">✓ Skickat till ${esc(f.kopare.namn ?? "köparen")} och syns i konversationen på ${esc(kanal.namn)}:<br><br>„${esc(text).replace(/\n/g, "<br>")}“</div>`);
  } catch (err) {
    sida(res, 500, "Inte skickat", `<h1>${esc(f.rubrik)}</h1><div class="fel">Något gick fel: ${esc(err instanceof Error ? err.message : String(err))}</div>`);
  } finally {
    pagaende.delete(nyckel);
  }
  return true;
}

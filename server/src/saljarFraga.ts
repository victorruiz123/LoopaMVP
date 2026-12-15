/**
 * "Finns möbeln kvar?" — frågan till säljaren när en köpare skriver.
 *
 * Svarsrobotarna (integrations/blocket/svar.ts och integrations/facebook/svar.ts) hittar köparens
 * meddelande. Innan någon lovar köparen att möbeln finns kvar får ÄGAREN ett mejl med två knappar:
 * Ja och Nej.
 *
 *   ja   syns i svarsförslaget. Säljaren får ingen ny fråga om möbeln på SALJAR_FRAGA_DAGAR dagar.
 *   nej  nästa svarsförslag säger att möbeln inte är till salu, och säljaren frågas inte igen.
 *        Annonserna tas INTE ner automatiskt: teamet får ett mejl och gör det.
 *
 * Frågan stoppar aldrig svarsförslaget: går mejlet inte fram skrivs förslaget ändå, och teamet ser
 * att säljaren inte nåddes.
 *
 * ETT TRYCK RÄCKER. Knappen i mejlet öppnar en sida som själv skickar in svaret (POST) och visar "Tack".
 * Själva GET-anropet sparar ingenting: mejlklienter och virusskannrar hämtar länkar på egen hand, och
 * de flesta kör inte sidans skript. Utan JavaScript visas knapparna i stället. Tacksidan har en länk
 * för den som tryckte fel. Länken är signerad med BLOCKET_SVAR_HEMLIGHET, samma som svarsförslagen.
 *
 * KUNDBREVSTAKET gäller inte den här sorten (notify/outbox.ts): en köpare väntar på svar nu, inte om
 * fyra dagar. I stället gäller det egna taket, högst en fråga per möbel var SALJAR_FRAGA_DAGAR:e dag.
 *
 * Köparens namn och meddelande står aldrig i säljarens mejl, och säljarens adress sparas aldrig här.
 */

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { adTitle } from "./adContent.js";
import { hemlighet, lankBas } from "./integrations/blocket/svarGodkann.js";
import { DATA_DIR } from "./jobStore.js";
import { sender, type Letter } from "./notify/outbox.js";
import type { ConditionJob } from "./types.js";

export interface SaljarFraga {
  id: string;
  jobId: string;
  titel: string;
  kanal: string;
  skickadAt: string;
  svar: { val: "ja" | "nej"; at: string } | null;
}

/** Köparmeddelanden som inte är värda att störa säljaren för. */
const INGEN_FRAGA = new Set(["bedrageri", "tack_eller_avslut"]);

export const SALJAR_VAG = "saljar-svar";

/**
 * SALJAR_FRAGA slår på frågan: "pa" för alla kanaler, eller kanalerna med komma ("blocket"). Av som förval.
 * Utan `kanal`: är den på för någon kanal? Ett svar säljaren redan gett gäller möbeln i alla kanaler.
 */
export function saljarFragaPa(kanal?: string): boolean {
  const val = (process.env.SALJAR_FRAGA ?? "av").split(",").map((v) => v.trim().toLowerCase());
  if (val.includes("pa")) return true;
  return kanal ? val.includes(kanal.toLowerCase()) : val.includes("blocket") || val.includes("facebook");
}

export function fragaDagar(): number {
  const n = Number(process.env.SALJAR_FRAGA_DAGAR ?? 3);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

// ─── Lagringen: den senaste frågan per möbel ─────────────────────────────────────────────────────

const katalog = () => process.env.SALJAR_FRAGA_DIR?.trim() || path.join(DATA_DIR, "saljar-fraga");
const fil = (jobId: string) => path.join(katalog(), `${jobId.replace(/[^\w-]/g, "_")}.json`);

export async function lasFraga(jobId: string): Promise<SaljarFraga | null> {
  try {
    return JSON.parse(await readFile(fil(jobId), "utf-8")) as SaljarFraga;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function sparaFraga(f: SaljarFraga): Promise<void> {
  await mkdir(katalog(), { recursive: true });
  const tmp = `${fil(f.jobId)}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(f, null, 2), "utf-8");
  await rename(tmp, fil(f.jobId));
}

// ─── När frågan ska ställas ──────────────────────────────────────────────────────────────────────

/** Ska säljaren frågas (igen)? Ren. */
export function skaFraga(forra: SaljarFraga | null, nu = Date.now()): boolean {
  if (!forra) return true;
  if (forra.svar?.val === "nej") return false;
  return nu - Date.parse(forra.svar?.at ?? forra.skickadAt) >= fragaDagar() * 86_400_000;
}

const dag = (iso: string) =>
  new Date(iso).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Raden som teamet ser bredvid svarsförslaget. Ren. */
export function saljarRad(f: SaljarFraga | null): string | null {
  if (!f) return null;
  if (f.svar?.val === "ja") return `Säljaren svarade ${dag(f.svar.at)} att möbeln finns kvar.`;
  if (f.svar) return `Säljaren svarade ${dag(f.svar.at)} att möbeln är såld.`;
  return `Säljaren fick frågan om möbeln finns kvar ${dag(f.skickadAt)} och har inte svarat än.`;
}

/** Annonsstatus till svarsförslaget när säljaren sagt nej, annars null. */
export async function saldEnligtSaljaren(jobId: string): Promise<string | null> {
  if (!saljarFragaPa()) return null;
  const f = await lasFraga(jobId).catch(() => null);
  return f?.svar?.val === "nej" ? "Såld enligt säljaren" : null;
}

/** Raden för en möbel just nu. Null när funktionen är av eller ingen fråga finns. */
export async function saljarRadFor(jobId: string): Promise<string | null> {
  return saljarFragaPa() ? saljarRad(await lasFraga(jobId).catch(() => null)) : null;
}

// ─── Länken och brevet ───────────────────────────────────────────────────────────────────────────

function signatur(f: Pick<SaljarFraga, "id" | "jobId">): string | null {
  const h = hemlighet();
  return h ? createHmac("sha256", h).update(`saljare:${f.jobId}:${f.id}`).digest("base64url") : null;
}

function giltig(f: SaljarFraga, t: string | null | undefined): boolean {
  const ratt = signatur(f);
  if (!ratt || !t) return false;
  const a = Buffer.from(ratt);
  const b = Buffer.from(t);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function saljarLank(f: SaljarFraga): string | null {
  const bas = lankBas();
  const t = signatur(f);
  return bas && t ? `${bas}/${SALJAR_VAG}/${encodeURIComponent(f.jobId)}?t=${t}` : null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Så lätt som möjligt: möbeln, en fråga och två stora knappar.
 *
 * Färgen på knapparna står både som bgcolor och background-color på en tabellcell. Med kortformen
 * `background` på länken försvann färgen i Gmail, och den vita Ja-texten syntes inte (2026-12-15).
 */
export function byggFragebrev(f: SaljarFraga, to: string, lank: string, bildUrl: string | null = null): Letter {
  const fraga = `Finns ${f.titel} kvar?`;
  const knapp = (text: string, val: string, farg: string, textfarg: string, kant: string) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px"><tr><td align="center" bgcolor="${farg}" style="background-color:${farg};border:2px solid ${kant};border-radius:14px"><a href="${esc(`${lank}&val=${val}`)}" style="display:block;padding:17px 12px;font-size:18px;line-height:22px;font-weight:700;color:${textfarg};text-decoration:none">${text}</a></td></tr></table>`;
  const bild = bildUrl ? `<tr><td><img src="${esc(bildUrl)}" alt="${esc(f.titel)}" width="440" style="display:block;width:100%;height:auto;border:0"></td></tr>` : "";
  return {
    to,
    kind: "saljare-finns-kvar",
    subject: fraga,
    body: ["Hej! En köpare är intresserad av din möbel.", "", fraga, "", `Ja: ${lank}&val=ja`, "", `Nej: ${lank}&val=nej`, "", "Ett tryck räcker. Vi sköter resten.", "", "Loopa"].join("\n"),
    html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#faf7f1" style="background-color:#faf7f1"><tr><td align="center" style="padding:32px 16px;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<div style="font-size:30px;line-height:34px;font-weight:800;letter-spacing:-1px;color:#e4572e">loopa</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:440px;margin:20px auto 0;background-color:#ffffff;border:1px solid #e6e1d4;border-radius:20px;overflow:hidden">${bild}<tr><td align="center" style="padding:30px 26px 28px">
<div style="font-size:15px;line-height:22px;color:#5c5750">En köpare är intresserad av din möbel</div>
<div style="margin:8px 0 14px;font-size:26px;line-height:32px;font-weight:800;letter-spacing:-0.5px;color:#14110d">${esc(fraga)}</div>
${knapp("Ja, den finns kvar", "ja", "#e4572e", "#ffffff", "#e4572e")}${knapp("Nej, den är såld", "nej", "#ffffff", "#14110d", "#d8d1c2")}
</td></tr></table>
<div style="margin-top:18px;font-size:13px;line-height:20px;color:#7a746a">Ett tryck räcker. Vi sköter resten.</div></td></tr></table>`,
  };
}

// ─── Frågan ──────────────────────────────────────────────────────────────────────────────────────

export interface FragaBeroenden {
  skicka(brev: Letter): Promise<void>;
  /** Möbelns publika bild till brevet, annars null. */
  bild(job: ConditionJob): Promise<string | null>;
  /** Butikens läge för möbeln, t.ex. "live" eller "sold". Null när den inte finns där. */
  lage(jobId: string): Promise<string | null>;
  nu(): number;
}

const standard: FragaBeroenden = {
  skicka: (brev) => sender().send(brev),
  bild: async (job) => (await import("./statistikBrev.js")).publikaAdresser(job).bildUrl,
  async lage(jobId) {
    const { store } = await import("./butik/store.js");
    return (await store().all()).find((r) => r.jobId === jobId)?.state ?? null;
  },
  nu: () => Date.now(),
};

/** Ett provmejl med riktiga knappar men ingen riktig möbel. Rör varken säljare eller annonser. */
export async function skickaProv(to: string): Promise<void> {
  const f: SaljarFraga = { id: randomUUID(), jobId: "prov", titel: "Provmöbeln", kanal: "Blocket", skickadAt: new Date().toISOString(), svar: null };
  const lank = saljarLank(f);
  if (!lank) throw new Error("BLOCKET_SVAR_HEMLIGHET eller BLOCKET_SVAR_LANK_BAS saknas.");
  await sparaFraga(f);
  await sender().send(byggFragebrev(f, to, lank));
}

/** En fråga eller ett svar i taget: Blocket- och Facebook-körningen kan gå samtidigt om samma möbel. */
let ko: Promise<unknown> = Promise.resolve();
function iKo<T>(arbete: () => Promise<T>): Promise<T> {
  const steg = ko.then(arbete);
  ko = steg.catch(() => undefined);
  return steg;
}

/**
 * Frågar möbelns säljare om den finns kvar, om det är dags. Ger raden som teamet ska se, eller null.
 * Kastar aldrig: ett fel här får inte stoppa svaret till köparen.
 */
export function fragaSaljaren(
  job: ConditionJob | undefined,
  kanal: string,
  meddelande: { typ: string; annonsStatus: string | null },
  beroenden: Partial<FragaBeroenden> = {},
): Promise<string | null> {
  if (!saljarFragaPa(kanal) || !job) return Promise.resolve(null);
  const d = { ...standard, ...beroenden };
  return iKo(async () => {
    const forra = await lasFraga(job.id);
    const testlage = (job as ConditionJob & { testlage?: boolean }).testlage === true;
    if (testlage || job.removedAt || meddelande.annonsStatus || INGEN_FRAGA.has(meddelande.typ) || !skaFraga(forra, d.nu())) {
      return saljarRad(forra);
    }
    const lage = await d.lage(job.id);
    if (lage && lage !== "live" && lage !== "draft") return saljarRad(forra);

    const epost = job.ownerEmail?.trim();
    if (!epost?.includes("@")) return "Säljaren kunde inte frågas: möbeln saknar e-postadress.";
    const f: SaljarFraga = {
      id: randomUUID(),
      jobId: job.id,
      titel: adTitle(job) || "din möbel",
      kanal,
      skickadAt: new Date(d.nu()).toISOString(),
      svar: null,
    };
    const lank = saljarLank(f);
    if (!lank) return "Säljaren kunde inte frågas: BLOCKET_SVAR_HEMLIGHET eller BLOCKET_SVAR_LANK_BAS saknas.";
    // Skickas först, sparas sedan: ett brev som inte gick fram ska inte stänga för nästa försök.
    await d.skicka(byggFragebrev(f, epost, lank, await d.bild(job).catch(() => null)));
    await sparaFraga(f);
    console.info(`[saljar-fraga] frågade säljaren om ${job.id.slice(0, 8)} (${kanal})`);
    return saljarRad(f);
  }).catch((err) => {
    console.warn(`[saljar-fraga] ${job.id.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`);
    return "Säljaren kunde inte frågas: mejlet gick inte att skicka.";
  });
}

// ─── Sidan som knapparna öppnar ──────────────────────────────────────────────────────────────────

function sida(res: ServerResponse, status: number, rubrik: string, innehall: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex",
  });
  res.end(`<!doctype html><html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(rubrik)} – Loopa</title><style>
*{box-sizing:border-box}body{margin:0;font:16px/1.5 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;background:#faf7f1;color:#14110d}
main{max-width:480px;margin:0 auto;padding:28px 16px}.logo{font-size:28px;font-weight:800;color:#e4572e}
.kort{margin-top:24px;background:#fff;border:1px solid #e6e1d4;border-radius:20px;padding:32px 24px}main{text-align:center}
.bock{width:64px;height:64px;margin:0 auto 16px;border-radius:32px;background:#e6f4ea;color:#1f7a43;font-size:32px;line-height:64px;font-weight:800}.andra{color:#5c5750;font-size:14px}
h1{font-size:25px;line-height:1.2;margin:4px 0 0}.titel{color:#5c5750;font-weight:600;font-size:14px}
button{display:block;width:100%;margin-top:12px;padding:15px;font:inherit;font-weight:700;border-radius:999px;cursor:pointer;background:#fff;color:#14110d;border:1px solid #e6e1d4}
button.primar{background:#e4572e;color:#fff;border-color:#e4572e}
</style></head><body><main><div class="logo">loopa</div><div class="kort">${innehall}</div></main></body></html>`);
}

function tack(f: SaljarFraga, val: "ja" | "nej", t: string): string {
  return `<div class="bock">✓</div><h1>Tack för ditt svar!</h1><p>${val === "ja" ? "Vi hälsar köparen att möbeln finns kvar." : "Vi meddelar köparen och tar hand om annonserna."}</p><p><a class="andra" href="/${SALJAR_VAG}/${esc(f.jobId)}?t=${encodeURIComponent(t)}">Tryckte du fel? Ändra svaret</a></p>`;
}

async function lasKropp(req: IncomingMessage): Promise<URLSearchParams> {
  let b = "";
  for await (const del of req) {
    b += del;
    if (b.length > 5_000) break;
  }
  return new URLSearchParams(b);
}

async function meddelaTeamet(f: SaljarFraga): Promise<void> {
  const { mottagare } = await import("./integrations/blocket/svar.js");
  const nej = f.svar?.val === "nej";
  for (const to of mottagare()) {
    await sender().send({
      to,
      kind: "saljare-finns-kvar-svar",
      subject: nej ? `Såld enligt säljaren: ${f.titel}` : `Finns kvar: ${f.titel}`,
      body: nej
        ? `Säljaren svarar att möbeln är såld: ${f.titel}.\n\nAnnonserna ligger kvar tills du tar ner dem. Ändra också svarsförslag som redan väntar på godkännande: de kan säga att möbeln finns kvar.\n\nJobb: ${f.jobId}\n`
        : `Säljaren svarar att möbeln finns kvar: ${f.titel}.\n\nDu kan skicka svarsförslaget till köparen på ${f.kanal}.\n\nJobb: ${f.jobId}\n`,
    });
  }
}

/** Svarar på /saljar-svar/<jobb>. Sant när vägen var vår. */
export async function hanteraSaljarSvar(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  meddela: (f: SaljarFraga) => Promise<void> = meddelaTeamet,
): Promise<boolean> {
  const m = url.pathname.match(new RegExp(`^/${SALJAR_VAG}/([\\w-]{1,200})/?$`));
  if (!m) return false;
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "POST") {
    sida(res, 405, "Fel", "<h1>Fel metod</h1>");
    return true;
  }
  const kropp = req.method === "POST" ? await lasKropp(req) : null;
  const t = kropp?.get("t") ?? url.searchParams.get("t");
  const f = await lasFraga(m[1]);
  if (!f || !giltig(f, t)) {
    sida(res, 403, "Länken gäller inte", "<h1>Länken gäller inte längre</h1><p>Har du fått ett nyare mejl om möbeln? Använd länken i det, eller svara på mejlet så hjälper vi dig.</p>");
    return true;
  }

  const vag = `/${SALJAR_VAG}/${esc(f.jobId)}`;
  const dolt = (namn: string, varde: string) => `<input type="hidden" name="${namn}" value="${esc(varde)}">`;
  if (!kropp) {
    const valt = url.searchParams.get("val");
    const titel = `<div class="titel">${esc(f.titel)}</div>`;
    if (valt === "ja" || valt === "nej") {
      // Trycket i mejlet är svaret. Sidan skickar in det i bakgrunden och visar tacket när det är
      // sparat, utan mellansida. Faller det visas en knapp i stället för ett falskt tack.
      const form = `<form method="post" action="${vag}">${dolt("t", t!)}${dolt("val", valt)}<button class="primar">Skicka svaret: ${valt === "ja" ? "Ja" : "Nej"}</button></form>`;
      sida(res, 200, "Ditt svar", `<div id="tack" hidden>${tack(f, valt, t!)}</div><div id="fel" hidden>${titel}<h1>Svaret sparades inte</h1><p>Tryck på knappen för att försöka igen.</p>${form}</div><noscript>${titel}<h1>Bekräfta ditt svar</h1>${form}</noscript><script>
fetch(${JSON.stringify(`/${SALJAR_VAG}/${f.jobId}`)},{method:"POST",body:new URLSearchParams(new FormData(document.querySelector("#fel form")))})
.then(function(r){return r.ok},function(){return false}).then(function(ok){document.getElementById(ok?"tack":"fel").hidden=false});
</script>`);
      return true;
    }
    sida(res, 200, "Finns den kvar?", `${titel}<h1>Finns den kvar?</h1><form method="post" action="${vag}">${dolt("t", t!)}<button name="val" value="ja" class="primar">Ja</button><button name="val" value="nej">Nej</button></form>`);
    return true;
  }

  const val = kropp.get("val");
  if (val !== "ja" && val !== "nej") {
    sida(res, 400, "Fel", "<h1>Välj ja eller nej</h1>");
    return true;
  }
  const { sparad, andrad } = await iKo(async () => {
    const farsk = await lasFraga(f.jobId);
    if (!farsk || farsk.id !== f.id) return { sparad: null, andrad: false };
    if (farsk.svar?.val === val) return { sparad: farsk, andrad: false };
    const ny: SaljarFraga = { ...farsk, svar: { val, at: new Date().toISOString() } };
    await sparaFraga(ny);
    return { sparad: ny, andrad: true };
  });
  if (!sparad) {
    sida(res, 409, "Länken gäller inte", "<h1>Det finns ett nyare mejl</h1><p>Använd länken i det senaste mejlet om möbeln.</p>");
    return true;
  }
  if (andrad) {
    await meddela(sparad).catch((err) => console.warn(`[saljar-fraga] mejlet till teamet föll: ${err instanceof Error ? err.message : String(err)}`));
  }
  sida(res, 200, "Tack för ditt svar", tack(f, val, t!));
  return true;
}

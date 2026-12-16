/**
 * SerpApi-bryggen. Samma gränssnitt som appskalets brygga (appBridge.ts, `window.loopaApp`), men frågorna till Googles AI-läge och bildsök går via Loopas server och SerpApi i stället för
 * via Electrons dolda webbvyer. Hela flödet efter bryggan — korten, väljaren, måttfrågan efter valet, specsteget, skickbedömningen och priset — är därför det som körs i appskalet.
 *
 * NÄR DEN ÄR PÅ. Vid varje uppladdning frågar webben servern (`GET /api/serpapi/status`, se `syncSerpApiBridge`): är nyckeln satt, finns en publik adress för bilden och är dygnstaket inte nått
 * lägger webben in bryggen, annars tar den bort den och uppladdningen går den vanliga vägen (servern identifierar själv). Ett saknat konfigurationsvärde eller ett nått tak ger alltså
 * aldrig ett felmeddelande för säljaren. Finns ett riktigt appskal (Electron) rörs inget.
 *
 * Frågorna ställs av SERVERN (server/src/serpapi/), inte här: nyckeln till SerpApi ska aldrig ut till webbläsaren. Bryggen skickar bara vad skalet skulle fått (bilderna, märket, typen, modellen).
 *
 * GRANSKNINGSPANELEN ("AI-lägets samtal", frågorna som skickats och svaren, motsvarigheten till skalets "Visa Googles vy") är till för utvecklaren. LOKALT (utvecklingsservern eller localhost)
 * visas den alltid, redan vid sidladdningen och även när flödet är av, med orsaken. I drift ritas den bara om den slagits på: öppna sidan med ?serpapi=1 en gång (minns i webbläsaren),
 * stäng av med ?serpapi=0. Säljare ser den aldrig.
 */

import { authFetch, AuthRequiredError } from "../api";
import type { LoopaAppBridge } from "./appBridge";

interface Turn {
  label: string;
  question: string;
  answer: string;
  searchId: string | null;
  googleUrl: string | null;
  ms: number;
  continued: boolean;
  withImage: boolean;
  error: string | null;
  /** Bara i bildtestet (server/src/serpapi/bildtest.ts). */
  bilder?: Array<{ url: string; falt: string; modell: string | null; titel: string | null; kalla: string | null }>;
  falt?: string[];
  googleBilder?: number;
}
interface Transcript {
  sid: string;
  imageUrl: string | null;
  aiCalls: number;
  imageCalls: number;
  turns: Turn[];
}

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await authFetch(path, {
    method: init?.method ?? "POST",
    ...(init?.body !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) } : {}),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed: ${res.status}`);
  return body as T;
}

// --- Panelen med samtalet ----------------------------------------------------------------------------------------------------------------------------------------------------------

let root: HTMLElement | null = null;
let open = false;
let lastError: string | null = null;
let transcript: Transcript | null = null;
/** Svaret på senaste statusfrågan: går nästa uppladdning via SerpApi, och om inte, varför. */
let flode: { pa: boolean; text: string } | null = null;
/** Vilket anrop som väntar på svar just nu, så att panelen visar att något händer under en lång sökning. */
let pagar: string | null = null;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const PANEL_KEY = "loopa.serpapiPanel";

/** Lokal körning: utvecklingsservern (även nådd på LAN-adressen från telefonen) eller localhost. */
function lokal(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location?.hostname ?? "";
  return import.meta.env?.DEV === true || host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/** Ska granskningspanelen visas? Lokalt alltid. Annars slår ?serpapi=1 på (och minns) och ?serpapi=0 stänger av. Aldrig något som kan fälla flödet: lagringen kan saknas eller kasta. */
export function panelWanted(): boolean {
  if (typeof window === "undefined") return false;
  if (lokal()) return true;
  try {
    const q = new URLSearchParams(window.location.search).get("serpapi");
    if (q === "1") window.localStorage.setItem(PANEL_KEY, "1");
    else if (q === "0") window.localStorage.removeItem(PANEL_KEY);
    return window.localStorage.getItem(PANEL_KEY) === "1";
  } catch {
    return false;
  }
}

/** BILDTESTET (tillfälligt): bilderna som följde med SerpApis svar, med fältet de låg i och sidan de kommer från. Tom sträng utanför testet. */
function bildtestGalleri(t: Turn): string {
  if (!t.bilder) return "";
  const webb = (u: string | null): string => (u && /^https?:\/\//i.test(u) ? u : "");
  const vard = (u: string | null): string => {
    try {
      return new URL(webb(u)).hostname.replace(/^www\./, "");
    } catch {
      return "ingen källsida angiven";
    }
  };
  const rutor = t.bilder
    .filter((b) => webb(b.url) || /^data:image\//i.test(b.url))
    .map((b) => {
      const img = `<img src="${esc(b.url)}" alt="" referrerpolicy="no-referrer" style="width:150px;height:150px;object-fit:contain;background:#fff;border:1px solid #e5e7eb;border-radius:8px" onload="this.nextElementSibling.textContent=this.naturalWidth+' × '+this.naturalHeight+' px'" onerror="this.nextElementSibling.textContent='bilden gick inte att visa'"><div style="font-size:11px;color:#6b7280"></div>`;
      return `<figure style="margin:0;width:150px">${webb(b.kalla) ? `<a href="${esc(b.kalla!)}" target="_blank" rel="noreferrer">${img}</a>` : img}
<figcaption style="font-size:11px;line-height:1.3;word-break:break-word"><b>${esc(b.modell ?? "ingen modell angiven")}</b><br>${esc(b.falt)}<br>${esc((b.titel ?? "").slice(0, 70))}<br><span style="color:#6b7280">${esc(vard(b.kalla))}</span></figcaption></figure>`;
    })
    .join("");
  return `<div style="margin:8px 0;padding:8px;border:2px solid #e4572e;border-radius:8px"><b>Bildtest: ${t.googleBilder ?? 0} bilder i Googles bildrader</b>
<div style="font-size:11px;color:#6b7280;margin:2px 0 6px">De kommer ur den råa sidan i samma sökning, och de valda visas på modellkorten. I SerpApis tolkade data: ${t.bilder.length} bilder (fält: ${esc((t.falt ?? []).join(", "))}).</div>
<div style="display:flex;flex-wrap:wrap;gap:10px">${rutor}</div></div>`;
}

function draw() {
  if (typeof document === "undefined") return;
  if (!panelWanted()) {
    root?.remove();
    root = null;
    return;
  }
  if (!root) {
    root = document.createElement("div");
    root.setAttribute("data-serpapi-panel", "");
    root.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:99998;font:13px/1.4 system-ui,sans-serif;max-width:min(560px,calc(100vw - 24px));";
    document.body.appendChild(root);
    root.addEventListener("click", (e) => {
      const t = e.target as HTMLElement;
      if (t.closest("[data-toggle]")) {
        open = !open;
        draw();
      }
    });
  }
  const n = transcript?.turns.length ?? 0;
  const av = flode?.pa === false;
  const etikett = lastError
    ? "SerpApi-fel — visa"
    : av
      ? "SerpApi AV — visa varför"
      : `AI-lägets samtal (SerpApi)${n ? ` · ${n} ${n === 1 ? "fråga" : "frågor"}` : ""}${pagar ? ` · ${pagar}…` : ""}`;
  const knapp = `<button data-toggle style="all:unset;cursor:pointer;display:block;background:${lastError || av ? "#b3261e" : "#1f2937"};color:#fff;padding:8px 12px;border-radius:999px;box-shadow:0 2px 8px rgba(0,0,0,.25)">${esc(etikett)}</button>`;
  let panel = "";
  if (open) {
    const turns = (transcript?.turns ?? [])
      .map(
        (t) => `<details style="margin:6px 0;border-top:1px solid #e5e7eb;padding-top:6px"><summary style="cursor:pointer"><b>${esc(t.label)}</b> · ${Math.round(t.ms / 1000)} s${t.withImage ? " · med bild" : t.continued ? " · fortsätter samtalet" : ""}${t.error ? ` · <span style="color:#b3261e">${esc(t.error)}</span>` : ""}</summary>
<div style="margin-top:4px;color:#6b7280">Fråga</div><pre style="white-space:pre-wrap;margin:2px 0 6px;font:12px/1.4 ui-monospace,monospace">${esc(t.question)}</pre>
<div style="color:#6b7280">Svar</div><pre style="white-space:pre-wrap;margin:2px 0;font:12px/1.4 ui-monospace,monospace">${esc(t.answer || "(inget svar)")}</pre>
${t.searchId ? `<div style="color:#6b7280;font-size:11px">SerpApi-sökning ${esc(t.searchId)}${t.googleUrl ? ` · <a href="${esc(t.googleUrl)}" target="_blank" rel="noreferrer">Googles adress</a>` : ""}</div>` : ""}</details>${bildtestGalleri(t)}`,
      )
      .join("");
    panel = `<div style="background:#fff;color:#111;border:1px solid #d1d5db;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.25);padding:12px;margin-bottom:8px;max-height:70vh;overflow:auto">
<div style="font-weight:600;margin-bottom:4px">Googles AI-läge via SerpApi (granskning)</div>
${flode ? `<div style="margin:4px 0 8px;padding:8px;border-radius:8px;background:${flode.pa ? "#e8f5e9" : "#fdecea"};color:${flode.pa ? "#1b5e20" : "#b3261e"}">${esc(flode.text)}</div>` : ""}${pagar ? `<div style="color:#6b7280;margin-bottom:6px">Väntar på svar: ${esc(pagar)}…</div>` : ""}
<div style="color:#6b7280;font-size:12px">Det här är frågorna som skickats och svaren som kom tillbaka. ${transcript ? `${transcript.aiCalls} ${transcript.aiCalls === 1 ? "fråga" : "frågor"} till AI-läget och ${transcript.imageCalls} ${transcript.imageCalls === 1 ? "bildsökning" : "bildsökningar"} hittills.` : "Inget samtal har startat."}</div>
${lastError ? `<div style="margin:8px 0;padding:8px;background:#fdecea;color:#b3261e;border-radius:8px">${esc(lastError)}</div>` : ""}${turns}</div>`;
  }
  root.innerHTML = panel + knapp;
}

async function refresh(sid: string | null) {
  // Panelen av: inget extra anrop per fråga.
  if (!sid || !panelWanted()) return draw();
  try {
    transcript = await call<Transcript>(`/api/serpapi/session/${sid}`, { method: "GET" });
  } catch {
    /* panelen är bara en granskning; den får aldrig fälla flödet */
  }
  draw();
}

function remove() {
  root?.remove();
  root = null;
  open = false;
  lastError = null;
  transcript = null;
  pagar = null;
}

// --- Bryggen ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Vår egen brygga, så att vi vet vilken som är vår: ett riktigt appskal (Electron) ska aldrig tas bort eller bytas ut. */
let installed: LoopaAppBridge | null = null;

/** Är det vår egen brygga (inte appskalets) som ligger i fönstret? Bara då ställs AI-frågan redan vid omslagsfotot (tidigAi.ts). */
export const serpApiBridgeAktiv = (): boolean => typeof window !== "undefined" && !!installed && window.loopaApp === installed;

/**
 * Anropas innan varje uppladdning (StartingJob). Frågar servern om SerpApi-flödet ska användas just nu och lägger in eller tar bort bryggen därefter. Sker det innan jobbet skapas, för att
 * `inApp()` (api.ts, createJob) avgör om jobbet märks som externt. Fel, tidsgräns eller en server som säger nej betyder "använd den vanliga vägen": en uppladdning ska aldrig fastna här.
 */
export async function syncSerpApiBridge(): Promise<void> {
  if (typeof window === "undefined") return;
  // Ett riktigt appskal äger window.loopaApp.
  if (window.loopaApp && window.loopaApp !== installed) return;
  const enabled = await kollaFlodet();
  if (enabled) {
    if (!window.loopaApp) installSerpApiBridge();
  } else if (installed && window.loopaApp === installed) {
    installed = null;
    window.loopaApp = undefined;
    if (!lokal()) remove();
  }
  draw();
}

/** Lokalt, vid sidladdningen: lägg ut panelen och säg direkt om en uppladdning går via SerpApi. Bryggen läggs INTE in här — det sker vid uppladdningen. */
export async function initSerpApiPanel(): Promise<void> {
  if (!lokal()) return;
  draw();
  await kollaFlodet();
  draw();
}

/** Frågar servern om SerpApi-flödet ska användas just nu och minns svaret för panelen. */
async function kollaFlodet(): Promise<boolean> {
  const gammal = "Uppladdningen går den gamla vägen (servern identifierar själv).";
  let enabled = false;
  // AbortController och inte AbortSignal.timeout: den senare saknas i äldre iPhones (Safari före 16), och där hade statusfrågan alltid fallit.
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 5_000);
  try {
    const res = await authFetch("/api/serpapi/status", { method: "GET", signal: ctrl.signal });
    const s = res.ok ? ((await res.json().catch(() => null)) as { enabled?: unknown; keySet?: unknown; publicUrlSet?: unknown; searchesToday?: number; dailyCap?: number } | null) : null;
    enabled = s?.enabled === true;
    const varfor = !s
      ? `servern svarade ${res.status}`
      : s.keySet === false
        ? "SERPAPI_API_KEY saknas"
        : s.publicUrlSet === false
          ? "ingen publik adress till bilden (SERPAPI_PUBLIC_URL, tunneln)"
          : (s.searchesToday ?? 0) >= (s.dailyCap ?? Infinity)
            ? "dygnstaket för sökningar är nått"
            : "LOOPA_SERPAPI=0";
    flode = enabled
      ? { pa: true, text: "PÅ — uppladdningen går via Googles AI-läge (SerpApi)." }
      : { pa: false, text: `AV — ${varfor}. ${gammal}` };
  } catch (err) {
    const varfor =
      err instanceof AuthRequiredError ? "du är inte inloggad och servern släpper inte in gäster (LOOPA_SERPAPI_GAST=1)" : ctrl.signal.aborted ? "statusfrågan tog mer än 5 s" : "servern gick inte att nå";
    flode = { pa: false, text: `AV — ${varfor}. ${gammal}` };
  } finally {
    window.clearTimeout(timer);
  }
  return enabled;
}

function installSerpApiBridge(): void {
  if (typeof window === "undefined" || window.loopaApp) return;
  let sid: string | null = null;
  /** Vilket prepare som är det senaste: svarar ett äldre efter ett nyare (omslaget togs om) får det inte bli samtalet. */
  let varv = 0;

  /** Kör ett anrop, visar felet i panelen om det faller och uppdaterar samtalet efteråt. */
  const run = async <T>(vad: string, fn: () => Promise<T>): Promise<T> => {
    pagar = vad;
    draw();
    try {
      const r = await fn();
      return r;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      if (pagar === vad) pagar = null;
      void refresh(sid);
    }
  };
  const needSid = (): string => {
    if (!sid) throw new Error("bilderna är inte iläggda (prepare saknas)");
    return sid;
  };

  const bridge: LoopaAppBridge = {
    // Hela flödet: skickbedömning, pris och annons som vanligt. (Appskalets testläge `onlyIdentifySpecs`, som bara prövar identifieringen och måtten, är AV.) Bildkedjan A → C → B är på.
    flags: { onlyIdentifySpecs: false, allImages: false, referenceChain: true },
    prepare: ({ images }) =>
      run("lägger upp bilden", async () => {
        // Ett nytt varv: förra samtalets bild och token glöms.
        const mitt = ++varv;
        if (sid) void call("/api/serpapi/end", { body: { sid } }).catch(() => undefined);
        sid = null;
        lastError = null;
        transcript = null;
        const r = await call<{ sid: string }>("/api/serpapi/prepare", { body: { images } });
        if (mitt !== varv) void call("/api/serpapi/end", { body: { sid: r.sid } }).catch(() => undefined);
        else sid = r.sid;
        return { ok: true as const };
      }),
    identify: ({ brand, furnitureType, typUrBild }) =>
      run("identifierar modellen", () =>
        call<Awaited<ReturnType<LoopaAppBridge["identify"]>>>("/api/serpapi/identify", { body: { sid: needSid(), brand, furnitureType, ...(typUrBild ? { typUrBild: true } : {}) } }),
      ),
    askSpecs: ({ brand, model, furnitureType }) => run("söker mått", () => call<{ answer: string; links: string[] }>("/api/serpapi/specs", { body: { sid: needSid(), brand, model, furnitureType } })),
    findImages: ({ brand, queries }) => run("söker bilder", () => call("/api/serpapi/images", { body: { sid: needSid(), brand, queries } })),
    endFlow: () => {
      const old = sid;
      sid = null;
      if (old) void call("/api/serpapi/end", { body: { sid: old } }).catch(() => undefined);
      // Lokalt ligger samtalet kvar i panelen till nästa uppladdning. I drift glöms det; med panelen påslagen blir knappen kvar.
      if (!lokal()) remove();
      draw();
    },
  };
  installed = bridge;
  window.loopaApp = bridge;
  draw();
}

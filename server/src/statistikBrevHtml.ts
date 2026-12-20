/**
 * Statistikbrevets HTML — samma innehåll som textversionen i statistikBrev.ts, men så som det ska se
 * ut i en inkorg.
 *
 * MEJLKLIENTERNA ÄR INTE WEBBLÄSARE. Gmail tar bort <style> i vissa vyer, Outlook ritar med Word, och
 * ingen av dem kör SVG eller flexbox. Därför: tabeller för layouten, stilar inline på varje element,
 * systemtypsnitt, och loggan som text i stället för som bild. Textversionen följer med i samma brev
 * och är det som visas där HTML är avslaget.
 *
 * ORDNINGEN I BREVET: först EN siffra som sammanfattar allt (hur många som sett möblerna), sedan ett
 * kort per möbel med bild, läge och marknadsplatsernas siffror, och en rad som säger vad siffrorna
 * betyder när det finns något att säga. Förändringen sedan förra brevet visas bara när det finns ett
 * förra brev — annars står rutorna utan tom plats under talen.
 *
 * FÄRGERNA är Loopas egna (web/src/styles.css): krämvit botten, nästan svart text, orange accent.
 */

import type { Jamforelse, Mobel, MobelSumma } from "./statistikBrev.js";
import { okning, periodText, RAPPORT_NAMN } from "./statistikBrev.js";
import { forslagDag, forslagLankar, forslagRubrik, knappText, type PrisForslag } from "./statistikBrevPris.js";

const C = {
  bg: "#faf7f1",
  surface: "#ffffff",
  ink: "#14110d",
  inkSoft: "#3d3831",
  muted: "#5c5750",
  mutedSoft: "#918b81",
  border: "#e6e1d4",
  field: "#f6f2ea",
  accent: "#e4572e",
  accentLight: "#fbe9e2",
  accentInk: "#8a2f14",
  green: "#1f7a43",
  greenLight: "#e6f4ea",
  tradera: "#1a1a1a",
  blocket: "#f71414",
};

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** Dagar kvar på Blocket visas bara när det börjar bli ont om dem — "365 dagar kvar" säger ingenting. */
const VISA_DAGAR_KVAR_UNDER = 30;

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function tal(n: number): string {
  return n.toLocaleString("sv-SE");
}

function kort(iso: string): string {
  return new Date(iso).toLocaleString("sv-SE", { timeZone: "Europe/Stockholm", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * En siffra i en ruta: totalen stort, och under den förändringen sedan senast som en lapp — grön när
 * det ökat, grå när det stått still eller minskat, ett streck när det inte går att veta.
 */
function ruta(etikett: string, nu: number, fore: number | null | undefined, vaxer: boolean): string {
  const d = okning(nu, fore, vaxer);
  const [text, bg, fg] =
    d === null ? ["–", "transparent", C.mutedSoft] : d > 0 ? [`+${tal(d)}`, C.greenLight, C.green] : d < 0 ? [`−${tal(-d)}`, C.field, C.muted] : ["±0", "transparent", C.mutedSoft];
  return `<td width="25%" valign="top" style="padding:3px;">
    <div style="background:${C.field};border-radius:12px;padding:14px 4px 10px;text-align:center;">
      <div style="font-size:26px;line-height:30px;font-weight:800;letter-spacing:-.02em;color:${C.ink};">${tal(nu)}</div>
      <div style="font-size:12px;line-height:16px;color:${C.muted};padding-top:3px;">${esc(etikett)}</div>
      <div style="padding-top:6px;height:22px;"><span style="display:inline-block;min-width:28px;padding:1px 8px;border-radius:10px;font-size:12px;line-height:20px;font-weight:700;background:${bg};color:${fg};${
        bg === "transparent" ? `border:1px solid ${C.border};` : ""
      }">${text}</span></div>
    </div>
  </td>`;
}

/** Förklaringen till rutorna, en gång per möbel: vad det stora talet är och vad lappen är. */
function forklaring(sedan: string): string {
  return `<div style="margin-top:18px;font-size:12px;line-height:18px;color:${C.muted};">
    <span style="font-weight:800;color:${C.ink};">Stort tal</span> = totalt sedan annonsen lades upp &nbsp;·&nbsp;
    <span style="display:inline-block;padding:0 7px;border-radius:10px;background:${C.greenLight};color:${C.green};font-weight:700;">+3</span> = ${esc(sedan)}
  </div>`;
}

function rutor(celler: string[]): string {
  // Alltid fyra kolumner, så rutorna blir lika breda i båda kanalerna.
  const fyllda = [...celler, ...Array(Math.max(0, 4 - celler.length)).fill(`<td width="25%" style="padding:3px;"></td>`)];
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:0 -3px;"><tr>${fyllda.join("")}</tr></table>`;
}

function kanalRubrik(namn: string, farg: string, detalj: string, at: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 8px;"><tr>
    <td style="font-size:14px;line-height:18px;font-weight:700;color:${C.ink};">
      <span style="display:inline-block;width:8px;height:8px;border-radius:4px;background:${farg};vertical-align:middle;margin:-2px 8px 0 0;"></span>${esc(namn)}${
        detalj ? `<span style="font-weight:400;color:${C.muted};"> · ${esc(detalj)}</span>` : ""
      }
    </td>
    <td align="right" style="font-size:12px;line-height:18px;color:${C.mutedSoft};white-space:nowrap;">${esc(kort(at))}</td>
  </tr></table>`;
}

const STATUS: Record<string, { text: string; bg: string; fg: string }> = {
  Active: { text: "Ligger ute", bg: C.greenLight, fg: C.green },
  Sold: { text: "Såld", bg: C.accentLight, fg: C.accentInk },
  Unsold: { text: "Gick ut osåld", bg: C.field, fg: C.muted },
};

function knapp(text: string, href: string, primar: boolean): string {
  return `<a href="${esc(href)}" style="display:inline-block;padding:12px 22px;border-radius:999px;font-size:14px;line-height:18px;font-weight:700;text-decoration:none;${
    primar ? `background:${C.accent};color:#ffffff;` : `background:${C.surface};color:${C.ink};border:1px solid ${C.border};`
  }">${esc(text)}</a>`;
}

/**
 * En mening om vad siffrorna betyder, när de säger något. Bara sådant som följer ur talen. Råd om
 * priset står i ett eget block (`prisBlock`), och bara inom säljarens egen prissteg.
 */
export function insikt(m: Mobel, s: MobelSumma): string | null {
  const t = m.statistik.tradera;
  const aktuell = t ? (t.annonser.find((a) => a.aktuell) ?? t.annonser[0]) : null;
  if (aktuell?.status === "Sold") return "Grattis — din möbel är såld! Vi hör av oss om det fortsatta.";
  const bud = s.traderaBud ?? 0;
  if (bud > 0) return `Du har ${bud === 1 ? "ett bud" : `${tal(bud)} bud`} på Tradera.`;
  const kontakter = s.blocketKontakter ?? 0;
  if (kontakter > 0) return `${kontakter === 1 ? "En köpare har" : `${tal(kontakter)} köpare har`} hört av sig på Blocket.`;
  const sparat = (s.traderaBevakare ?? 0) + (s.blocketFavoriter ?? 0);
  if (sparat > 0) return `${sparat === 1 ? "En person har" : `${tal(sparat)} personer har`} sparat din möbel och får besked om något ändras.`;
  return null;
}

function stockholmsDag(iso: string): string {
  return new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" });
}

/**
 * Visningar och klick per dag, de senaste `dagar` dagarna, ur det som redan sparas: Traderas
 * dagspunkter (en total per dag — skillnaden mot dagen före är dagens visningar) och Blockets egen
 * historik. Faller Traderas total (en omläggning ger en ny annons som börjar om på noll) räknas den
 * nya totalen som dagens. Ren.
 */
export function perDag(m: Mobel, nu: Date, dagar = 14): Array<{ datum: string; antal: number }> {
  const summa = new Map<string, number>();
  const lagg = (d: string, n: number) => summa.set(d, (summa.get(d) ?? 0) + Math.max(0, n));
  const h = m.statistik.tradera?.historik ?? [];
  for (let i = 1; i < h.length; i++) {
    const d = h[i].visningar - h[i - 1].visningar;
    lagg(stockholmsDag(h[i].at), d >= 0 ? d : h[i].visningar);
  }
  for (const a of m.statistik.blocket?.annonser ?? []) for (const d of a.perDag ?? []) lagg(d.datum, d.klick);
  const ut: Array<{ datum: string; antal: number }> = [];
  for (let i = dagar - 1; i >= 0; i--) {
    const datum = stockholmsDag(new Date(nu.getTime() - i * 86_400_000).toISOString());
    ut.push({ datum, antal: summa.get(datum) ?? 0 });
  }
  // Dagar före första avläsningen är okända, inte noll: diagrammet börjar där datan börjar.
  const forsta = [...summa.keys()].sort()[0];
  return forsta ? ut.filter((d) => d.datum >= forsta) : [];
}

function kortDatum(datum: string): string {
  return new Date(`${datum}T12:00:00`).toLocaleDateString("sv-SE", { day: "numeric", month: "short" });
}

/** Staplarna som tabellceller — det enda diagram som ritas likadant i Gmail, Apple Mail och Outlook. */
function diagram(dagar: Array<{ datum: string; antal: number }>): string {
  if (dagar.length < 3 || dagar.every((d) => d.antal === 0)) return "";
  const max = Math.max(...dagar.map((d) => d.antal));
  const HOJD = 52;
  const staplar = dagar
    .map((d, i) => {
      const h = d.antal === 0 ? 3 : Math.max(5, Math.round((d.antal / max) * HOJD));
      const sista = i === dagar.length - 1;
      return `<td valign="bottom" align="center" style="padding:0 2px;height:${HOJD + 16}px;">
        ${d.antal > 0 && (d.antal === max || sista) ? `<div style="font-size:10px;line-height:14px;color:${C.muted};font-weight:700;">${tal(d.antal)}</div>` : ""}
        <div title="${esc(kortDatum(d.datum))}: ${d.antal}" style="height:${h}px;line-height:${h}px;font-size:1px;border-radius:4px 4px 2px 2px;background:${
          d.antal === 0 ? C.border : sista ? C.accent : "#f2a58c"
        };">&nbsp;</div>
      </td>`;
    })
    .join("");
  return `<div style="margin-top:22px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:8px;"><tr>
      <td style="font-size:14px;line-height:18px;font-weight:700;color:${C.ink};">Visningar och klick per dag</td>
      <td align="right" style="font-size:12px;line-height:18px;color:${C.mutedSoft};">senaste ${dagar.length} dagarna</td>
    </tr></table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;"><tr>${staplar}</tr></table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:4px;"><tr>
      <td style="font-size:11px;color:${C.mutedSoft};">${esc(kortDatum(dagar[0].datum))}</td>
      <td align="right" style="font-size:11px;color:${C.mutedSoft};">i dag</td>
    </tr></table>
  </div>`;
}

/**
 * En knapp som ritas likadant i Outlook: färgen sitter på tabellcellen, inte bara på länken, så
 * Word-motorn som inte förstår padding på <a> ändå visar en hel knapp.
 */
function knappCell(text: string, href: string, primar: boolean): string {
  const bg = primar ? C.accent : C.surface;
  const fg = primar ? "#ffffff" : C.ink;
  const kant = primar ? C.accent : C.border;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="display:inline-table;margin:0 8px 8px 0;vertical-align:top;"><tr>
    <td bgcolor="${bg}" style="border-radius:999px;background:${bg};border:1px solid ${kant};">
      <a href="${esc(href)}" style="display:inline-block;padding:13px 22px;font-family:${FONT};font-size:15px;line-height:18px;font-weight:700;color:${fg};text-decoration:none;border-radius:999px;">${esc(text)}</a>
    </td>
  </tr></table>`;
}

/**
 * Rekommendationen om priset: frågan, prisraden, skälet och två knappar. Knapparna öppnar en sida
 * där säljaren bekräftar — en länk i ett mejl får aldrig ändra något på egen hand (statistikBrevPris.ts).
 */
export function prisBlock(pf: PrisForslag | undefined): string {
  if (!pf) return "";
  const lankar = forslagLankar(pf.id);
  if (!lankar) return "";
  if (pf.typ === "golv") return golvBlock(pf, lankar);
  const k = knappText(pf);
  const kr = (n: number) => `${tal(n)}&nbsp;kr`;
  const prisrad =
    pf.typ !== "behall"
      ? `<td valign="middle" style="font-size:17px;line-height:22px;color:${C.mutedSoft};text-decoration:line-through;white-space:nowrap;padding-right:10px;">${kr(pf.franPris)}</td>
         <td valign="middle" style="font-size:17px;line-height:22px;color:${C.mutedSoft};padding-right:10px;">&rarr;</td>
         <td valign="middle" width="100%" style="font-size:30px;line-height:34px;font-weight:800;letter-spacing:-.02em;color:${C.accent};white-space:nowrap;">${kr(pf.tillPris)}</td>`
      : `<td valign="middle" width="100%" style="font-size:30px;line-height:34px;font-weight:800;letter-spacing:-.02em;color:${C.green};white-space:nowrap;">${kr(pf.franPris)}</td>`;
  // Egen rad under priset: bredvid trycktes den ihop till fyra rader i en telefon.
  const not =
    pf.typ === "sank"
      ? `nu i stället för den ${esc(forslagDag(pf.nastaSankning))}`
      : `i stället för att sänka till ${kr(pf.tillPris)} den ${esc(forslagDag(pf.nastaSankning))}`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px;border-collapse:separate;">
    <tr><td style="border:2px solid ${C.accent};border-radius:16px;padding:18px 18px 12px;background:${C.surface};">
      <div style="font-size:11px;line-height:16px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:${C.accent};">Prisförslag · ditt svar behövs</div>
      <div style="font-size:20px;line-height:26px;font-weight:800;letter-spacing:-.01em;color:${C.ink};padding-top:4px;">${esc(forslagRubrik(pf))}</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 0;background:${C.field};border-radius:12px;"><tr><td style="padding:12px 14px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${prisrad}</tr></table>
        <div style="font-size:13px;line-height:18px;color:${C.muted};padding-top:2px;">${not}</div>
      </td></tr></table>
      <div style="font-size:14px;line-height:20px;color:${C.inkSoft};padding:12px 0 16px;">${esc(pf.varfor ?? pf.skal)}</div>
      ${knappCell(k.ja, lankar.ja, true)}${knappCell(k.nej, lankar.nej, false)}
      <div style="font-size:12px;line-height:17px;color:${C.mutedSoft};padding:6px 0 4px;">Du bekräftar på nästa sida. Svarar du inte följer priset din plan — lägsta priset du valt gäller alltid.</div>
    </td></tr>
  </table>`;
}

/**
 * Golvförslaget har eget utseende: säljaren har gått hela sin plan, och frågan är större än en
 * vanlig sänkning. Prisresan (start → lägsta → förslag) visar var möbeln står, lappen hur stort
 * steget är, och tre rader säger vad ett ja betyder — allt sant, inga löften om försäljning.
 */
function golvBlock(pf: PrisForslag, lankar: { ja: string; nej: string }): string {
  const k = knappText(pf);
  const kr = (n: number) => `${tal(n)}&nbsp;kr`;
  const pct = Math.round((1 - pf.tillPris / pf.franPris) * 100);
  const steg = (etikett: string, pris: string, stil: "forbi" | "nu" | "ny") => {
    const belopp =
      stil === "ny"
        ? `font-size:28px;line-height:32px;font-weight:800;letter-spacing:-.02em;color:${C.accent};`
        : `font-size:16px;line-height:20px;font-weight:700;color:${stil === "forbi" ? C.mutedSoft : C.muted};${stil === "forbi" ? "text-decoration:line-through;" : ""}`;
    return `<td valign="bottom" style="white-space:nowrap;">
      <div style="font-size:10px;line-height:14px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:${stil === "ny" ? C.accent : C.mutedSoft};">${etikett}</div>
      <div style="${belopp}">${pris}</div></td>`;
  };
  const led = `<td valign="bottom" align="center" width="50%" style="padding:0 6px 2px;font-size:16px;line-height:20px;color:${C.mutedSoft};">&rarr;</td>`;
  const resa = [pf.startPris ? steg("Startpris", kr(pf.startPris), "forbi") + led : "", steg("Ditt lägsta", kr(pf.franPris), "nu"), led, steg("Förslag", kr(pf.tillPris), "ny")].join("");
  const bock = (text: string) =>
    `<tr><td valign="top" style="width:24px;padding:2px 0;"><div style="width:16px;height:16px;border-radius:8px;background:${C.greenLight};color:${C.green};font-size:10px;line-height:16px;font-weight:800;text-align:center;">&#10003;</div></td><td style="font-size:13px;line-height:20px;color:${C.inkSoft};">${text}</td></tr>`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px;border-collapse:separate;">
    <tr><td style="border:2px solid ${C.accent};border-radius:16px;padding:18px 18px 12px;background:${C.surface};">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="background:${C.accentLight};border-radius:999px;padding:4px 10px;font-size:11px;line-height:14px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:${C.accentInk};">Lägsta priset nått · ditt svar behövs</td></tr></table>
      <div style="font-size:21px;line-height:27px;font-weight:800;letter-spacing:-.01em;color:${C.ink};padding-top:10px;">${esc(forslagRubrik(pf))}</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:14px 0 0;background:${C.field};border-radius:12px;"><tr><td style="padding:14px 16px 12px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${resa}</tr></table>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px;"><tr><td style="background:${C.surface};border:1px solid ${C.border};border-radius:999px;padding:4px 12px;font-size:12px;line-height:16px;font-weight:700;color:${C.accentInk};">&minus;${pct}&nbsp;% &middot; ett steg under ditt lägsta pris</td></tr></table>
      </td></tr></table>
      <div style="font-size:14px;line-height:21px;color:${C.inkSoft};padding:14px 0 10px;">${esc(pf.varfor ?? pf.skal)}</div>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;">
        ${bock("Priset ändras på alla marknadsplatser där möbeln ligger ute")}
        ${bock(`${kr(pf.tillPris)} blir ditt nya lägsta pris`)}
        ${bock("Inget händer utan ditt ja — du bekräftar på nästa sida")}
      </table>
      ${knappCell(k.ja, lankar.ja, true)}${knappCell(k.nej, lankar.nej, false)}
      <div style="font-size:12px;line-height:17px;color:${C.mutedSoft};padding:6px 0 4px;">Svarar du inte ligger priset kvar på ${kr(pf.franPris)}.</div>
    </td></tr>
  </table>`;
}

function mobelKort(m: Mobel, s: MobelSumma, f: MobelSumma | null, sedan: string, nu: Date, pf?: PrisForslag): string {
  const t = m.statistik.tradera;
  const b = m.statistik.blocket;
  const tAktuell = t ? (t.annonser.find((a) => a.aktuell) ?? t.annonser[0]) : null;
  const bAktuell = b ? (b.annonser.find((a) => a.aktuell) ?? b.annonser[0]) : null;
  const status = tAktuell ? STATUS[tAktuell.status] ?? { text: tAktuell.status, bg: C.field, fg: C.muted } : null;
  const pris = tAktuell?.prisSek ?? null;

  const bild = m.bildUrl
    ? `<tr><td style="padding:0;">${m.kortUrl ? `<a href="${esc(m.kortUrl)}" style="text-decoration:none;">` : ""}<img src="${esc(
        m.bildUrl,
      )}" width="560" height="220" alt="${esc(m.titel)}" style="display:block;width:100%;max-width:560px;height:220px;object-fit:cover;border-radius:18px 18px 0 0;background:${C.field};border:0;">${
        m.kortUrl ? "</a>" : ""
      }</td></tr>`
    : "";

  const huvud = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td valign="middle">
      <div style="font-size:20px;line-height:26px;font-weight:800;letter-spacing:-.01em;color:${C.ink};">${esc(m.titel)}</div>
      <div style="padding-top:8px;line-height:24px;">
        ${status ? `<span style="display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;line-height:18px;font-weight:700;background:${status.bg};color:${status.fg};">${esc(status.text)}</span>` : ""}
        ${pris !== null ? `<span style="font-size:15px;font-weight:700;color:${C.ink};padding-left:8px;">${tal(pris)} kr</span>` : ""}
      </div>
    </td>
  </tr></table>`;

  let kanaler = "";
  if (t && tAktuell) {
    const konv = t.annonser.some((a) => a.konversationer !== null) ? t.annonser.reduce((n, a) => n + (a.konversationer ?? 0), 0) : null;
    const celler = [
      ruta("Visningar", s.traderaVisningar!, f?.traderaVisningar, true),
      ruta("Bevakare", s.traderaBevakare!, f?.traderaBevakare, false),
      ruta("Bud", s.traderaBud!, f?.traderaBud, false),
    ];
    if (konv) celler.push(ruta("Har skrivit", konv, null, true));
    kanaler += kanalRubrik("Tradera", C.tradera, "", t.at) + rutor(celler);
  }
  if (b && bAktuell) {
    const besokare = b.annonser.reduce<number | null>((n, a) => (a.besokare === null ? n : (n ?? 0) + a.besokare), null);
    const celler = [
      ruta("Klick", s.blocketKlick!, f?.blocketKlick, true),
      ruta("Kontakter", s.blocketKontakter!, f?.blocketKontakter, true),
      ruta("Favoriter", s.blocketFavoriter!, f?.blocketFavoriter, false),
    ];
    if (besokare !== null) celler.push(ruta("Besökare", besokare, null, true));
    const kvar =
      bAktuell.dagarKvar !== null && bAktuell.dagarKvar < VISA_DAGAR_KVAR_UNDER
        ? `${bAktuell.dagarKvar} ${bAktuell.dagarKvar === 1 ? "dag" : "dagar"} kvar`
        : "";
    kanaler += kanalRubrik("Blocket", C.blocket, kvar, b.at) + rutor(celler);
  }

  // Med ett prisförslag säger förslaget redan vad siffrorna betyder — två rutor om samma sak förvirrar.
  const text = pf && forslagLankar(pf.id) ? null : insikt(m, s);
  const insiktsrad = text
    ? `<div style="margin-top:16px;padding:12px 14px;border-radius:12px;background:${C.accentLight};font-size:14px;line-height:20px;color:${C.accentInk};">${esc(text)}</div>`
    : "";

  const knappar = m.kortUrl ? `<div style="padding-top:20px;">${knapp("Se annonsen", m.kortUrl, false)}</div>` : "";

  return `<tr><td style="padding:0 0 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.surface};border:1px solid ${C.border};border-radius:18px;">
      ${bild}
      <tr><td style="padding:20px 20px 22px;">${huvud}${forklaring(sedan)}${kanaler}${diagram(perDag(m, nu))}${insiktsrad}${prisBlock(pf)}${knappar}</td></tr>
    </table>
  </td></tr>`;
}

/** Hur många som sett möblerna — Traderas visningar plus Blockets klick — totalt och sedan senast. */
function sett(summor: MobelSumma[], jamfor: Record<string, MobelSumma>, jobIds: string[]): { nu: number; okning: number | null } {
  // Ökningen summeras över det som går att jämföra. Bara när inget alls går att jämföra står den tom.
  let nu = 0;
  let upp: number | null = null;
  summor.forEach((s, i) => {
    const f = jamfor[jobIds[i]];
    for (const k of ["traderaVisningar", "blocketKlick"] as const) {
      if (s[k] === null) continue;
      nu += s[k]!;
      const d = okning(s[k], f?.[k], true);
      if (d !== null) upp = (upp ?? 0) + d;
    }
  });
  return { nu, okning: upp };
}

/** Högst upp, när brevet har förslag: så att knapparna längre ner inte missas. */
function forslagNotis(forslag: Record<string, PrisForslag> | undefined, mobler: Mobel[]): string {
  const med = mobler.filter((m) => forslag?.[m.jobId] && forslagLankar(forslag[m.jobId].id));
  if (med.length === 0) return "";
  const text =
    med.length === 1
      ? `Vi har ett prisförslag för ${med[0].titel} — svara med en knapp längre ner.`
      : `Vi har prisförslag för ${med.length} av dina möbler — svara med knapparna längre ner.`;
  return `<tr><td style="padding:0 0 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.accentLight};border-radius:14px;"><tr>
      <td width="36" valign="top" style="padding:14px 0 14px 16px;font-size:18px;line-height:20px;">💡</td>
      <td style="padding:14px 16px 14px 8px;font-size:14px;line-height:20px;font-weight:600;color:${C.accentInk};">${esc(text)}</td>
    </tr></table>
  </td></tr>`;
}

export function byggHtml(opt: {
  mobler: Mobel[];
  summor: MobelSumma[];
  jamfor: Jamforelse;
  /** Dagar bakåt när jämförelsen räknats ur historiken (första brevet). */
  dagar: number;
  kanaler: string;
  profilUrl: string | null;
  /** Mottagarens förnamn, när det går att slå upp. Utan det: "Hej!". */
  fornamn?: string | null;
  /** Signerad avregistreringslänk. Utan den: "svara på mejlet". */
  avregistreraUrl?: string | null;
  nu?: Date;
  /** Prisförslagen per jobb-id. */
  forslag?: Record<string, PrisForslag>;
}): string {
  const { mobler, summor, jamfor, kanaler, profilUrl } = opt;
  const nu = opt.nu ?? new Date();
  const hej = opt.fornamn ? `God morgon ${opt.fornamn}!` : "God morgon!";
  const idag = nu.toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm", weekday: "long", day: "numeric", month: "long" });
  const antal = mobler.length;
  const rubrik = antal === 1 ? "Så går försäljningen av din möbel" : `Så går försäljningen av dina ${antal} möbler`;
  const sedanDag = kort(jamfor.at).replace(/\s\d{2}:\d{2}$/, "").replace(/\.$/, "");
  const sedan = jamfor.kalla === "brev" ? `sedan förra rapporten ${sedanDag}` : periodText(opt.dagar);
  const totalt = sett(summor, jamfor.perMobel, mobler.map((m) => m.jobId));

  const halva = (rubrik: string, tal_: string, under: string, farg: string, kant: boolean) => `<td width="50%" valign="top" style="padding:22px 22px 20px;${
    kant ? "border-left:1px solid #3a342c;" : ""
  }">
      <div style="font-size:12px;line-height:16px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#a9a195;">${esc(rubrik)}</div>
      <div style="font-size:42px;line-height:48px;font-weight:800;letter-spacing:-.03em;color:${farg};padding-top:6px;">${tal_}</div>
      <div style="font-size:13px;line-height:18px;color:#cfc8bb;padding-top:2px;">${esc(under)}</div>
    </td>`;
  const upp = totalt.okning;
  const sammanfattning = `<tr><td style="padding:0 0 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.ink};border-radius:18px;"><tr>
      ${halva("Totalt", tal(totalt.nu), `visningar och klick på ${kanaler}`, "#ffffff", false)}
      ${halva(
        jamfor.kalla === "brev" ? `Sedan ${sedanDag}` : periodText(opt.dagar).replace(/^s/, "S"),
        upp === null ? "–" : `${upp > 0 ? "+" : ""}${tal(upp)}`,
        upp === null ? "ingen historik ännu" : jamfor.kalla === "brev" ? "nya sedan förra rapporten" : `nya sedan ${sedanDag}`,
        upp !== null && upp > 0 ? "#ff8a5c" : "#ffffff",
        true,
      )}
    </tr></table>
  </td></tr>`;

  const ingress = `Här ser du hur många som tittat, sparat och hört av sig på ${esc(kanaler)} — totalt, och ${esc(sedan)}.`;

  // Dold förhandstext: det inkorgen visar efter ämnesraden.
  const antalForslag = mobler.filter((m) => opt.forslag?.[m.jobId] && forslagLankar(opt.forslag[m.jobId].id)).length;
  const forhand = `${antalForslag === 1 ? "Ett prisförslag väntar på ditt svar. " : antalForslag > 1 ? `${antalForslag} prisförslag väntar på ditt svar. ` : ""}${tal(totalt.nu)} visningar och klick totalt${upp ? `, +${tal(upp)} ${esc(sedan)}` : ""} — se hur det går för ${
    antal === 1 ? esc(mobler[0].titel) : `dina ${antal} möbler`
  }.`;

  const kortHtml = mobler.map((m, i) => mobelKort(m, summor[i], jamfor.perMobel[m.jobId] ?? null, sedan, nu, opt.forslag?.[m.jobId])).join("");

  return `<!doctype html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${RAPPORT_NAMN} – ${esc(rubrik)}</title>
</head>
<body style="margin:0;padding:0;background:${C.bg};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${forhand}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.bg};">
  <tr><td align="center" style="padding:28px 12px 40px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;font-family:${FONT};">
      <tr><td style="padding:0 4px 28px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
          <td><span style="font-size:28px;line-height:32px;font-weight:800;letter-spacing:-.04em;color:${C.accent};">loopa</span></td>
          <td align="right" style="font-size:13px;line-height:17px;color:${C.mutedSoft};"><span style="font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:${C.accent};">${RAPPORT_NAMN}</span><br>${esc(idag)}</td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:0 4px 20px;">
        <div style="font-size:16px;line-height:22px;font-weight:600;color:${C.accent};padding-bottom:4px;">${esc(hej)}</div>
        <div style="font-size:28px;line-height:34px;font-weight:800;letter-spacing:-.02em;color:${C.ink};">${esc(rubrik)}</div>
        <div style="font-size:15px;line-height:22px;color:${C.inkSoft};padding-top:8px;">${ingress}</div>
      </td></tr>
      ${sammanfattning}
      ${forslagNotis(opt.forslag, mobler)}
      ${kortHtml}
      ${profilUrl ? `<tr><td align="center" style="padding:10px 0 30px;">${knapp("Öppna din profil", profilUrl, true)}</td></tr>` : ""}
      <tr><td style="padding:22px 4px 0;border-top:1px solid ${C.border};font-size:12px;line-height:18px;color:${C.mutedSoft};">
        Siffrorna kommer direkt från Tradera och Blocket — samma siffror som marknadsplatserna visar dig som säljare. Tiden vid varje marknadsplats är när de lästes av.<br><br>
        ${
          opt.avregistreraUrl
            ? `Vill du inte få morgonrapporten? <a href="${esc(opt.avregistreraUrl)}" style="color:${C.mutedSoft};">Sluta skicka morgonrapporten</a>.`
            : "Vill du inte få morgonrapporten? Svara på mejlet så slutar vi skicka den."
        }<br><br>
        <span style="color:${C.accent};font-weight:800;">loopa</span> · <a href="https://loopa.nu" style="color:${C.mutedSoft};">loopa.nu</a>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

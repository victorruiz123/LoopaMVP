/**
 * Sessionsvakten: upptäcker att Blocket-sessionen gått ut INNAN en säljare gör det.
 *
 * Sessionen är det som går sönder oftast, och det syns inte förrän någon publicerar: Blocket byter
 * den när BankID slutförs, Schibsted låter den åldras, och servern kan aldrig skaffa en ny själv —
 * inloggningen är passwordless med BankID i en synlig webbläsare, och servern är osynlig. Den enda
 * vägen tillbaka är en människa med en telefon (BLOCKET-PLAN.md, fas B). Ju tidigare den människan
 * får veta, desto färre godkännanden faller i tysthet.
 *
 * Vakten gör det billigaste som finns: en färsk webbläsare, Mina annonser, inget formulär. Utfallet
 * skrivs till halsa.json (blocket.ts) där `planBlocketPublish` läser det, så att Kanallistan i
 * panelen säger "sessionen har gått ut" innan någon trycker. Vid ÖVERGÅNG ok → fel mejlas
 * adminadresserna — en gång, inte var tolfte timme.
 *
 * Beroendena är injicerbara för testerna: det som ska prövas är övergångslogiken, inte Chromium.
 */

import { adminEmails } from "../../admin.js";
import { blocketConfigured, lasHalsa, skrivHalsa, type BlocketHalsa } from "./blocket.js";
import { ensureSession, startBrowser } from "./browser.js";
import { lasMeddelandeLage } from "./meddelandeAtkomst.js";

/**
 * Hur många Blocket-körningar som pågår. En RÄKNARE och inte en flagga: publiceringen väntar inte på
 * låset (den går först), så två körningar kan överlappa — och med en flagga släppte den som slutade
 * först låset åt den som fortfarande körde. Varje `true` paras med ett `false` i en finally.
 */
let upptagen = 0;

/**
 * Sätts av `runBlocketPublish` runt en körning. Vakten startar ingen webbläsare bredvid en
 * publicering: två Chromium på en liten server är ett minnesproblem, och en kontroll mitt i en
 * BankID-väntan kan rotera sessionen under fötterna på roboten.
 */
export function markeraUpptagen(varde: boolean): void {
  upptagen = Math.max(0, upptagen + (varde ? 1 : -1));
}

/** Pågår en Blocket-körning just nu? Prisroboten (pris.ts) frågar innan den startar en egen webbläsare. */
export function arUpptagen(): boolean {
  return upptagen > 0;
}

/** Pågår fler än den egna körningen? Ett långt svep (kanalStatistik.ts) frågar och lämnar plats. */
export function andraKorningar(): number {
  return Math.max(0, upptagen - 1);
}

export type SessionsUtfall = Pick<BlocketHalsa, "ok" | "url" | "fel" | "meddelanden">;

/** Kontrollen själv. Samma väg som en publicering tar först, och inget mer. */
export async function kontrolleraSession(): Promise<SessionsUtfall> {
  const s = await startBrowser();
  try {
    let url: string | null = null;
    await ensureSession(s.page, (_namn, _status, details) => {
      if (details && typeof details.url === "string") url = details.url;
    });
    // Svarsroboten läser meddelandena, och de kan kräva BankID fast sessionen gäller.
    const { kontoId } = await import("./svar.js");
    const konto = await kontoId(s.context).catch(() => null);
    const meddelanden = konto ? await lasMeddelandeLage(s.context, konto) : "okand";
    return { ok: true, url, fel: null, meddelanden };
  } catch (err) {
    return { ok: false, url: s.page.url(), fel: err instanceof Error ? err.message : String(err) };
  } finally {
    await s.browser.close().catch(() => undefined);
  }
}

export interface VaktBeroenden {
  kontroll: () => Promise<SessionsUtfall>;
  las: () => BlocketHalsa | null;
  skriv: (halsa: BlocketHalsa) => void;
  larma: (halsa: BlocketHalsa) => Promise<void>;
  nu: () => Date;
}

const standard: VaktBeroenden = {
  kontroll: kontrolleraSession,
  las: lasHalsa,
  skriv: skrivHalsa,
  larma: mejlaAdmin,
  nu: () => new Date(),
};

/**
 * Ett varv: kontrollera, skriv, larma vid övergång.
 *
 * Larmet går när sessionen just gått ut (förra beskedet var ok) och vid första kontrollen som faller
 * (inget besked fanns). Ett fel som redan är känt larmar inte igen — det är samma fel, och ett
 * mejl var tolfte timme om samma sak lär mottagaren att inte läsa dem. Null = vakten hoppade över
 * varvet för att en publicering pågår.
 */
export async function korBlocketVakt(beroenden: Partial<VaktBeroenden> = {}): Promise<BlocketHalsa | null> {
  const d = { ...standard, ...beroenden };
  if (arUpptagen()) return null;

  const fore = d.las();
  const utfall = await d.kontroll();
  const halsa: BlocketHalsa = { kontrolleradAt: d.nu().toISOString(), ...utfall };
  // Ett "vet inte" skriver inte över det vi visste, annars larmar samma fel igen efter ett nätfel.
  if (halsa.ok && halsa.meddelanden === "okand" && fore?.meddelanden) halsa.meddelanden = fore.meddelanden;
  d.skriv(halsa);

  if (!halsa.ok && (fore === null || fore.ok)) {
    await d.larma(halsa).catch(() => undefined);
  } else if (halsa.ok && halsa.meddelanden === "bankid" && fore?.meddelanden !== "bankid") {
    await d.larma(halsa).catch(() => undefined);
  }
  return halsa;
}

async function mejlaAdmin(halsa: BlocketHalsa): Promise<void> {
  const { sendLetter } = await import("../../efterlysning/notify.js");
  if (halsa.ok) {
    const text = [
      "Blocket kräver BankID för att läsa köparnas meddelanden.",
      "",
      "Annonserna fungerar som vanligt, men du får inga svarsförslag från Blocket förrän du förnyat. Så här:",
      "  Lokalt, i LoopaMVP: npm run blocket:byt-session",
      "  Logga in i fönstret som öppnas och godkänn med BankID. Resten går av sig självt.",
      "",
      "Köpare kan ha skrivit under tiden. Svara dem direkt på Blocket så länge.",
    ].join("\n");
    for (const to of adminEmails()) await sendLetter({ to, subject: "Blocket: BankID krävs för meddelandena", body: text, kind: "blocket" });
    return;
  }
  const body = [
    `Blocket-sessionen gäller inte längre (kontrollerad ${halsa.kontrolleradAt}).`,
    halsa.fel ? `Servern sa: ${halsa.fel}` : "",
    "",
    "Inga annonser läggs ut på Blocket förrän någon loggat in på nytt. Så här:",
    "  Lokalt, i LoopaMVP: npm run blocket:byt-session",
    "  Ett fönster öppnas — logga in med BankID. Sessionen skickas till servern och prövas av sig själv.",
    "",
    "Vakten tystnar av sig själv när den nya sessionen gäller.",
  ].join("\n");
  for (const to of adminEmails()) {
    await sendLetter({ to, subject: "Blocket-sessionen har gått ut", body, kind: "blocket" });
  }
}

/**
 * Startar vakten i serverprocessen. Av när ingen session är konfigurerad, eller när
 * BLOCKET_VAKT_MINUTER är 0. Första kontrollen två minuter efter start — inte direkt, för då
 * konkurrerar Chromium med allt annat servern gör vid uppstart.
 */
export function startBlocketVakt(): void {
  const minuter = Number(process.env.BLOCKET_VAKT_MINUTER ?? 720);
  if (!Number.isFinite(minuter) || minuter <= 0) {
    console.info("[blocket-vakt] avstängd (BLOCKET_VAKT_MINUTER=0)");
    return;
  }
  if (!blocketConfigured()) {
    console.info("[blocket-vakt] ingen Blocket-session konfigurerad — vakten är av");
    return;
  }

  const varv = async () => {
    try {
      const halsa = await korBlocketVakt();
      if (!halsa) return;
      if (halsa.ok && halsa.meddelanden === "bankid") console.warn("[blocket-vakt] sessionen gäller, men meddelandena kräver BankID");
      else if (halsa.ok) console.info(`[blocket-vakt] sessionen gäller (${halsa.url ?? "okänd adress"})`);
      else console.warn(`[blocket-vakt] sessionen gäller INTE — ${halsa.fel ?? "okänt fel"}`);
    } catch (err) {
      console.warn(`[blocket-vakt] kontrollen föll: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  setTimeout(() => void varv(), 2 * 60_000).unref();
  setInterval(() => void varv(), minuter * 60_000).unref();
  console.info(`[blocket-vakt] kontrollerar sessionen var ${minuter}:e minut, första gången om två minuter`);
}

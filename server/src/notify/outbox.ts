/**
 * Utskicket, med två implementationer och ingen leverantör vald.
 *
 * PROJEKTET HAR INGEN E-POSTAVSÄNDARE — varken paket, nyckel eller avsändaradress — och att välja en
 * åt hela produkten är inte den här funktionens beslut. Notiserna får ändå inte vänta på det
 * beslutet, för hela efterlysningen bygger på att vi hör av oss.
 *
 * Därför två adaptrar bakom samma gränssnitt:
 *
 *   file  skriver FÄRDIGRENDERADE brev till /outbox som .txt. Det som ligger där är exakt vad en
 *         mottagare hade fått, vilket gör mappen till verifieringen: går det att läsa breven och se
 *         att siffrorna stämmer, så fungerar utskicket.
 *   none  gör ingenting alls, och säger det. Platsen där en riktig leverantör kopplas in.
 *
 * VALET STYRS AV `EMAIL_PROVIDER`, och förvalet är `file`. Att låtsas skicka hade varit värre än att
 * inte skicka: en bevakning som tyst inte hör av sig är sämre än ingen bevakning.
 *
 * IN-APP-INKORGEN ÄR PRIMÄR KANAL och ligger inte här — den skrivs i efterlysning/notify.ts och når
 * mottagaren oavsett vilken adapter som är vald. Brevet är en påminnelse om inkorgen, inte tvärtom.
 */

import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../jobStore.js";

export interface Letter {
  to: string;
  subject: string;
  /** Ren text. Följer alltid med, och är det som visas där HTML är avslaget. */
  body: string;
  /** Valfri HTML-version av samma brev. Skickas tillsammans med texten (multipart/alternative). */
  html?: string;
  /** Vad brevet gäller. Blir en del av filnamnet, så mappen går att läsa utan att öppna filerna. */
  kind: string;
  /** Extra brevhuvuden, t.ex. List-Unsubscribe. Följer med i gmail och smtp. */
  headers?: Record<string, string>;
}

export interface Sender {
  name: string;
  send(letter: Letter): Promise<void>;
}

const OUTBOX = () => process.env.OUTBOX_DIR?.trim() || path.join(DATA_DIR, "..", "..", "outbox");

/** Mottagaren som den står i filnamnet. Samma tvätt åt båda hållen — se `glomMottagare`. */
function mottagareIFilnamn(to: string): string {
  return to.replace(/[^a-z0-9@._-]/gi, "_").slice(0, 40);
}

/** Ett filnamn som går att sortera och läsa: tid, sort, mottagare. */
function fileNameFor(letter: Letter): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${stamp}__${letter.kind}__${mottagareIFilnamn(letter.to)}.txt`;
}

const fileSender: Sender = {
  name: "file",
  async send(letter) {
    const dir = OUTBOX();
    await mkdir(dir, { recursive: true });
    const text = [
      `Till: ${letter.to}`,
      `Ämne: ${letter.subject}`,
      `Sort: ${letter.kind}`,
      `Skrivet: ${new Date().toISOString()}`,
      "",
      letter.body,
    ].join("\n");
    const fil = fileNameFor(letter);
    await writeFile(path.join(dir, fil), text, "utf-8");
    // HTML-versionen bredvid, så den går att öppna i en webbläsare och se som mottagaren hade sett den.
    if (letter.html) await writeFile(path.join(dir, fil.replace(/\.txt$/, ".html")), letter.html, "utf-8");
  },
};

const noneSender: Sender = {
  name: "none",
  async send(letter) {
    // Säger vad som INTE hände. Ett tyst nej ser ut som ett skickat brev i loggen.
    console.info(`[utskick] ingen leverantör vald — brevet "${letter.subject}" till ${letter.to} skickades inte.`);
  },
};

/**
 * gmail  skickar på riktigt, genom Gmails SMTP med samma konto och applösenord som Tradera-posten
 *        läser inkorgen med (GMAIL_USER / GMAIL_APP_PASSWORD). Avsändaren blir kontot självt.
 *        Det är den första riktiga leverantören, och den valdes för att kontot redan fanns — inte
 *        som ett beslut om hur Loopa ska skicka brev i stor skala. Gmail tillåter några hundra
 *        brev om dagen, vilket räcker för adminens egna notiser.
 */
const gmailSender: Sender = {
  name: "gmail",
  async send(letter) {
    const user = process.env.GMAIL_USER?.trim();
    const pass = process.env.GMAIL_APP_PASSWORD?.trim();
    if (!user || !pass) throw new Error("EMAIL_PROVIDER=gmail kräver GMAIL_USER och GMAIL_APP_PASSWORD.");
    const { createTransport } = await import("nodemailer");
    const transport = createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
    await transport.sendMail({
      from: `Loopa <${user}>`,
      to: letter.to,
      subject: letter.subject,
      text: letter.body,
      ...(letter.html ? { html: letter.html } : {}),
      headers: { ...letter.headers, "X-Loopa-Kind": letter.kind },
    });
  },
};

/**
 * smtp   skickar från Loopas egen adress, info@loopa.nu, genom webbhotellets SMTP (one.com:
 *        SMTP_HOST=send.one.com, SMTP_PORT=465). Avsändaren är SMTP_USER, eller EMAIL_FROM när den är
 *        satt. Servern har haft EMAIL_PROVIDER=smtp sedan 2026-10-08, men stödet låg kvar på en
 *        sidogren — så ALLA brev, kvitton och arbetsordrar med, hamnade i /outbox fram till 2026-11-28.
 *        Ett brev som servern tar emot men vägrar leverera till adressen räknas som fel, inte som skickat.
 */
const smtpSender: Sender = {
  name: "smtp",
  async send(letter) {
    const host = process.env.SMTP_HOST?.trim();
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.trim();
    if (!host || !user || !pass) throw new Error("EMAIL_PROVIDER=smtp kräver SMTP_HOST, SMTP_USER och SMTP_PASS.");
    const port = Number(process.env.SMTP_PORT ?? 465);
    const { createTransport } = await import("nodemailer");
    // 465 är TLS från första byten; 587 börjar okrypterat och uppgraderas med STARTTLS.
    const transport = createTransport({ host, port, secure: port === 465, auth: { user, pass } });
    const svar = await transport.sendMail({
      from: process.env.EMAIL_FROM?.trim() || `Loopa <${user}>`,
      to: letter.to,
      subject: letter.subject,
      text: letter.body,
      ...(letter.html ? { html: letter.html } : {}),
      headers: { ...letter.headers, "X-Loopa-Kind": letter.kind },
    });
    if ((svar.rejected ?? []).length > 0) throw new Error(`SMTP-servern nekade ${letter.to}`);
  },
};

/** Leverantörerna som faktiskt når en mottagare. Startvarningen och Tradera-posten läser den. */
export const RIKTIGA_LEVERANTORER: readonly string[] = ["gmail", "smtp"];

/**
 * Adresser som uppenbart är påhittade: test@…, exempel@…, xxx@…, och exempeldomänerna.
 *
 * VARFÖR. På servern stod tre efterlysningar på xxx@gmail.com och exempel@gmail.com, inlagda för hand
 * vid prov. De är riktiga Gmail-konton som tillhör någon annan — med en riktig leverantör hade en
 * främling fått våra brev fyra gånger om dygnet, och studsar och spamanmälningar sänker one.com-
 * adressens rykte för alla andra brev. Filen och `none` rör ingen, så de släpper igenom allt.
 */
export function arPlatshallare(to: string): boolean {
  const [lokal = "", doman = ""] = to.trim().toLowerCase().split("@");
  if (!doman) return true;
  if (/^(example|exempel)\.(com|se|org|net)$|\.(test|example|invalid|localhost)$|^(test|exempel)\.se$/.test(doman)) return true;
  return /^(x+|test|exempel|example|asdf|abc|foo|noreply|no-reply)$/.test(lokal);
}

/**
 * KUNDBREVSTAKET: en kund får högst ETT brev var fjärde dag, oavsett vad brevet gäller.
 *
 * Beslutat 2026-11-25. Veckans puls, träffnotiserna, tömningsbesked, förnyelse,
 * deadline och förtur räknas ihop per adress — ett brev ur någon av dem stänger för alla de andra i
 * fyra dygn. Taket sitter här, vid avsändaren, och inte i varje funktion: då kan ingen ny brevsort
 * gå förbi det av misstag.
 *
 * UNDANTAGEN är brev som inte är utskick:
 *   - till teamet (robotrapporter, prisärenden, granskning, Tradera-posten, Blocket-vakten),
 *   - kvitton på något kunden själv gjort (köp, frakt, leverans, utbetalning, avbrutet köp),
 *   - prov till en testadress.
 * Lösenordsåterställningen går direkt genom utskick.ts och passerar aldrig här.
 *
 * Avgörs på SORTEN och inte på adressen: en i teamet kan också vara kund (säljare eller köpare), och
 * deras kundbrev ska ha samma tak som alla andras.
 *
 * En okänd sort räknas som kundbrev. Hellre ett tak för mycket på ett nytt adminbrev — det syns i
 * loggen — än ett nytt utskick som tyst skickar varje timme.
 */
const UNDANTAGNA_SORTER = new Set([
  // teamet
  "robothalsa", "pris", "granskning", "blocket", "blocket-borttagning", "blocket-svar", "facebook-svar", "massproductions-larm", "saljare-finns-kvar-svar",
  // en köpare väntar på säljarens svar; saljarFraga.ts har ett eget tak per möbel
  "saljare-finns-kvar",
  // kvitton på kundens egna handlingar
  "kop-bekraftelse", "kop-bokar-frakt", "kop-frakt-bokad", "kop-levererad", "kop-avbrutet",
  "saljare-sald", "saljare-frakt-bokad", "saljare-levererad", "utbetalning",
  // SMS-kvittot när frakten är bokad (butik/notiser.ts). Går genom sms.ts och inte hit, men står
  // här så att sorten är beslutad om den någon gång också blir ett brev.
  "frakt-bokad",
  // Morgonrapporten (statistikBrev.ts) går varje morgon och har egen takt och avregistrering.
  // Undantagen sedan 2026-12-20: med taket hade den bara gått var fjärde dag och stängt för alla
  // andra kundbrev. Den räknas inte heller in i taket, så träffnotiser m.m. går som förut.
  "statistikbrev",
  // prov
  "statistikbrev-prov", "test",
]);
const UNDANTAGNA_PREFIX = ["tradera-", "ops-"];

export function arKundbrev(kind: string): boolean {
  return !UNDANTAGNA_SORTER.has(kind) && !UNDANTAGNA_PREFIX.some((p) => kind.startsWith(p));
}

/** Dagarna mellan två kundbrev. KUNDBREV_DAGAR, förval 4. */
export function kundbrevDagar(): number {
  const n = Number(process.env.KUNDBREV_DAGAR ?? 4);
  return Number.isFinite(n) && n > 0 ? n : 4;
}

/**
 * Sex timmars marginal. Statistikbrevet räknar sina fyra dagar med en timmes slack och svepet går var
 * tredje timme; utan marginalen kunde brevet stoppas av sitt eget förra brev och glida en dag i taget.
 */
const KUNDBREV_MARGINAL_MS = 6 * 3_600_000;

export class KundbrevTaket extends Error {
  constructor(public readonly to: string, public readonly senast: string) {
    super(`${to} fick ett brev ${senast} — högst ett var ${kundbrevDagar()}:e dag`);
    this.name = "KundbrevTaket";
  }
}

const KUNDBREV_FIL = () => process.env.KUNDBREV_FIL?.trim() || path.join(DATA_DIR, "utskick", "kundbrev.json");

async function lasKundbrev(): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(KUNDBREV_FIL(), "utf-8")) as Record<string, string>;
  } catch {
    return {};
  }
}

/**
 * När taket öppnar för adressen igen, om det är stängt just nu. Null = ett kundbrev får gå. Gäller
 * bara de leverantörer som har taket (gmail, smtp); med file och none är svaret alltid null.
 * Läses i förväg av utskick som vill räkna "väntar" för sig, och inte som "föll". Själva spärren
 * sitter kvar i `medKundbrevstak` — det här är bara en titt.
 */
export async function kundbrevVantarTill(to: string, kind: string, nu = new Date()): Promise<string | null> {
  const choice = (process.env.EMAIL_PROVIDER ?? "file").trim().toLowerCase();
  if (!RIKTIGA_LEVERANTORER.includes(choice) || !arKundbrev(kind)) return null;
  const senast = (await lasKundbrev())[to.trim().toLowerCase()];
  if (!senast) return null;
  const oppnar = new Date(senast).getTime() + kundbrevDagar() * 86_400_000 - KUNDBREV_MARGINAL_MS;
  return nu.getTime() < oppnar ? new Date(oppnar).toISOString() : null;
}

/** Ett brev i taget genom taket, så två utskick samma sekund inte båda ser "inget brev än". */
let kundbrevKedja: Promise<unknown> = Promise.resolve();

export function medKundbrevstak(riktig: Sender): Sender {
  return {
    name: riktig.name,
    send(letter) {
      if (!arKundbrev(letter.kind)) return riktig.send(letter);
      const steg = kundbrevKedja.then(async () => {
        const nyckel = letter.to.trim().toLowerCase();
        const logg = await lasKundbrev();
        const senast = logg[nyckel];
        if (senast && Date.now() - new Date(senast).getTime() < kundbrevDagar() * 86_400_000 - KUNDBREV_MARGINAL_MS) {
          console.info(`[utskick] "${letter.subject}" (${letter.kind}) till ${letter.to} väntar — förra brevet gick ${senast}.`);
          throw new KundbrevTaket(letter.to, senast);
        }
        await riktig.send(letter);
        logg[nyckel] = new Date().toISOString();
        const fil = KUNDBREV_FIL();
        await mkdir(path.dirname(fil), { recursive: true });
        await writeFile(`${fil}.${process.pid}.tmp`, JSON.stringify(logg, null, 2), "utf-8");
        await rename(`${fil}.${process.pid}.tmp`, fil);
      });
      kundbrevKedja = steg.catch(() => undefined);
      return steg;
    },
  };
}

function medSparr(riktig: Sender): Sender {
  const medTak = medKundbrevstak(riktig);
  return {
    name: riktig.name,
    async send(letter) {
      if (arPlatshallare(letter.to)) {
        console.warn(`[utskick] ${letter.to} ser påhittad ut — "${letter.subject}" skickades inte.`);
        return;
      }
      await medTak.send(letter);
    },
  };
}

export function sender(): Sender {
  const choice = (process.env.EMAIL_PROVIDER ?? "file").trim().toLowerCase();
  if (choice === "none") return noneSender;
  if (choice === "file") return fileSender;
  if (choice === "gmail") return medSparr(gmailSender);
  if (choice === "smtp") return medSparr(smtpSender);
  /**
   * En okänd leverantör faller till `file` och SÄGER det.
   *
   * Alternativet — att kasta — hade stoppat en pulskörning för en felstavad miljövariabel. Att tyst
   * falla till `none` hade tappat breven. Filen behåller dem och loggen berättar varför.
   */
  console.warn(`[utskick] okänd EMAIL_PROVIDER "${choice}" — skriver till /outbox i stället.`);
  return fileSender;
}

export function outboxDir(): string {
  return OUTBOX();
}

/**
 * Tar bort de sparade breven till en adress ur /outbox. Antalet filer. Se raderaKonto.ts.
 *
 * Bara filleverantören lämnar brev efter sig hos oss; med SMTP ligger de hos mottagaren och inte
 * här, och då finns det inget att ta bort.
 */
export async function glomMottagare(email: string): Promise<number> {
  const slut = `__${mottagareIFilnamn(email)}.txt`.toLowerCase();
  let filer: string[];
  try {
    filer = await readdir(OUTBOX());
  } catch {
    return 0;
  }
  const deras = filer.filter((f) => f.toLowerCase().endsWith(slut));
  for (const f of deras) await rm(path.join(OUTBOX(), f), { force: true });
  return deras.length;
}

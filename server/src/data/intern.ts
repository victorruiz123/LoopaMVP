/**
 * Vår egen trafik, och trafik som inte är människor: det som inte ska räknas.
 *
 * VARFÖR DEN HÄR FILEN FINNS. Fram till nu räknades bara ADMINENS inloggade besök bort. En
 * genomgång av vecka 48 (2026) visade att det var en liten del av problemet: grundarna surfar
 * nästan alltid utloggade, och då såg deras tester ut som vanliga besökare. Lägg till en våg på
 * 22 besök på 90 sekunder från något som inte var en människa, och ungefär en tredjedel av veckans
 * "besök" var vi själva eller maskiner.
 *
 * TRE LAGER, i den ordning de är säkrast:
 *
 * 1. Interna KONTON (`isInternEmail`): adminerna plus INTERN_EMAILS i .env — grundarnas övriga
 *    konton, testkonton, familjen. Räknas bort överallt där adminerna redan räknades bort.
 * 2. Interna ENHETER: webbläsaren bär en flagga (web/src/lib/intern.ts) och skickar då ingen
 *    mätning alls. Den sätts när ett internt konto loggar in, eller med ?intern=1 i adressen.
 * 3. MÖNSTER (`uteslutnaSessioner`), för det som slinker igenom de två första:
 *    - en VÅG: minst åtta besök som börjar inom två minuter och vart och ett är en sida eller
 *      ingen, och högst fem sekunder långt. Ingen kampanj ger det; en maskin gör det.
 *    - en KLUNGA: minst tre utloggade besök från samma sorts enhet (dator/mobil + plattform) med
 *      högst tio minuter mellan starterna. Det är hur ett test ser ut: ladda om, börja om, igen.
 *
 * PRISET FÖR KLUNGAN, sagt rakt ut: en riktig besökare som börjar om tre gånger på tio minuter
 * räknas också bort. Det valdes medvetet (beslut 2026-11-28) — en siffra som är för låg är bättre
 * än en som räknar oss själva som efterfrågan. En klunga där någon var inloggad som ett icke-internt
 * konto behålls, för då vet vi vem det var.
 */

import { internEmails, isInternEmail } from "../admin.js";
import { allaBesok, type Besok } from "./besok.js";
import { allaSessioner, type FlodesSession } from "./flode.js";

export { internEmails, isInternEmail };

/** Det ett konto behöver bära för att kunna räknas bort. Formen `listAccounts` redan lämnar. */
export function raknasInte(k: { isAdmin: boolean; isIntern?: boolean }): boolean {
  return k.isAdmin || !!k.isIntern;
}

const VAG_FONSTER_MS = 2 * 60 * 1000;
const VAG_MINST = 8;
const VAG_MAX_LANGD_MS = 5 * 1000;
const KLUNGA_GLAPP_MS = 10 * 60 * 1000;
const KLUNGA_MINST = 3;

const ms = (iso: string) => new Date(iso).getTime();

/**
 * Sessionerna som mönstren säger inte är riktiga besökare.
 *
 * REN FUNKTION, så att testerna kan mata den. `floden` behövs bara för plattformen: besöket vet
 * om det är en dator eller en mobil, flödet vet om det är en iPhone eller en Windows-dator.
 */
export function uteslutnaSessioner(besok: Besok[], floden: FlodesSession[]): Set<string> {
  const ut = new Set<string>();
  const plattform = new Map(floden.map((f) => [f.sess, f.plattform]));
  const iTid = [...besok].sort((a, b) => ms(a.start) - ms(b.start));

  // ── Vågen ────────────────────────────────────────────────────────────────
  const tunna = iTid.filter((b) => b.sidor.length <= 1 && ms(b.slut) - ms(b.start) <= VAG_MAX_LANGD_MS);
  let fran = 0;
  for (let till = 0; till < tunna.length; till += 1) {
    while (ms(tunna[till].start) - ms(tunna[fran].start) > VAG_FONSTER_MS) fran += 1;
    if (till - fran + 1 >= VAG_MINST) for (let i = fran; i <= till; i += 1) ut.add(tunna[i].sess);
  }

  // ── Klungan ──────────────────────────────────────────────────────────────
  const perEnhet = new Map<string, Besok[]>();
  for (const b of iTid) {
    if (ut.has(b.sess)) continue;
    const nyckel = `${b.enhet ?? "?"}|${plattform.get(b.sess) ?? "?"}`;
    const lista = perEnhet.get(nyckel) ?? [];
    lista.push(b);
    perEnhet.set(nyckel, lista);
  }
  for (const lista of perEnhet.values()) {
    let klunga: Besok[] = [];
    const avsluta = () => {
      if (klunga.length >= KLUNGA_MINST && !klunga.some((b) => b.uid)) for (const b of klunga) ut.add(b.sess);
      klunga = [];
    };
    for (const b of lista) {
      const forra = klunga[klunga.length - 1];
      if (forra && ms(b.start) - ms(forra.start) > KLUNGA_GLAPP_MS) avsluta();
      klunga.push(b);
    }
    avsluta();
  }
  return ut;
}

/**
 * Besöken och flödena med mönstren bortrensade. Det panelens vägar läser.
 *
 * Kontona rensas inte här — de rensas där adminerna alltid rensats, med `raknasInte` — eftersom
 * listan över konton kommer från en annan tjänst och inte ska behöva hämtas för varje mätning.
 */
export async function renaData(): Promise<{ besok: Besok[]; floden: FlodesSession[] }> {
  const [besok, floden] = await Promise.all([allaBesok(), allaSessioner()]);
  const bort = uteslutnaSessioner(besok, floden);
  return {
    besok: besok.filter((b) => !bort.has(b.sess)),
    floden: floden.filter((f) => !bort.has(f.sess)),
  };
}

export async function renaBesok(): Promise<Besok[]> {
  return (await renaData()).besok;
}

export async function renaSessioner(): Promise<FlodesSession[]> {
  return (await renaData()).floden;
}

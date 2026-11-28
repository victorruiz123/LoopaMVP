/**
 * Den här webbläsaren är vår: mät den inte.
 *
 * VARFÖR. Grundarna surfar mest utloggade, och då såg deras tester ut som vanliga besökare (se
 * server/src/data/intern.ts). En flagga i webbläsaren stoppar mätningen innan något skickas, så att
 * vår egen trafik aldrig hamnar i datan alls.
 *
 * FLAGGAN SÄTTS PÅ TVÅ SÄTT:
 * - av sig själv när ett internt konto (admin eller INTERN_EMAILS) loggar in, se App.tsx;
 * - för hand med ?intern=1 i adressen, för en telefon där ingen av oss loggar in. ?intern=0 tar bort
 *   den.
 *
 * Det här är det enda besöksmätningen lagrar i localStorage, och bara på våra egna enheter.
 * Besökarna får fortfarande ingenting sparat, se lib/besok.ts.
 */

const NYCKEL = "loopa:intern";

export function arIntern(): boolean {
  try {
    return localStorage.getItem(NYCKEL) === "1";
  } catch {
    return false;
  }
}

export function markeraIntern(pa: boolean): void {
  try {
    if (pa) localStorage.setItem(NYCKEL, "1");
    else localStorage.removeItem(NYCKEL);
  } catch {
    // Privat fönster eller blockerad lagring: då mäts den här fliken, och servern rensar efteråt.
  }
}

/** Läser ?intern=1 / ?intern=0 och städar bort den ur adressen. Anropas före första mätningen. */
export function fangaInternFlagga(): void {
  try {
    const url = new URL(window.location.href);
    const v = url.searchParams.get("intern");
    if (v === null) return;
    markeraIntern(v === "1");
    url.searchParams.delete("intern");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  } catch {
    // Ingen adress att läsa.
  }
}

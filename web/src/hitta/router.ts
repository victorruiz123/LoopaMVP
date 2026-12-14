/**
 * Köpsökningens adress: `/hitta`. Appen har ingen router, så App.tsx väljer vy på adressen (som för /butik och /kop).
 * Sidan har en enda vy, därför bara en kontroll och ingen tolkning.
 */
export function isHittaPath(pathname: string): boolean {
  return pathname === "/hitta" || pathname.startsWith("/hitta/");
}

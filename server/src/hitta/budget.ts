/**
 * Det hårda taket för vad köpsökningen får kosta i AI.
 *
 * VARFÖR EN EGEN BOK. Googles spärr i AI Studio är experimentell och verkar med ungefär tio minuters
 * fördröjning (se cost/ledger.ts), och gäller hela projektet. Under testperioden är pengarna slut efter
 * ett par hundra kronor, så taket ska hålla i vår egen kod och överleva en omstart — därför en fil.
 *
 * ORDNINGEN ÄR HELA SKYDDET: `assertCanSpend` anropas FÖRE varje betalt steg med en uppskattning, och
 * `record` skriver in det verkliga beloppet efteråt. Är taket nått kastas `BudgetExceeded` och inget
 * betalt anrop görs. Det finns ingen "bara en gång till".
 *
 * Förvalet är 100 kr (`HITTA_BUDGET_SEK`). Höjs det ska det vara ett medvetet beslut, inte en miljövariabel
 * någon glömt att ta bort.
 */

import fs from "node:fs";
import path from "node:path";
import { USD_SEK } from "../cost/ledger.js";

export class BudgetExceeded extends Error {
  constructor(public spentSek: number, public budgetSek: number, public wantedSek: number) {
    super(
      `Testbudgeten är slut: ${spentSek.toFixed(2)} kr av ${budgetSek} kr är använda och nästa steg skulle kosta ca ${wantedSek.toFixed(2)} kr till. Inget betalt anrop gjordes.`,
    );
    this.name = "BudgetExceeded";
  }
}

interface Entry {
  at: string;
  label: string;
  sek: number;
}

interface Book {
  entries: Entry[];
}

export function dataDir(): string {
  return process.env.HITTA_DATA_DIR || path.resolve(import.meta.dirname, "..", "..", "data", "hitta");
}

const bookPath = () => path.join(dataDir(), "budget.json");

export const budgetSek = (): number => {
  const n = Number(process.env.HITTA_BUDGET_SEK);
  return Number.isFinite(n) && n > 0 ? n : 100;
};

function read(): Book {
  try {
    return JSON.parse(fs.readFileSync(bookPath(), "utf8")) as Book;
  } catch {
    return { entries: [] };
  }
}

export function spentSek(): number {
  return read().entries.reduce((sum, e) => sum + e.sek, 0);
}

export function remainingSek(): number {
  return Math.max(0, budgetSek() - spentSek());
}

/** Kastar om uppskattningen inte ryms. Anropas före varje betalt steg. */
export function assertCanSpend(estimateSek: number): void {
  const spent = spentSek();
  if (spent + estimateSek > budgetSek()) throw new BudgetExceeded(spent, budgetSek(), estimateSek);
}

/** Skriver in vad ett anrop faktiskt kostade. Ett som föll kostar ändå, och ska också skrivas in. */
export function record(label: string, usd: number): number {
  const sek = usd * USD_SEK;
  const book = read();
  book.entries.push({ at: new Date().toISOString(), label, sek });
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(bookPath(), JSON.stringify(book, null, 2));
  return sek;
}

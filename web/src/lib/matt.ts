import type { ListingAttribute } from "../types";
import { classifyAttribute, DIMENSION_LABELS, DIMENSION_ORDER } from "./attributeKinds";

/**
 * Vad som står under "Måtten" och vad som står under "Specifikationer".
 *
 * ALLA MÅTT UNDER MÅTTEN, inga bland specifikationerna. Skärmen delade förut efter en lista på fem etiketter (längd, bredd, djup, höjd, sitthöjd), så
 * ett mått med något annat namn — armstödshöjd, sittdjup, rygghöjd — hamnade bredvid material och färg. Nu avgör `classifyAttribute` (samma regler
 * som servern, se attributeKinds.ts): en rad är ett mått om den är ett längdmått, oavsett vad den heter. Vikt och maxbelastning är uppgifter om produkten,
 * inte mått, och står kvar bland specifikationerna.
 *
 * Måtten visas i den ordning en möbel mäts (övergripande först, sedan sittmått, sedan delmått), inte i den ordning källan råkade lista dem.
 */
export interface MattRad {
  /** Radens synliga namn. Känd måttyp: det svenska standardnamnet ("Armstödshöjd"), annars radens egen etikett. */
  label: string;
  attr: ListingAttribute;
}

/** Radens värde som säljaren läser det: en uppskattning står ALLTID med "ca", även när källan inte skrev det. */
export function visaMatt(a: ListingAttribute): string {
  const v = a.value.trim();
  if (a.estimated && !/^(ca\.?|cirka|~|≈)\s*/i.test(v)) return `ca ${v}`;
  return v;
}

export function delaUpp(attributes: ListingAttribute[]): { matt: MattRad[]; ovrigt: ListingAttribute[] } {
  const matt: Array<MattRad & { ordning: number; typ: string | null }> = [];
  const ovrigt: ListingAttribute[] = [];
  for (const a of attributes) {
    const k = classifyAttribute(a);
    if (k.kind !== "dimension") {
      ovrigt.push(a);
      continue;
    }
    const typ = k.type ?? null;
    const standard = typ ? DIMENSION_LABELS[typ] : undefined;
    const i = typ ? DIMENSION_ORDER.indexOf(typ) : -1;
    matt.push({ label: standard ?? a.label.trim(), attr: a, ordning: i < 0 ? DIMENSION_ORDER.length : i, typ: standard ? typ : null });
  }
  // Samma kända mått två gånger (en belagd rad och en uppskattad, eller två källor): den belagda först, och bara en av dem.
  const sedd = new Set<string>();
  const unika = [...matt]
    .sort((x, y) => Number(!!x.attr.estimated) - Number(!!y.attr.estimated))
    .filter((r) => {
      if (!r.typ) return true;
      if (sedd.has(r.typ)) return false;
      sedd.add(r.typ);
      return true;
    });
  // Stabil sortering: lika ordning behåller källans ordning.
  const index = new Map(matt.map((r, n) => [r, n]));
  unika.sort((x, y) => x.ordning - y.ordning || (index.get(x) ?? 0) - (index.get(y) ?? 0));
  return { matt: unika.map(({ label, attr }) => ({ label, attr })), ovrigt };
}

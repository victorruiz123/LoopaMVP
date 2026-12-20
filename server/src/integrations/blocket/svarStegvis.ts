/**
 * Svar till köpare, steg för steg — för en liten öppen modell på servern. Alla köparsvar (Blocket och
 * Facebook) skrivs här; svar.ts har ingen annan väg.
 *
 * VARFÖR STEGVIS. Uppmätt 2026-12-01 på samma två köpare som Gemini svarade bra på: de små modellerna
 * som får plats på servern (Qwen3.5 4B, Gemma 3 4B) bröt mot reglerna när de fick skriva fritt. Gemma 3
 * HITTADE PÅ att bordet inte gick att förlänga — annonsen säger ingenting om det. Qwen skrev "jag har
 * kollat upp" om något som inte var gjort. Båda hälsade med köparens namn trots förbud.
 *
 * Så modellen får göra det små modeller är bra på, och koden resten:
 *
 *   1. ANALYS (modell)    Vad vill köparen? Typ, köparens frågor, och för varje fråga den mening i
 *                         annonsen som besvarar den — ORDAGRANT citerad, eller tom.
 *   2. BELÄGG (kod)       Varje citat måste stå i annonstexten. Ett citat som inte gör det stryks, och
 *                         frågan räknas som obesvarad. Här dör påhittade fakta.
 *   3. SVAR (mall/modell) "Finns kvar", bud, köp och såld har fasta svar med pris ur jobbet. En fråga med
 *                         belägg formuleras av modellen ur BARA det citatet. En fråga utan belägg får
 *                         "det står inte i annonsen — jag kollar upp det" och går till en människa.
 *   4. SLUTKONTROLL (kod) Hälsningen skrivs av koden (aldrig med namn), modellens egna hälsningar och
 *                         signaturer tvättas bort, och svar.ts kör sina kontroller av pris och kontakt.
 *
 * Ett fel i steg 1 kan alltså bara ge fel mall eller en fråga till en människa — aldrig ett påhittat
 * faktum eller ett pris som inte står i annonsen.
 */

import type { AiSvar, Fakta, Svarstyp, TradRad } from "./svar.js";

/** Ett modellanrop som svarar med JSON enligt schemat. Injicerbart, så kedjan går att testa utan modell. */
export type JsonAnrop = <T>(system: string, user: string, schema: object) => Promise<T>;

export const ANALYSTYPER = ["finns_kvar", "fraga", "bud", "kop", "tack_eller_avslut", "bedrageri", "ovrigt"] as const;
type Analystyp = (typeof ANALYSTYPER)[number];

export interface Analys {
  typ: Analystyp;
  fragor: Array<{ fraga: string; citat: string }>;
}

const ANALYS_SYSTEM = `Du analyserar en köpares meddelande om en möbel på Blocket. Du skriver INGET svar.

typ — välj EN:
- finns_kvar: köparen frågar bara om möbeln finns kvar / är till salu / är intresserad.
- fraga: köparen frågar något om möbeln, måtten, skicket, hämtning, leverans, frakt eller betalning.
- bud: köparen föreslår ett lägre pris eller frågar om priset kan sänkas.
- kop: köparen säger att hen vill köpa den nu.
- tack_eller_avslut: köparen bara tackar, hälsar eller avslutar.
- bedrageri: betalning via länk, okänd fraktfirma, ber om e-post/telefon/kod, eller annat misstänkt.
- ovrigt: allt annat.

fragor — varje enskild fråga köparen ställer (tom lista om inga). För varje fråga: "citat" = den mening
ur ANNONSEN som besvarar frågan, kopierad ORDAGRANT tecken för tecken. Besvarar ingen mening frågan:
citat = "". Gissa aldrig och skriv aldrig om meningen.

EXEMPEL
Annons: "Bredd: 200 cm ... Hämtas i Solna eller fraktas för 600 kr."
Köpare: "Hej! Finns den kvar?"
→ {"typ":"finns_kvar","fragor":[]}

Köpare: "Hur bred är den, och kan ni leverera?"
→ {"typ":"fraga","fragor":[{"fraga":"Hur bred är den?","citat":"Bredd: 200 cm"},{"fraga":"Kan ni leverera?","citat":"Hämtas i Solna eller fraktas för 600 kr."}]}

Köpare: "Följer det med stolar?"
→ {"typ":"fraga","fragor":[{"fraga":"Följer det med stolar?","citat":""}]}

Köpare: "Tar du 800 kr?"
→ {"typ":"bud","fragor":[]}`;

const ANALYS_SCHEMA = {
  type: "object",
  properties: {
    typ: { type: "string", enum: [...ANALYSTYPER] },
    fragor: {
      type: "array",
      items: {
        type: "object",
        properties: { fraga: { type: "string" }, citat: { type: "string" } },
        required: ["fraga", "citat"],
      },
    },
  },
  required: ["typ", "fragor"],
};

const FORMULERA_SYSTEM = `Du är säljaren av en begagnad möbel på Blocket och svarar en köpare på svenska.
Du får EN fråga från köparen och en mening ur annonsen som besvarar den.
Skriv EN kort, vänlig mening i hel svenska som besvarar frågan med BARA uppgiften i meningen.
Kopiera inte meningen rakt av — svara som en människa. Lägg aldrig till något som inte står i meningen.
Ingen hälsning, inget namn, ingen signatur, inga emojis.

EXEMPEL
Fråga: "Hur bred är den?" Mening: "Bredd: 200 cm"
→ {"svar":"Den är 200 cm bred."}
Fråga: "Kan ni leverera?" Mening: "Hämtas i Solna eller fraktas för 600 kr."
→ {"svar":"Ja, vi kan frakta den för 600 kr, eller så hämtar du den själv i Solna."}
Fråga: "Är den hel?" Mening: "Granskningen hittade inga synliga skador."
→ {"svar":"Ja, vi har inte hittat några synliga skador på den."}`;

const FORMULERA_SCHEMA = {
  type: "object",
  properties: { svar: { type: "string" } },
  required: ["svar"],
};

/** Jämförbar form: gemener, ett mellanslag, utan punktlistetecken och citattecken. */
export function normalisera(s: string): string {
  return s
    .toLowerCase()
    .replace(/[•·\-–—"“”'’«»*]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[.!?:;,\s]+$/g, "")
    .trim();
}

/** Står citatet i annonsen? Minst 6 tecken, så att "ja" eller "cm" aldrig räknas som belägg. */
export function harBelagg(citat: string, annons: string): boolean {
  const c = normalisera(citat);
  return c.length >= 6 && normalisera(annons).includes(c);
}

/** "1 660" — tusental med hårt mellanslag, som Blocket skriver. */
export function kronor(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** Bort med modellens egna hälsningar, namn och signaturer; koden skriver hälsningen. */
export function tvatta(s: string): string {
  const t = s
    // Hälsningen slutar vid första kommatecken/utropstecken/punkt, högst 30 tecken in ("Hej Jeanette,").
    .replace(/^\s*(hej|hejsan|hallå|tjena|god dag)\b[^,.!?\n]{0,30}[,!.]?\s*/i, "")
    .replace(/\n*\s*(mvh|med vänliga hälsningar|hälsningar|vänliga hälsningar)\b[\s\S]*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const OBESVARAD = "Det står tyvärr inte i annonsen, så jag kollar upp det och återkommer.";

export interface StegvisUtfall extends AiSvar {
  analys: Analys;
}

export async function skrivStegvis(fakta: Fakta, trad: TradRad[], anropa: JsonAnrop): Promise<StegvisUtfall> {
  const annons = `${fakta.rubrik}\n${fakta.beskrivning}`;
  const pris = fakta.annonsprisSek === null ? null : `${kronor(fakta.annonsprisSek)} kr`;
  // Köparens meddelanden sedan vårt senaste svar — det vi redan svarat på ska inte besvaras igen ("Ja, den
  // finns kvar!" upprepades när köparen ställde en ny fråga efter vårt svar, uppmätt 2026-12-02).
  const sedanVart = trad.slice(trad.map((r) => r.fran).lastIndexOf("vi") + 1).filter((r) => r.fran === "kopare");
  const senaste = (sedanVart.length ? sedanVart : trad.filter((r) => r.fran === "kopare")).slice(-3).map((r) => r.text).join("\n");
  const tidigare = trad.slice(-8, -1).map((r) => `${r.fran === "vi" ? "Säljaren" : "Köparen"}: ${r.text}`).join("\n");

  // ── 1. Analys ──
  const analys = await anropa<Analys>(
    ANALYS_SYSTEM,
    [
      "=== ANNONSEN ===",
      annons,
      "",
      tidigare ? `=== TIDIGARE I KONVERSATIONEN ===\n${tidigare}\n` : "",
      "=== KÖPARENS SENASTE MEDDELANDE ===",
      senaste,
    ].join("\n"),
    ANALYS_SCHEMA,
  );
  const typ: Analystyp = ANALYSTYPER.includes(analys.typ) ? analys.typ : "ovrigt";
  // "Finns den kvar?" besvaras av mallen nedan, aldrig som en fråga som behöver belägg.
  const omKvar = (t: string) => /\b(kvar|till salu|tillgänglig|såld)\b/i.test(t);
  const fragor = (analys.fragor ?? []).filter((f) => f?.fraga?.trim() && !omKvar(f.fraga));

  // ── 2. Belägg ──
  const medBelagg = fragor.filter((f) => harBelagg(f.citat ?? "", annons));
  const utanBelagg = fragor.filter((f) => !harBelagg(f.citat ?? "", annons));

  const ut = (svar: string, svarstyp: Svarstyp, behoverManniska: boolean, motivering: string): StegvisUtfall => ({
    svar: svar.trim(),
    typ: svarstyp,
    behoverManniska,
    motivering,
    analys: { typ, fragor },
  });

  // ── 3. Svar ──
  if (fakta.annonsStatus) {
    return ut("Hej! Tack för att du hör av dig, men den är tyvärr inte längre till salu.", "finns_kvar", true, `Annonsen har status "${fakta.annonsStatus}".`);
  }
  if (typ === "bedrageri") return ut("", "bedrageri", true, "Meddelandet ser ut som ett bedrägeriförsök.");
  if (typ === "tack_eller_avslut" && !fragor.length) return ut("", "tack_eller_avslut", false, "Köparen tackade eller avslutade.");
  if (typ === "bud") return ut("Hej! Tack för budet, jag återkommer så snart jag kan.", "bud", true, "Bud — priset bestäms av en människa.");
  if (typ === "kop") return ut("Hej! Vad roligt! Jag återkommer strax med hur vi gör med betalning och leverans.", "kop", true, "Köparen vill köpa — nästa steg tas av en människa.");

  const delar: string[] = [];
  if (typ === "finns_kvar" || omKvar(senaste)) {
    delar.push(`Ja, den finns kvar!${pris ? ` Priset är ${pris}${fakta.hemleverans ? " och hemleverans ingår" : ""}.` : ""}`);
  }
  if (medBelagg.length) {
    // Ett anrop per fråga: en liten modell som får flera på en gång slår ihop dem, tappar någon, eller
    // kopierar bara citaten (uppmätt 2026-12-01). Ett tomt svar gör just den frågan obesvarad.
    for (const f of medBelagg) {
      const r = await anropa<{ svar: string }>(FORMULERA_SYSTEM, `Fråga: "${f.fraga}" Mening: "${f.citat}"`, FORMULERA_SCHEMA);
      const text = tvatta(String(r?.svar ?? ""));
      if (text) delar.push(/[.!?]$/.test(text) ? text : `${text}.`);
      else utanBelagg.push(f);
    }
  }
  if (utanBelagg.length) delar.push(OBESVARAD);

  if (!delar.length) return ut("", "ovrigt", true, "Meddelandet gick inte att placera — läs själv.");
  const svarstyp: Svarstyp = typ === "finns_kvar" && !fragor.length ? "finns_kvar" : "fraga_om_mobeln";
  const manniska = utanBelagg.length > 0 || typ === "ovrigt";
  const motivering = [
    medBelagg.length ? `Besvarat ur annonsen: ${medBelagg.map((f) => `"${f.citat}"`).join(", ")}.` : "",
    utanBelagg.length ? `Står inte i annonsen: ${utanBelagg.map((f) => `"${f.fraga}"`).join(", ")}.` : "",
    typ === "finns_kvar" && !fragor.length ? "Köparen frågar om möbeln finns kvar; annonsen är aktiv." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return ut(`Hej! ${delar.join(" ")}`, svarstyp, manniska, motivering);
}

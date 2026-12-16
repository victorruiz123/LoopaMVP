import { useId } from "react";
import { useT } from "../lib/i18n";
import { LOOPA_FEE_CAP_SEK, LOOPA_PERCENT } from "../lib/fees";
import { formatSek } from "../lib/price";
import MobelParad from "./MobelParad";

/**
 * Startsidans nya delar (redesign 2026-12). Allt här är utsmyckning eller upprepning av löften som
 * redan står i appen — ingen ny funktion, inga nya påståenden. Texterna är hämtade ur de godkända
 * formuleringarna i marketing/creative-studio/knowledge/02-product-and-claims.md:
 *
 *   - "Fota möbeln – Loopa gör resten."   (fota, aldrig filma)
 *   - "Du möter aldrig köparen."
 *   - "Aktiva i hela Sverige."            (bandet; leveransområdet står kvar där det är ett löfte: Butik och köpflödet)
 *   - "20 %, högst 1 000 kr. Säljs den inte kostar det inget."
 *
 * Inga priser, inga tider, inga siffror om försäljning. "SÅLD"-märket är en bild av ett utfall, inte
 * ett påstående om hur snabbt eller för hur mycket.
 */

/** Stämpeln: en cirkeltext som snurrar långsamt, med de två löftena som avgör för tvekande. */
export function Stamp() {
  const t = useT();
  const id = useId().replace(/:/g, "");
  // Texten upprepas så att den fyller hela cirkeln; skiljetecknet är en liten ruta, inte en punkt.
  const a = t("Du möter aldrig köparen");
  const b = t("Säljs den inte kostar det inget");
  const rad = `${a} ✦ ${b} ✦ `;
  // Cirkeln är 477 enheter runt; texten krymps så att den alltid får plats på ett varv, på alla språk.
  const storlek = Math.min(16, 462 / (rad.length * 0.52));
  return (
    <div className="stamp" aria-hidden="true">
      <svg viewBox="0 0 200 200" className="stamp-svg">
        <defs>
          <path id={`${id}c`} d="M 100,100 m -76,0 a 76,76 0 1,1 152,0 a 76,76 0 1,1 -152,0" />
        </defs>
        <circle cx="100" cy="100" r="98" className="stamp-bg" />
        <circle cx="100" cy="100" r="58" className="stamp-ring" />
        <text className="stamp-text" style={{ fontSize: storlek }}>
          <textPath href={`#${id}c`} startOffset="0" textLength="470" lengthAdjust="spacing">
            {rad}
          </textPath>
        </text>
      </svg>
      {/* Mitten: loopen. Står still medan texten går runt den. */}
      <svg viewBox="0 0 48 48" className="stamp-mitt">
        <path
          d="M10 29c0-8 6-14 14-14 6 0 10 3 10 8s-4 8-8 8-7-3-7-7c0-5 5-9 11-9 8 0 13 5 13 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="3.4"
          strokeLinecap="round"
        />
        <path d="M40 20l4 7-8 1" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

/**
 * Det orange kloten med möblerna på. "Loop" gjord synlig: Loopa tar möblerna ur ditt hem, runt
 * kretsloppet, och ut till någon som vill ha dem. SÅLD-märket slås på soffan en gång när sidan
 * laddas — sidans enda orkestrerade ögonblick.
 */
export function HeroScen() {
  const t = useT();
  return (
    <div className="hero-scen">
      <div className="hero-orb" aria-hidden="true" />
      <div className="hero-orb-ring" aria-hidden="true" />
      <MobelParad />
      <span className="sald-klistermarke" aria-hidden="true">
        {t("SÅLD")}
      </span>
      <Stamp />
    </div>
  );
}

function Stjarna() {
  return (
    <svg className="band-stjarna" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 1l2.6 7.4L22 11l-7.4 2.6L12 21l-2.6-7.4L2 11l7.4-2.6z" fill="currentColor" />
    </svg>
  );
}

/** Rullande bandet mellan hero och stegen. Dekor: samma fyra löften som står i klartext längre ned. */
export function Band() {
  const t = useT();
  const rader = [
    t("Fota möbeln"),
    t("Loopa gör resten"),
    t("Du möter aldrig köparen"),
    t("{procent} %, högst {tak}", { procent: LOOPA_PERCENT, tak: formatSek(LOOPA_FEE_CAP_SEK) }),
    t("Aktiva i hela Sverige"),
  ];
  // Två identiska hälften — animationen flyttar 50 %, så skarven syns aldrig.
  const halva = (nyckel: string, dold: boolean) => (
    <ul className="band-lista" key={nyckel} aria-hidden={dold || undefined}>
      {rader.map((r) => (
        <li key={r}>
          <span>{r}</span>
          <Stjarna />
        </li>
      ))}
    </ul>
  );
  return (
    <div className="band" role="presentation">
      <div className="band-skena">
        {halva("a", false)}
        {halva("b", true)}
      </div>
    </div>
  );
}

function IkonKamera() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className="steg-ikon">
      <rect x="6" y="18" width="52" height="36" rx="9" fill="none" stroke="currentColor" strokeWidth="4" />
      <path d="M22 18l4-8h12l4 8" fill="none" stroke="currentColor" strokeWidth="4" strokeLinejoin="round" />
      <circle cx="32" cy="36" r="10" fill="none" stroke="currentColor" strokeWidth="4" />
      <circle cx="49" cy="26" r="2.4" fill="currentColor" />
    </svg>
  );
}
function IkonAnnons() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className="steg-ikon">
      <path d="M8 8h26l22 22-26 26L8 34z" fill="none" stroke="currentColor" strokeWidth="4" strokeLinejoin="round" />
      <circle cx="22" cy="22" r="4" fill="currentColor" />
      <path d="M40 8l4 6M52 18l6 4M46 4l1 7" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}
function IkonSald() {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className="steg-ikon">
      <path d="M8 38l16-16 10 8 14-14" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M40 16h8v8" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="8" y="44" width="48" height="12" rx="6" fill="none" stroke="currentColor" strokeWidth="4" />
      <circle cx="20" cy="50" r="2.4" fill="currentColor" />
    </svg>
  );
}

/**
 * Tre steg. Numreringen är på riktigt här: det ÄR en följd — man kan inte få annonsen före bilderna
 * eller betalt före försäljningen.
 */
export function Steg() {
  const t = useT();
  const steg = [
    {
      nr: 1,
      klass: "steg-sol",
      ikon: <IkonKamera />,
      rubrik: t("Fota möbeln"),
      text: t("Några bilder i vår guide, minst fem. Med kameran eller från rullen."),
    },
    {
      nr: 2,
      klass: "steg-kol",
      ikon: <IkonAnnons />,
      rubrik: t("Loopa gör annonsen"),
      text: t("AI känner igen modellen, bedömer skicket och föreslår ett pris. Du godkänner."),
    },
    {
      nr: 3,
      klass: "steg-tegel",
      ikon: <IkonSald />,
      rubrik: t("Vi säljer, du får betalt"),
      text: t("Loopa sköter annonsen och köparna. Du får betalt när den säljs och Loopa fraktar möbeln!"),
    },
  ];
  return (
    <section className="home-steg" data-matt="salj_steg" aria-labelledby="steg-rubrik">
      <div className="home-wrap">
        <h2 id="steg-rubrik" className="home-steg-rubrik">
          {t("Så säljer du")}
        </h2>
        <ol className="steg-lista">
          {steg.map((s) => (
            <li key={s.nr} className={`steg-kort ${s.klass}`}>
              <span className="steg-nr" aria-hidden="true">
                {s.nr}
              </span>
              {s.ikon}
              <h3 className="steg-rubrik">{s.rubrik}</h3>
              <p className="steg-text">{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

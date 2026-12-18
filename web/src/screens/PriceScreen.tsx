import { useEffect, useRef } from "react";
import type { ConditionJob, FurnitureIdentity, PriceEstimate } from "../types";
import { useJobPoll } from "../lib/useJobPoll";
import { formatSek, variantLabel } from "../lib/price";
import { WEEKLY_DROP, roundToRung } from "../lib/priceLadder";
import { ChevronRight } from "../components/icons";
import BrandAvatar from "../components/BrandAvatar";
import FlowSteps from "../components/FlowSteps";
import PriceLadderPicker from "../components/PriceLadderPicker";
import ManuellPrisplan from "../components/ManuellPrisplan";
import { usePageTitle } from "../lib/pageTitle";
import { useT } from "../lib/i18n";

/**
 * Priset först, skicket sedan.
 *
 * De två halvorna beror inte på varandra: prismotorn söker på märke och modell, skickmotorn tittar på
 * bildrutorna. Att visa dem tillsammans betydde att den snabba halvan väntade in den långsamma. Nu
 * startar prisfrågan när säljaren lämnar startsidan och besiktningen när filmen är klar, och det som
 * blir färdigt först är också det som visas först.
 *
 * SKÄRMEN ÄR INTE LÄNGRE ETT STEG I SÄLJARFLÖDET (2026-12-17). Priset och prisspannet ligger på granskningssidan
 * (ReviewScreen), som använder `PrisSektion` härifrån. Skärmen finns kvar för den som öppnar den utanför flödet.
 */
export default function PriceScreen({
  identity,
  jobId,
  onSeeCondition,
}: {
  identity: FurnitureIdentity;
  jobId: string;
  onSeeCondition: () => void;
}) {
  const t = useT();
  usePageTitle("Prisförslag");

  /**
   * Pollningen slutar när PRISET landat — inte när skickbedömningen är klar.
   *
   * DET HÄR VAR FELET bakom "priset visas först på annonsen". Villkoret var "stage=done och inte
   * reviewPending", och det inträffar innan prissättningen ens BÖRJAT: prismotorn väntar in
   * skadelistan och tar sedan sina ~15 sekunder. Skärmen hämtade alltså sista gången i exakt det
   * ögonblick priset fortfarande var null, slutade fråga, och stod kvar med skelettet — tills
   * säljaren klickade sig vidare, där kortet hämtar jobbet på nytt och priset plötsligt fanns.
   *
   * Att det bara hände IBLAND är samma sak sett från andra hållet: den som dröjde på
   * specifikationsskärmen kom hit efter att priset redan skrivits in, och fick det på första frågan.
   *
   * Samma pollning som resten av flödet använder (se lib/useJobPoll): ett jobb som fallit ger upp,
   * och en server som dött mellan två frågor slutar snurra efter dess bortre gräns i stället för att
   * hänga för evigt.
   */
  const { job, gaveUp, failed } = useJobPoll(jobId, (j) => !!j.result?.price);

  const graded = !!job?.result && !job.result.reviewPending;
  const conditionReady = graded;
  const conditionFailed = failed;

  return (
    <div className="screen screen-light price-screen">
      <header className="price-hero-head">
        <FlowSteps current={3} />
        <div className="price-identity">
          {identity.brand && <BrandAvatar name={identity.brand} size={30} />}
          <span>{[identity.brand, identity.model].filter(Boolean).join(" ")}</span>
        </div>
      </header>

      <PrisSektion jobId={jobId} job={job} failed={failed} gaveUp={gaveUp} />

      <button className="btn btn-primary next-step" onClick={onSeeCondition}>
        <span>{conditionFailed ? t("Se vad som hände") : t("Se skickbedömningen")}</span>
        <span className="next-step-meta">
          {conditionReady ? t("klar") : conditionFailed ? "" : t("arbetar…")}
          <ChevronRight size={18} />
        </span>
      </button>
      <p className="form-hint">
        {conditionReady
          ? t("Skadelistan och annonsen är klara.")
          : conditionFailed
            ? t("Besiktningen stötte på ett problem.")
            : t("Besiktning, prissättning och annons kör parallellt.")}
      </p>
    </div>
  );
}

/**
 * Prisförslaget och säljarens prisspann: det som prisskärmen ritar mellan rubriken och knappen.
 *
 * Priset visas först — men räknas SIST. Prismotorn drar av för skadorna, så en siffra hämtad innan
 * skickgraderingen är klar är en annan siffra än den riktiga. Sektionen väntar därför in
 * `reviewPending: false` innan den visar något tal. Att visa ett preliminärt pris som sedan sjunker
 * läser som ett svek även när det är riktigare.
 *
 * PRISSPANNET FÖLJER MED NÄR PRISET FLYTTAR SIG. Spannet sparas av väljaren själv med motorns förslag som
 * förval (PriceLadderPicker), och skadesvar räknar om förslaget efteråt (regradeAndReprice på servern). På
 * den gamla vägen låg prisskärmen FÖRE skadegranskningen, så ett svar på en skada lämnade säljaren med ett spann
 * byggt på ett pris som inte längre gällde. Rör säljaren inte spannet — startpris, golv och takt är fortfarande
 * motorns förslag — följer det därför med det nya förslaget. Har säljaren ändrat något står deras val kvar.
 */
export function PrisSektion({
  jobId,
  job,
  failed,
  gaveUp,
  onSaved,
}: {
  jobId: string;
  job: ConditionJob | null;
  failed: boolean;
  gaveUp: boolean;
  /** Spannet nådde servern: säljknappen ska läsa om vad annonsen går ut med. */
  onSaved?: () => void;
}) {
  const t = useT();
  const graded = !!job?.result && !job.result.reviewPending;
  const price: PriceEstimate | null = graded ? job!.result!.price : null;

  // Vilket förslag spannet SENAST byggdes på. Sätts efter ritningen: en ref som skrivs under ritningen
  // läses fel av nästa ritning i strikt läge.
  const forslagForSpann = useRef<{ start: number; golv: number } | null>(null);
  const ladder = job?.priceLadder ?? null;
  const ok = price?.status === "ok" && price.default !== null;
  const nuStart = ok ? roundToRung(price!.default!) : null;
  const nuGolv = ok ? roundToRung(price!.low ?? Math.round(nuStart! * 0.7)) : null;
  const forra = forslagForSpann.current;
  const forslagetFlyttades = ok && forra !== null && (forra.start !== nuStart || forra.golv !== nuGolv);
  const rortAvSaljaren =
    !!ladder &&
    !!forra &&
    !(
      ladder.startPrice === forra.start &&
      ladder.floorPrice === forra.golv &&
      Math.round(ladder.weeklyDropPct * 100) === Math.round(WEEKLY_DROP * 100)
    );
  // Spannet ska byggas om från det nya förslaget: det är motorns och inte säljarens, och förslaget har flyttat sig.
  const byggOm = forslagetFlyttades && !rortAvSaljaren;
  useEffect(() => {
    if (ok) forslagForSpann.current = { start: nuStart!, golv: nuGolv! };
  }, [ok, nuStart, nuGolv]);

  const retail = job?.result?.listing?.result?.pricing?.retailPriceSek ?? null;
  const retailKalla = job?.result?.listing?.result?.pricing?.retailPriceSourceUrl ?? null;

  return (
    <>
      <section className="price-big-card">
        {failed || gaveUp || price?.status === "unavailable" ? (
          <>
            <div className="price-panel-head">{t("Prisförslag")}</div>
            <p className="price-empty-title">{t("Priset kunde inte hämtas")}</p>
            <p className="muted small">
              {price?.unavailableReason ??
                (gaveUp ? t("Vi fick inget svar från servern.") : (job?.error ?? t("Prismotorn svarade inte.")))}
            </p>
          </>
        ) : !price ? (
          <>
            <div className="price-panel-head">{t("Prisförslag")}</div>
            <div className="price-skeleton" aria-label={t("Beräknar prisförslag")} />
            <p className="muted small">
              {!job?.result
                ? t("Bedömer skicket…")
                : job.result.reviewPending
                  ? t("Väger in skadorna…")
                  : t("Räknar fram priset…")}
            </p>
            <p className="muted small">{t("Priset räknas när besiktningen är klar — skadorna påverkar det.")}</p>
          </>
        ) : price.status === "no_data" ? (
          <>
            <div className="price-panel-head">{t("Prisförslag")}</div>
            <p className="price-empty-title">{t("Inget prisförslag den här gången")}</p>
            <p className="muted small">{t("Vi hittade inga tillräckligt lika annonser att jämföra med.")}</p>
          </>
        ) : (
          <>
            <div className="price-panel-head">
              {price.method === "ai"
                ? price.stolAntal && price.stolAntal > 1
                  ? t("Rekommenderat pris för {antal} stolar", { antal: price.stolAntal })
                  : t("Rekommenderat pris")
                : price.stolAntal && price.stolAntal > 1
                  ? t("Uppskattat värde för {antal} stolar", { antal: price.stolAntal })
                  : t("Uppskattat värde")}
            </div>
            <div className="price-main price-main-xl">{formatSek(price.default)}</div>
            <div className="price-range">
              <span className="price-range-end">
                <em>{formatSek(price.low)}</em>
                <span className="muted small">{t("säljs snabbt")}</span>
              </span>
              <span className="price-range-bar" aria-hidden="true">
                {price.low !== null && price.high !== null && price.default !== null && price.high > price.low && (
                  <i
                    className="price-range-mark"
                    style={{ left: `${Math.min(100, Math.max(0, ((price.default - price.low) / (price.high - price.low)) * 100))}%` }}
                  />
                )}
              </span>
              <span className="price-range-end price-range-end-high">
                <em>{formatSek(price.high)}</em>
                <span className="muted small">{t("säljs långsamt")}</span>
              </span>
            </div>
            {/* Styckpriset står under buntens tal, inte i stället för det. Utan det läser en säljare
                med sex stolar talet som en enda stols pris — och tycker att det är sex gånger fel. */}
            {price.stolAntal && price.stolAntal > 1 && price.styckPris !== null && price.styckPris !== undefined && (
              <p className="muted small price-basis">
                {t("Ungefär {pris} per stol.", { pris: formatSek(price.styckPris) })}
              </p>
            )}
            {price.method === "ai" ? (
              <>
                {/* Det här är en uppskattning av vad liknande möbler annonseras för — inte sålda priser och inget löfte om tid. När vi inte hittat modellen säger vi det i stället: ett pris ska alltid finnas,
                    men det ska aldrig se säkrare ut än det är. */}
                {price.basis === "kategori" ? (
                  <p className="muted small price-basis">
                    {t("Vi hittade inga annonser för just den här modellen, så det här är en grov uppskattning för den här typen av möbel. Jämför gärna med liknande annonser innan du bestämmer dig.")}
                  </p>
                ) : price.basis === "nodfraga" ? (
                  <p className="muted small price-basis">
                    {t("Vi hittade få annonser för just den här modellen, så det här är en uppskattning utifrån liknande möbler. Jämför gärna med liknande annonser innan du bestämmer dig.")}
                  </p>
                ) : (
                  <p className="muted small price-basis">
                    {t("Förslaget bygger på vad liknande möbler annonseras för i Sverige. Det är en uppskattning, inget löfte om pris eller tid.")}
                  </p>
                )}
                {price.basis !== "kategori" && <p className="price-caveat">{t("Priset är satt för skicket och skadorna vi hittade.")}</p>}
                {/* AI-läget markerar själv när det uppskattar utan att ha hittat annonser för just modellen (säkerhet låg). Säljaren ska få veta det, inte läsa talet som säkrare än det är. De två reservfallen säger det redan ovan. */}
                {price.confidence === "low" && !price.basis && (
                  <p className="muted small price-basis">
                    {t("AI:n är osäker på det här priset. Jämför gärna med liknande annonser innan du bestämmer dig.")}
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="muted small price-basis">
                  {price.matchCount === 1
                    ? t("Bygger på {antal} liknande annons", { antal: price.matchCount })
                    : t("Bygger på {antal} liknande annonser", { antal: price.matchCount })}
                  {price.variant?.length ? ` (${price.variant.map((v) => t(variantLabel(v))).join(", ")})` : ""}.
                </p>
                <p className="price-caveat">
                  {price.damageDeduction
                    ? t("Skadorna vi hittade drar ner priset {andel} %.", {
                        andel: Math.round(price.damageDeduction * 100),
                      })
                    : t("Inga skador som påverkar priset.")}
                </p>
              </>
            )}
            {/* Nypriset står med i prisets sammanhang, alltid: okänt = "Okänt", aldrig en rad som försvinner
                (beslut 2026-12-12). Länken kommer bara med när sidan gäller just den här möbeln. */}
            {sektionMedNypris(job) && (
              <p className="muted small price-basis price-nypris">
                {t("Nypris")}: {retail !== null ? formatSek(retail) : t("Okänt")}
                {retail !== null && retailKalla && (
                  <>
                    {" "}
                    <a className="card-src" href={retailKalla} target="_blank" rel="noreferrer">
                      {t("källa")}
                    </a>
                  </>
                )}
              </p>
            )}
          </>
        )}
      </section>

      {price?.status === "ok" && price.default !== null ? (
        <PriceLadderPicker
          // Ett nytt förslag monterar om väljaren (den läser sina värden vid montering). Nyckeln är förslaget
          // och inget annat, så att en senare ritning med samma förslag inte monterar om den en gång till.
          key={`${nuStart}:${nuGolv}`}
          jobId={jobId}
          price={price}
          initial={byggOm ? null : ladder}
          onSaved={onSaved}
        />
      ) : failed || gaveUp || price?.status === "unavailable" || price?.status === "no_data" ? (
        // Inget förslag att utgå från: säljaren sätter hela spannet själv, och utan det går möbeln
        // inte att sälja. Se ManuellPrisplan.
        <ManuellPrisplan jobId={jobId} initial={ladder} onSaved={onSaved} />
      ) : null}
    </>
  );
}

/** Nypriset hör till annonsen: finns den inte än (sällsynt, efter ett fall) står ingen rad. */
function sektionMedNypris(job: ConditionJob | null): boolean {
  return !!job?.result?.listing?.result;
}

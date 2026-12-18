import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addDamageFromPhoto, getJob, imageUrl, retryJob } from "../api";
import type { ConditionJob, ConditionResult, FurnitureIdentity, ListingAttribute } from "../types";
import BrandAvatar from "../components/BrandAvatar";
import FlowSteps from "../components/FlowSteps";
import ListingBuildWait from "../components/ListingBuildWait";
import SellWithLoopa from "../components/SellWithLoopa";
import { ArrowLeftIcon, CameraIcon } from "../components/icons";
import { MattSektion, SpecSektion } from "./SpecsScreen";
import { PrisSektion } from "./PriceScreen";
import ResultScreen, { BETYGSFARG, FYLLNAD, Lins, attGranska, behoverSvar } from "./ResultScreen";
import { damageStands } from "../lib/damages";
import { typeLabel } from "../lib/labels";
import { fileToDataUrl } from "../lib/imageResize";
import { explainError } from "../lib/errors";
import { usePageTitle } from "../lib/pageTitle";
import { useT } from "../lib/i18n";
import * as flode from "../lib/flode";

/** Klientens egen bortre gräns, som i useJobPoll: en server som dött ska inte hålla sidan snurrande för evigt. */
const GE_UPP_MS = 300_000;

type Overlay = null | "osakra" | { skadaId: string };

/**
 * GRANSKNINGEN — hela vägen från modellvalet till "Sälj med Loopa" på en enda sida.
 *
 * Förut var det sex skärmar och ett tiotal tryck: måtten (kvittera), priset (kvittera), besiktningens väntskärm,
 * skadorna en och en (kvittera varje), helheten (kvittera igen), annonskortet som visade om samma sak — och
 * sedan bekräftelsen. Varje skärm bad säljaren godkänna något AI:n redan tagit fram, och flera av dem visade samma
 * uppgifter en gång till. Här ligger allt som FAKTISKT kan vara fel på samma sida, i den ordning en köpare
 * skulle fråga: hur ser det ut (skicket), hur stor är den (måtten), vad kostar den (priset). Det som bara är
 * underlag — specifikationer och annonstexten — ligger bakom ett tryck.
 *
 * DET SOM KRÄVER ETT SVAR ÄR BARA DET SOM INTE GÅR ATT GISSA:
 *   - Skadorna bedömningen är OSÄKER på. De står inte i annonsen förrän säljaren sagt att de finns
 *     (`damageStands`), så sidan går inte att sälja från förrän de är besvarade.
 *   - Allt annat är förvalt: skadorna som står kvar ligger redan i annonsen, måtten och prisspannet likaså. Säljaren
 *     rättar det som är fel i stället för att kvittera det som är rätt. Det är ett medvetet byte av förval — se
 *     data/rattelser.ts på servern: ett uttryckligt "stämmer" per skada loggas inte längre, bara rättelserna.
 *
 * SIDAN BYGGS UPP MEDAN DEN VISAS. Annonsen är klar först, och då visas måtten direkt; skicket och priset
 * kommer när besiktningen är klar och står som skelett tills dess. Före det visas samma väntan som förut
 * (ListingBuildWait). Priset visas först när skadorna vägts in (se PrisSektion), och räknas om om säljaren
 * ändrar en skada — spannet följer med om säljaren inte rört det.
 *
 * Vägen ut är "Sälj med Loopa" längst ner, i en fast list medan den inte syns. Hela annonsen som en köpare ser den
 * finns kvar bakom "Se annonsen som köparen ser den" (ListingScreen).
 */
export default function ReviewScreen({
  jobId,
  identity,
  onBackToModel,
  onHome,
  onSeeListing,
  onMyListings,
  onSellAnother,
}: {
  jobId: string;
  identity: FurnitureIdentity;
  /** Fel modell: tillbaka till de fyra förslagen. */
  onBackToModel: () => void;
  onHome: () => void;
  /** Hela annonsen som köparen ser den. Resultatet och ID:t följer med så att kortet kan öppnas utan ny hämtning. */
  onSeeListing: (result: ConditionResult, loopaId: string | undefined) => void;
  onMyListings?: () => void;
  onSellAnother?: () => void;
}) {
  const t = useT();
  usePageTitle("Granska och sälj");

  const [job, setJob] = useState<ConditionJob | null>(null);
  const [gaveUp, setGaveUp] = useState(false);
  const [overlay, setOverlay] = useState<Overlay>(null);
  /** Räknas upp vid varje ändring som påverkar vad annonsen går ut med: säljknappen läser då om läget. */
  const [andrad, setAndrad] = useState(0);
  /** Måtten säljaren sparat, tills nästa läsning bär dem (som i SpecsScreen). */
  const [sparadeAttr, setSparadeAttr] = useState<ListingAttribute[] | null>(null);
  const [laggerTill, setLaggerTill] = useState(false);
  const [fotoBesked, setFotoBesked] = useState<string | null>(null);
  const fotoRef = useRef<HTMLInputElement>(null);
  /** Ett omtag av besiktningen startar om pollningen: den stannar vid "error". */
  const [forsok, setForsok] = useState(0);
  const [startarOm, setStartarOm] = useState(false);
  const [omtagFel, setOmtagFel] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const j = await getJob(jobId);
      setJob(j);
      return j;
    } catch {
      return null;
    }
  }, [jobId]);

  // Pollar tills annonsen står, skicket är bedömt och priset finns. Därefter läser sidan om jobbet bara när
  // något ändrats (refresh), inte i en slinga.
  useEffect(() => {
    let avbruten = false;
    const until = Date.now() + GE_UPP_MS;
    const tick = async () => {
      if (avbruten) return;
      if (Date.now() > until) return setGaveUp(true);
      try {
        const j = await getJob(jobId);
        if (avbruten) return;
        setJob(j);
        if (j.progress.stage === "error" || klarJobb(j)) return;
      } catch {
        // Nästa varv försöker igen.
      }
      window.setTimeout(tick, 1200);
    };
    void tick();
    return () => {
      avbruten = true;
    };
  }, [jobId, forsok]);

  async function provaIgen() {
    flode.klick("besiktning_forsok_igen");
    setStartarOm(true);
    setOmtagFel(null);
    try {
      await retryJob(jobId);
      setForsok((n) => n + 1);
    } catch (err) {
      setOmtagFel(err instanceof Error ? err.message : t("Kunde inte starta om analysen."));
    } finally {
      setStartarOm(false);
    }
  }

  const failed = job?.progress.stage === "error";
  const result = job?.result ?? null;
  // `pendingListing` finns för att annonsen kan bli klar före skickresultatet — och när skicket FALLER kommer
  // resultatet aldrig. Att bara läsa `result.listing` betydde att en färdig annons låg oåtkomlig.
  // Efter ett byte av modell ligger det GAMLA kortet kvar på jobbet tills det nya skrivs över det. Medan
  // annonsen byggs om (specifikationsuppgiften kör) visas därför väntan, inte kortet för fel möbel.
  const byggsOm = job?.tasks?.specs?.status === "running";
  const listing = byggsOm ? null : (result?.listing ?? job?.pendingListing ?? null);
  const kortFranServern = listing?.result ?? null;
  const card = useMemo(
    () => (kortFranServern && sparadeAttr ? { ...kortFranServern, attributes: sparadeAttr } : kortFranServern),
    [kortFranServern, sparadeAttr],
  );
  const graded = !!result && !result.reviewPending;
  const skador = result ? attGranska(result) : [];
  const kvar = skador.filter((d) => damageStands(d));
  const osakra = skador.filter((d) => behoverSvar(d));
  const prisKant = graded && !!result!.price;
  const klarForSalj = !!card && prisKant && osakra.length === 0;

  // Mätningen: samma mikrosteg som de gamla skärmarna, i den ordning sidan fylls på.
  const fas = !card ? null : !graded ? "matt" : !prisKant ? "skickrapport" : klarForSalj ? "fardig_annons" : "pris";
  const intygad = useRef(false);
  useEffect(() => {
    if (!fas) return;
    flode.mikro(fas);
    if (fas === "fardig_annons" && !intygad.current) {
      intygad.current = true;
      // Sidan ÄR intyget: den visas först när besiktningen står och bara säljbara annonser når säljknappen.
      flode.intygat();
    }
  }, [fas]);

  /** Något ändrades på servern (skada, mått, pris): läs om jobbet och be säljknappen göra detsamma. */
  const andringSparad = useCallback(() => {
    setAndrad((n) => n + 1);
    void refresh();
  }, [refresh]);

  async function fotoValt(e: React.ChangeEvent<HTMLInputElement>) {
    const fil = e.target.files?.[0];
    e.target.value = "";
    if (!fil) return;
    setLaggerTill(true);
    setFotoBesked(null);
    try {
      const r = await addDamageFromPhoto(jobId, await fileToDataUrl(fil));
      setJob((j) => (j ? { ...j, result: r.result } : j));
      setFotoBesked(r.added ? t("Skadan lades till.") : r.reason);
      andringSparad();
    } catch (err) {
      setFotoBesked(err instanceof Error ? err.message : t("Något gick fel."));
    } finally {
      setLaggerTill(false);
    }
  }

  // ── Skadorna: en skada, eller de osäkra, i den gamla skickvyn ───────────────
  if (overlay) {
    return (
      <ResultScreen
        jobId={jobId}
        start={overlay}
        tillbakaText={t("Tillbaka till annonsen")}
        onHome={() => setOverlay(null)}
        onContinue={(r) => {
          setOverlay(null);
          setJob((j) => (j ? { ...j, result: r } : j));
          andringSparad();
        }}
      />
    );
  }

  // ── Väntan och fel, innan annonsen finns ────────────────────────────────────
  if (!listing && (gaveUp || failed)) {
    const forklarat = failed ? explainError(job?.error ?? null) : null;
    return (
      <div className="screen screen-light center-column">
        <h2 className="failure-title">{forklarat?.title ?? t("Annonsen blev inte klar")}</h2>
        <p className="muted small">{forklarat?.body ?? t("Vi fick inget svar från servern.")}</p>
        {forklarat?.retryable && (
          <button className="btn btn-primary" onClick={() => void provaIgen()} disabled={startarOm}>
            {startarOm ? t("Startar om…") : t("Försök igen")}
          </button>
        )}
        {omtagFel && <p className="error-text">{omtagFel}</p>}
        <button className={forklarat?.retryable ? "btn btn-text" : "btn btn-primary"} onClick={onBackToModel}>
          {t("Byt modell")}
        </button>
        <button className="btn btn-text" onClick={onHome}>
          {t("Till startsidan")}
        </button>
      </div>
    );
  }
  if (!listing || listing.status === "pending") {
    return <ListingBuildWait identity={job?.identity ?? null} />;
  }
  if (!card) {
    return (
      <div className="screen screen-light center-column">
        <h2 className="failure-title">{t("Annonsen kunde inte skapas")}</h2>
        <p className="muted small">{listing.unavailableReason}</p>
        <button className="btn btn-primary" onClick={onBackToModel}>
          {t("Byt modell")}
        </button>
        <button className="btn btn-text" onClick={onHome}>
          {t("Till startsidan")}
        </button>
      </div>
    );
  }

  const namn = card.identity.exactProduct ?? card.identity.variant ?? [identity.brand, identity.model].filter(Boolean).join(" ");
  const betyg = result?.grade ?? null;
  const coverUrl = result?.coverImageId ? imageUrl(jobId, result.coverImageId) : null;
  // Jobbet med de lokala ändringarna, för prisdelen: den läser resultatet och prisspannet därifrån.
  const jobbet: ConditionJob | null = job;

  return (
    <div className="screen screen-light review-screen">
      <button className="btn btn-text btn-back" onClick={onBackToModel}>
        <ArrowLeftIcon /> {t("Byt modell")}
      </button>

      <header className="review-head">
        <FlowSteps current={3} />
        <div className="price-identity">
          {card.identity.brand && <BrandAvatar name={card.identity.brand} size={30} />}
          <span>{namn}</span>
        </div>
        <h1 className="review-title">{t("Kolla att allt stämmer")}</h1>
        <p className="muted review-lede">
          {t("Det här är sista steget. Rätta det som är fel — resten är klart och går ut som det står.")}
        </p>
      </header>

      {/* SKICKET. Skadorna som står kvar ligger redan i annonsen: säljaren rättar eller tar bort, kvitterar inte. */}
      <section className="card-block review-skick">
        <h3>{t("Skick")}</h3>
        {!graded && failed ? (
          // Besiktningen föll: annonsen står men går inte att sälja utan skick och pris. Samma besked och omtag som den gamla väntskärmen.
          <>
            <p className="failure-title review-fel">{explainError(job?.error ?? null).title}</p>
            <p className="muted small">{explainError(job?.error ?? null).body}</p>
            {explainError(job?.error ?? null).retryable && (
              <button className="btn btn-primary" onClick={() => void provaIgen()} disabled={startarOm}>
                {startarOm ? t("Startar om…") : t("Försök igen")}
              </button>
            )}
            {omtagFel && <p className="error-text">{omtagFel}</p>}
          </>
        ) : !graded ? (
          <>
            <div className="price-skeleton" aria-label={t("Bedömer skicket…")} />
            <p className="muted small">{t("Bedömer skicket…")}</p>
          </>
        ) : (
          <>
            <div className="review-skick-topp">
              {betyg && (
                <div
                  className="v2-m-ring"
                  aria-hidden="true"
                  style={{
                    ["--betygsfarg" as string]: BETYGSFARG[betyg.grade] ?? "#c9922e",
                    ["--fyllnad" as string]: `${FYLLNAD[betyg.grade] ?? 0}%`,
                  }}
                >
                  <span>{betyg.grade}</span>
                </div>
              )}
              <div>
                <strong className="review-skick-namn">{betyg?.label ?? t("Skick")}</strong>
                <p className="muted small">
                  {kvar.length === 0
                    ? t("Inga skador i annonsen")
                    : kvar.length === 1
                      ? t("1 skada i annonsen")
                      : t("{antal} skador i annonsen", { antal: kvar.length })}
                </p>
              </div>
            </div>

            {kvar.length > 0 && (
              <>
                <div className="v2-m-skador review-skador" role="list" aria-label={t("Skador i annonsen")}>
                  {kvar.map((d) => (
                    <button
                      key={d.id}
                      role="listitem"
                      className="v2-m-skada"
                      title={typeLabel(d.type)}
                      aria-label={t("{skada} — tryck för att rätta eller ta bort", { skada: typeLabel(d.type) })}
                      onClick={() => setOverlay({ skadaId: d.id })}
                    >
                      <Lins jobId={jobId} skada={d} bilder={result!.images} storlek={46} className="v2-m-bild" />
                    </button>
                  ))}
                </div>
                <p className="muted small">{t("Fel på en skada? Tryck på den för att rätta eller ta bort den.")}</p>
              </>
            )}

            {result!.coverage === "NOT_SUFFICIENTLY_VISIBLE" && (
              <p className="review-prelim">{t("Preliminär bedömning")}</p>
            )}

            {/* De osäkra fynden: det enda i skicket som kräver ett svar, och därför det enda som spärrar knappen. */}
            {osakra.length > 0 && (
              <div className="review-osakra" role="alert">
                <strong>
                  {osakra.length === 1
                    ? t("Vi är osäkra på 1 skada")
                    : t("Vi är osäkra på {antal} skador", { antal: osakra.length })}
                </strong>
                <p className="muted small">{t("Ser du dem på din möbel? Svara, så hamnar rätt skador i annonsen.")}</p>
                <button className="btn btn-primary" onClick={() => setOverlay("osakra")}>
                  {t("Svara")}
                </button>
              </div>
            )}

            <button className="btn btn-text review-missad" disabled={laggerTill} onClick={() => fotoRef.current?.click()}>
              <CameraIcon size={16} /> {laggerTill ? t("Bedömer…") : t("Missad skada? Fota den")}
            </button>
            {fotoBesked && <p className="muted small">{fotoBesked}</p>}
            <input ref={fotoRef} type="file" accept="image/*" capture="environment" style={{ display: "none" }} onChange={fotoValt} />
          </>
        )}
      </section>

      {/* MÅTTEN. De är det säljaren lättast kan kontrollera mot verkligheten, och frågan "kan det stämma?" står kvar. */}
      <MattSektion
        jobId={jobId}
        card={card}
        onSaved={(attributes) => {
          setSparadeAttr(attributes);
          andringSparad();
        }}
      />

      {/* PRISET, med prisspannet. Räknas efter skadorna och följer med om de ändras. */}
      <PrisSektion jobId={jobId} job={jobbet} failed={!!failed && !result?.price} gaveUp={gaveUp} onSaved={() => setAndrad((n) => n + 1)} />

      {/* Underlaget. Står bakom ett tryck: det är sådant säljaren sällan behöver läsa för att sälja, och allt går att rätta på annonsen. */}
      <details className="card-block review-mer">
        <summary>{t("Specifikationer och annonstext")}</summary>
        <SpecSektion card={card} />
        <section className="card-block review-text">
          <h3>{t("Annonstext")}</h3>
          <div className="card-listing-title">{card.listing.title}</div>
          <p className="card-listing-body">{card.listing.description}</p>
        </section>
        {card.missingNotes && card.missingNotes.length > 0 && (
          <section className="card-block card-missing">
            <h3>{t("Kunde inte bekräftas")}</h3>
            <ul>
              {card.missingNotes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </section>
        )}
        {result && (
          <button className="btn btn-text" onClick={() => onSeeListing(result, job?.loopaId)}>
            {t("Se annonsen som köparen ser den")}
          </button>
        )}
      </details>

      {/* VÄGEN UT. Knappen finns först när det går att sälja: priset känt och inga osäkra skador kvar. */}
      {klarForSalj ? (
        <SellWithLoopa
          fastList
          direkt
          andrad={andrad}
          jobId={jobId}
          coverUrl={coverUrl}
          onMyListings={onMyListings}
          onSellAnother={onSellAnother}
        />
      ) : (
        <section className="card-block sell-block review-vantar">
          <button className="btn btn-primary" disabled>
            {osakra.length > 0 ? t("Svara på skadorna ovan först") : t("Sätter ihop annonsen…")}
          </button>
        </section>
      )}
    </div>
  );
}

/**
 * Sidan har det den behöver och pollningen får sluta: annonsen står (och byggs inte om), skicket är bedömt och
 * priset finns. Samma villkor som SpecsGate och PriceScreen hade tillsammans.
 */
function klarJobb(j: ConditionJob): boolean {
  if (j.tasks?.specs?.status === "running") return false;
  const l = j.result?.listing ?? j.pendingListing;
  const annonsen = !!l && l.status !== "pending" && !l.improving;
  return annonsen && !!j.result && !j.result.reviewPending && !!j.result.price;
}

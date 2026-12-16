import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import "../butik/butik.css";
import "./hitta.css";
import ButikChrome from "../butik/components/Chrome";
import {
  fetchStatus,
  fileToJpeg,
  search,
  type Condition,
  type HittaResultView,
  type PickView,
  type SourceId,
  type SourceStatus,
  type StepId,
  type Verdict,
} from "./api";

const SOURCE_LABELS: Record<SourceId, string> = {
  loopa: "Loopa",
  tradera: "Tradera",
  blocket: "Blocket",
  vinted: "Vinted",
  sellpy: "Sellpy",
  plick: "Plick",
  auctionet: "Auctionet",
  ebay: "eBay",
  etsy: "Etsy",
  facebook: "Facebook Marketplace",
  facebook_grupper: "Facebook-grupper",
};

const STEP_LABELS: Record<StepId, string> = {
  profil: "Förstår vad du vill ha",
  kallor: "Söker på marknadsplatserna",
  sallning: "Rensar bort det som är fel",
  textrangordning: "Läser annonserna",
  bildgranskning: "Tittar på bilderna",
  slutval: "Väljer de bästa",
};
const STEP_ORDER: StepId[] = ["profil", "kallor", "sallning", "textrangordning", "bildgranskning", "slutval"];

const VERDICT_LABELS: Record<Exclude<Verdict, "fel">, string> = {
  ratt: "Ser ut att vara rätt",
  troligen: "Troligen rätt",
  osakert: "Bilderna räcker inte för att avgöra",
};

const CONDITION_LABELS: Partial<Record<Condition, string>> = {
  som_ny: "Som ny",
  gott: "Gott skick",
  anvant: "Använd",
  slitet: "Slitet",
  defekt: "Defekt",
};

const MAX_IMAGES = 4;

const kr = (n: number | null) => (n === null ? "Pris saknas" : `${n.toLocaleString("sv-SE")} kr`);

interface Thumb {
  id: number;
  mimeType: string;
  base64: string;
  preview: string;
}

export default function HittaApp() {
  const [text, setText] = useState("");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [region, setRegion] = useState("");
  const [images, setImages] = useState<Thumb[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);

  const [phase, setPhase] = useState<"idle" | "searching" | "done">("idle");
  const [doneSteps, setDoneSteps] = useState<StepId[]>([]);
  const [result, setResult] = useState<HittaResultView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ai: boolean; sources: SourceStatus[] } | null>(null);

  const abort = useRef<AbortController | null>(null);
  const nextId = useRef(1);
  const resultsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    document.title = "Hitta – sök hela andrahandsmarknaden – Loopa";
    const ctl = new AbortController();
    fetchStatus(ctl.signal).then(setStatus).catch(() => undefined);
    return () => {
      ctl.abort();
      abort.current?.abort();
    };
  }, []);

  const connected = useMemo(() => status?.sources.filter((s) => s.connected) ?? [], [status]);
  const canSubmit = phase !== "searching" && (text.trim().length > 0 || images.length > 0);

  async function onFiles(files: FileList | null) {
    if (!files) return;
    setImageError(null);
    const room = MAX_IMAGES - images.length;
    if (room <= 0) return setImageError(`Högst ${MAX_IMAGES} bilder.`);
    const added: Thumb[] = [];
    for (const f of Array.from(files).slice(0, room)) {
      try {
        const j = await fileToJpeg(f);
        added.push({ id: nextId.current++, ...j });
      } catch (e) {
        setImageError(e instanceof Error ? e.message : "Bilden gick inte att ladda upp.");
      }
    }
    if (files.length > room) setImageError(`Bara ${MAX_IMAGES} bilder får plats, resten hoppades över.`);
    if (added.length) setImages((prev) => [...prev, ...added]);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    const min = minPrice.trim() === "" ? null : Number(minPrice);
    const max = maxPrice.trim() === "" ? null : Number(maxPrice);
    if ((min !== null && !(min >= 0)) || (max !== null && !(max >= 0))) return setError("Priset måste vara ett tal.");
    if (min !== null && max !== null && min > max) return setError("Lägsta priset kan inte vara högre än högsta.");

    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setResult(null);
    setDoneSteps([]);
    setPhase("searching");
    requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));

    try {
      await search(
        {
          text: text.trim(),
          images: images.map(({ mimeType, base64 }) => ({ mimeType, base64 })),
          minPriceSek: min,
          maxPriceSek: max,
          regions: region.trim() ? [region.trim()] : [],
        },
        (ev) => {
          if (ev.type === "step") setDoneSteps((d) => (d.includes(ev.step.id) ? d : [...d, ev.step.id]));
          else if (ev.type === "result") {
            setResult(ev.result);
            setPhase("done");
          } else setError(ev.error);
        },
        ctl.signal,
      );
    } catch (err) {
      if (ctl.signal.aborted) return;
      setError(err instanceof Error ? err.message : "Något gick fel.");
    } finally {
      if (!ctl.signal.aborted) setPhase((p) => (p === "searching" ? "idle" : p));
    }
  }

  function reset() {
    abort.current?.abort();
    setPhase("idle");
    setResult(null);
    setError(null);
    setDoneSteps([]);
  }

  return (
    <ButikChrome>
      <div className="hitta">
        <header className="hitta-hero">
          <p className="hitta-kicker">Hitta</p>
          <h1>Sök på hela andrahandsmarknaden. En gång.</h1>
          <p className="hitta-lead">
            Beskriv vad du vill ha, eller ladda upp en bild. Vi söker på flera marknadsplatser samtidigt, tittar på bilderna och
            föreslår de annonser som verkligen passar, med en kort motivering.
          </p>
        </header>

        <form className="hitta-form" onSubmit={onSubmit} aria-busy={phase === "searching"}>
          <label className="hitta-label" htmlFor="hitta-text">Vad letar du efter?</label>
          <textarea
            id="hitta-text"
            className="hitta-text"
            rows={4}
            maxLength={1500}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="T.ex. en äkta Eames plaststol i svart, gärna med trä-ben. Eller: Canon AE-1 med 50 mm-objektiv, fungerande ljusmätare."
            disabled={phase === "searching"}
          />

          <div className="hitta-images">
            {images.map((im) => (
              <figure key={im.id} className="hitta-thumb">
                <img src={im.preview} alt="Referensbild" />
                <button type="button" aria-label="Ta bort bilden" onClick={() => setImages((p) => p.filter((x) => x.id !== im.id))} disabled={phase === "searching"}>
                  ×
                </button>
              </figure>
            ))}
            {images.length < MAX_IMAGES && (
              <label className="hitta-add">
                <input type="file" accept="image/*" multiple hidden disabled={phase === "searching"} onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
                <span aria-hidden="true">+</span>
                <span>Lägg till referensbild</span>
              </label>
            )}
          </div>
          {imageError && <p className="hitta-hint hitta-hint--warn" role="alert">{imageError}</p>}

          <div className="hitta-row">
            <label className="hitta-field">
              <span>Lägsta pris (kr)</span>
              <input inputMode="numeric" pattern="[0-9]*" value={minPrice} onChange={(e) => setMinPrice(e.target.value.replace(/\D/g, ""))} placeholder="0" disabled={phase === "searching"} />
            </label>
            <label className="hitta-field">
              <span>Högsta pris (kr)</span>
              <input inputMode="numeric" pattern="[0-9]*" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value.replace(/\D/g, ""))} placeholder="Ingen gräns" disabled={phase === "searching"} />
            </label>
            <label className="hitta-field">
              <span>Ort (valfritt)</span>
              <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="Hela Sverige" maxLength={40} disabled={phase === "searching"} />
            </label>
          </div>

          <div className="hitta-actions">
            <button className="hitta-go" type="submit" disabled={!canSubmit}>
              {phase === "searching" ? "Letar…" : "Hitta"}
            </button>
            {connected.length > 0 && (
              <p className="hitta-hint">Söker på {connected.map((s) => s.label).join(", ")}.</p>
            )}
          </div>
        </form>

        <div ref={resultsRef} className="hitta-results" aria-live="polite">
          {phase === "searching" && (
            <ol className="hitta-steps" aria-label="Sökningens framsteg">
              {STEP_ORDER.map((id) => {
                const done = doneSteps.includes(id);
                const active = !done && STEP_ORDER.slice(0, STEP_ORDER.indexOf(id)).every((p) => doneSteps.includes(p));
                return (
                  <li key={id} className={done ? "is-done" : active ? "is-active" : ""}>
                    <span className="hitta-step-mark" aria-hidden="true">{done ? "✓" : active ? "…" : ""}</span>
                    {STEP_LABELS[id]}
                  </li>
                );
              })}
            </ol>
          )}

          {error && (
            <div className="hitta-error" role="alert">
              <p>{error}</p>
            </div>
          )}

          {result && <Results result={result} onNew={reset} />}
        </div>

        <p className="hitta-fine">
          Köpet sker alltid hos marknadsplatsen, via länken till annonsen. Vi säljer inte varorna och kan inte garantera skick eller
          äkthet: fråga säljaren när det är avgörande. Förslagen är AI-baserade och kan ha fel.
        </p>
      </div>
    </ButikChrome>
  );
}

function Results({ result, onNew }: { result: HittaResultView; onNew: () => void }) {
  const searched = result.sources.filter((s) => s.status === "ok");
  const notSearched = result.sources.filter((s) => s.status !== "ok");

  return (
    <section className="hitta-out">
      {result.clarification && <p className="hitta-hint">{result.clarification}</p>}

      {result.picks.length === 0 ? (
        <div className="hitta-empty">
          <h2>Inget bra ännu</h2>
          <p>{result.summary || "Vi hittade ingen annons som verkligen passar."}</p>
          <p className="hitta-hint">Hellre ingenting än något halvdant. Prova att beskriva det på ett annat sätt, bredda prisintervallet eller lägg till en bild.</p>
        </div>
      ) : (
        <>
          <h2 className="hitta-h2">{result.picks.length === 1 ? "Vårt förslag" : `Våra ${result.picks.length} bästa förslag`}</h2>
          {result.summary && <p className="hitta-summary">{result.summary}</p>}
          <ol className="hitta-picks">
            {result.picks.map((p) => (
              <PickCard key={p.listing.key} pick={p} />
            ))}
          </ol>
        </>
      )}

      {result.degraded.length > 0 && (
        <ul className="hitta-degraded">
          {result.degraded.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}

      <details className="hitta-sources">
        <summary>
          Genomsökt: {searched.length} av {result.sources.length} marknadsplatser · {result.totalListings} annonser lästa · {result.reviewed} bildgranskade
        </summary>
        <ul>
          {searched.map((s) => (
            <li key={s.id} className="is-ok">{s.label} <span>{s.count} annonser</span></li>
          ))}
          {notSearched.map((s) => (
            <li key={s.id} className="is-off">{s.label} <span>{s.note ?? "Ej genomsökt"}</span></li>
          ))}
        </ul>
      </details>

      <button className="hitta-again" type="button" onClick={onNew}>Ny sökning</button>
    </section>
  );
}

function PickCard({ pick }: { pick: PickView }) {
  const l = pick.listing;
  const img = l.imageUrls[0];
  const place = SOURCE_LABELS[l.source] ?? l.source;
  const verdict = pick.verdict && pick.verdict !== "fel" ? VERDICT_LABELS[pick.verdict] : null;
  const condition = pick.condition ? CONDITION_LABELS[pick.condition] : null;

  return (
    <li className="hitta-pick">
      <div className="hitta-pick-img">
        {img ? <img src={img} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span>Ingen bild</span>}
        <b className="hitta-rank" aria-label={`Förslag ${pick.rank}`}>{pick.rank}</b>
      </div>
      <div className="hitta-pick-body">
        <div className="hitta-pick-top">
          <h3>{l.title}</h3>
          <span className="hitta-price">{kr(l.priceSek)}{l.isAuction && " · bud"}</span>
        </div>
        <p className="hitta-meta">
          {place}
          {l.location ? ` · ${l.location}` : ""}
          {l.shippingSek !== null ? ` · frakt ${l.shippingSek} kr` : ""}
        </p>
        <p className="hitta-why">{pick.motivation}</p>
        {!pick.aiMotivation && <p className="hitta-hint">Sammanställning utan AI-bedömning.</p>}
        {(verdict || condition) && (
          <p className="hitta-tags">
            {verdict && <span>{verdict}</span>}
            {condition && <span>{condition}</span>}
          </p>
        )}
        {pick.caveat && <p className="hitta-caveat"><strong>Kolla:</strong> {pick.caveat}</p>}
        {pick.redFlags.length > 0 && <p className="hitta-flags"><strong>Varning:</strong> {pick.redFlags.join("; ")}</p>}
        <a className="hitta-open" href={l.url} target="_blank" rel="noopener noreferrer">
          Se annonsen hos {place} <span aria-hidden="true">→</span>
        </a>
      </div>
    </li>
  );
}

import { useEffect, useState } from "react";
import type { ModelCandidate } from "../types";
import { ChevronRight } from "../components/icons";
import FlowSteps from "../components/FlowSteps";
import { usePageTitle } from "../lib/pageTitle";
import { useT } from "../lib/i18n";

/**
 * Vilken modell är det?
 *
 * Tvetydighet mellan VERKLIGA produkter lämnas till säljaren i stället för att slås ut med fler
 * modellanrop — mänsklig särskiljning är billig, modellatens är dyr. Skärmen visas bara när det finns
 * något att välja mellan: kunde identifieringen avgöra saken själv hoppas den över helt.
 *
 * Men alla fyra kan vara fel, och då är "skriv namnet själv" ett dåligt enda svar: säljaren tittar på
 * en möbel utan att veta vad den heter — det är därför de är här. Alltså finns tre utgångar och inte
 * två: välj en, hitta nya, eller skriv manuellt.
 */
export default function ModelSelectScreen({
  brand,
  candidates,
  round,
  searchingImages = false,
  onSelect,
  onManual,
  onFindNew,
}: {
  brand: string | null;
  candidates: ModelCandidate[];
  /** Antal gånger säljaren bett om nya förslag. 0 = den första listan. Styr bara texten. */
  round: number;
  /**
   * Hämtar servern fortfarande bilder till listan?
   *
   * Falskt när pollningen tagit slut — och då finns det ingen som kan fylla i de bilder som saknas.
   * Skimret ska sluta i samma stund: en platshållare som rör sig lovar att något är på väg.
   */
  searchingImages?: boolean;
  onSelect: (candidate: ModelCandidate) => void;
  onManual: (model: string) => void;
  onFindNew: () => void;
}) {
  const t = useT();
  const [manual, setManual] = useState("");
  usePageTitle("Välj modell");
  const [manualOpen, setManualOpen] = useState(false);

  // Mest trolig först: AI-lägets egen säkerhet i procent, lika säkra står kvar i AI-lägets ordning.
  const ordnade = candidates.map((c, i) => ({ c, i, s: sakerhet(c) })).sort((a, b) => b.s.pct - a.s.pct || a.i - b.i);
  const models = brand ? t("{märke}-modeller", { märke: brand }) : t("modeller");
  const lede =
    candidates.length > 0
      ? round > 0
        ? t("Här är {antal} andra {modeller}. De du redan sagt nej till kommer inte tillbaka.", {
            antal: candidates.length,
            modeller: models,
          })
        : t("Vi hittade {antal} {modeller} som stämmer med bilderna. Välj den som är din.", {
            antal: candidates.length,
            modeller: models,
          })
      : round > 0
        ? t("Vi hittade inga fler modeller att föreslå. Skriv namnet själv om du vet det.")
        : t("Vi kunde inte peka ut någon modell ur bilderna. Skriv namnet själv om du vet det.");

  return (
    <div className="screen screen-light">
      <header className="home-header">
        <FlowSteps current={1} />
        <h1 className="home-title">
          {t("Vilken modell")}
          <br />
          <span className="accent">{t("är det?")}</span>
        </h1>
        <p className="home-lede">{lede}</p>
        {/* Referensbilderna visar MODELLEN, inte den variant säljaren väljer i nästa steg: färg, tyg och utförande kan skilja. Bildkontrollen tittar aldrig på färg. */}
        {candidates.length > 0 && (
          <p className="home-lede" style={{ fontSize: "0.85em", opacity: 0.75, marginTop: 6 }}>
            {t("Bilderna visar modellen, inte exakt den variant du väljer i nästa steg — färgen kan skilja sig.")}
          </p>
        )}
      </header>

      {candidates.length > 0 && (
        <div className="candidate-list">
          {ordnade.map(({ c, i, s }, plats) => (
            <CandidateCard key={`${c.model}-${i}`} c={c} sakerhet={s} troligast={plats === 0 && ordnade.length > 1} searching={searchingImages} onSelect={onSelect} />
          ))}
        </div>
      )}

      {/* De två utvägarna står bredvid varandra, som svar på samma fråga. "Hitta nya" ligger först:
          den kostar säljaren ett tryck och en väntan, medan den andra kräver att de vet namnet. */}
      {!manualOpen ? (
        candidates.length > 0 ? (
          <div className="candidate-none">
            <span className="candidate-none-label">{t("Ingen av dem?")}</span>
            <button className="btn btn-text" onClick={onFindNew}>
              {t("Hitta nya")}
            </button>
            <button className="btn btn-text" onClick={() => setManualOpen(true)}>
              {t("Skriv manuellt")}
            </button>
          </div>
        ) : (
          <button className="btn btn-text manual-model-link" onClick={() => setManualOpen(true)}>
            {t("Skriv modellnamnet")}
          </button>
        )
      ) : (
        <div className="form-group manual-model">
          <div className="form-row">
            <label className="form-row-label" htmlFor="manual-model">
              {t("Modell")}
            </label>
            <input
              id="manual-model"
              className="form-row-input"
              value={manual}
              autoFocus
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && manual.trim() && onManual(manual.trim())}
              placeholder={t("t.ex. Söderhamn")}
            />
          </div>
        </div>
      )}
      {manualOpen && (
        <button className="btn btn-primary" disabled={!manual.trim()} onClick={() => onManual(manual.trim())}>
          {t("Fortsätt")}
        </button>
      )}
    </div>
  );
}

/** Värdnamn att visa ("sweef.se"), eller null när adressen inte är en vanlig webbadress. */
function varddomän(url: string): string | null {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

/** Annonssajter är en enskild säljares bild, inte modellens: de får aldrig vara länken på ett modellkort. */
const ANNONSSAJT = /(^|\.)(tradera|blocket|facebook|marketplace|ebay|vinted|olx|sellpy|auctionet|bukowskis|gumtree|craigslist|pinterest)\./i;

/**
 * Länken under kortet: sidan servern pekade ut för just det här kortet (sourceUrl, server/src/kortlank.ts: adressen bär modellens eget namn, annars ingen länk). Visas alltid när den finns, också när en bild
 * hittades. Ingen reservlänk: en sökning eller en annan modells sida är värre än ingen länk.
 */
function bildlank(c: ModelCandidate): { href: string; sajt: string } | null {
  const sajt = c.sourceUrl ? varddomän(c.sourceUrl) : null;
  return c.sourceUrl && sajt && !ANNONSSAJT.test(`${sajt}.`) ? { href: c.sourceUrl, sajt } : null;
}

/** AI-lägets säkerhet för kortet: dess egen procent när den angavs, annars en uppskattning ur nivån (strong/likely/possible), märkt som uppskattad. */
const NIVA_PCT = { strong: 85, likely: 60, possible: 30 } as const;
export function sakerhet(c: ModelCandidate): { pct: number; uppskattad: boolean } {
  if (typeof c.confidencePct === "number" && c.confidencePct >= 0 && c.confidencePct <= 100) return { pct: Math.round(c.confidencePct), uppskattad: false };
  return { pct: NIVA_PCT[c.confidence] ?? 30, uppskattad: true };
}

/**
 * Ett modellkort: själva valet (knappen) och länken under den. Länken ligger UTANFÖR knappen: en länk inuti en knapp går inte att klicka i alla webbläsare och skulle dessutom välja modellen.
 */
function CandidateCard({
  c,
  sakerhet: s,
  troligast,
  searching,
  onSelect,
}: {
  c: ModelCandidate;
  sakerhet: { pct: number; uppskattad: boolean };
  troligast: boolean;
  searching: boolean;
  onSelect: (c: ModelCandidate) => void;
}) {
  const t = useT();
  const lank = bildlank(c);
  return (
    <div className="candidate-item">
      <button className={`candidate${troligast ? " candidate-troligast" : ""}`} onClick={() => onSelect(c)}>
        {troligast && <span className="candidate-troligast-etikett">{t("Troligast")}</span>}
        {/* Bild och namn. Bilden ÄR jämförelsen — en säljare känner igen sin möbel på en sekund och behöver inte läsa sig till skillnaden. */}
        {/* key: en ny adress är en ny bildruta med nytt läge. Se CandidatePhoto. */}
        <CandidatePhoto key={c.imageUrl ?? "ingen"} url={c.imageUrl} searching={searching} discontinued={c.discontinued === true} />
        <span className="candidate-name">{c.model}</span>
        <span className="candidate-sakerhet" title={s.uppskattad ? t("Uppskattning: AI-läget angav ingen procent") : undefined}>
          <span className="candidate-sakerhet-stapel" aria-hidden="true">
            <span style={{ width: `${s.pct}%` }} />
          </span>
          <span className="candidate-sakerhet-text">{s.uppskattad ? t("AI:s säkerhet: ca {pct} %", { pct: s.pct }) : t("AI:s säkerhet: {pct} %", { pct: s.pct })}</span>
        </span>
        <span className="candidate-chevron">
          <ChevronRight size={18} />
        </span>
      </button>
      {lank && (
        <a className="candidate-lank" href={lank.href} target="_blank" rel="noopener noreferrer">
          {t("Se modellen hos {sajt}", { sajt: lank.sajt })} <span aria-hidden="true">↗</span>
        </a>
      )}
    </div>
  );
}

/** Så länge en bildruta får hänga innan vi behandlar den som en tom ruta. */
const PHOTO_TIMEOUT_MS = 12_000;

/**
 * Bildrutan: den skimrar bara så länge någon faktiskt letar.
 *
 * TRE lägen, inte två. `undefined` betyder att servern fortfarande letar upp bilden och ÄR en
 * laddning. `null` är dess besked att ingen hittades — och ett skimmer för ett avslutat letande är
 * precis en bild som står och laddar i evighet. Samma sak när pollningen gett upp: då finns det
 * ingen kvar som kan fylla i rutan, hur mycket den än rör sig.
 *
 * Det tredje läget är hämtningen hos säljaren. En <img> mot en långsam butiks-CDN kan hänga hur
 * länge som helst utan att säga något: `onError` kommer aldrig, för anslutningen är inte bruten utan
 * bara tyst, och webbläsaren har ingen egen tidsgräns att erbjuda. Rutan får därför en egen, och
 * faller tillbaka på den stilla platshållaren när den löper ut.
 */
function CandidatePhoto({ url, searching, discontinued = false }: { url?: string | null; searching: boolean; discontinued?: boolean }) {
  const t = useT();
  const [state, setState] = useState<"laddar" | "klar" | "död">("laddar");
  // Läget nollställs INTE här (komponenten får i stället en ny `key` per adress). En förladdad bild hinner anropa onLoad före effekten; en nollställning satte då tillbaka "laddar", ingen ny
  // onLoad kom, och tidsgränsen tog bort bilden efter 12 s.
  useEffect(() => {
    if (!url) return;
    const id = setTimeout(() => setState((s) => (s === "laddar" ? "död" : s)), PHOTO_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [url]);

  return (
    <span className="candidate-photo">
      {url && state !== "död" ? (
        /* Ingen `loading="lazy"`: fyra miniatyrer, och de ÄR skärmens innehåll — säljaren väljer på
           bilden. En uppskjuten hämtning hade dessutom hunnit slå i tidsgränsen ovan utan att ett
           enda byte begärts, och rutan hade slocknat för en bild som aldrig ens efterfrågats. */
        <img
          src={url}
          alt=""
          /* Miniatyren ÄR skärmens innehåll, och den är 10-20 kB. Den ska gå före allt annat
             webbläsaren råkar ha i kö, och avkodas utan att hålla upp ritningen av de andra tre. */
          fetchPriority="high"
          decoding="async"
          onLoad={() => setState("klar")}
          onError={() => setState("död")}
        />
      ) : url === undefined && searching ? (
        <span className="candidate-photo-empty is-searching" aria-hidden="true" />
      ) : (
        /* Ingen bild gick att hämta (servern sa null, bilden hängde, pollningen gav upp). En tom ruta säger inte varför — ett besked gör det. Modellen går fortfarande att välja på namnet. */
        <span className="candidate-photo-empty candidate-photo-none">
          {/* Ett tomt bildfält med streck över: läses som "ingen bild" även innan man hunnit läsa texten. */}
          <svg className="candidate-photo-none-icon" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <circle cx="9" cy="10" r="1.6" />
            <path d="M3.5 17l5-4.5 3.5 3 3-2.5 5.5 4.5" />
            <path d="M4 3l16 18" />
          </svg>
          {/* En utgången modell har ofta ingen katalogbild kvar. Det är en förklaring, inget fel: säljaren ska förstå varför rutan är tom. */}
          {discontinued && <span className="candidate-photo-badge">{t("Utgången modell")}</span>}
          <span className="candidate-photo-note">{discontinued ? t("Ingen bild kunde hämtas") : t("Tyvärr kunde ingen bild hämtas")}</span>
        </span>
      )}
    </span>
  );
}

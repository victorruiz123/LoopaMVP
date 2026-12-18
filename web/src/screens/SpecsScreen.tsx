import { useMemo, useState } from "react";
import type { GeneratedListing, ListingAttribute } from "../types";
import { saveListingDetails } from "../api";
import { EditFot } from "../components/ListingView";
import { ArrowLeftIcon, ChevronRight } from "../components/icons";
import BrandAvatar from "../components/BrandAvatar";
import FlowSteps from "../components/FlowSteps";
import FurnitureRender from "../components/FurnitureRender";
import { archetypeFor, buildModel, parseDimensions } from "../lib/furnitureModel";
import { delaUpp, visaMatt } from "../lib/matt";
import { formatSek } from "../lib/price";
import { usePageTitle } from "../lib/pageTitle";
import { useT } from "../lib/i18n";

const STATUS_LABELS: Record<string, string> = {
  full: "Allt belagt med källa",
  partial: "Delvis belagt",
  fallback: "Kunde inte beläggas mot källor",
};

/**
 * Annonsen, som den ser ut direkt efter modellvalet.
 *
 * NYPRIS STÅR MED, ALLTID, under "Specifikationer" (beslut 2026-12-12). Det var tidigare utelämnat med motiveringen att
 * säljaren ska förhålla sig till vad möbeln är värd i dag och inte till vad den kostade ny — men prisförslaget står
 * på nästa skärm och är tydligt märkt som andrahandspris, och en uppgift som finns ska inte gömmas. Är nypriset okänt
 * står det "Okänt" i stället för att raden försvinner: säljaren ska se att vi letat, inte undra om vi glömt.
 * Länken står bara när sidan den pekar på gäller just den här möbeln (server/src/kallkontroll.ts).
 *
 * SKÄRMEN ÄR INTE LÄNGRE ETT STEG I SÄLJARFLÖDET (2026-12-17): mått, specifikationer och prisförslag ligger nu på
 * EN granskningssida (ReviewScreen), som bygger på de två delarna härifrån — `MattSektion` och `SpecSektion` — så att
 * säljaren slipper en skärm och ett tryck för att kvittera en uppgift som kortet visar igen. Skärmen finns kvar
 * för den som öppnar den utanför flödet (köparflödet visar den för en annons som inte är köparens).
 */
export default function SpecsScreen({
  jobId,
  card: franServern,
  onNext,
  onBack,
}: {
  /** Utan jobb går måtten inte att rätta — köparflödet visar samma skärm för en annons som inte är köparens. */
  jobId?: string;
  card: GeneratedListing;
  onNext: () => void;
  onBack: () => void;
}) {
  const t = useT();
  /*
   * Det säljaren sparat, tills nästa poll bär det. Servern svarar inte med annonsen här — oftast finns
   * inget besiktningsresultat att svara med än — så skärmen visar de rader den själv skickade. Pollen
   * ersätter dem med samma rader, nu med serverns märkning, och pipelinen skriver inte över dem (se
   * `behallSaljarensRattelser` på servern).
   */
  const [sparade, setSparade] = useState<ListingAttribute[] | null>(null);
  const card = useMemo(
    () => (sparade ? { ...franServern, attributes: sparade } : franServern),
    [franServern, sparade],
  );
  const name = card.identity.exactProduct ?? card.identity.variant ?? t("Möbel");
  usePageTitle("Mått och specifikationer");

  return (
    <div className="screen screen-light specs-screen">
      <button className="btn btn-text btn-back" onClick={onBack}>
        <ArrowLeftIcon /> {t("Byt modell")}
      </button>

      <header className="specs-head">
        <FlowSteps current={3} />
        <div className="price-identity">
          {card.identity.brand && <BrandAvatar name={card.identity.brand} size={30} />}
          <span>{name}</span>
        </div>
        <div className={`card-confidence card-confidence-${card.status ?? "partial"}`}>
          {t(STATUS_LABELS[card.status ?? "partial"] ?? card.status ?? "")}
        </div>
      </header>

      {/* Måtten och specifikationerna svarar på samma fråga från två håll, så i datorvyn ligger de
          bredvid varandra. Omslaget är genomskinligt på telefonen — se .specs-grid i styles.css. */}
      <div className="specs-grid">
        <MattSektion jobId={jobId} card={card} onSaved={setSparade} />
        <SpecSektion card={card} />
      </div>

      <section className="card-block">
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

      <button className="btn btn-primary next-step" onClick={onNext}>
        <span>{t("Se prisförslaget")}</span>
        <span className="next-step-meta">
          <ChevronRight size={18} />
        </span>
      </button>
    </div>
  );
}

/**
 * Måtten: tre tal att hålla mot tumstocken, med en still bild av möbeln, och en väg att rätta dem.
 *
 * Utbruten ur skärmen så att granskningssidan kan ha samma block. Kortet kommer utifrån (med säljarens
 * senast sparade rader redan påförda), och ett lyckat sparande meddelas via `onSaved` — den som äger
 * kortet bestämmer hur raderna bärs vidare.
 *
 * ALLA mått hamnar här — också armstödshöjd, sittdjup och rygghöjd — och inga bland specifikationerna
 * (lib/matt.ts). Raderna visar attributets EGEN text ("80–82 cm"), inte ett avrundat tal: det säljaren ska
 * kontrollera mot sin tumstock är det källan påstod. Ett uppskattat mått står alltid med "ca".
 */
export function MattSektion({
  jobId,
  card,
  onSaved,
}: {
  jobId?: string;
  card: GeneratedListing;
  onSaved?: (attributes: ListingAttribute[]) => void;
}) {
  const t = useT();
  const [utkast, setUtkast] = useState<Record<string, string> | null>(null);
  const [sparar, setSparar] = useState(false);
  const [sparfel, setSparfel] = useState<string | null>(null);
  const { matt: dimRows } = useMemo(() => delaUpp(card.attributes), [card.attributes]);
  /**
   * Samma modell och samma vy som annonsen ritar möbeln i.
   *
   * Måttsteget hade förut en egen, enklare figur. Två figurer av samma möbel i samma flöde är en för
   * mycket: säljaren ska känna igen bilden när den kommer tillbaka på kortet, och det gör hen bara
   * om det är samma bild.
   *
   * Här står den STILL — en bild snett framifrån, inte en figur att vrida på. Frågan under är
   * "kan det stämma?", och den besvaras med tumstocken i handen mot de tre talen i listan. Att
   * svänga in möbeln och vagga vidare med den lade en sekund framför en bild som ändå skulle läsas
   * i vila, och bjöd in till en runda kring en möbel som inte har något på baksidan att visa. Först
   * på kortet, där skadorna sitter som numrerade punkter, finns det något att vrida fram — och där
   * rör den sig fortfarande.
   */
  const model = useMemo(() => {
    const archetype = archetypeFor(card.identity.category, card.listing.title);
    const dims = parseDimensions(card.attributes, archetype);
    return dims
      ? buildModel(archetype, dims, card.attributes, {
          category: card.identity.category,
          title: card.listing.title,
          variant: card.identity.variant,
        })
      : null;
  }, [card]);
  const hasDims = dimRows.length > 0 || !!model;
  // Ingen källa gav några mått, så de här kommer ur tabellen över typiska mått för möbeltypen. Frågan
  // under rubriken är densamma — kan det stämma? — men säljaren ska veta att det är en gissning hen
  // rättar, inte en uppgift hen kontrollerar.
  const dimsEstimated = dimRows.length > 0 && dimRows.every((r) => r.attr.estimated);
  // Bara några är uppskattade (typiskt: bredden saknades hos källorna): de står med "ca" och säljaren ska veta att just de är gissningar.
  const dimsDelvisEstimerade = !dimsEstimated && dimRows.some((r) => r.attr.estimated);
  // Måtten kommer ur måttminnet: andra säljare av samma modell har mätt dem. Frågan är densamma,
  // men hen ska veta att talen är uppmätta och inte belagda — och att hens eget svar bär vidare.
  const dimsFranSaljare = dimRows.length > 0 && !dimsEstimated && dimRows.some((r) => r.attr.fromSellers);
  /**
   * Rättar måtten på plats. Bara värdena: raderna är de fem mått en möbel mäts i, och det säljaren
   * håller i är en tumstock, inte en lista att bygga om. Resten av uppgifterna rättas på annonsen.
   *
   * Hela listan skickas, eftersom servern ersätter den. Orörda rader känns igen där och behåller sin
   * källa; en ändrad rad blir "angivet av dig".
   */
  const oppna = () => {
    setSparfel(null);
    setUtkast(Object.fromEntries(dimRows.map(({ attr }) => [attr.key + attr.label, attr.value])));
  };
  const spara = async () => {
    if (!utkast || !jobId) return;
    const attributes = card.attributes.map((a) => {
      const nytt = utkast[a.key + a.label]?.trim();
      return nytt && nytt !== a.value ? { ...a, value: nytt, sourceUrl: null, estimated: false, sellerEdited: true } : a;
    });
    setSparar(true);
    setSparfel(null);
    try {
      await saveListingDetails(jobId, { attributes });
      onSaved?.(attributes);
      setUtkast(null);
    } catch (err) {
      setSparfel(err instanceof Error ? err.message : t("Måtten kunde inte sparas just nu."));
    } finally {
      setSparar(false);
    }
  };

  if (!hasDims) return null;
  return (
    /* Måtten får ett eget segment. De är det säljaren lättast kan kontrollera mot verkligheten —
       en tumstock räcker — och därför också det enda vi frågar rakt ut om. */
    <section className="card-block dim-block">
      <h3>{t("Måtten")}</h3>
      <p className="dim-question">
        {dimsEstimated
          ? t("Måtten gick inte att belägga mot någon källa. Det här är typiska mått för möbeltypen — stämmer de?")
          : dimsFranSaljare
            ? t("Måtten är uppmätta av andra säljare av samma modell. Stämmer de på din?")
            : dimsDelvisEstimerade
              ? t("Måtten med ca är uppskattade: de gick inte att belägga mot någon källa. Stämmer de?")
              : t("Såhär blev måtten. Kan det stämma?")}
      </p>
      {model && (
        <div className="dim-render">
          <FurnitureRender model={model} still />
        </div>
      )}
      {utkast ? (
        <div className="listing-edit">
          <dl className="dim-list">
            {dimRows.map(({ label, attr }) => (
              <div key={attr.key + attr.label} className="dim-row">
                <dt>
                  <label htmlFor={`dim-${attr.key + attr.label}`}>{t(label)}</label>
                </dt>
                <dd>
                  <input
                    id={`dim-${attr.key + attr.label}`}
                    className="listing-edit-varde dim-edit-varde"
                    value={utkast[attr.key + attr.label] ?? ""}
                    placeholder={visaMatt(attr)}
                    onChange={(e) => setUtkast((u) => (u ? { ...u, [attr.key + attr.label]: e.target.value } : u))}
                  />
                </dd>
              </div>
            ))}
          </dl>
          <EditFot sparar={sparar} fel={sparfel} onAvbryt={() => setUtkast(null)} onSpara={() => void spara()} />
        </div>
      ) : (
        <>
          <dl className="dim-list">
            {dimRows.map(({ label, attr }) => (
              <div key={attr.key + attr.label} className="dim-row">
                <dt>{t(label)}</dt>
                <dd>
                  {visaMatt(attr)}
                  {attr.sellerEdited ? (
                    <span className="card-est">{t("angivet av dig")}</span>
                  ) : attr.fromSellers ? (
                    /* Ingen källa gav måttet, men någon har mätt modellen: medianen av vad
                       säljare av samma möbel skrivit in här (se mattminne.ts på servern).
                       Märks som vad det är — det är varken belagt eller en gissning. */
                    <span className="card-est">{t("uppmätt av säljare")}</span>
                  ) : (
                    attr.estimated && <span className="card-est">{t("uppskattat")}</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          {jobId && dimRows.length > 0 && (
            <button type="button" className="listing-edit-knapp dim-edit-knapp" onClick={oppna}>
              {t("Stämmer detta inte? Ändra måtten")}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Specifikationerna med nypriset först. Nypriset står ALLTID med: okänt = "Okänt", aldrig en rad som
 * försvinner, och länken kommer bara med när sidan gäller just den här möbeln. Se rubriken på skärmen.
 */
export function SpecSektion({ card }: { card: GeneratedListing }) {
  const t = useT();
  const { ovrigt: other } = useMemo(() => delaUpp(card.attributes), [card.attributes]);
  const retail = card.pricing?.retailPriceSek ?? null;
  const retailKalla = card.pricing?.retailPriceSourceUrl ?? null;
  return (
    <section className="card-block">
      <h3>{t("Specifikationer")}</h3>
      <dl className="card-specs">
        <div className="card-spec card-spec-nypris">
          <dt>{t("Nypris")}</dt>
          <dd>
            {retail !== null ? formatSek(retail) : <span className="muted">{t("Okänt")}</span>}
            {retail !== null && retailKalla && (
              <a className="card-src" href={retailKalla} target="_blank" rel="noreferrer">
                {t("källa")}
              </a>
            )}
          </dd>
        </div>
        {other.map((a) => (
          <div key={a.key + a.label} className="card-spec">
            <dt>{a.label}</dt>
            <dd>
              {a.value}
              {a.sourceUrl ? (
                <a className="card-src" href={a.sourceUrl} target="_blank" rel="noreferrer">
                  {t("källa")}
                </a>
              ) : (
                a.estimated && <span className="card-est">{t("uppskattat")}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

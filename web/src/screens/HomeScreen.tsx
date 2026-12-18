import { useEffect, useMemo, useRef, useState } from "react";
import type { FurnitureIdentity } from "../types";
import { SearchIcon, CloseIcon } from "../components/icons";
import Avatar from "../components/Avatar";
import { useAuth } from "../auth/AuthProvider";
import { KNOWN_BRANDS } from "../lib/brands";
import { LOOPA_FEE_CAP_SEK, LOOPA_PERCENT } from "../lib/fees";
import { formatSek } from "../lib/price";
import { POPULAR_BRANDS, VITRIN } from "../lib/brandSeed";
import { brandLook, brandNameStyle, harEgenIdentitet } from "../lib/brandLook";
import HurFungerarDet from "../components/HurFungerarDet";
import LetarDuMobel from "../components/LetarDuMobel";
import HemFlikar from "../components/HemFlikar";
import SprakKnapp from "../components/SprakKnapp";
import { Band, HeroScen, Steg } from "../components/HomeExtras";
import { usePageTitle } from "../lib/pageTitle";
import { useT } from "../lib/i18n";
import { useViewMode } from "../lib/viewMode";
import { sparadInbjudan } from "../lib/referral";
import { sparadPartner } from "../lib/partner";
import { BLOGG_RUBRIK, INLAGG } from "../lib/blogg";
import { hamtaInbjudare, hamtaMinInbjudare } from "../api";

function fold(s: string): string {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

const POPULAR_SET = new Set(POPULAR_BRANDS.map(fold));

/**
 * Alla märken, i den ordning rutnätet ska MÖTA blicken.
 *
 * Tre lager, och ordningen är visuell och inte alfabetisk — rutnätet är en hylla med varumärken,
 * inte ett register:
 *
 *   1. Skyltningen (VITRIN): IKEA och Mio först, sedan soffhandeln, sedan hus med egen ordbild.
 *   2. Resten av märkena som har en egen husfärg och bokstavsform (brandLook.ts).
 *   3. Korpusen. Beigea neutraler, för om dem säger tabellen ingenting.
 *
 * Utan lager 1 och 2 fortsatte listan med volymhandeln — snarlika röda och blå rutor — och man
 * missade att brickorna alls bär märkenas egen identitet.
 *
 * ORDNINGEN GÄLLER BARA DEN TOMMA RUTAN. Söker man något söks hela korpusen igenom, och hittas
 * märket ändå inte går det att skriva in. Listan är en genväg, inte en gräns.
 */
const ALL_BRANDS = (() => {
  const alla = [
    ...POPULAR_BRANDS,
    ...KNOWN_BRANDS.map((b) => b.name).filter((n) => !POPULAR_SET.has(fold(n))),
  ];
  const vitrin = new Set(VITRIN.map(fold));
  // Skyltningens egen ordning bevaras; namnen tas ur listan ovan så stavningen förblir korpusens.
  const forst = VITRIN.map((v) => alla.find((n) => fold(n) === fold(v))).filter((n): n is string => !!n);
  const ovriga = alla.filter((n) => !vitrin.has(fold(n)));
  return [
    ...forst,
    ...ovriga.filter((n) => harEgenIdentitet(n)),
    ...ovriga.filter((n) => !harEgenIdentitet(n)),
  ];
})();

/**
 * Märket väljs direkt ur listan — inget ark, ingen bekräftelseknapp.
 *
 * Att välja märke ÄR att börja: det finns inget andra beslut på den här skärmen att vänta in, så en
 * "fortsätt"-knapp hade bara varit ett extra tryck för att bekräfta något som redan var sagt. Vägen
 * tillbaka finns på nästa skärm.
 */
export default function HomeScreen({
  onStartScan,
  onOpenProfile,
  dealId,
}: {
  onStartScan: (identity: FurnitureIdentity) => void;
  onOpenProfile: () => void;
  /**
   * Affären säljaren kom hit från (Trygg affär), när de klickat "Filma möbeln" i sitt affärsrum.
   *
   * Startsidan hämtar då förifyllningen och hoppar över märkesvalet: säljaren har redan skrivit
   * märket i sin egen annons, och att be dem göra om det är att be dem bevisa något de just visat.
   */
  dealId?: string | null;
}) {
  const t = useT();
  const { profile, user, loading } = useAuth();
  /** Datorvyn flyttar "Letar du möbel?" från raden före sidfoten upp i topplisten. */
  const dator = useViewMode() === "desktop";
  usePageTitle(null);
  const [query, setQuery] = useState("");
  const [hurOppen, setHurOppen] = useState(false);
  const sokRef = useRef<HTMLInputElement>(null);
  /** "Börja sälja": på telefonen ligger märkeslistan under hjälten, på datorn bredvid — i båda fallen
      är nästa handling att välja märke, så knappen för blicken dit och ställer markören i sökfältet. */
  const tillMarken = () => {
    const ruta = document.getElementById("marken");
    ruta?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    window.setTimeout(() => sokRef.current?.focus({ preventScroll: true }), 450);
  };

  /**
   * INBJUDAN. Kom besökaren via en väns länk (loopa.nu/?ref=KOD) blir sidan en inbjudan: rubriken
   * säger vem som bjöd in, och allt som inte leder till att lägga upp en annons — köpvägen,
   * möbelparaden — lämnar plats. Märkesvalet står kvar, för det ÄR första steget i annonsen.
   *
   * TVÅ KÄLLOR, i den ordningen:
   *   1. Koden i webbläsaren — för den som ännu inte loggat in. Läses en gång, vid första ritningen:
   *      anspråket i AuthProvider tömmer den så fort en session finns, och sidan ska inte byta rubrik
   *      under den som just börjat läsa.
   *   2. Kontot — för den som redan är inloggad och kopplad till en inbjudare. Utan den försvann
   *      rubriken så fort den inbjudna gick till profilen och tillbaka, eftersom koden då var tömd.
   *      Servern svarar så länge inbjudan är öppen, alltså tills den första annonsen är upplagd.
   */
  const [inbjudningskod] = useState(() => sparadInbjudan());
  const [inbjudare, setInbjudare] = useState<{ namn: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    if (inbjudningskod) {
      hamtaInbjudare(inbjudningskod)
        .then((svar) => live && setInbjudare(svar))
        .catch(() => undefined);
    } else if (user) {
      hamtaMinInbjudare()
        .then((svar) => live && setInbjudare(svar.oppen ? { namn: svar.namn } : null))
        .catch(() => undefined);
    }
    return () => { live = false; };
  }, [inbjudningskod, user]);
  const inbjuden = inbjudare !== null;

  /**
   * PARTNERN. Kom besökaren via en partners länk (loopa.nu/p/<slug>, se lib/partner.ts) står
   * "loopa × partnerns logga" överst. Ingressen säger 0 kr i avgift BARA för en partner med 0 %-avtal
   * (Global Flytt); en spårlänk (Skandiamäklarna) får loggan men vanlig text och vanliga villkor.
   * Går före inbjudan — länken säljaren nyss klickade på är den som förklarar varför de är här.
   */
  const [partner] = useState(() => {
    const p = sparadPartner();
    return p && (p.logga || p.ordmarke) ? p : null;
  });

  /**
   * Partnerns eget märke först i rutnätet (Massproductions på deras länk). Bara för den här
   * besökaren: alla andra ser skyltningens vanliga ordning.
   */
  const marken = useMemo(() => {
    const forsta = partner?.forstaMarke;
    if (!forsta) return ALL_BRANDS;
    const namn = ALL_BRANDS.find((n) => fold(n) === fold(forsta)) ?? forsta;
    return [namn, ...ALL_BRANDS.filter((n) => fold(n) !== fold(forsta))];
  }, [partner]);

  /**
   * Förifyllningen från affären, hämtad en gång.
   *
   * Går rakt in i filmningen när märket är känt: säljaren kom hit för att filma sin möbel, inte för
   * att välja märke ur en lista. Faller anropet står startsidan kvar som vanligt — förifyllningen är
   * en genväg, inte en grind.
   */
  useEffect(() => {
    if (!dealId || loading || !user) return;
    let live = true;
    void import("../affar/api")
      .then(({ fetchDeal }) => fetchDeal(dealId))
      .then((r) => {
        if (!live) return;
        const p = r.prefill;
        if (p?.brand) onStartScan({ brand: p.brand, model: p.model ?? "" });
      })
      .catch(() => undefined);
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dealId, loading, user]);

  const shown = useMemo(() => {
    const q = fold(query);
    if (!q) return marken;
    const hits = marken.filter((n) => fold(n).includes(q));
    hits.sort((a, b) => Number(!fold(a).startsWith(q)) - Number(!fold(b).startsWith(q)));
    return hits;
  }, [query, marken]);

  const typed = query.trim();
  const exact = shown.some((n) => fold(n) === fold(typed));

  return (
    <div className="screen screen-light home">
      <div className="home-top">
      {/*
        Topplisten: ordmärket till vänster, profilen till höger.

        Här stod en länk till butiken. Den är borta: raden ska bära avsändaren och vägen till kontot,
        inte en andra hylla. Vägen till butiken finns kvar i foten och i butikens egen topplist.

        I DATORVYN står "Letar du möbel?" till vänster om profilbrickan. Telefonens topprad rymmer
        ordmärket och brickan och ingenting mer, men på en datorskärm ligger hela mitten tom — och
        där kostar knappen ingenting av säljflödet samtidigt som letandet slutar vara det sista man
        ser före sidfoten. Den står till VÄNSTER om brickan av samma skäl som "Sälj" gör det i
        butikens topplist: profilen är radens ände, och något utanför den läser som om DEN vore det.
      */}
      <div className={`home-bar ${partner && !partner.utanProvision ? "home-bar-partner" : ""}`}>
        {partner && !partner.utanProvision ? (
          /* En spårlänks partner (Skandiamäklarna) står bredvid vårt ordmärke i topplisten —
             "loopa × partner" som EN logga, och resten av sidan är den vanliga. */
          <span className="home-wordmark-par" aria-label={`loopa × ${partner.namn}`}>
            <span className="home-wordmark">loopa</span>
            <span className="home-wordmark-x" aria-hidden>×</span>
            {partner.logga ? (
              <img src={partner.logga} alt={partner.namn} />
            ) : (
              <span className="home-wordmark-ord">{partner.ordmarke}</span>
            )}
          </span>
        ) : (
          <span className="home-wordmark">loopa</span>
        )}
        <HemFlikar aktiv="salj" />
        <div className="home-bar-hoger">
          {dator && !inbjuden && <LetarDuMobel varifran="/" variant="bar" />}
          <SprakKnapp />
          {/* Ingen knapp alls medan sessionen läses: att gissa fel i en tiondels sekund byter ut
              brickan framför ögonen på den som just siktat in sig på den. */}
          {!loading && (
            <button
              className={`home-bar-profil ${user ? "home-bar-profil-inne" : ""}`}
              onClick={onOpenProfile}
              aria-label={user ? t("Din profil") : t("Logga in")}
              title={user ? shortName(profile?.full_name ?? profile?.username, user.email) : t("Logga in")}
            >
              <Avatar profile={profile} email={user?.email} inloggad={!!user} size={21} />
            </button>
          )}
        </div>
      </div>

      {/*
        HERON.

        Rubriken säger vad man kan få gjort åt sig, inte vad man ska göra: "Låt loopa sälja din möbel"
        i stället för "Sälj din möbel". Skillnaden är hela erbjudandet — den som står med en soffa hen
        inte orkar med behöver höra att någon annan tar över, inte få en uppmaning till.

        Ingressen bär invändningen direkt efter löftet. "Möt aldrig köparen" är det som avgör för
        många, och det ska inte ligga tre skärmar ned.
      */}
      <header className="home-hero" data-matt="salj_hero">
        {partner && partner.utanProvision ? (
          <>
            <div className="partner-lockup" aria-label={`loopa × ${partner.namn}`}>
              <span className="home-wordmark">loopa</span>
              <span className="partner-lockup-x" aria-hidden>×</span>
              <img className="partner-lockup-logga" src={partner.logga ?? undefined} alt={partner.namn} />
            </div>
            <h1 className="home-rubrik">
              {t("Låt")} <span className="home-rubrik-loopa">loopa</span> {t("sälja din möbel.")}
            </h1>
            <p className="home-ingress">
              {partner.utanProvision
                ? t("Som kund hos {partner} säljer du utan avgift – Loopa tar 0 kr. Filma möbeln, så skriver vi annonsen, sätter priset och säljer den åt dig.", {
                    partner: partner.namn,
                  })
                : t("AI identifierar, granskar och säljer din möbel. Möt aldrig köparen!")}
            </p>
          </>
        ) : inbjuden ? (
          <>
            <h1 className="home-rubrik">
              {inbjudare.namn ? t("{namn} bjöd in dig!", { namn: inbjudare.namn }) : t("En vän bjöd in dig!")}
            </h1>
            <p className="home-ingress">
              {t("Lägg upp din möbel på en minut. Filma den, så skriver")} <span className="home-rubrik-loopa">loopa</span>{" "}
              {t("annonsen, sätter priset och säljer den åt dig – du möter aldrig köparen.")}
            </p>
          </>
        ) : (
          <>
            <h1 className="home-rubrik">
              {t("Låt")} <span className="home-rubrik-loopa">loopa</span> {t("sälja din möbel.")}
            </h1>
            <p className="home-ingress">
              {t("AI identifierar, granskar och säljer din möbel. Möt aldrig köparen!")}
            </p>
          </>
        )}
        {/* Vägen till förklaringen. En knapp och inte en textlänk: det är sidans andra handling
            efter att välja märke, och den som tvekar ska se att det finns någonstans att fråga. */}
        <div className="home-knappar">
          <button className="home-start-knapp" data-matt="salj_start" onClick={tillMarken}>
            {t("Börja sälja")}
          </button>
          <button className="home-hur-knapp" data-matt="salj_hur" onClick={() => setHurOppen(true)}>
            {t("Hur fungerar det?")}
          </button>
        </div>

        {/* Redesign: möblerna står nu på ett orange klot, med stämpel och SÅLD-märke, och syns även
            på telefonen (mindre). Se HomeExtras.tsx. */}
        {!inbjuden && <HeroScen />}
      </header>

      <section className="home-marken" id="marken" data-matt="salj_marken">
        <h2 className="home-marken-rubrik">{t("Vilket märke har din möbel?")}</h2>

        <div className="home-sok">
          <span className="home-sok-ikon">
            <SearchIcon />
          </span>
          <input
            ref={sokRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Sök märke, t.ex. String eller HAY")}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label={t("Sök märke")}
          />
          {query && (
            <button type="button" className="home-sok-rensa" onClick={() => setQuery("")} aria-label={t("Rensa")}>
              <CloseIcon size={12} />
            </button>
          )}
        </div>

        {/*
          RUTAN RULLAR INUTI SIG SJÄLV, och det är avsiktligt.

          Märkena är tvåhundra. Lades de rakt på sidan blev startsidan en oändlig lista där priset och
          allt annat hamnade utom räckhåll — och den som inte hittade sitt märke på skärm ett visste
          inte om det fanns fler. Med en egen ram och en egen rullning är listan ett OBJEKT: den har
          en kant, den har ett slut, och raden under säger hur många som ligger i den.
        */}
        <div className="home-marken-ram">
          <div className="home-marken-rutnat">
            {shown.map((name) => {
              const look = brandLook(name);
              // Märkets egen stavning när den skiljer sig från korpusens — se `wordmark`.
              const ordbild = look.wordmark ?? name;
              return (
                <button
                  key={name}
                  className="home-marke"
                  style={{
                    background: look.bg,
                    color: look.fg,
                    boxShadow: look.ring ? "inset 0 0 0 1px hsl(34 18% 7% / 0.13)" : "none",
                  }}
                  onClick={() => onStartScan({ brand: name, model: "" })}
                >
                  <span
                    /* Långa namn får ett steg mindre. "CARL HANSEN & SØN" bryter annars mitt i
                       ordet på en tvåspaltig telefon, och ett märke man inte kan läsa på en rad är
                       ett märke man inte känner igen — vilket är hela skälet brickorna finns. */
                    className={`home-marke-namn ${ordbild.length > 13 ? "home-marke-namn-lang" : ""}`}
                    style={{
                      ...brandNameStyle(name),
                      // Spärren skjuter texten åt höger; halva spärren tillbaka centrerar ordet.
                      // Gäller inte märken som satt en egen spärr i `stil` — då kompenserar
                      // indraget för en spärr som inte längre finns, och ordet hamnar snett.
                      textIndent:
                        (look.type === "wide" || look.type === "lower") && !look.stil?.letterSpacing
                          ? "0.16em"
                          : undefined,
                    }}
                  >
                    {ordbild}
                  </span>
                </button>
              );
            })}

            {typed && !exact && (
              <button
                className="home-marke home-marke-eget"
                onClick={() => onStartScan({ brand: typed, model: "" })}
              >
                <span className="home-marke-namn">{t("Använd ”{namn}”", { namn: typed })}</span>
              </button>
            )}
          </div>
        </div>

        {/* Raden under ramen: hur många som ligger i den, och att den går att rulla. Den högra halvan
            försvinner när allt får plats — en uppmaning att skrolla i en lista utan mer under sig är
            en lögn man upptäcker direkt. */}
        <div className="home-marken-fot">
          <span>
            {query
              ? t("{antal} träffar", { antal: shown.length })
              : t("{antal} märken", { antal: shown.length })}
          </span>
          {shown.length > 8 && <span className="home-marken-mer">{t("Skrolla för fler ↓")}</span>}
        </div>
      </section>
      </div>{/* /home-top */}

      <Band />
      <Steg />

      {/*
        Vad det kostar, och vad det inte kostar.

        Andelen stod förut som en rad i mängden. Den är istället sidans sista block och skriven som
        två meningar: vad vi tar, och att ett misslyckande är gratis. Den andra meningen är den som
        faktiskt sänker tröskeln — risken med att prova är noll, och det ska stå med lika stora
        bokstäver som avgiften.
      */}
      {/* TAKET STÅR MED HÄR OCH INTE BARA I SÄLJBEKRÄFTELSEN. Utan det läser raden som att en soffa
          för 12 000 kr kostar 2 400 kr att sälja — vilket är fel åt det håll som gör att man inte
          provar, och just på de möbler där det är mest värt att göra det. */}
      <section className="home-avgift" data-matt="salj_avgift">
        <div className="home-wrap home-avgift-inre">
          <h2 className="home-avgift-rubrik">{t("Vad det kostar")}</h2>
          {/* Prislappen: hålet och snöret är det som gör den till en lapp och inte till en ruta. */}
          <div className="prislapp">
            <span className="prislapp-hal" aria-hidden="true" />
            <span className="home-avgift-tal">{LOOPA_PERCENT} %</span>
            <p>
              {t(
                "av försäljningspriset går till Loopa, men aldrig mer än {tak}. Resten är ditt — och blir möbeln inte såld kostar det inget.",
                { tak: formatSek(LOOPA_FEE_CAP_SEK) },
              )}
            </p>
          </div>
        </div>
      </section>

      {/*
        Sista raden före sidfoten — i mobilvyn, och medvetet sist där.
        Sidan handlar om att SÄLJA. Den som ändå letar efter något ska mötas av en väg, men först
        efter att säljflödet fått hela sidan: under avgiften, ovanför sidfoten, aldrig i heron.

        I datorvyn står den i stället som knapp i topplisten (se ovan) och raden här utgår. Två
        ingångar till samma vy på samma sida hade varit en upprepning, och den i toppen är den som
        faktiskt syns — den nedersta raden på en datorskärm är den man skrollat förbi.
      */}
      {!dator && !inbjuden && (
        <div className="home-wrap home-letar">
          <LetarDuMobel varifran="/" />
        </div>
      )}

      <footer className="home-fot" data-matt="salj_fot">
        <div className="home-wrap home-fot-inre">
        <span className="home-wordmark home-fot-ordmark">loopa</span>
        {/* Adressen står här och inte bara i villkoren: den som undrar något som sidan inte svarar
            på ska hitta ett sätt att fråga utan att leta. */}
        <span className="home-fot-kontakt">
          <span className="home-fot-ort">{t("Loopa AI · Möbler i Stockholm")}</span>
          <a className="home-fot-mail" href="mailto:info@loopa.nu">
            info@loopa.nu
          </a>
        </span>
        {/* Guiderna, diskret i foten: sidan handlar om att sälja, men varje inlägg behöver en länk
            härifrån för att sökmotorerna ska hitta och värdera det. Se lib/blogg.ts. */}
        <nav className="home-guider" aria-label={BLOGG_RUBRIK}>
          <a className="home-guider-rubrik" href="/blogg">{BLOGG_RUBRIK}</a>
          {INLAGG.map((i) => (
            <a key={i.slug} href={`/blogg/${i.slug}`}>
              {i.titel}
            </a>
          ))}
        </nav>
        </div>
        {/* Jätteordmärket längst ned: loggan, oförändrad, men så stor att den bär sidfoten. */}
        <div className="home-fot-jatte" aria-hidden="true">loopa</div>
      </footer>

      <HurFungerarDet open={hurOppen} onClose={() => setHurOppen(false)} />
    </div>
  );
}

/** Förnamnet räcker som titel på profilknappen; hela adressen är ingen etikett. */
function shortName(name: string | null | undefined, email: string | null | undefined): string {
  const source = name || email?.split("@")[0] || "Profil";
  return source.split(/\s+/)[0];
}

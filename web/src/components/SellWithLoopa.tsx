import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { claimGuestJobs, getTraderaState, publishToTradera } from "../api";
import { useAuth } from "../auth/AuthProvider";
import AuthScreen from "../screens/AuthScreen";
import { sparadPartner } from "../lib/partner";
import { CheckIcon, CloseIcon } from "./icons";
import ProcessFeedback from "./ProcessFeedback";
import ErsattningsVal from "./ErsattningsVal";
import AnnonsStatistik from "./AnnonsStatistik";
import LegalLink from "./LegalLink";
import HamtadressKort from "./HamtadressKort";
import { useT } from "../lib/i18n";
import * as flode from "../lib/flode";
import { formatSek } from "../lib/price";
import { LOOPA_FEE_CAP_SEK } from "../lib/fees";
import { formatDropDate, ladderRungs } from "../lib/priceLadder";
import type { ChannelPlan, ErsattningsTyp, MassproductionsErbjudande, PriceLadder, SaljVillkor, TraderaPlan, TraderaState } from "../types";
import blocketMark from "../assets/kanaler/blocket.png";
import traderaMark from "../assets/kanaler/tradera.png";
import facebookMark from "../assets/kanaler/facebook.png";

/**
 * Kanalerna som de står under knappen: namn och märke. Loopa Butik ligger inte här — den är ingen
 * kanalplan på servern utan dit varje godkänd annons går, och den står alltid först.
 *
 * Märkena är marknadsplatsernas egna appikoner, beskurna till en genomskinlig kvadrat (96 px, ritas
 * i 20). De importeras som moduler så att Vite lägger dem under /app-assets med resten av bygget —
 * en fil i public/ hade hamnat på sajtens rot, där marknadssajten också ligger.
 */
const KANALER: Record<ChannelPlan["channel"], { namn: string; mark: string }> = {
  tradera: { namn: "Tradera", mark: traderaMark },
  blocket: { namn: "Blocket", mark: blocketMark },
  // Bara "Marketplace": märket bredvid säger redan Facebook, och hela namnet bröt raden på telefon.
  facebook: { namn: "Marketplace", mark: facebookMark },
};

/**
 * "Sälj med Loopa" — sista steget i annonsen.
 *
 * Knappen hette förut "Publicera på Tradera", och det var att sälja produkten på sin sämsta halva:
 * säljaren fick i uppgift att publicera något, på en marknadsplats de själva skulle hålla reda på.
 * Det Loopa gör är att SÄLJA möbeln. VAR den hamnar är hur vi gör det, inte vad säljaren beställer,
 * och står därför inte på skärmen alls längre — varken i rubriken eller i bekräftelsen. Säljaren
 * lämnar över en försäljning; kanalen är vår sak, som budfirman är det.
 *
 * Knappen skickar ingenting nytt in i någon motor. Allt som läggs ut står redan på kortet ovanför:
 * annonstexten, specifikationerna, skicket och priset. Bekräftelsen upprepar därför inte kortet —
 * den visar annonsen som en annons och räknar upp villkoren man säger ja till.
 *
 * Ett klick lägger ut en riktig, publik annons. Det är också varför den har ett bekräftelsesteg: en
 * felaktig annons går att ta bort, men bara manuellt.
 *
 * Bekräftelsen täcker hela skärmen i stället för att bytas in i rutan här nere. Granskningen var
 * förut en lista som vek ut sig längst ned på en lång sida — det sista beslutet togs alltså i det
 * minsta utrymmet på skärmen, med resten av annonsen kvar ovanför som konkurrens. Nu är det den enda
 * bilden: här står vad som läggs ut och knappen som säger ja.
 */
export default function SellWithLoopa({
  jobId,
  coverUrl,
  onMyListings,
  onSellAnother,
  fastList = false,
  andrad = 0,
  direkt = false,
}: {
  jobId: string;
  /**
   * Ett tryck och inte tre: knappen lägger ut möbeln direkt, med villkoren som en rad under den i stället för
   * bekräftelsens ruta, två kryssrutor och en knapp till (2026-12-17).
   *
   * Bekräftelsen fanns för att ett tryck lägger ut en riktig, publik annons. Det som gör tryckmomentet säkert är
   * numera att säljaren redan granskat allt på sidan ovanför (ReviewScreen) — priset, skicket och måtten står
   * där, och "Du får …" står vid knappen — och att annonsen går att ta bort. Kryssrutorna var intyg, och en rad
   * som säger att trycket ÄR intyget är samma intyg utan två extra tryck. Texten bär båda åtagandena.
   *
   * Bekräftelsen finns kvar i ETT fall: när säljaren har en gratisförsäljning att välja om (`villkor.gratis`).
   * Valet har en kostnad och ska inte avgöras av ett förval bakom en knapp.
   */
  direkt?: boolean;
  /**
   * En fast säljlist längst ner på skärmen — beloppet och knappen — som syns medan säljaren läser
   * annonsen och försvinner när rutan själv kommer in i bild. Målet med annonssidan är att säljaren
   * trycker "Sälj med Loopa", och en knapp man bara hittar genom att scrolla ner är lätt att missa.
   * Av som förval; säljarens annonssida (ListingScreen) slår på den.
   */
  fastList?: boolean;
  /** Räknas upp när annonsen sparats i vyn ovanför: läget hämtas då direkt ("Vi håller på"). */
  andrad?: number;
  /**
   * Möbelns omslagsbild, till bekräftelsen.
   *
   * Bekräftelsen visade förut annonsen som en tabell med nio rader. En annons är en bild och ett
   * pris — den som ska godkänna att den läggs ut ska se DEN, inte en specifikation av den. Valfri:
   * blev det aldrig någon bild står förhandsvisningen på titeln och priset, vilket räcker.
   */
  coverUrl?: string | null;
  /** Vidare till profilen. Ritas bara i kvittot: dit går man när den här möbeln är avklarad. */
  onMyListings?: () => void;
  /**
   * Tillbaka till början, med en ny möbel.
   *
   * Kvittot är den enda skärmen i flödet som inte har något nästa steg — möbeln är överlämnad, och
   * utan en väg vidare är enda utvägen bakåtknappen till en annons man just blivit klar med. Den
   * som sålt en möbel har nästan alltid en till, och frågan ställs bäst precis här.
   */
  onSellAnother?: () => void;
}) {
  const t = useT();
  const { user, profile } = useAuth();
  /**
   * Kontot, det ALLRA sista steget. Gästen har filmat, prissatt och granskat hela annonsen utan konto;
   * först när "Ja, sälj den" trycks frågar vi efter det. Inloggningen ritas ovanpå annonsen så att
   * ingenting säljaren valt i bekräftelsen tappas, och publiceringen går iväg direkt efteråt.
   */
  const [kontoSteg, setKontoSteg] = useState(false);
  const [state, setState] = useState<TraderaState | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /**
   * Frågan om processen, öppnad av ja:et och av ingenting annat.
   *
   * Ligger HÄR och inte i kvittot, trots att den ritas ovanpå det: den hör till TRYCKET, inte till
   * skärmen efter. Kvittot ritas om varje gång pollningen svarar och kan stå kvar i timmar medan
   * annonsen granskas — en ruta som ägdes av kvittot hade behövt veta vilken av de visningarna som
   * följde på ett ja, och hade dykt upp igen vid fel tillfälle den dagen den inte visste.
   */
  const [fragarOmProcessen, setFragarOmProcessen] = useState(false);
  const timer = useRef<number | null>(null);
  /**
   * Partnern säljaren kom via (lib/partner.ts), läst en gång. Följer med både när villkoren visas och
   * när knappen trycks — servern sätter 0 % och märker annonsen. Se server.ts, saljvillkor.
   */
  const [partner] = useState(() => sparadPartner()?.slug ?? null);

  /** Pollar bara medan marknadsplatsens kö arbetar — annonsen går upp på 10-60 s. */
  const refresh = useCallback(async () => {
    // Ett väntande anrop åt gången. Utan det här startar tryck-på-knappen en andra pollningskedja
    // ovanpå den från monteringen, och de två fördubblar varandra för varje varv.
    if (timer.current) window.clearTimeout(timer.current);
    try {
      const next = await getTraderaState(jobId, partner);
      setState(next);
      if (next.publication?.status === "publishing" || next.blocket?.status === "publishing") {
        // Båda kanalerna. Blocket-roboten klickar i ett riktigt formulär och tar minuter — slutar
        // pollningen när Tradera är klar står kvittot kvar utan länken, fast annonsen gått upp.
        timer.current = window.setTimeout(refresh, 2500);
      } else if (next.uppdatering && next.uppdatering.status !== "klar") {
        // En ändring förs ut till marknadsplatserna. Tar en minut eller några; "Vi håller på" ska
        // bytas tillbaka när den är klar, utan att säljaren laddar om.
        timer.current = window.setTimeout(refresh, 15_000);
      } else if (next.publication?.status === "pending") {
        // Granskningen görs av en människa och tar minuter till timmar. Sällan nog att inte belasta,
        // ofta nog att kvittot byts mot länken utan att säljaren behöver ladda om.
        timer.current = window.setTimeout(refresh, 30_000);
      }
    } catch {
      timer.current = window.setTimeout(refresh, 4000);
    }
  }, [jobId, partner]);

  useEffect(() => {
    void refresh();
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [refresh, andrad]);

  /**
   * Gratisförsäljningen: ja som förval när säljaren har en. Den som bjudit in en vän som sålt ska se
   * 0 kr i Loopas del utan att behöva leta efter valet — att spara den till en dyrare möbel är det
   * aktiva valet. Servern avgör om krediten fortfarande gäller när trycket kommer.
   */
  const [anvandGratis, setAnvandGratis] = useState(true);
  /**
   * Massproductions-valet (components/ErsattningsVal.tsx): pengar eller credits. `valjer` är sidan
   * med de två korten; den öppnas av "Sälj med Loopa" i stället för bekräftelsen, och valet följer
   * sedan med in i bekräftelsen och trycket. Är möbeln redan överlämnad står valet på servern
   * (villkor.massproductions.valt) och sidan visas inte igen.
   */
  const [ersattning, setErsattning] = useState<ErsattningsTyp | null>(() => sparatVal(jobId));
  /** Namnet säljaren skrev vid credits-valet. Går till Massproductions när möbeln är såld. */
  const [mpNamn, setMpNamn] = useState<string | null>(() => sparatNamn(jobId));
  /**
   * Fönstret, och varifrån det öppnades — det avgör vart man hamnar efter valet:
   *   "auto"  — av sig självt när annonsen var klar: tillbaka till sidan med "Sälj med Loopa"
   *   "salj"  — av "Sälj med Loopa" utan ett val: vidare till bekräftelsen
   *   "andra" — av "Ändra" i bekräftelsen: tillbaka till bekräftelsen
   */
  const [valjer, setValjer] = useState<null | "auto" | "salj" | "andra">(null);
  const harVisatVal = useRef(false);
  const mpErbjudande = state?.villkor?.massproductions ?? null;
  const mpRedanLamnad = !!state?.publication || !!mpErbjudande?.valt;
  const mpKanSaljas = !!state?.plan;

  /**
   * VALET FÖRE "SÄLJ MED LOOPA". När annonsen är klar och möbeln är en Massproductions som går att
   * sälja öppnas fönstret av sig självt, en gång. Har säljaren redan valt (sparat i webbläsaren) eller
   * lämnat över möbeln visas det inte.
   */
  useEffect(() => {
    if (harVisatVal.current || !mpErbjudande || mpRedanLamnad || !mpKanSaljas) return;
    harVisatVal.current = true;
    if (!ersattning) setValjer("auto");
  }, [mpErbjudande, mpRedanLamnad, mpKanSaljas, ersattning]);

  /**
   * Ligger rutan fortfarande nedanför det man ser? Då står den fasta listen kvar. Så fort rutan
   * kommer in i bild — eller har passerats — försvinner listen, så att knappen aldrig står två gånger
   * och listen aldrig ligger över borttagningen längst ner.
   */
  const [rutanNedanfor, setRutanNedanfor] = useState(false);
  /**
   * Sant bara i stunden efter ett ja. Helskärmskvittot hör till det ögonblicket; den som öppnar
   * annonsen senare — ur profilen, dagar efter — ska se sin annons, inte en skärm som täcker den.
   */
  const [nyssSkickad, setNyssSkickad] = useState(false);
  const bevakare = useRef<IntersectionObserver | null>(null);
  const rutan = useCallback(
    (el: HTMLElement | null) => {
      bevakare.current?.disconnect();
      if (!fastList || !el) return;
      bevakare.current = new IntersectionObserver(([e]) => setRutanNedanfor(!e.isIntersecting && e.boundingClientRect.top > 0), {
        threshold: 0.25,
      });
      bevakare.current.observe(el);
    },
    [fastList],
  );

  /** Knappens tryck: direkt ut (`direkt`, inget val att göra) eller bekräftelsen. */
  function tryckSalj(plats?: string) {
    flode.klick("publicera", plats ? { detalj: plats } : {});
    setFailure(null);
    // Massproductions-möbel utan val (eller credits utan namn): valsidan först, sedan bekräftelsen.
    const mpHar = state?.villkor?.massproductions ?? null;
    const mpValet = mpHar ? (mpHar.valt ?? ersattning) : null;
    if (mpHar && (!mpValet || (mpValet === "credits" && !mpHar.valt && !mpNamn))) {
      setValjer("salj");
      return;
    }
    if (direkt && !state?.villkor?.gratis) {
      flode.klick("publicera_bekrafta");
      void publish();
    } else {
      setConfirming(true);
    }
  }

  async function publish(kontoKlart = false) {
    if (!user && !kontoKlart) {
      // Gästen möter kontot här, sist — mätt som eget steg, så att panelen kan skilja den som
      // stannade vid kontot från den som ångrade sig i granskningen.
      flode.mikro("konto");
      setKontoSteg(true);
      return;
    }
    setSending(true);
    setFailure(null);
    try {
      const gratisErbjuden = !!state?.villkor?.gratis;
      const mp = state?.villkor?.massproductions ?? null;
      setState(
        await publishToTradera(jobId, {
          anvandGratis: gratisErbjuden && anvandGratis,
          partner,
          ersattning: mp ? (mp.valt ?? ersattning) : null,
          namn: mp && !mp.valt && ersattning === "credits" ? mpNamn : null,
        }),
      );
      setConfirming(false);
      setNyssSkickad(true);
      flode.mikro("publicerad");
      // Först när annonsen faktiskt gått iväg. Ett ja som föll på ett serverfel är inte en avslutad
      // process, och att fråga vad säljaren tyckte om den mitt i felet vore ett hån.
      if (!feedbackAvklarad(jobId)) setFragarOmProcessen(true);
      void refresh();
    } catch (err) {
      flode.fel("publicering_misslyckad");
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  if (!state) return null;

  /**
   * Rutan syns även när ingen kanal är påkopplad.
   *
   * Den gömdes förut bakom `configured`, som var Traderas eget läge: när Tradera stängdes av
   * försvann knappen för ALLA kanaler, och säljaren stod på en skärm utan väg vidare och utan
   * förklaring. En osynlig knapp förklarar ingenting. Saknas kanalerna står det i klartext här i
   * stället för knappen, och ett tryck får serverns eget svar om vad som fattas.
   */
  const kanaler = state.channels ?? [];
  const nagonKanal = kanaler.length > 0 ? kanaler.some((c) => c.configured) : state.configured;
  const saknade = Array.from(new Set(kanaler.flatMap((c) => c.missingEnv ?? [])));

  const publication = state.publication;
  const plan = state.plan;
  /**
   * Annonsen uppe: Traderas länk först, annars Blockets. Samma kvitto vilken kanal som än tog den —
   * säljaren beställde en försäljning, inte en marknadsplats. Utan Blocket-grenen stod kvittot
   * kvar på "vi tar över" för evigt när bara Blocket kör: `tradera.status` förblir "pending" då.
   */
  const annonsUrl =
    (publication?.status === "published" && publication.url) ||
    (state.blocket?.status === "published" && state.blocket.url) ||
    null;

  /**
   * Rutan ritas i VARJE utfall efter ett ja, inte bara i kvittot för annonsen i kö.
   *
   * Vilken skärm som möter ett ja beror på var kön står just då — "granskas", "läggs ut" eller en
   * annons som redan är uppe — och det är en tillfällighet i maskineriet, inte något säljaren gjort
   * olika. Frågan ska ställas likadant i alla tre.
   */
  // I <body>, som kontosteget och bekräftelsen: rutan är position: fixed, och på datorn gör skärmens transform den relativ till den höga sidan i stället för fönstret. Knapparna "Hoppa
  // över" och "Skicka" hamnade då långt under skärmen, och sidan bakom är låst mot scroll medan rutan står — det gick inte att komma vidare.
  const processfragan = fragarOmProcessen
    ? createPortal(
        <ProcessFeedback
          jobId={jobId}
          onStang={() => {
            markeraFeedbackAvklarad(jobId);
            setFragarOmProcessen(false);
          }}
        />,
        document.body,
      )
    : null;

  if (annonsUrl) {
    return (
      <section className="card-block sell-block sell-done">
        <VidHallerPa
          text={
            state.uppdatering && state.uppdatering.status !== "klar"
              ? t("Vi för ut de senaste ändringarna till marknadsplatserna.")
              : t("Möbeln ligger ute till salu, och Loopa sköter försäljningen härifrån. Du får besked så fort den är såld.")
          }
        />
        {state.ladder && <LadderStatus ladder={state.ladder} shippingSek={plan?.shippingSek ?? 0} />}
        {state.statistik && <AnnonsStatistik statistik={state.statistik} />}
        <a className="btn btn-primary sell-link" href={annonsUrl} target="_blank" rel="noreferrer">
          {t("Se annonsen")}
        </a>
        {/* Kvittot gäller EN möbel. Frågorna som kommer efter det — vad har jag ute nu, och kan jag
            göra det här igen — besvaras i profilen och i ett nytt varv. */}
        <HamtadressKort />
        <KvittoVagar onMyListings={onMyListings} onSellAnother={onSellAnother} />
        {processfragan}
      </section>
    );
  }

  /**
   * Väntar på granskning, och säljaren kommer tillbaka senare: annonsen står kvar ovanför, och här
   * längst ner står var försäljningen är — där "Sälj med Loopa" stod innan ja:et.
   */
  if (publication?.status === "pending" && !nyssSkickad) {
    return (
      <section className="card-block sell-block sell-done">
        <VidHallerPa text={t("Loopa granskar annonsen och lägger sedan ut den till salu. Du behöver inte göra något mer.")} />
        <HamtadressKort />
        {processfragan}
      </section>
    );
  }

  if (publication?.status === "pending") {
    /**
     * KVITTOT ÄR HELA SIDAN, inte ett block i botten av annonsen.
     *
     * Det låg förut sist på kortet, med möbelns bilder, skickrapporten, specifikationerna och
     * prisstegen kvar ovanför. Allt det är underlag för ett beslut som redan är fattat: säljaren har
     * sagt ja, möbeln är överlämnad, och det finns ingenting kvar på den sidan att göra. Att lämna
     * annonsen stående bakom kvittot gör överlämningen till en notis om en sida man fortfarande står
     * på — och ger gott om anledning att börja granska sin egen annons igen.
     *
     * Här står tre saker: att vi tagit över, var möbeln finns nu, och vägen till nästa. Förklaringen
     * om granskningstiden och raden om prisstegen stod här förut och är borta med flit — båda fanns
     * ordagrant i bekräftelsen säljaren just läste och tryckte ja på.
     */
    // I <body>: kvittot är en fast yta över hela fönstret med innehållet centrerat. Inne i skärmen (som på datorn har en transform) blev ytan lika hög som hela granskasidan, och
    // innehållet hamnade mitt på den — säljaren såg en blank sida. Samma skäl som bekräftelsen, kontosteget och processfrågan.
    return createPortal(
      <div className="sell-kvitto" role="status" aria-labelledby="sell-kvitto-rubrik">
        <div className="sell-kvitto-inner">
          <div className="sell-kvitto-markning" aria-hidden="true">
            <CheckIcon size={28} />
          </div>
          {/* RUBRIKEN SÄGER VAD SOM HÄNT, INTE VAD VI GÖR JUST NU. Här stod "Annonsen granskas av
              Loopa", vilket är sant och är fel sak att möta ett ja med: säljaren har lämnat över en
              försäljning och fick ett handläggningsbesked tillbaka. */}
          <h1 id="sell-kvitto-rubrik">{t("Vi tar över försäljningen")}</h1>
          {/* Massproductions: valet säljaren just gjorde, så att kvittot säger vad man får. */}
          {state.villkor?.massproductions?.valt === "credits" && (
            <p className="muted">
              {t("Du får credits hos Massproductions när möbeln är såld — {antal} vid dagens pris, räknat på vad den säljs för. Du kan följa dem i din profil.", {
                antal: state.villkor.massproductions.credits.toLocaleString("sv-SE"),
              })}
            </p>
          )}
          {state.villkor?.massproductions?.valt === "pengar" && (
            <p className="muted">
              {t("Du får {belopp} när möbeln är såld.", { belopp: formatSek(state.villkor.massproductions.pengar.saljarenSek) })}
            </p>
          )}
          {/* Adressen frågas HÄR och inte vid kontot: hämtningen sker först när möbeln är såld. */}
          <HamtadressKort />
          <KvittoVagar onMyListings={onMyListings} onSellAnother={onSellAnother} framtradande />
        </div>
        {processfragan}
      </div>,
      document.body,
    );
  }

  if (publication?.status === "publishing") {
    return (
      <section className="card-block sell-block">
        <h3>{t("Lägger ut möbeln till salu…")}</h3>
        <div className="sell-waiting">
          <div className="spinner spinner-small" />
          <p className="muted small">{t("Annonsen köas och bilderna laddas upp. Det tar oftast under en minut.")}</p>
        </div>
        {processfragan}
      </section>
    );
  }

  // Ingen kanal påkopplad väger tyngre än en ofullständig annons: det första är serverns fel, det
  // andra säljarens att rätta, och de ska inte se likadana ut.
  const blocked = !nagonKanal
    ? [t("Försäljningen är inte påkopplad på servern än."), saknade.length ? t("Saknar {vars}.", { vars: saknade.join(", ") }) : null]
        .filter((rad): rad is string => rad !== null)
        .join(" ")
    : !plan
      ? (state.blockedReason ?? t("Möbeln går inte att lägga ut till salu än."))
      : null;
  const error = failure ?? publication?.error ?? null;

  /**
   * Utfallet intill knappen: samma val som bekräftelsen öppnar på. Har säljaren en gratisförsäljning
   * är ja förvalet där (se `anvandGratis`), och då är det det utfallet ett ja utan ändrat val ger.
   */
  const villkor = state.villkor;
  const utfall = villkor?.gratis && anvandGratis ? villkor.gratis : (villkor?.standard ?? null);
  const mp = villkor?.massproductions ?? null;
  /** Valet som gäller: serverns när möbeln redan är överlämnad, annars det säljaren valt här. */
  const mpVal: ErsattningsTyp | null = mp ? (mp.valt ?? ersattning) : null;
  /** "Sälj med Loopa": valsidan först på en Massproductions-möbel som inte har ett val, annars bekräftelsen. */
  const oppnaSalj = () => {
    setFailure(null);
    // Credits utan namn går inte att lämna över (servern kräver det) — då frågar fönstret efter namnet.
    if (mp && (!mpVal || (mpVal === "credits" && !mp.valt && !mpNamn))) setValjer("salj");
    else setConfirming(true);
  };
  /**
   * Kanalerna, lästa ur serverns plan och aldrig skrivna här: en avstängd kanal (Facebook utan
   * FACEBOOK_ENABLED, Blocket i torrkörning) får inte lovas under knappen. Loopa Butik står alltid
   * först — dit går varje godkänd annons. En äldre server utan `channels` bar bara Traderas läge.
   */
  const kanalrad = [
    { namn: "Loopa Butik", mark: null as string | null },
    ...(kanaler.length > 0
      ? kanaler.filter((c) => c.configured && !c.dryRun).map((c) => KANALER[c.channel])
      : state.configured
        ? [KANALER.tradera]
        : []),
  ];

  return (
    <>
      <section className="card-block sell-block" ref={rutan}>
        {/* Ingen ordmärkning här. Rubriken är en versal etikett i samma form som "SPECIFIKATIONER"
            och "SKICK" (.card-block h3), och `text-transform: uppercase` hade gjort märket till
            LOOPA i Poppins — vilket är fel bokstavsform för det. Den läser som en avdelningsrubrik,
            inte som avsändaren; märket står på knappen under och i bekräftelsens rubrik. */}
        <h3>{t("Sälj med Loopa")}</h3>

        {error && <p className="sell-error">{t("Annonsen kunde inte läggas ut: {fel}", { fel: error })}</p>}

        {blocked ? (
          <p className="muted small">{blocked}</p>
        ) : (
          <>
            {/* EN MENING. Här stod två stycken — hela annonsplanen och hela prisstegen — ovanför en
                knapp som ändå öppnar en bekräftelse där båda står igen. Det andra exemplaret var
                inte information utan tvekan: det gav något att läsa i stället för att trycka. */}
            <p className="muted small">
              {t("Vi lägger ut möbeln, sköter annonsen och hör av oss så fort den är såld.")}
            </p>
            {/*
              VAD SÄLJAREN FÅR, intill knappen och inte bara inne i bekräftelsen.

              Beloppet är serverns (villkor, provision.ts) — samma tal som bekräftelsen visar och
              utbetalningen räknar med. Här står det FÖRE trycket: det är det sista talet man vill se
              innan man bestämmer sig, och en knapp utan belopp bredvid sig ber om ett ja i blindo.
              Taket och frakten förklaras i bekräftelsen; här står bara talet och vad det är del av.
            */}
            {mp ? (
              <p className="sell-utfall">
                <span className="sell-utfall-etikett">{t("Du får")}</span>
                <strong className="sell-utfall-belopp">
                  {mpVal === "credits"
                    ? t("{antal} credits hos Massproductions", { antal: mp.credits.toLocaleString("sv-SE") })
                    : mpVal === "pengar"
                      ? formatSek(mp.pengar.saljarenSek)
                      : t("{pengar} eller {credits} credits hos Massproductions", {
                          pengar: formatSek(mp.pengar.saljarenSek),
                          credits: mp.credits.toLocaleString("sv-SE"),
                        })}
                </strong>
                <span className="sell-utfall-not">
                  {mpVal
                    ? t("du valde {val} · vid dagens pris", { val: mpVal === "credits" ? t("credits") : t("pengar") })
                    : t("Massproductions — välj pengar eller credits")}
                  {mpVal && !mp.valt && (
                    <>
                      {" · "}
                      <button type="button" className="btn-text btn-inline sell-andra-val" onClick={() => setValjer("auto")}>
                        {t("Ändra")}
                      </button>
                    </>
                  )}
                </span>
              </p>
            ) : utfall && (
              <p className="sell-utfall">
                <span className="sell-utfall-etikett">{t("Du får")}</span>
                <strong className="sell-utfall-belopp">{formatSek(utfall.saljarenSek)}</strong>
                <span className="sell-utfall-not">
                  {utfall.andel === 0
                    ? villkor?.partner
                      ? t("hela möbelpriset — 0 kr i avgift via {partner}", { partner: villkor.partner.namn })
                      : t("hela möbelpriset — din gratisförsäljning")
                    : t("av {pris} — Loopa tar {del}", {
                        pris: formatSek(utfall.mobelprisSek),
                        del: formatSek(utfall.loopaSek),
                      })}
                </span>
              </p>
            )}
            {/* Knappen öppnar granskningen, den lägger inte ut något. Ordet är detsamma som i rutans
                rubrik med flit: man trycker på erbjudandet och får se det i sin helhet. */}
            <button className="btn btn-primary" disabled={sending} onClick={() => tryckSalj()}>
              {sending ? (
                t("Lägger ut…")
              ) : publication?.status === "error" ? (
                t("Försök igen")
              ) : (
                <>
                  {t("Sälj med")} <span className="ordmark ordmark-vit">loopa</span>
                </>
              )}
            </button>
            {/* Villkoren som en rad under knappen: trycket är intyget. Se `direkt`. */}
            {direkt && !villkor?.gratis && (
              <p className="sell-intyg-rad muted small">
                {t("Genom att sälja godkänner du Loopas")} <LegalLink doc="terms">{t("användarvillkor")}</LegalLink>{" "}
                {t("och intygar att du tar bort möbelns andra annonser.")}
              </p>
            )}
            {/* Var möbeln hamnar, under knappen: märke och namn per marknadsplats. Märkena är dekor —
                namnet bredvid är det som läses upp. Loopa Butik står utan märke, med flit: det är
                vår egen butik, inte en främmande plats som behöver kännas igen. */}
            <p className="sell-kanaler">
              <span className="sell-kanaler-etikett">{t("Läggs ut på")}</span>
              {kanalrad.map((k) => (
                <span className="sell-kanal" key={k.namn}>
                  {k.mark && <img className="sell-kanal-mark" src={k.mark} alt="" />}
                  <b>{t(k.namn)}</b>
                </span>
              ))}
            </p>
          </>
        )}
      </section>

      {fastList && !blocked && (
        /* Slöjan: sidan bakom listen blir gradvis suddigare nedåt, så att blicken landar på knappen. */
        <div className={`sell-fastlist-slöja${rutanNedanfor && !confirming ? " synlig" : ""}`} aria-hidden="true" />
      )}
      {fastList && !blocked && (
        <div className={`sell-fastlist${rutanNedanfor && !confirming ? " synlig" : ""}`} aria-hidden={!rutanNedanfor}>
          {mp ? (
            <span className="sell-fastlist-belopp">
              <small>{t("Du får")}</small>
              <strong>
                {mpVal === "credits" ? t("{antal} Massproductions-credits", { antal: mp.credits.toLocaleString("sv-SE") }) : formatSek(mp.pengar.saljarenSek)}
              </strong>
            </span>
          ) : utfall && (
            <span className="sell-fastlist-belopp">
              <small>{t("Du får")}</small>
              <strong>{formatSek(utfall.saljarenSek)}</strong>
            </span>
          )}
          <button
            className="btn btn-primary"
            tabIndex={rutanNedanfor ? 0 : -1}
            disabled={sending}
            onClick={() => tryckSalj("fast_list")}
          >
            {sending ? t("Lägger ut…") : <>{t("Sälj med")} <span className="ordmark ordmark-vit">loopa</span></>}
          </button>
        </div>
      )}

      {kontoSteg &&
        // I <body>, av samma skäl som bekräftelsen (se SellConfirm): på datorn tonar varje skärm in med en transform, och då blir position: fixed relativ till den höga granskasidan i
        // stället för fönstret. Kontosteget låg då längst UPP på sidan medan säljaren stod längst ned, och såg en tom yta tills hen scrollade upp.
        createPortal(
          <div className="sell-konto-steg">
            <AuthScreen
              intent="publish"
              // Kontot finns nu: gästens jobb flyttas dit först — publiceringen kräver att kontot äger
              // annonsen — och sedan läggs den upp med samma val som i bekräftelsen.
              onDone={async () => {
                await claimGuestJobs().catch((err) => console.warn("[loopa] gästjobb:", err));
                setKontoSteg(false);
                await publish(true);
              }}
              onBack={() => setKontoSteg(false)}
            />
          </div>,
          document.body,
        )}
      {valjer && mp && !kontoSteg && (
        <ErsattningsVal
          erbjudande={mp}
          forval={ersattning}
          namnForslag={mpNamn ?? profile?.full_name ?? ""}
          onStang={() => {
            const fran = valjer;
            setValjer(null);
            if (fran === "andra") setConfirming(true);
          }}
          onVal={(v, namn) => {
            flode.klick("massproductions_val", { detalj: v });
            setErsattning(v);
            sparaVal(jobId, v);
            setMpNamn(namn);
            sparaNamn(jobId, namn);
            const fran = valjer;
            setValjer(null);
            // Öppnat av sig självt: tillbaka till sidan, där "Sälj med Loopa" nu visar valet.
            if (fran !== "auto") setConfirming(true);
          }}
        />
      )}
      {confirming && plan && !kontoSteg && (
        <SellConfirm
          plan={plan}
          coverUrl={coverUrl ?? null}
          ladder={state.ladder}
          sending={sending}
          error={failure}
          onCancel={() => {
            flode.klick("publicera_avbryt");
            setConfirming(false);
          }}
          onConfirm={() => {
            flode.klick("publicera_bekrafta");
            void publish();
          }}
          saljvillkor={state.villkor ?? null}
          anvandGratis={anvandGratis}
          onAnvandGratis={setAnvandGratis}
          massproductions={mp}
          ersattning={mpVal}
          onAndraErsattning={
            mp && !mp.valt
              ? () => {
                  setConfirming(false);
                  setValjer("andra");
                }
              : null
          }
        />
      )}
      {processfragan}
    </>
  );
}

/**
 * Märket som gör att frågan ställs EN gång per möbel.
 *
 * Lokalt i webbläsaren med flit. Det styr ingenting och skyddar ingenting — det finns bara för att
 * ett omladdat kvitto inte ska be om samma omdöme igen. En serverflagga hade betytt en tabell, en
 * väg och en synkronisering för att lösa ett problem som är precis så stort som det låter.
 *
 * Kastas det (privat läge, avstängd lagring) är utfallet att frågan kan komma en gång till. Det är
 * ett mycket mindre fel än en ruta som kraschar flödet, och därför är båda anropen tysta.
 */
const FEEDBACK_NYCKEL = (jobId: string) => `loopa.feedback.${jobId}`;

/**
 * Massproductions-valet, sparat per möbel i webbläsaren tills möbeln lämnas över — så att fönstret
 * inte frågar igen efter en omladdning. Bara en bekvämlighet: det som gäller är det servern skriver
 * på möbelns villkor vid trycket. Kastar lagringen (privat läge) frågar fönstret igen, och det är allt.
 */
const VAL_NYCKEL = (jobId: string) => `loopa.mpval.${jobId}`;

function sparatVal(jobId: string): ErsattningsTyp | null {
  try {
    const v = localStorage.getItem(VAL_NYCKEL(jobId));
    return v === "pengar" || v === "credits" ? v : null;
  } catch {
    return null;
  }
}

const NAMN_NYCKEL = (jobId: string) => `loopa.mpnamn.${jobId}`;

function sparatNamn(jobId: string): string | null {
  try {
    return localStorage.getItem(NAMN_NYCKEL(jobId)) || null;
  } catch {
    return null;
  }
}

function sparaNamn(jobId: string, namn: string | null): void {
  try {
    if (namn) localStorage.setItem(NAMN_NYCKEL(jobId), namn);
    else localStorage.removeItem(NAMN_NYCKEL(jobId));
  } catch {
    // Privat läge: namnet frågas igen.
  }
}

function sparaVal(jobId: string, v: ErsattningsTyp): void {
  try {
    localStorage.setItem(VAL_NYCKEL(jobId), v);
  } catch {
    // Se ovan.
  }
}

/**
 * "Vi håller på" — där "Sälj med Loopa" stod innan ja:et. Egen komponent och inte en rubrik i
 * säljrutan: annonsskärmens stil döljer rutans egen rubrik och första textrad (.annons-v2 .sell-block).
 */
function VidHallerPa({ text }: { text: string }) {
  const t = useT();
  return (
    <div className="vid-haller-pa" role="status">
      <span className="vid-haller-pa-prick" aria-hidden="true" />
      <div>
        <strong>{t("Vi håller på")}</strong>
        <span>{text}</span>
      </div>
    </div>
  );
}

function feedbackAvklarad(jobId: string): boolean {
  try {
    return window.localStorage.getItem(FEEDBACK_NYCKEL(jobId)) !== null;
  } catch {
    return false;
  }
}

function markeraFeedbackAvklarad(jobId: string): void {
  try {
    window.localStorage.setItem(FEEDBACK_NYCKEL(jobId), new Date().toISOString());
  } catch {
    // Lagringen är en bekvämlighet. Går den inte att skriva har ingenting gått sönder.
  }
}

/**
 * Kvittots fot: vägen till de egna annonserna, och vägen till nästa möbel.
 *
 * Ligger i en egen funktion för att de två kvittona — annonsen i kö och annonsen uppe — är samma
 * ögonblick sett med några timmars mellanrum. Att bara det ena hade en väg vidare var inte ett val
 * utan en glömska.
 */
function KvittoVagar({
  onMyListings,
  onSellAnother,
  /**
   * Ska "Till mina annonser" vara den fyllda knappen?
   *
   * Ja i kvittot för annonsen i kö: där finns ingen annan handling alls, och en dämpad textlänk som
   * enda väg ut lämnar säljaren stående. Nej när annonsen är uppe — då är "Se annonsen" skärmens
   * huvudsak, och två fyllda knappar under varandra gör vägen vidare till ett val mellan likar.
   */
  framtradande = false,
}: {
  onMyListings?: () => void;
  onSellAnother?: () => void;
  framtradande?: boolean;
}) {
  const t = useT();
  if (!onMyListings && !onSellAnother) return null;
  return (
    <div className="sell-vagar">
      {/* Annonserna först: frågan direkt efter ett ja är "var ligger den nu?", och svaret är
          profilen, där möbeln just lagt sig överst. */}
      {onMyListings && (
        <button className={`btn ${framtradande ? "btn-primary" : "btn-text"} sell-mine`} onClick={onMyListings}>
          {t("Till mina annonser")}
        </button>
      )}
      {onSellAnother && (
        <button className="btn btn-text sell-again" onClick={onSellAnother}>
          {t("Sälj en till möbel")}
        </button>
      )}
    </div>
  );
}

/**
 * Granskningen, i helskärm.
 *
 * DEN VISAR ANNONSEN, INTE EN SPECIFIKATION AV DEN.
 *
 * Här stod förut nio rader i en definitionslista: rubrik, kategori, pris, prisplan, annonstyp,
 * skick, bilder, marknadsplats, Loopa-ID. Allt var sant och tillsammans var det oläsbart — en
 * blankett att kvittera, i det ögonblick säljaren ska känna igen sin möbel och säga ja. Ingen
 * handlare visar en annons genom att räkna upp dess fält.
 *
 * Nu står annonsen som en annons: bilden, rubriken, priset. Det är de tre sakerna en köpare kommer
 * att se, och därför de tre säljaren ska godkänna. Under dem ligger villkoren som korta rader —
 * annonstypen, skicket, leveransen, prisplanen — för de svarar på "vad går jag med på", vilket är
 * en annan fråga än "vad läggs ut".
 *
 * TVÅ RADER FÖLL BORT HELT. Marknadsplatsen: säljaren beställer en försäljning, inte en publicering
 * på ett visst ställe, och vilket konto annonsen ligger på är vårt problem. Loopa-ID:t: det är en
 * intern nyckel som råkar stå i annonstexten, och en kod utan uppgift på en bekräftelseskärm är
 * precis den sortens detalj som får en enkel sida att kännas administrativ.
 *
 * EN RAD KOM TILLBAKA: vad säljaren får ut. Avgiften stod länge bara på startsidan, med motiveringen
 * att priset på tjänsten hör hemma före första trycket och inte i rutan där man redan bestämt sig.
 * Det stämmer om avgiften är en procentsats man kan räkna i huvudet — men den har ett tak, och ett
 * tak går inte att gissa sig till. "20 %" på en möbel för 8 400 kr läser som 1 680 kr, och det är
 * 680 kr fel. Uträkningen står därför här, med möbelns pris, vår del och summan säljaren får, för
 * det är det sista talet man vill se innan man säger ja.
 *
 * Kategorin föll också: den säger var hos någon annan möbeln hamnar, vilket är samma svar som
 * marknadsplatsen och lika ointressant för den som säljer soffan.
 */
function SellConfirm({
  plan,
  coverUrl,
  ladder,
  sending,
  error,
  onCancel,
  onConfirm,
  saljvillkor,
  anvandGratis,
  onAnvandGratis,
  massproductions = null,
  ersattning = null,
  onAndraErsattning = null,
}: {
  plan: TraderaPlan;
  coverUrl: string | null;
  ladder: PriceLadder | null;
  sending: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
  /** Uppdelningen, räknad på servern (server/src/provision.ts). Null från en server utan den. */
  saljvillkor: SaljVillkor | null;
  anvandGratis: boolean;
  onAnvandGratis: (v: boolean) => void;
  /** Massproductions-erbjudandet och valet från valsidan. Null för alla andra märken. */
  massproductions?: MassproductionsErbjudande | null;
  ersattning?: ErsattningsTyp | null;
  /** Tillbaka till valsidan. Null när valet redan är låst på servern. */
  onAndraErsattning?: (() => void) | null;
}) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  const drops = ladderDrops(ladder);

  /**
   * De två kryssen.
   *
   * Villkoren ovanför är sådant vi talar om; de här två är sådant säljaren intygar, och därför är de
   * kryss och inte rader. Det andra finns för att en möbel som ligger kvar till salu någon annanstans
   * kan bli såld två gånger, och det är köparen och budfirman som får betala för det — inte något vi
   * kan se från vår sida, bara något säljaren kan svara på.
   *
   * Två separata kryss och inte ett gemensamt: det är två olika åtaganden, och ett kryss som betyder
   * båda är ett kryss man inte har läst.
   */
  const [godkannerVillkor, setGodkannerVillkor] = useState(false);
  const [harTagitBortAndra, setHarTagitBortAndra] = useState(false);
  const fårSälja = godkannerVillkor && harTagitBortAndra;

  // Sidan bakom får inte rulla med medan rutan ligger över den.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // Escape stänger — utom medan annonsen är på väg iväg, då det inte finns något att ångra.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !sending) onCancel();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sending, onCancel]);

  // Tangentbordet ska landa i rutan och inte kvar på knappen under den.
  useEffect(() => {
    panel.current?.focus();
  }, []);

  /**
   * Villkoren, som korta rader.
   *
   * Byggs som en lista och inte som JSX i rad efter rad, för att raderna är villkorade var för sig
   * och en hel del av dem saknas ofta: en möbel utan prisstege och utan skickuppgift ska ge tre
   * rader, inte tre rader och två tomma hål.
   */
  const villkor = [
    plan.mode === "fixed"
      ? t("Fast pris — ingen budgivning")
      : t("Auktion i {dagar} dagar", { dagar: plan.durationDays ?? 0 }),
    plan.condition ? t("Skick: {skick}", { skick: plan.condition }) : null,
    t("Hemleverans ingår för köparen"),
    drops > 0
      ? t("Priset sänks {andel} % i veckan ner till {golv}", {
          andel: Math.round(ladder!.weeklyDropPct * 100),
          golv: formatSek(ladder!.floorPrice + plan.shippingSek),
        })
      : null,
  ].filter((v): v is string => v !== null);

  /**
   * I <body> och inte där komponenten står. På datorn tonar varje skärm in med en transform
   * ([data-view="desktop"] .screen), och en förälder med transform gör `position: fixed` relativ
   * till sig själv — bekräftelsen stängdes då in i sidans smala kolumn i stället för att täcka
   * fönstret. En portal har ingen sådan förälder.
   */
  return createPortal(
    <div className="sell-modal-root sell-bekraftelse" role="dialog" aria-modal="true" aria-labelledby="sell-modal-title">
      <div className="sell-modal-scrim" onClick={sending ? undefined : onCancel} />
      <div className="sell-modal-panel" ref={panel} tabIndex={-1}>
        <header className="sell-modal-head">
          {/* Ordmärket i accentfärg här, inte vitt: rubriken står på en ljus yta. Vitt hör till den
              fyllda knappen. Samma märke, samma bokstav — bara den färg underlaget kräver. */}
          <h2 id="sell-modal-title">
            {t("Sälj med")} <span className="ordmark">loopa</span>
          </h2>
          <button className="sell-modal-close" onClick={onCancel} disabled={sending} aria-label={t("Stäng")}>
            <CloseIcon size={15} />
          </button>
        </header>

        <div className="sell-modal-body">
          {/* Inledningen och felet över båda spalterna på datorn, så att de två korten under dem börjar
              på samma höjd. Sedan två spalter: möbeln till vänster, pengarna och intygen till höger.
              På telefonen är omslagen genomskinliga (display: contents) och ordningen densamma. */}
          <p className="sell-modal-lede">
            {plan.mode === "fixed"
              ? t("Trycker du på ja går möbeln ut till salu direkt. Därifrån sköter vi resten.")
              : t("Trycker du på ja går möbeln ut som auktion i {dagar} dagar. Därifrån sköter vi resten.", {
                  dagar: plan.durationDays ?? 0,
                })}
          </p>

          {error && <p className="sell-error">{t("Annonsen kunde inte läggas ut: {fel}", { fel: error })}</p>}

          <div className="sell-modal-vanster">
          {/* ANNONSEN. Bilden mot vitt precis som på kortet ovanför, så säljaren känner igen den. */}
          <div className="sell-preview">
            {coverUrl && (
              <div className="sell-preview-bild">
                <img src={coverUrl} alt="" />
              </div>
            )}
            <div className="sell-preview-text">
              <span className="sell-preview-kicker">{t("Det här läggs ut")}</span>
              <h3 className="sell-preview-titel">{plan.title}</h3>
              <div className="sell-preview-pris">{formatSek(plan.price)}</div>
              {/* Delarna utskrivna, men som en bildtext och inte som en rad i en tabell: säljaren
                  satte ett pris på MÖBELN och ska inte behöva räkna ut varför annonsen står på ett
                  annat tal. */}
              <p className="sell-preview-delar">
                {t("{pris} för möbeln + {frakt} hemleverans", {
                  pris: formatSek(plan.itemPrice),
                  frakt: formatSek(plan.shippingSek),
                })}
              </p>
            </div>
          </div>

          <ul className="sell-villkor">
            {villkor.map((rad) => (
              <li key={rad}>
                <CheckIcon size={14} />
                <span>{rad}</span>
              </li>
            ))}
          </ul>
          </div>

          <div className="sell-modal-hoger">
          {/* Pengarna i ett eget kort; intygen under kortet, inte i det. */}
          <div className="sell-modal-ekonomi">

          {/*
            VAD SÄLJAREN FÅR UT, uträknat.

            Räknat på MÖBELNS pris och inte på annonspriset ovanför: hemleveransens kronor går rakt
            vidare till budfirman och är ingen del av affären mellan säljaren och oss. Att de två
            talen skiljer sig är därför inte ett fel utan hela poängen, och noten under säger det —
            utan den läser skillnaden som ett räknefel i vår favör.

            Taket är utskrivet bara när det faktiskt slagit till. "20 %, högst 1 000 kr" på en möbel
            för 900 kr är en upplysning om ett läge säljaren inte är i.
          */}
          {/*
            GRATISFÖRSÄLJNINGEN, när säljaren har en. Valet står FÖRE uppdelningen, och uppdelningen
            följer valet: "Loopas del 0 kr" är vad säljaren ska se när den används. Valet är låst när
            möbeln väl tryckts iväg — servern skriver villkoren en gång (ConditionJob.saleTerms).
          */}
          {saljvillkor?.gratis && (
            <fieldset className="sell-gratis">
              <legend className="sell-gratis-fraga">{t("Använd din gratisförsäljning på den här möbeln?")}</legend>
              <label>
                <input type="radio" name="gratis" checked={anvandGratis} onChange={() => onAnvandGratis(true)} disabled={sending} />
                <span>
                  {t("Ja, använd den här")}
                  <small>{t("Loopa tar 0 kr – du får hela {pris}", { pris: formatSek(saljvillkor.gratis.saljarenSek) })}</small>
                </span>
              </label>
              <label>
                <input type="radio" name="gratis" checked={!anvandGratis} onChange={() => onAnvandGratis(false)} disabled={sending} />
                <span>
                  {t("Nej, spara den till en annan möbel")}
                  {saljvillkor.forstaUtgang && (
                    <small>
                      {t("Den gäller till {datum}", {
                        datum: new Date(saljvillkor.forstaUtgang).toLocaleDateString("sv-SE", { day: "numeric", month: "long", year: "numeric" }),
                      })}
                    </small>
                  )}
                </span>
              </label>
            </fieldset>
          )}

          {massproductions && ersattning && (
            <div className="sell-ersattning">
              <span className="sell-ersattning-text">
                <small>{t("Du valde")}</small>
                <strong>
                  {ersattning === "credits"
                    ? t("{antal} credits hos Massproductions", { antal: massproductions.credits.toLocaleString("sv-SE") })
                    : formatSek(massproductions.pengar.saljarenSek)}
                </strong>
                <span>
                  {ersattning === "credits"
                    ? t("{paslag} % över priset möbeln säljs för — räknat på dagens pris {pris}. Gäller bara hos Massproductions och blir dina när möbeln är såld.", {
                        paslag: Math.round(massproductions.paslag * 100),
                        pris: formatSek(massproductions.pengar.mobelprisSek),
                      })
                    : t("i pengar, i stället för {antal} credits hos Massproductions", { antal: massproductions.credits.toLocaleString("sv-SE") })}
                </span>
              </span>
              {onAndraErsattning && (
                <button type="button" className="btn btn-outline btn-small" onClick={onAndraErsattning} disabled={sending}>
                  {t("Ändra")}
                </button>
              )}
            </div>
          )}

          {massproductions && ersattning === "credits" ? null : (() => {
            /*
              VAD SÄLJAREN FÅR UT, uträknat — på SERVERN. Klienten väljer bara vilket av de två
              utfallen som visas; beloppen är serverns, så det säljaren läser här är samma tal som
              utbetalningen räknar med.

              Räknat på MÖBELNS pris och inte på annonspriset ovanför: hemleveransens kronor går rakt
              vidare till budfirman. Taket är utskrivet bara när det faktiskt slagit till.
            */
            const d = saljvillkor?.gratis && anvandGratis ? saljvillkor.gratis : saljvillkor?.standard ?? null;
            if (!d) return null;
            const gratis = d.andel === 0;
            return (
              <dl className="sell-delning">
                <div>
                  <dt>{t("Möbelns pris")}</dt>
                  <dd>{formatSek(d.mobelprisSek)}</dd>
                </div>
                <div>
                  <dt>
                    {t("Loopas del")}
                    <span>
                      {gratis
                        ? saljvillkor?.partner
                          ? t("0 % via {partner}", { partner: saljvillkor.partner.namn })
                          : t("gratisförsäljning")
                        : d.tak
                          ? t("{andel} %, högst {tak}", { andel: Math.round(d.andel * 100), tak: formatSek(LOOPA_FEE_CAP_SEK) })
                          : t("{andel} % av priset", { andel: Math.round(d.andel * 100) })}
                    </span>
                  </dt>
                  <dd>{gratis ? formatSek(0) : `−${formatSek(d.loopaSek)}`}</dd>
                </div>
                <div className="sell-delning-sum">
                  <dt>{t("Du får")}</dt>
                  <dd>{formatSek(d.saljarenSek)}</dd>
                </div>
              </dl>
            );
          })()}
          <p className="sell-delning-not">
            {t("Hemleveransens {frakt} räknas inte in — de går vidare till budfirman.", {
              frakt: formatSek(plan.shippingSek),
            })}
          </p>

          </div>

          <div className="sell-intyg">
            <label>
              <input
                type="checkbox"
                checked={godkannerVillkor}
                onChange={(e) => setGodkannerVillkor(e.target.checked)}
                disabled={sending}
              />
              <span>
                {t("Jag godkänner Loopas")} <LegalLink doc="terms">{t("användarvillkor")}</LegalLink>
              </span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={harTagitBortAndra}
                onChange={(e) => setHarTagitBortAndra(e.target.checked)}
                disabled={sending}
              />
              <span>{t("Jag tar bort mina andra publicerade annonser av möbeln")}</span>
            </label>
          </div>
          </div>
        </div>

        <footer className="sell-modal-actions">
          <button className="btn btn-text" onClick={onCancel} disabled={sending}>
            {t("Avbryt")}
          </button>
          <button className="btn btn-primary" onClick={onConfirm} disabled={sending || !fårSälja}>
            {/* Knappen säger själv vad som saknas: så länge kryssen inte är gjorda står det vad man ska
                göra först, inte ett grått "Ja" som inte svarar. */}
            {sending ? (
              t("Lägger ut…")
            ) : fårSälja ? (
              <>
                {t("Ja, sälj med")} <span className="ordmark ordmark-vit">loopa</span>
              </>
            ) : (
              t("Godkänn villkoren först")
            )}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/** Hur många veckor det är kvar ner till golvet. 0 = spannet är redan i botten, eller saknas. */
function ladderDrops(ladder: PriceLadder | null): number {
  if (!ladder || ladder.floorPrice >= ladder.currentPrice) return 0;
  return ladderRungs(ladder.currentPrice, ladder.floorPrice, ladder.weeklyDropPct).length - 1;
}

/**
 * Var prisstegen står på en annons som redan ligger ute.
 *
 * Sänkningen sker på servern, veckor efter att den här fliken stängts, så vyn är säljarens enda kvitto
 * på att den faktiskt löper. Därför står nästa datum och nästa pris utskrivna, och ett avvisat
 * prisbyte syns — ett pris som står stilla ska aldrig behöva gissas.
 */
function LadderStatus({ ladder, shippingSek }: { ladder: PriceLadder; shippingSek: number }) {
  const t = useT();
  const rungs = ladderRungs(ladder.currentPrice, ladder.floorPrice, ladder.weeklyDropPct);
  const next = rungs.length > 1 ? rungs[1] : null;
  // Allt här är ANNONSPRISER — vad möbeln kostar en köpare just nu. Stegen räknar i möbelkronor, men
  // det säljaren jämför med är annonsen, och två olika tal för samma annons vore en gåta att lösa.
  const ad = (itemPrice: number) => formatSek(itemPrice + shippingSek);

  return (
    <div className="sell-ladder">
      <div className="sell-ladder-now">
        <span className="ladder-row-label">{t("Ligger på")}</span>
        <strong>{ad(ladder.currentPrice)}</strong>
        <span className="muted small">{t("frakt inräknad")}</span>
      </div>
      <p className="muted small">
        {ladder.floorReachedAt || next === null
          ? t("Lägsta priset är nått. Annonsen ligger kvar på {pris}.", { pris: ad(ladder.floorPrice) })
          : t("Nästa sänkning {datum} till {pris}. Golvet är {golv}.", {
              datum: formatDropDate(ladder.nextDropAt),
              pris: ad(next),
              golv: ad(ladder.floorPrice),
            })}
        {ladder.drops.length > 0 &&
          " " +
            t(
              ladder.drops.length === 1
                ? "{antal} sänkning hittills, från {start}."
                : "{antal} sänkningar hittills, från {start}.",
              { antal: ladder.drops.length, start: ad(ladder.startPrice) },
            )}
      </p>
      {ladder.lastError && (
        <p className="sell-error">
          {t("Prisändringen har inte nått alla kanaler än: {fel}", { fel: ladder.lastError })}
        </p>
      )}
    </div>
  );
}

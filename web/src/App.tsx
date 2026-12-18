import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import SaljGuide, { type GuideSteg } from "./components/SaljGuide";
import HomeScreen from "./screens/HomeScreen";
import PhotoCaptureScreen from "./screens/PhotoCaptureScreen";
import AnalysisScreen from "./screens/AnalysisScreen";
import ModelSelectScreen from "./screens/ModelSelectScreen";
import DisclosuresScreen, { type FragorSvar } from "./screens/DisclosuresScreen";
import ReviewScreen from "./screens/ReviewScreen";
import PriceScreen from "./screens/PriceScreen";
import ResultScreen from "./screens/ResultScreen";
import ListingScreen from "./screens/ListingScreen";
import AuthScreen from "./screens/AuthScreen";
import NyttLosenordScreen from "./screens/LosenordScreen";
import ProfileScreen from "./screens/ProfileScreen";
import AdminScreen from "./screens/AdminScreen";
import AdminUserScreen, { type AdminUserFlik } from "./screens/AdminUserScreen";
import AdminAdScreen from "./screens/AdminAdScreen";
import PublicCardScreen from "./screens/PublicCardScreen";
import { loopaIdFromPath } from "./lib/loopaId";
import ButikApp from "./butik/ButikApp";
import OmOssScreen from "./screens/OmOssScreen";
import AffiliateScreen from "./screens/AffiliateScreen";
import { isAffiliatePath, isOmOssPath } from "./components/HemFlikar";
import KopApp from "./kop/KopApp";
import HittaApp from "./hitta/HittaApp";
import { isHittaPath } from "./hitta/router";
import { isButikPath } from "./butik/router";
import { isKopPath } from "./kop/router";
import AffarApp from "./affar/AffarApp";
import { isAffarPath } from "./affar/router";
import { legalDocFromPath } from "./lib/legal";
import LegalScreen from "./screens/LegalScreen";
import BloggScreen from "./screens/BloggScreen";
import { bloggVagFranAdress } from "./lib/blogg";
import CookieConsent from "./components/CookieConsent";
import GratisPopup from "./components/GratisPopup";
import { useAuth } from "./auth/AuthProvider";
import ModelSearchWait from "./components/ModelSearchWait";
import ListingBuildWait from "./components/ListingBuildWait";
import { AuthRequiredError, claimGuestJobs, createJob, fetchFurnitureType, getJob, postExternalIdentification, postExternalImages, postExternalSpecs, selectModel, findMoreModels, saveDisclosures, selectVariant, type CapturedShot, ensureMediaSession } from "./api";
import { inApp, sendAllImages, type LoopaAppBridge } from "./lib/appBridge";
import { syncSerpApiBridge } from "./lib/serpApiBridge";
import { taTidigt } from "./lib/tidigAi";
import { useJobPoll } from "./lib/useJobPoll";
import { useT } from "./lib/i18n";
import type { AdminUser, ConditionJob, ConditionResult, FurnitureIdentity, ModelCandidate } from "./types";
import type { AdminFlik } from "./screens/AdminScreen";
import * as flode from "./lib/flode";
import Mikro from "./components/Mikro";
import * as besok from "./lib/besok";
import { markeraIntern } from "./lib/intern";
import { getViewMode } from "./lib/viewMode";

type Screen =
  | { name: "home" }
  // `shots` bara på vägen TILLBAKA, ur inloggningen: varvet är då redan filmat och skärmen ska öppna
  // på bilderna i stället för på kameran.
  | { name: "capture"; identity: FurnitureIdentity; shots?: CapturedShot[] }
  // Grinden: bilderna finns, kontot saknas. Ligger mellan filmningen och jobbet — se App nedan.
  // `resume` = sessionen tog slut med bilderna i handen, inte en ny säljare. Kontot finns redan,
  // så inloggningen ska öppna på rätt flik och inte be dem skapa ett till.
  // `shots` saknas när grinden slog till redan på märkesvalet — då finns ingen film att bära, och
  // vägen ut ur inloggningen är kameran i stället för uppladdningen.
  | { name: "signup"; identity: FurnitureIdentity; shots?: CapturedShot[]; resume?: boolean }
  // Uppladdningen. Egen skärm för att den kan följa direkt på en registrering.
  | { name: "starting"; identity: FurnitureIdentity; shots: CapturedShot[] }
  | { name: "identify"; jobId: string; identity: FurnitureIdentity; previewShots: CapturedShot[]; omval?: boolean }
  | { name: "specs"; jobId: string; identity: FurnitureIdentity; previewShots: CapturedShot[] }
  // Granskningen: skick, mått, pris och "Sälj med Loopa" på en sida. Ersätter price, analysis och result i flödet
  // (de tre finns kvar som skärmar, men ingen väg i säljarflödet leder dit längre). Se ReviewScreen.
  | { name: "review"; jobId: string; identity: FurnitureIdentity; previewShots: CapturedShot[] }
  | { name: "price"; jobId: string; identity: FurnitureIdentity; previewShots: CapturedShot[] }
  | { name: "analysis"; jobId: string; previewShots: CapturedShot[]; identity: FurnitureIdentity }
  | { name: "result"; jobId: string }
  // `back` finns för att kortet numera nås från två håll: säljarens egen profil och adminpanelen.
  // Utan det landade en admin på skickvyn för någon annans möbel när de backade ur kortet.
  | { name: "listing"; jobId: string; result: ConditionResult; loopaId?: string; back?: Screen }
  // Inloggningen utanför flödet: den som vill åt sin profil innan de filmat något.
  | { name: "login" }
  | { name: "profile" }
  // `flik` bärs i skärmen och inte inuti panelen, för att vägen tillbaka från en annons ska landa i
  // annonsfliken. Utan den hade varje besök i en annons kastat tillbaka en till förvalet.
  | { name: "admin"; flik?: AdminFlik }
  // Säljarens profil. Bär ett ID och inte en färdig rad: vägen hit går också från en annons, där
  // allt som står om ägaren är ett id. `user` är listans rad när den finns, bara som första bild.
  // `flik` och `back` av samma skäl som i "admin" — vägen tillbaka ska leda dit man faktiskt kom
  // ifrån, och den som klickar på en mejladress i en annons är ute efter kontot, inte annonslistan.
  | { name: "adminUser"; userId: string; user?: AdminUser; flik?: AdminUserFlik; back?: Screen }
  // Den enskilda annonsen, i redigeringsvyn. Nås ur panelens annonsflik, aldrig direkt — rollen
  // prövas på servern vid varje anrop.
  // `fran`: panelens flik annonsen öppnades ur, så att tillbaka landar där (annonsfliken som förval).
  | { name: "adminAd"; loopaId: string; fran?: AdminFlik };

/**
 * Flödet: märke -> bilder -> VÄLJ MODELL -> specifikationer -> pris -> skick -> annons.
 *
 * Annonsen är inte ett tillval sist i kedjan utan det enda steget efter skicket: skickvyn har en
 * väg vidare och den leder hit. Se ResultScreen.
 *
 * Modellvalet ligger först av allt som händer efter bilderna, för att allt därefter hänger på det:
 * prismotorn söker på modellnamnet, och annonsen byggs runt den. Tidigare låg identifieringen sist,
 * där den ibland kom fram till att säljaren angett fel möbel efter att skick och pris redan räknats.
 *
 * INLOGGNINGEN ligger inuti flödet, mellan bilderna och analysen. Den låg tidigare före allt: ett
 * formulär som mötte den som ännu inte sett vad appen gör. Nu väljs märket och varvet filmas utan
 * konto, och frågan kommer första gången den betyder något — bilderna ska laddas upp till ett konto,
 * och annonsen ska ha en profil att ligga i. Senare än så går inte: allt efter bilderna är
 * kontobundet. Se `capture` i FlowApp.
 *
 * Efter kontot händer ingenting som säljaren behöver bevittna: uppladdningen och bildsessionen körs
 * i bakgrunden och skärmen går rakt in i väntan på modellen — samma väg som en redan inloggad
 * säljare tar, utan kvittensskärm och utan ett extra tryck.
 */
/**
 * Adressen appen läser sitt vägval ur — som ett tillstånd, inte som en engångsläsning.
 *
 * VARFÖR EN LYSSNARE. Vägvalet i App nedan är fyra läsningar av `window.location.pathname` i
 * renderkroppen, och en läsning som ingenting prenumererar på uppdateras aldrig. Undersidorna har
 * egna routrar som byter adress med pushState följt av en PopStateEvent (butik/router.ts,
 * kop/router.ts). Så länge en sådan navigering håller sig inom SIN app märks det inte — appen är
 * redan monterad och har sin egen lyssnare.
 *
 * Den går sönder när navigeringen korsar gränsen mellan två av apparna, vilket toppradens
 * profilknapp gör: den står i den delade ramen på /kop och pekar på /butik/profil. Adressen byttes,
 * men App räknade aldrig om sitt vägval — KopApp satt kvar, fick en adress den inte känner igen och
 * föll tillbaka på sin landningssida. Knappen såg död ut, och det var precis vad den var.
 *
 * popstate täcker båda hållen: webbläsarens bakåtknapp och de egna routrarnas pushState, som
 * uttryckligen skickar samma händelse efter sig just för att kunna läsas här.
 */
function usePathname(): string {
  const [pathname, setPathname] = useState(window.location.pathname);
  useEffect(() => {
    const las = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", las);
    // Adressen kan ha hunnit bytas mellan första renderingen och att lyssnaren satt på plats.
    las();
    return () => window.removeEventListener("popstate", las);
  }, []);
  return pathname;
}

export default function App() {
  /**
   * /c/LP-XXXX-XXXX — det publika kortet, FÖRE inloggningen.
   *
   * Den som kommer hit har läst ett Loopa-ID i en Tradera-annons och har inget konto. Att först visa
   * en inloggningsruta vore att stänga det enda som gör annonsens skickpåstående kontrollerbart.
   * Läses ur adressen en gång: appen har ingen router, och den här vägen har ingen väg vidare in i
   * flödet.
   */
  const pathname = usePathname();

  const publicId = loopaIdFromPath(pathname);

  /**
   * /integritetspolicy, /cookies, /villkor — utanför flödet, och före allt annat.
   *
   * Läses ur adressen på samma sätt som det publika kortet och av samma skäl: appen har ingen
   * router. De ligger FÖRE kortet i ordningen bara för att de är exakta adresser medan kortets är
   * ett mönster — inte för att de kan krocka.
   */
  const legalDoc = legalDocFromPath(pathname);

  /** /blogg och /blogg/<slug> — guiderna om att sälja möbler. Läses ur adressen av samma skäl. */
  const blogg = bloggVagFranAdress(pathname);

  /**
   * /butik/** — köpsidan.
   *
   * Läses här av samma skäl som kortet och de juridiska sidorna: valet mellan butik och säljflöde är
   * ett vägval på adressen. Till skillnad från dem har butiken en EGEN router inuti sig (se
   * butik/router.ts) — den har många adresser som ska gå att dela och backa i, medan säljflödet
   * medvetet inte har någon.
   */
  const butik = isButikPath(pathname);

  /**
   * /kop — köpsidan.
   *
   * Prövas EFTER Trygg affär i ordningen nedan, för att `/kop/analysera` tillhör den routern sedan
   * tidigare och redan finns i delade länkar. `isKopPath` undantar den vägen uttryckligen; ordningen
   * här är bältet till de hängslena.
   */
  const kop = isKopPath(pathname);

  /** /hitta — köpsökningen över alla marknadsplatser. Ett vägval på adressen, som butiken och köpsidan. */
  const hitta = isHittaPath(pathname);

  /**
   * /kop/analysera, /a/:token, /affar/:id — Trygg affär.
   *
   * Läses här av samma skäl som butiken: det är ett vägval på adressen. Inbjudan (/a/:token) är den
   * enda sidan i produkten en okänd person når utan konto, och den måste därför ligga FÖRE varje
   * inloggningsgrind — precis som det publika kortet gör.
   */
  const affar = isAffarPath(pathname);

  /** /om-oss — startsidans andra flik. Ett vägval på adressen, som de juridiska sidorna. */
  const omOss = isOmOssPath(pathname);

  /** /affiliate — startsidans tredje flik, Tjäna. Samma slags vägval som Om oss. */
  const affiliateSida = isAffiliatePath(pathname);

  /**
   * Länken i återställningsmejlet. Före allt annat: besökaren kom hit för att byta lösenord, och den
   * session länken gav ska inte släppa in dem någon annanstans förrän det är gjort. Se LosenordScreen.
   */
  const { losenordslage, user } = useAuth();

  /**
   * Besöksmätningen: varje sidbyte, och kontot så fort det finns.
   *
   * Säljflödet bor på roten och byter skärm utan att byta adress, så där mäter FlowApp själv med
   * skärmnamnet. Här mäts allt annat — butiken, köpsidan, kortet, Trygg affär, de juridiska sidorna.
   * Se lib/besok.ts.
   */
  const flodetVisas = !losenordslage && !affar && !kop && !hitta && !butik && !legalDoc && !publicId && !omOss && !affiliateSida;
  useEffect(() => {
    if (!flodetVisas) besok.sidaVisad(pathname, null);
  }, [pathname, flodetVisas]);
  useEffect(() => {
    besok.knytKonto(user?.id ?? null);
  }, [user?.id]);

  return (
    <>
      {losenordslage ? (
        <NyttLosenordScreen />
      ) : affar ? (
        <AffarApp />
      ) : kop ? (
        <KopApp />
      ) : hitta ? (
        <HittaApp />
      ) : butik ? (
        <ButikApp />
      ) : legalDoc ? (
        <LegalScreen doc={legalDoc} />
      ) : blogg ? (
        <BloggScreen slug={blogg.slug} />
      ) : publicId ? (
        <PublicCardScreen initialId={publicId} />
      ) : omOss ? (
        <OmOssScreen />
      ) : affiliateSida ? (
        <AffiliateScreen />
      ) : (
        <FlowApp />
      )}
      {/* Utanför växlingen ovan: rutan ska finnas på varje väg in i appen — även på det publika
          kortet, som är det enda stället där något funktionellt faktiskt lagras. */}
      <CookieConsent />
      {/* Också utanför växlingen: inbjudaren ska få beskedet var i appen de än står. */}
      <GratisPopup />
    </>
  );
}

/**
 * Skärmarna som klarar sig utan konto.
 *
 * Allt annat är kontobundet: jobbet ägs av en säljare, annonsen ligger i en profil, adminvyerna
 * frågar efter en roll. Listan är därför liten med flit — den är villkoret för att appen ska gå att
 * öppna utloggad, inte en uppräkning av undantag.
 */
const OPEN_SCREENS = new Set<Screen["name"]>(["home", "capture", "signup", "login"]);

/**
 * Bildkakan hämtas innan något som visar bilder ritas.
 *
 * Misslyckas den blockeras inte flödet — besiktningen fungerar ändå, det är bara bildrutorna som
 * uteblir, och att fälla hela appen för det vore fel avvägning.
 */
function useMediaSession(userId: string | undefined): boolean {
  // Samma svar bär adminrollen. Den avgörs av servern på adressen Supabase bekräftat — klienten
  // ritar bara ingången efter beskedet, och varje adminväg prövar rollen igen på sin egen sida.
  const [isAdmin, setIsAdmin] = useState(false);
  // Även för gästen: bilderna i flödet visas innan kontot finns. Kakan utfärdas då åt gäst-id:t, och
  // på nytt åt kontot när säljaren loggat in.
  useEffect(() => {
    void ensureMediaSession()
      .then((session) => {
        setIsAdmin(session.isAdmin);
        // Ett internt konto märker webbläsaren som vår, så att den inte mäts ens utloggad. Se
        // lib/intern.ts. Flaggan tas aldrig bort här: en utloggning gör inte enheten till en kund.
        if (session.isIntern) markeraIntern(true);
      })
      .catch((err) => console.warn("[loopa] bildsession:", err));
  }, [userId]);
  return isAdmin;
}

function FlowApp() {
  const t = useT();
  const { user } = useAuth();
  const isAdmin = useMediaSession(user?.id);
  const [screen, setScreen] = useState<Screen>({ name: "home" });
  const homeKey = useRef(0);

  const goHome = () => {
    homeKey.current += 1;
    setScreen({ name: "home" });
  };

  /**
   * En utloggning — eller en session som tog slut — drar undan underlaget för allt kontobundet. De
   * skärmarna har inget att rita då, och att lämna dem stående tomma är sämre än att gå hem: hemma
   * finns märkeslistan, och den fungerar utan konto.
   *
   * Villkoret är att kontot FÖRSVANN, inte att det saknas. Skillnaden är hela grinden: `signUp` följt
   * av `signIn` lämnar sessionen färdig i supabase-klienten, men beskedet hit går via en lyssnare och
   * kan komma ett ögonblick senare. Den som just skapat sitt konto står då på uppladdningen med
   * `user` fortfarande null — och en regel som läser det som "utloggad" hade kastat hem dem mitt i
   * det flöde hela ändringen finns för att hålla ihop. Anropen bär sin token från klienten, inte
   * härifrån, så uppladdningen påverkas inte av att React ligger efter.
   */
  /**
   * Affären säljaren kom hit från (Trygg affär), läst ur adressen EN gång.
   *
   * Säljaren landar på `/?affar=<id>` från inbjudan. Id:t hålls i en ref och inte i skärmens
   * tillstånd, för det överlever hela flödet — märke, filmning, inloggning, uppladdning — och ska
   * inte behöva bäras vidare av varje skärmbyte. Det används på två ställen: förifyllningen på
   * startsidan, och märkningen av jobbet vid uppladdningen.
   *
   * Adressen städas efteråt så att en omladdning mitt i flödet inte startar om från inbjudan.
   */
  const dealId = useRef<string | null>(null);
  if (dealId.current === null) {
    const fromUrl = new URLSearchParams(window.location.search).get("affar");
    if (fromUrl) {
      dealId.current = fromUrl;
      window.history.replaceState({}, "", window.location.pathname);
    }
  }

  /**
   * `/?admin=1` öppnar adminpanelen direkt.
   *
   * Panelen har ingen egen adress — säljverktyget väljer skärm i tillstånd och saknar router med
   * flit. Butikens profil behöver ändå en väg hit, och en frågeparameter läst en gång vid start är
   * den minsta som inte kräver en router. Samma mönster som `?affar=` ovan, städas likadant.
   *
   * INGEN GRIND HÄR. Flaggan säger bara vilken skärm som ritas; panelens data ligger bakom
   * /api/admin, som prövar rollen på varje anrop. Den som gissar adressen ser en tom panel.
   */
  const [openAdmin] = useState(() => {
    const vill = new URLSearchParams(window.location.search).get("admin") === "1";
    if (vill) window.history.replaceState({}, "", window.location.pathname);
    return vill;
  });
  useEffect(() => {
    if (openAdmin && isAdmin) setScreen({ name: "admin" });
  }, [openAdmin, isAdmin]);

  /**
   * Flödesmätningen: vilket steg säljaren står i, hur länge, och var de försvinner.
   *
   * LIGGER HÄR OCH INTE I VARJE SKÄRM. Steget ÄR `screen.name` — den här switchen är flödet — och en
   * mätning utspridd över tio komponenter hade tappat exakt de steg någon glömde haka på. En effekt
   * på skärmnamnet fångar varje byte, inklusive de som sker automatiskt (uppladdning → identifiering)
   * och de som är avhopp bakåt.
   *
   * Jobbet knyts på så fort det finns: allt före uppladdningen saknar id, och det är serverns
   * hopkoppling på flödessessionen som ger de stegen sin möbel. Se web/src/lib/flode.ts.
   */
  useEffect(() => {
    flode.enhet(getViewMode());
    return flode.startaAvhoppsvakt();
  }, []);
  /**
   * Kontot knyts på så fort inloggningen finns.
   *
   * Egen effekt och inte en rad i den ovan: inloggningen sker mitt i flödet — grinden ligger på
   * märkesvalet — och stegen före den hör ändå till samma säljare. Servern gör hopkopplingen på
   * flödessessionen, precis som den gör med jobbet, men behöver se kontot på minst en rad.
   */
  useEffect(() => {
    flode.knytTillSaljare(user?.id ?? null);
  }, [user?.id]);
  // Den som loggar in efter att ha börjat som gäst tar med sig det de gjort till kontot.
  useEffect(() => {
    if (user) void claimGuestJobs().catch((err) => console.warn("[loopa] gästjobb:", err));
  }, [user?.id]);
  /**
   * Skärmen som en sida i besöksmätningen. Adminvyerna räknas inte: den som sitter i panelen är inte
   * trafik, och servern stryker dessutom adminernas besök vid läsningen.
   */
  useEffect(() => {
    if (!screen.name.startsWith("admin")) besok.sidaVisad(window.location.pathname, screen.name);
  }, [screen.name]);
  useEffect(() => {
    // Skärmarna som ÄR sitt eget mikrosteg. De andra mikrostegen sätts inne i skärmarna och grindarna,
    // där det som skiljer dem åt syns — se lib/flode.ts, `mikro`.
    const somMikro: Partial<Record<Screen["name"], flode.Mikrosteg>> = {
      home: "startsida",
      signup: "konto",
      price: "pris",
      analysis: "besiktning",
      result: "skickrapport",
      listing: "fardig_annons",
      // Granskningssidan mäter sina egna mikrosteg medan den fylls på (ReviewScreen).
    };
    const m = somMikro[screen.name];
    if (m) flode.mikro(m);
  }, [screen.name]);
  useEffect(() => {
    flode.stegIn(screen.name);
    const jobId = "jobId" in screen ? screen.jobId : null;
    if (jobId) flode.knytTillJobb(jobId);
    // Kortet ÄR intyget: skärmen visas först när besiktningen står och säljaren bekräftat den.
    if (screen.name === "listing") flode.intygat();
  }, [screen]);

  const hadAccount = useRef(false);
  useEffect(() => {
    if (user) {
      hadAccount.current = true;
      return;
    }
    if (!hadAccount.current || OPEN_SCREENS.has(screen.name)) return;
    /**
     * Uppladdningen är undantaget: där ligger säljarens ENDA kopia av varvet, i minnet, och att gå
     * hem därifrån är att be dem filma om möbeln för att sessionen tog slut. De skickas till
     * inloggningen med bildrutorna kvar i skärmens tillstånd, och kommer tillbaka hit efteråt.
     */
    if (screen.name === "starting") {
      setScreen({ name: "signup", identity: screen.identity, shots: screen.shots, resume: true });
      return;
    }
    goHome();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, screen.name]);

  /**
   * Säljguiden (components/SaljGuide.tsx) står på flödets steg — inte på startsidan, som har sitt
   * eget ark, och inte i profilen, inloggningen eller adminpanelen. Steget och jobbet följer med, så
   * att guiden kan svara om just det här steget och om säljarens egen möbel.
   */
  const guideSteg: GuideSteg | null =
    screen.name === "capture" || screen.name === "signup" || screen.name === "identify" || screen.name === "specs" ||
    screen.name === "review" || screen.name === "price" || screen.name === "analysis" || screen.name === "result" || screen.name === "listing"
      ? screen.name
      : null;
  const guideJobb = "jobId" in screen ? screen.jobId : null;
  /**
   * Guiden ändrade något i annonsen: steget bakom ritas om och läser jobbet på nytt. Annonsen bär sitt
   * resultat i skärmen och får det färska; övriga steg hämtar själva när de monteras om.
   */
  const [vyNyckel, setVyNyckel] = useState(0);
  const efterGuidensAndring = () => {
    const nu = screen;
    if (nu.name === "listing") {
      void getJob(nu.jobId)
        .then((j) => j.result && setScreen({ ...nu, result: j.result }))
        .finally(() => setVyNyckel((n) => n + 1));
    } else {
      setVyNyckel((n) => n + 1);
    }
  };

  const vy = ((): ReactNode => {
    switch (screen.name) {
      case "home":
        return (
          <HomeScreen
            key={homeKey.current}
            dealId={dealId.current}
            // Ingen grind här: kontot frågas efter först när annonsen läggs upp. Se `kontoSteg` i SellWithLoopa.
            onStartScan={(identity) => {
              flode.mikro("marke_valt");
              setScreen({ name: "capture", identity });
            }}
            // Utan konto finns ingen profil att öppna, och då är knappen vägen in i inloggningen.
            onOpenProfile={() => setScreen(user ? { name: "profile" } : { name: "login" })}
          />
        );
      case "capture":
        return (
          <PhotoCaptureScreen
            identity={screen.identity}
            initialShots={screen.shots}
            onBack={goHome}
            // Utan konto skapas jobbet åt en gäst och flyttas till kontot sist. Se `kontoSteg` i SellWithLoopa.
            onCaptured={(shots) => setScreen({ name: "starting", identity: screen.identity, shots })}
          />
        );
      case "signup":
        return (
          <AuthScreen
            // Utan bilder står säljaren FÖRE filmningen — de tryckte just på sitt märke. Med bilder är
            // det den gamla grinden mitt i flödet, och de två får inte säga samma sak.
            intent={screen.shots ? "flow" : "sale"}
            // Den som tappat sin session har redan ett konto — då är "logga in" fliken de behöver.
            initialTab={screen.resume ? "signin" : undefined}
            // Rakt in i uppladdningen. Sessionen finns när det här anropas, så jobbet får sin token —
            // och säljaren får ingen kvittensskärm att trycka bort, bara flödet de redan var i.
            onDone={() =>
              setScreen(
                screen.shots
                  ? { name: "starting", identity: screen.identity, shots: screen.shots }
                  : { name: "capture", identity: screen.identity },
              )
            }
            onBack={() => {
              // Utan film kom de hit från märkeslistan, och då är startsidan vägen tillbaka —
              // kameran har de aldrig sett.
              if (screen.shots) setScreen({ name: "capture", identity: screen.identity, shots: screen.shots });
              else goHome();
            }}
          />
        );
      case "login":
        return <AuthScreen onDone={goHome} onBack={goHome} />;
      case "starting":
        return (
          <StartingJob
            dealId={dealId.current}
            identity={screen.identity}
            shots={screen.shots}
            onStarted={(jobId) =>
              setScreen({ name: "identify", jobId, identity: screen.identity, previewShots: screen.shots })
            }
            onBack={() => setScreen({ name: "capture", identity: screen.identity, shots: screen.shots })}
            onNeedsLogin={() =>
              setScreen({ name: "signup", identity: screen.identity, shots: screen.shots, resume: true })
            }
          />
        );
      case "identify":
        return (
          <IdentifyGate
            jobId={screen.jobId}
            identity={screen.identity}
            omval={screen.omval}
            onResolved={() =>
              setScreen({
                name: "specs",
                jobId: screen.jobId,
                identity: screen.identity,
                previewShots: screen.previewShots,
              })
            }
          />
        );
      case "specs":
        return (
          // Frågorna ligger framför väntan på annonsen, på en enda sida: bygget pågår bakom dem. Se FragorGate.
          // När de är besvarade går säljaren till granskningen, som själv väntar in annonsen.
          <FragorGate
            jobId={screen.jobId}
            onKlar={() => setScreen({ name: "review", jobId: screen.jobId, identity: screen.identity, previewShots: screen.previewShots })}
          />
        );
      case "review":
        return (
          <ReviewScreen
            jobId={screen.jobId}
            identity={screen.identity}
            onBackToModel={() => {
              flode.klick("byt_modell");
              setScreen({ name: "identify", jobId: screen.jobId, identity: screen.identity, previewShots: screen.previewShots, omval: true });
            }}
            onHome={goHome}
            // Hela kortet, som köparen ser det. Vägen tillbaka leder hit, till granskningen.
            onSeeListing={(result, loopaId) => setScreen({ name: "listing", jobId: screen.jobId, result, loopaId, back: screen })}
            onMyListings={() => setScreen({ name: "profile" })}
            onSellAnother={goHome}
          />
        );
      case "price":
        return (
          <PriceScreen
            identity={screen.identity}
            jobId={screen.jobId}
            onSeeCondition={() => {
              flode.klick("se_skick");
              setScreen({ name: "analysis", jobId: screen.jobId, previewShots: screen.previewShots, identity: screen.identity });
            }}
          />
        );
      case "analysis":
        return (
          <AnalysisScreen
            jobId={screen.jobId}
            previewShots={screen.previewShots}
            identity={screen.identity}
            onDone={() => setScreen({ name: "result", jobId: screen.jobId })}
            onAbort={goHome}
          />
        );
      case "result":
        return (
          <ResultScreen
            jobId={screen.jobId}
            onHome={goHome}
            // Resultatet kommer från skärmen själv, som redan har det. ID:t bor på jobbet och hämtas
            // här — men faller den hämtningen går kortet ändå fram: det som saknas då är chatten, inte
            // kortet, och steget efter skicket får aldrig sluta i ett tryck som inte gör något.
            onContinue={async (result) => {
              // Jobbet hämtas om, och kortet får den FÄRSKA versionen. Skickvyn slutar polla när
              // fyndlistan och annonsen står — priset kan skrivas in en stund efter det, och kortet
              // visar det som "Inget prisförslag" om det byggs på skärmens gamla ögonblicksbild.
              const job = await getJob(screen.jobId).catch(() => undefined);
              setScreen({ name: "listing", jobId: screen.jobId, result: job?.result ?? result, loopaId: job?.loopaId });
            }}
          />
        );
      case "listing": {
        const back = screen.back ?? { name: "result" as const, jobId: screen.jobId };
        // Adminvägen öppnar samma skärm för någon annans möbel. "Till mina annonser" hade tagit
        // adminen till sin EGEN profil därifrån — så den vägen finns bara för säljarens eget kort.
        const ownCard = screen.back?.name !== "adminUser";
        return (
          <ListingScreen
            result={screen.result}
            loopaId={screen.loopaId}
            onBack={() => setScreen(back)}
            // Vägen tillbaka heter det den leder till. Ur profilen ligger inte skicket bakom kortet —
            // listan över egna annonser gör det, och det är dit knappen går.
            backLabel={back.name === "profile" ? t("Tillbaka till mina annonser") : back.name === "review" ? t("Granska och sälj") : undefined}
            // Borttagningen finns bara för säljarens eget kort, av samma skäl som "Till mina annonser".
            // Efteråt finns ingen annons att stå kvar på: ur profilen tillbaka till listan, annars hem.
            onDeleted={ownCard ? () => setScreen(back.name === "profile" ? { name: "profile" } : { name: "home" }) : undefined}
            onHome={goHome}
            onMyListings={ownCard ? () => setScreen({ name: "profile" }) : undefined}
            // Nästa möbel börjar där den första gjorde: på startsidan, där märket anges och filmningen
            // tar vid. Samma spärr som "Till mina annonser" — adminen som tittar på någon annans kort
            // ska inte erbjudas att sälja en möbel till härifrån.
            onSellAnother={ownCard ? goHome : undefined}
          />
        );
      }
      case "profile":
        return (
          <ProfileScreen
            onBack={goHome}
            isAdmin={isAdmin}
            onOpenAdmin={() => setScreen({ name: "admin" })}
            // Profilen öppnar kortet, inte fyndlistan: det är annonsen som sparats, och vägen
            // tillbaka till skicket finns kvar inifrån det.
            onOpenJob={async (row) => {
              const job = await getJob(row.id);
              // `back` pekar tillbaka på profilen, inte på skickvyn: annonsen öppnades ur listan över
              // egna annonser, och det är dit man ska kunna gå tillbaka. Det är också den propen som
              // ger kortet sin borttagningsknapp och sin tillbakatext — se `case "listing"`.
              if (job.result) setScreen({ name: "listing", jobId: row.id, result: job.result, loopaId: job.loopaId, back: { name: "profile" } });
              else setScreen({ name: "result", jobId: row.id });
            }}
          />
        );
      case "admin":
        return (
          <AdminScreen
            flik={screen.flik}
            onBack={() => setScreen({ name: "profile" })}
            onOpenUser={(u) => setScreen({ name: "adminUser", userId: u.id, user: u })}
            onOpenAd={(rad) => setScreen({ name: "adminAd", loopaId: rad.id })}
            onOpenAdId={(loopaId) => setScreen({ name: "adminAd", loopaId })}
            onOpenAdFran={(rad, flik) => setScreen({ name: "adminAd", loopaId: rad.id, fran: flik })}
          />
        );
      case "adminAd": {
        const fran = screen;
        return (
          <AdminAdScreen
            loopaId={screen.loopaId}
            onBack={() => setScreen({ name: "admin", flik: fran.fran ?? "annonser" })}
            // Mejladressen i annonsens huvud leder till kontot, och öppnar den flik frågan gällde:
            // den som klickar där undrar vem säljaren är och var möbeln står, inte vad de mer lagt upp.
            onOpenSaljare={(userId) => setScreen({ name: "adminUser", userId, flik: "konto", back: fran })}
          />
        );
      }
      case "adminUser": {
        const from = screen;
        return (
          <AdminUserScreen
            userId={screen.userId}
            user={screen.user}
            flik={screen.flik}
            backLabel={screen.back?.name === "adminAd" ? t("Tillbaka till annonsen") : undefined}
            onBack={() => setScreen(screen.back ?? { name: "admin" })}
            // Ett raderat konto har ingen annons att gå tillbaka till — listan, alltid.
            onRaderad={() => setScreen({ name: "admin" })}
            // Kortet och inte skickvyn: adminvägarna är läsande, och skickvyn är den som har knappar
            // som skriver. Vägen tillbaka går till samma användare, inte till säljarflödet.
            onOpenJob={async (jobId) => {
              const job = await getJob(jobId);
              if (job.result) setScreen({ name: "listing", jobId, result: job.result, loopaId: job.loopaId, back: from });
            }}
          />
        );
      }
    }
  })();

  return (
    <>
      <Fragment key={vyNyckel}>{vy}</Fragment>
      {guideSteg && <SaljGuide steg={guideSteg} jobId={guideJobb} onAndrat={efterGuidensAndring} />}
    </>
  );
}

/**
 * Väntan medan annonsen byggs. Ligger här och inte i respektive grind för att den syns TVÅ gånger:
 * en gång direkt efter modellvalet, medan servern arbetar vidare i bakgrunden, och en gång i
 * specifikationsgrinden som pollar in samma annons. Två skärmar som menar samma sak ska inte kunna
 * glida isär.
 *
 * `identity` är möbeln när grinden vet vilken den är — modellen valdes nyss, så skärmen kan säga
 * "Bygger annonsen för IKEA Söderhamn…". Grindar som ännu inte läst jobbet skickar null och får den
 * allmänna raden. Skärmen själv bor i ListingBuildWait, så att förhandsvyn (wait.html) ritar samma.
 */
function BuildingListing({ identity }: { identity?: FurnitureIdentity | null }) {
  return <ListingBuildWait identity={identity ?? null} />;
}

/**
 * Uppladdningen: bilderna blir ett jobb, och jobbet börjar leta modell.
 *
 * Ligger på en egen skärm och inte kvar i kameran, för att den kan följa direkt på en registrering.
 * Den som just skapat sitt konto ska inte skickas tillbaka till granskningsvyn för att trycka
 * "starta" en gång till — steget de redan tagit ska inte behöva tas om för att kontot kom emellan.
 * Skärmen startar därför jobbet själv och lämnar över till identifieringen i samma stund som
 * servern svarat.
 */
function StartingJob({
  identity,
  shots,
  dealId,
  onStarted,
  onBack,
  onNeedsLogin,
}: {
  identity: FurnitureIdentity;
  shots: CapturedShot[];
  /**
   * Affären skanningen tillhör, när säljaren kommit hit via en inbjudan (Trygg affär).
   *
   * Följer med ända hit och inte bara till startsidan: märkningen måste sitta på jobbet från
   * skapandet, annars är skanningen publik i glappet — se createJob.
   */
  dealId: string | null;
  onStarted: (jobId: string) => void;
  onBack: () => void;
  /** Sessionen bar inte hela vägen. Bilderna ligger kvar — säljaren ska logga in, inte filma om. */
  onNeedsLogin: () => void;
}) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /**
   * Ett anrop per försök, aldrig två: StrictMode kör effekten dubbelt i utvecklingsläget, och sex
   * bilder som laddas upp två gånger blir två jobb på samma varv.
   *
   * Spärren är en räknare och inte en flagga, för att omtaget efter ett fel ska släppas igenom. Och
   * effekten har ingen avbrottsstädning: den hade i StrictMode avbrutit just det anrop spärren låter
   * passera, och skärmen blivit stående på spinnern.
   */
  const startedAttempt = useRef(-1);

  useEffect(() => {
    if (startedAttempt.current === attempt) return;
    startedAttempt.current = attempt;
    /**
     * UPPLADDNINGEN HAR EN TIDSGRÄNS. Den hade ingen: på ett dåligt mobilnät kunde snurran stå hur
     * länge som helst utan att säljaren fick veta något eller kunde göra något åt det. Efter
     * UPPLADDNING_TAK_MS avbryts anropet och felskärmen nedan tar över, med "Försök igen" — bilderna
     * ligger kvar i minnet, så omtaget kostar ingen ny filmning.
     *
     * Taket är generöst med flit. Sex bilder från en telefon är några megabyte, och ett avbrott som
     * slår till medan servern redan tar emot dem kostar ett dubblettjobb; ett som slår till för tidigt
     * kostar en säljare.
     */
    const avbryt = new AbortController();
    let tidenRann = false;
    const timer = window.setTimeout(() => {
      tidenRann = true;
      avbryt.abort();
    }, UPPLADDNING_TAK_MS);
    const startadVid = Date.now();
    const kb = Math.round(shots.reduce((n, s) => n + s.dataUrl.length * 0.75, 0) / 1024);
    flode.mikro("skickar_in", { varde: shots.length });
    // Först: ska SerpApi-flödet användas för det här jobbet? Det avgör om jobbet märks som externt (createJob läser inApp()), så det måste vara avgjort innan jobbet skapas.
    // Faller statusfrågan eller är flödet av tar uppladdningen den vanliga vägen (servern identifierar själv).
    syncSerpApiBridge()
      .then(() => createJob(shots, identity, dealId, avbryt.signal))
      .then(({ jobId }) => {
        flode.mikro("uppladdat", { varde: Math.round((Date.now() - startadVid) / 1000), detalj: `kb-${kb}` });
        // Googles AI-läge frågas i bakgrunden medan säljaren går vidare; svaret går till servern. Görs inget om flödet inte är på.
        startAiModeInApp(jobId, identity.brand ?? "", shots);
        onStarted(jobId);
      })
      .catch((err) => {
        /**
         * "Bilderna kom inte fram" är fel besked när sessionen är det som saknas: bildrutorna ligger
         * kvar, ingenting behöver göras om, och "försök igen" hade gett exakt samma svar varje gång.
         * Den vägen leder till inloggningen i stället — och tillbaka hit när den är klar.
         */
        if (err instanceof AuthRequiredError) return onNeedsLogin();
        if (tidenRann) {
          flode.fel("uppladdning_tidsgrans", { varde: Math.round((Date.now() - startadVid) / 1000), detalj: `kb-${kb}` });
          return setError(t("Uppladdningen tog för lång tid. Kontrollera att du har täckning och försök igen."));
        }
        flode.fel("uppladdning_misslyckad", { detalj: `kb-${kb}` });
        setError(err instanceof Error ? err.message : t("Kunde inte starta analysen."));
      })
      .finally(() => window.clearTimeout(timer));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  if (error) {
    return (
      <div className="screen screen-light center-column">
        <h2 className="failure-title">{t("Bilderna kom inte fram")}</h2>
        <p className="muted small">{error}</p>
        {/* Bildrutorna ligger kvar i minnet, så omtaget skickar samma varv igen. Ingen filmar om. */}
        <button
          className="btn btn-primary"
          onClick={() => {
            flode.klick("uppladdning_forsok_igen");
            setError(null);
            setAttempt((n) => n + 1);
          }}
        >
          {t("Försök igen")}
        </button>
        <button
          className="btn btn-text"
          onClick={() => {
            flode.klick("uppladdning_tillbaka");
            onBack();
          }}
        >
          {t("Tillbaka till bilderna")}
        </button>
      </div>
    );
  }
  return (
    <div className="screen screen-light center-column">
      <div className="spinner" />
      <p className="wait-title">{t("Laddar upp bilder…")}</p>
      <p className="muted small">{t("Analysen startar av sig själv när de är uppe")}</p>
    </div>
  );
}

/** Tidsgränsen för uppladdningen. Se StartingJob. */
const UPPLADDNING_TAK_MS = 150_000;

/** Hur länge väljarskärmen väntar på bildsökningen för modellkorten (SerpApi-flödet) innan korten visas som de är. */
const EXTERNAL_IMAGES_WAIT_MS = 120_000;
/**
 * Hur länge modellkorten hålls tillbaka i väntan på bilderna innan de visas ändå. Se IdentifyGate. Var 90 s; säljaren satt då och väntade på kort som redan var klara (2026-12-14: 41 s).
 * Nu (2026-12-16, på säljarens krav: "snabbare, gå bara till länkarna") visas de direkt, med länken och säkerheten, och bilder som kommer senare tonas in (.candidate-photo img). Om den gamla avvägningen:
 * bildsökning, nedladdning och bildkontroller tar ~50 s (fyra förslag).
 */
const REVEAL_CAP_MS = 0;
/** Så länge ett kort får skimra i väntan på sin bild innan det står som "ingen bild hämtades" (med länken kvar). */
const IMAGE_PATIENCE_MS = 12_000;

/**
 * SerpApi-flödet (och appskalet): skickar omslagsbilden (som standard bara den, se nedan) till Googles AI-läge i webbvyn och lämnar svaret till servern. Görs inget i den vanliga webben.
 * Faller webbvyn får servern veta det, så att väljarskärmen visar ett ärligt tomt val i stället för att vänta för evigt.
 *
 * I ETAPPER, så att korten visas så tidigt som möjligt: identifieringen först (korten dyker upp när servern översatt svaret), och sedan, medan säljaren tittar på korten,
 * referensbilderna (Googles bildsök, egen dold webbvy). Faller den gör servern det den gjorde förut (egen bildjakt).
 *
 * Variant, mått, material och nypris frågas INTE här: de gäller modellen säljaren VÄLJER, och frågan ställs först då (askSpecsForChoice, anropad av väljarskärmen). Förut frågades
 * det för förslag 1 direkt, så att säljaren som valde en annan modell fick en betald sökning i stället för svaret (2026-11-02).
 */
function startAiModeInApp(jobId: string, brand: string, shots: CapturedShot[]) {
  const app = window.loopaApp;
  if (!app) return;
  /**
   * BARA OMSLAGSBILDEN till AI-läget (finns ingen, den skarpaste bilden). Mätt 2026-10-30, samma möbel, frågan "vilka Sits-fåtöljer kan det vara?", fyra körningar per rad:
   * omslaget ensamt gav rätt modell FÖRST i 4 av 4; omslaget plus sex videoramar gav den bland de fyra i 4 av 4 men först i 1 av 4. Ramarna är lägre upplösning och visar
   * möbeln delvis från sidorna, och AI-läget verkar väga dem lika tungt som det skarpa fotot. Videon används till annat (skickbedömningen, när den är på); inte till modellfrågan.
   *
   * Mätt igen 2026-11-01 på en annan möbel (en IKEA-barstol vars rätta modell, enligt säljaren, är en utgången INGEMAR; ramarna där 480×854 — lika små som videon de kommer ur), samma fråga,
   * "INGEMAR bland de fyra förslagen": bara omslaget 9 av 11 körningar; omslaget plus en videoram 0 av 4; plus två ramar 0 av 4; plus alla sex 0 av 7. Alla sju bilderna kommer fram i
   * AI-läget ("Du skickade: 7 bilder") — uppladdningen är inte felet, det är vad Google gör av dem. Vill man ändå skicka alla: LOOPA_AIMODE_ALL_IMAGES=1 när appen startas.
   */
  // Saknas omslaget (sex vinklar ur galleriet) tas den skarpaste bilden: den med flest bytes är den med mest detalj.
  const cover = shots.find((s) => s.role === "cover") ?? shots.reduce<CapturedShot | undefined>((a, b) => (!a || b.dataUrl.length > a.dataUrl.length ? b : a), undefined);
  const ordered = cover ? (sendAllImages() ? [cover, ...shots.filter((s) => s !== cover)] : [cover]) : [];
  // Frågan är oftast redan ställd, när omslagsfotot togs (lib/tidigAi.ts). Misslyckades den, eller byttes omslaget, ställs den här.
  const tidigt = cover && !sendAllImages() ? taTidigt(brand, cover.dataUrl) : null;
  void (async () => {
    let items: Array<{ model: string; productType: string | null; undertyp?: string | null }>;
    try {
      let r = tidigt ? await tidigt.catch(() => null) : null;
      if (!r) {
        // Bilderna läggs in i AI-läget (cirka 10 s) medan servern läser vilken sorts möbel det är (cirka 3 s): frågan kan då säga "vilka Sits-fåtöljer", som är det som ger rätt förslag.
        const typeP = fetchFurnitureType(jobId).catch(() => null);
        await app.prepare({ images: ordered.map((s) => s.dataUrl) });
        r = await app.identify({ brand, furnitureType: await typeP });
      }
      // `imagesPending`: bildsökningen nedan är på väg, så väljarskärmen väntar på den även om serverns egen bildjakt hunnit ge upp.
      ({ items } = await postExternalIdentification(jobId, {
        answer: r.answer,
        links: r.links,
        imagesPending: true,
        ...(r.furnitureType ? { furnitureType: r.furnitureType } : {}),
        ...(r.forslagLankar?.length ? { forslagLankar: r.forslagLankar } : {}),
      }));
    } catch (err) {
      console.warn("[loopa-app] AI-läget gav inget svar:", err);
      void postExternalIdentification(jobId, { failed: err instanceof Error ? err.message : String(err) }).catch(() => undefined);
      return;
    }
    // Måttfrågan ställs INTE här. Den ställs först när säljaren valt modell (askSpecsForChoice): varianten, måtten, materialet och nypriset gäller DEN modellen, inte förslag 1.
    // Alla modeller hade redan en kontrollerad bild i registret: ingen sökning behövs (servern lämnar bara de som saknar bild).
    if (items.length > 0) void findReferenceImages(app, jobId, brand, items);
  })();
}

/**
 * Referensbilderna till korten, ur Googles bildsök. Modeller som inte fick någon godkänd bild får ETT andra försök med en annan sökfråga ("… produktbild") innan väljarskärmen
 * slutar vänta. Faller sökningen helt meddelas servern ändå (en tom lista), så att skärmen inte väntar på bilder som aldrig kommer. Säljarens egen bild används aldrig i stället.
 */
async function findReferenceImages(app: LoopaAppBridge, jobId: string, brand: string, items: Array<{ model: string; productType: string | null; undertyp?: string | null }>) {
  try {
    // Bildkedjan (SerpApi-flödet): bildsökningen är den enda och slutgiltiga. Servern kör steg B (Gemini med webbsök) för de modeller som fortfarande saknar bild och släpper väntan när allt är klart.
    // PROGRESSIVT (2026-12-16): EN sökning per modell, och varje modells rader skickas till servern i samma ögonblick de kommer. Förut väntade webben på ALLA fyra (Promise.all) innan något skickades, så en
    // enda hängande sökning höll tillbaka de tre färdiga: när SerpApis Google-API:er var nere (statussidan: "Partial System Outage") tog en sökning 45-52 s och två gav upp efter 60 s, och säljaren
    // såg ingen bild alls på över två minuter. Nu syns de bilder som landar, och bara den slutliga listan (`final`) väntar in resten. Delsvaren är `final: false`: de nollar ingen kandidat.
    if (app.flags?.referenceChain) {
      await Promise.all(
        items.map(async (it) => {
          try {
            const grupper = await app.findImages({ brand, queries: [it] });
            await postExternalImages(jobId, grupper, false);
          } catch (err) {
            // En modells fall får inte stoppa de andra: den lämnas till den slutliga listan, där servern ger den sitt besked (steg B eller "ingen bild").
            console.warn(`[loopa-app] bildsökningen för ${it.model} gav inget:`, err);
          }
        }),
      );
      await postExternalImages(jobId, [], true);
      return;
    }
    const first = await app.findImages({ brand, queries: items });
    const { none } = await postExternalImages(jobId, first, false);
    const again = items.filter((i) => none.includes(i.model));
    if (again.length === 0) return;
    const second = await app.findImages({ brand, queries: again.map((i) => ({ ...i, retry: true })) });
    await postExternalImages(jobId, second, true);
  } catch (err) {
    console.warn("[loopa-app] bildsökningen gav inget:", err);
    void postExternalImages(jobId, [], true).catch(() => undefined);
  }
}

/**
 * Säljaren har valt modell i appen: AI-läget (samma samtal som identifieringen) får avgöra vilken EXAKT variant det är ur bilderna och ange mått, material och nypris för just den.
 * Svaret går till servern, där specsteget redan väntar på det (selectModel med externalSpecs). Faller frågan meddelas servern ändå, så att den går sin egen väg direkt.
 */
function askSpecsForChoice(jobId: string, brand: string, model: string, furnitureType: string | null) {
  const app = window.loopaApp;
  if (!app) return;
  void app
    .askSpecs({ brand, model, furnitureType })
    .then((s) => postExternalSpecs(jobId, { answer: s.answer, links: s.links, model }))
    .catch((err) => {
      console.warn("[loopa-app] måttfrågan gav inget svar:", err);
      void postExternalSpecs(jobId, { failed: err instanceof Error ? err.message : String(err), model }).catch(() => undefined);
    });
}

/** Väntar in identifieringen och visar kandidaterna. Hoppas över när den kunde avgöra modellen själv. */
function IdentifyGate({
  jobId,
  identity,
  omval = false,
  onResolved,
}: {
  jobId: string;
  identity: FurnitureIdentity;
  /**
   * Säljaren kom hit via "Byt modell" ur granskningen. Jobbet är då redan "resolved" och skulle annars visa
   * "bygger annonsen" för alltid — ingenting här kallar onResolved utan ett nytt val. De fyra korten ligger
   * kvar på jobbet, så de visas igen och ett nytt val går genom `choose` som första gången.
   */
  omval?: boolean;
  onResolved: () => void;
}) {
  const t = useT();
  const [sent, setSent] = useState(false);
  /** Modellen säljaren just valde, så att väntan efter valet kan säga vilken möbel annonsen gäller. */
  const [vald, setVald] = useState<string | null>(null);
  /**
   * Ett omval startar om pollningen.
   *
   * Den stannade när kandidaterna landade — det var hela dess villkor — och skärmen som ber om nya
   * förslag har inget som hämtar dem utan den här nyckeln.
   */
  const [searchKey, setSearchKey] = useState(0);
  /** Bryggar glappet mellan trycket på "hitta nya" och serverns besked om att sökningen börjat. */
  const [starting, setStarting] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  /** När väljarskärmen först såg att bildsökningen (SerpApi-flödet) var på väg. Se väntans tak nedan. */
  const imagesPendingSince = useRef<number | null>(null);
  const { job: pollat, gaveUp, failed: jobFailed } = useJobPoll(
    jobId,
    // Slutar först när bilderna landat också — annars stannar pollningen i samma ögonblick som
    // kandidaterna kommer, och bilderna som hämtas strax efter når aldrig skärmen.
    (j) => {
      // Bildsökningen är på väg: ett kort med `imageUrl: null` från serverns egen bildjakt är inte "ingen bild" än. Väntan har ett tak, så att en sökning som aldrig svarar inte håller skärmen.
      if (j.externalImagesPending) imagesPendingSince.current ??= Date.now();
      const imagesPending = !!j.externalImagesPending && Date.now() - (imagesPendingSince.current ?? Date.now()) < EXTERNAL_IMAGES_WAIT_MS;
      return (
        j.identityStatus === "unavailable" ||
        j.identityStatus === "resolved" ||
        (j.identityStatus === "needs_selection" && !imagesPending && (j.candidates ?? []).every((c) => c.imageUrl !== undefined))
      );
    },
    // Tätare än standardintervallet. Det här är den enda skärm där pollningen ÄR väntan: kandidaterna
    // ligger färdiga på servern och syns först vid nästa hämtning, så halva intervallet är halva den
    // sista fördröjningen. Ett jobb som identifieras är kortlivat, så det blir ett fåtal extra GET.
    600,
    searchKey,
    // SerpApi-flödet: skickbedömningen är en egen uppgift, och att den föll får inte stoppa väntan på modellerna.
    inApp(),
  );
  const failed = jobFailed && !inApp();
  const jobGrund: ConditionJob | null =
    omval && !sent && pollat?.identityStatus === "resolved" && (pollat.candidates?.length ?? 0) > 0
      ? { ...pollat, identityStatus: "needs_selection", externalImagesPending: false }
      : pollat;
  /**
   * SENA BILDER OCH LÄNKAR (2026-12-18): pollningen ovan slutar när korten har sin första bild. Servern läser dock produktsidorna färdigt i bakgrunden (bindaSenaLankbilder) och byter då en lånad
   * storleksbild mot modellens egen och sätter kortets länk ("Se modellen hos …"). Det hände efter att korten visats, så Zyl Ø50 stod utan länk fast servern hade den. Därför hämtas jobbet var tredje
   * sekund i högst 45 s efter att korten visats, och bara bild, bildkälla och länk läggs över på korten: inget annat ändras och valet som säljaren gör påverkas inte.
   */
  const harValkort = jobGrund?.identityStatus === "needs_selection" && (jobGrund.candidates?.length ?? 0) > 0;
  const [senaJobb, setSenaJobb] = useState<ConditionJob | null>(null);
  useEffect(() => {
    if (!inApp() || !harValkort || sent) return;
    let avbruten = false;
    let timer = 0;
    const slut = Date.now() + 45_000;
    const tick = async () => {
      if (avbruten || Date.now() > slut) return;
      try {
        const j = await getJob(jobId);
        if (!avbruten) setSenaJobb(j);
      } catch {
        /* nästa varv försöker igen */
      }
      if (!avbruten) timer = window.setTimeout(tick, 3000);
    };
    timer = window.setTimeout(tick, 3000);
    return () => {
      avbruten = true;
      window.clearTimeout(timer);
    };
  }, [jobId, harValkort, sent, searchKey]);
  const job: ConditionJob | null =
    jobGrund && senaJobb && jobGrund.identityStatus === "needs_selection"
      ? {
          ...jobGrund,
          candidates: (jobGrund.candidates ?? []).map((c) => {
            const n = senaJobb.candidates?.find((x) => x.model === c.model);
            return n && n.imageUrl && (n.imageUrl !== c.imageUrl || n.sourceUrl !== c.sourceUrl) ? { ...c, imageUrl: n.imageUrl, imageSource: n.imageSource, sourceUrl: n.sourceUrl } : c;
          }),
        }
      : jobGrund;

  /**
   * SerpApi-flödet: modellkorten visas inte förrän bilderna är klara OCH inladdade i webbläsaren — annars står korten och skimrar och bilder poppar in en och en. Under tiden visar
   * skärmen samma väntan som under modellsökningen. Tak: efter REVEAL_CAP_MS från att korten fanns visas de ändå, med det som saknas som tomma rutor, så att en bildsökning som aldrig
   * svarar inte håller säljaren från att välja. Bara när flödet är på: annars visas korten som förut.
   */
  const cardsSeenAt = useRef<number | null>(null);
  const hasCards = job?.identityStatus === "needs_selection" && (job.candidates?.length ?? 0) > 0;
  if (hasCards) cardsSeenAt.current ??= Date.now();
  else cardsSeenAt.current = null;
  const imagesSettled = hasCards && !job!.externalImagesPending && job!.candidates!.every((c) => c.imageUrl !== undefined);
  const imageUrls = hasCards ? job!.candidates!.map((c) => c.imageUrl).filter((u): u is string => !!u) : [];
  const imageKey = imageUrls.join("|");
  const [preloadedKey, setPreloadedKey] = useState<string | null>(null);
  useEffect(() => {
    if (!inApp() || !imagesSettled) return;
    let alive = true;
    const urls = imageKey ? imageKey.split("|") : [];
    // Varje bild laddas in i webbläsarens cache (samma adress som kortet använder). Ett fel eller 6 s räknas som klart: en trasig bild ska inte hålla kvar skärmen.
    void Promise.all(
      urls.map(
        (u) =>
          new Promise<void>((resolve) => {
            const img = new Image();
            img.onload = img.onerror = () => resolve();
            window.setTimeout(resolve, 6000);
            img.src = u;
          }),
      ),
    ).then(() => alive && setPreloadedKey(imageKey));
    return () => {
      alive = false;
    };
  }, [imagesSettled, imageKey]);
  const overRevealCap = cardsSeenAt.current !== null && Date.now() - cardsSeenAt.current > REVEAL_CAP_MS;
  const holdForImages = inApp() && hasCards && !overRevealCap && !(imagesSettled && preloadedKey === imageKey);
  // Efter taket ska skärmen ändå ritas om vid sin tid (en ny ritning krävs, pollningen går vidare till alla har besked).
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!inApp() || !hasCards || overRevealCap) return;
    const id = window.setTimeout(() => setTick((n) => n + 1), Math.max(0, REVEAL_CAP_MS - (Date.now() - (cardsSeenAt.current ?? Date.now()))) + 50);
    return () => window.clearTimeout(id);
  }, [hasCards, overRevealCap]);

  // Skimret har en tidsgräns (IMAGE_PATIENCE_MS): skärmen ritas om en gång i sekunden så länge bildsökningen pågår, annars står skimret kvar tills nästa pollning råkar ge en ny ritning.
  const imagesPendingFlag = !!job?.externalImagesPending;
  useEffect(() => {
    if (!inApp() || !imagesPendingFlag) return;
    const id = window.setInterval(() => {
      if (imagesPendingSince.current !== null && Date.now() - imagesPendingSince.current > IMAGE_PATIENCE_MS + 1500) window.clearInterval(id);
      setTick((n) => n + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [imagesPendingFlag]);

  // Servern flippar jobbet till sökläge INNAN den svarar, så det beskedet är allt som behövs för att
  // lämna över väntan till pollningen.
  useEffect(() => {
    if (job?.identityStatus === "identifying") setStarting(false);
  }, [job?.identityStatus]);

  /** "Ingen av dem" — be om fyra andra. De avfärdade ligger kvar på jobbet och kommer inte igen. */
  async function findNew() {
    flode.klick("hitta_fler", { varde: (job?.candidateRound ?? 0) + 1 });
    setStarting(true);
    setSearchError(null);
    try {
      await findMoreModels(jobId);
      setSearchKey((n) => n + 1);
    } catch (err) {
      flode.fel("modell_sok_fel");
      setStarting(false);
      setSearchError(err instanceof Error ? err.message : t("Vi kunde inte söka efter fler modeller just nu."));
    }
  }

  async function choose(choice: { candidate?: ModelCandidate; manualModel?: string }) {
    flode.klick(choice.candidate ? "valj_kandidat" : "skriv_modell", { varde: job?.candidateRound ?? 0 });
    setVald(choice.candidate?.model ?? choice.manualModel ?? null);
    setSent(true);
    setSearchError(null);
    // Servern svarar 202 och arbetar vidare i bakgrunden; specifikationsskärmen pollar själv. Att
    // vänta in hela annonsen här hade gjort valet till en tyst paus på tjugo sekunder.
    try {
      // SerpApi-flödet: AI-läget frågas först NU, för modellen som valdes. Servern får veta det (externalSpecs) innan annonsen börjar byggas, och väntar på svaret.
      const model = choice.candidate?.model ?? choice.manualModel ?? null;
      const viaApp = inApp() && !!model;
      await selectModel(jobId, choice, viaApp ? { externalSpecs: true } : {});
      // Möbeltypen: kandidatens egen, annars den servern redan läst ur omslagsbilden (ett handskrivet namn har ingen kandidat; svaret är redan sparat, så det kostar inget).
      if (viaApp) askSpecsForChoice(jobId, identity.brand ?? "", model!, choice.candidate?.productType ?? (await fetchFurnitureType(jobId).catch(() => null)));
    } catch (err) {
      /**
       * VALET KAN FALLA, och gjorde förut det tyst: anropet saknade felhantering, skärmen stod kvar
       * på "bygger annonsen" och säljaren väntade på något som aldrig kom. Nu släpps de tillbaka till
       * valet med ett besked, och kan välja igen.
       */
      flode.fel("modell_val_misslyckat");
      setSent(false);
      setVald(null);
      setSearchError(err instanceof Error ? err.message : t("Vi kunde inte spara valet. Försök igen."));
      return;
    }
    flode.mikro("modell_vald");
    onResolved();
  }

  if (sent || job?.identityStatus === "resolved") {
    return <BuildingListing identity={{ brand: identity.brand, model: vald ?? job?.identity?.model ?? identity.model }} />;
  }
  // Ö.6: identifieringen får aldrig sluta i en återvändsgränd. Faller den — eller dör jobbet, eller
  // ger klienten upp — landar säljaren på samma skärm med noll kandidater och kan skriva namnet själv.
  // En misslyckad identifiering ska kosta ett handgrepp, inte en omstart.
  const stalled = gaveUp || failed || job?.identityStatus === "unavailable";
  const round = job?.candidateRound ?? 0;
  if (starting || holdForImages || (!stalled && (!job || job.identityStatus === "identifying" || !job.identityStatus))) {
    // Samma väntan, annan mening: första gången letas modellen upp, sedan letas den vidare bland de
    // som blir kvar. Skärmen — laddaren, rubriken och jämförelsen "Sälja själv / Med Loopa" — bor i
    // ModelSearchWait, så att förhandsvyn (wait.html) kan rita exakt det säljaren ser.
    const again = starting || round > 0;
    return (
      <>
        <Mikro namn="vantar_modell" />
        <ModelSearchWait brand={identity.brand} again={again} />
      </>
    );
  }
  // Ett fallet omval säger det med en rad, inte med en tom skärm: säljaren ska veta varför de inte
  // fick några nya förslag.
  const note = searchError ?? (stalled ? null : job?.identityError ?? null);
  // Medan bildsökningen är på väg skimrar ett kort som serverns egen bildjakt gav upp på, i stället för att visa "Ingen bild" som sedan byts mot en bild.
  const imagesPendingNow = !!job?.externalImagesPending && Date.now() - (imagesPendingSince.current ?? Date.now()) < EXTERNAL_IMAGES_WAIT_MS;
  // Tidsgräns för skimret (2026-12-16, säljarens krav): efter IMAGE_PATIENCE_MS står korten med "ingen bild hämtades" och sin länk i stället för att skimra. En bild som ändå kommer senare tonas in.
  const waitingForImages = imagesPendingNow && Date.now() - (imagesPendingSince.current ?? Date.now()) < IMAGE_PATIENCE_MS;
  const imagesLate = imagesPendingNow && !waitingForImages;
  const candidates = (job?.candidates ?? []).map((c) => (waitingForImages && c.imageUrl === null ? { ...c, imageUrl: undefined } : imagesLate && c.imageUrl === undefined ? { ...c, imageUrl: null } : c));
  return (
    <>
      <Mikro namn="valjer_modell" />
      {stalled && <FelEnGang namn="modell_hittades_inte" />}
      {(stalled || note) && (
        <p className="identify-fallback-note identify-fallback-floating">
          {note ??
            (gaveUp
              ? t("Vi fick inget svar från servern.")
              : failed
                ? job?.error ?? t("Analysen avbröts.")
                : t("Vi kunde inte söka fram några modeller just nu."))}
        </p>
      )}
      <ModelSelectScreen
        brand={identity.brand}
        candidates={candidates}
        round={round}
        // Bilderna fylls i av pollningen ovan, och den slutar när den fått sitt sista besked eller
        // gett upp. Efter det ska ingen ruta stå och skimra som om något vore på väg.
        searchingImages={!stalled}
        onSelect={(candidate) => choose({ candidate })}
        onManual={(manualModel) => choose({ manualModel })}
        onFindNew={findNew}
      />
    </>
  );
}

/**
 * Frågorna efter modellvalet, på EN sida: pälsdjur, lukt, antal stolar (om stol) och variant.
 *
 * Förut två grindar efter varandra (DisclosuresGate, sedan VariantGate), två skärmar med var sin "Fortsätt".
 * De är samma sorts sak — uppgifter bara säljaren har — och besvaras medan annonsen byggs, så de hör ihop.
 * Se DisclosuresScreen för varför varje fråga ställs och hur variantfrågan beter sig.
 *
 * Annonsen byggs i bakgrunden hela tiden — pollningen i ReviewScreen sköter den — så frågorna kostar
 * ingen extra sekund. De ligger FÖRE väntan och inte efter: en säljare som svarat medan bygget pågick har i
 * bästa fall aldrig sett en laddskärm alls.
 *
 * `sellerDisclosures` och `variantChosen` på jobbet är minnet. En omladdning mitt i väntan, eller en väg
 * tillbaka via "Byt modell", ska inte ställa samma frågor igen — och har säljaren bara svarat på det ena står
 * bara det andra kvar.
 *
 * VARIANTLISTAN har ett tak på tolv sekunder. Har den inte kommit då går säljaren vidare utan frågan: annonsen
 * blir som förut, med en gissad variant, och det är fortfarande bättre än en skärm som snurrar på något som
 * bara gör annonsen bättre, inte möjlig. Frågan ställs bara när det finns minst två att välja mellan.
 *
 * ETT MISSLYCKAT SPARANDE STOPPAR INGEN. Svaren gör annonsen bättre; de är inte villkoret för att få en.
 * Faller anropet visas felet och nästa tryck går vidare ändå — annonsen står då utan stycket "Från säljaren"
 * eller med en gissad variant, i stället för att säljaren står utan annons.
 */
function FragorGate({ jobId, onKlar }: { jobId: string; onKlar: () => void }) {
  const t = useT();
  const [job, setJob] = useState<ConditionJob | null>(null);
  const [loaded, setLoaded] = useState(false);
  /** Variantlistan har haft sin tid (12 s) utan att komma: ingen variantfråga. */
  const [variantTidenUte, setVariantTidenUte] = useState(false);
  const [klar, setKlar] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Ett andra tryck efter ett fall betyder "strunt i det, gå vidare". */
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let avbruten = false;
    const slutar = Date.now() + 12_000;
    async function titta() {
      try {
        const j = await getJob(jobId);
        if (avbruten) return;
        setJob(j);
        setLoaded(true);
        // undefined = hämtningen pågår fortfarande. null/[] = det blir ingen fråga.
        if (j.variantOptions !== undefined || j.variantChosen != null) return;
      } catch {
        // Går hämtningen inte fram ställs frågorna. Att hoppa över dem för ett nätverksfel vore att tappa
        // dem tyst; att ställa dem en andra gång kostar bara ett par tryck.
        if (!avbruten) setLoaded(true);
      }
      if (Date.now() > slutar) {
        if (!avbruten) setVariantTidenUte(true);
        return;
      }
      if (!avbruten) window.setTimeout(titta, 1200);
    }
    void titta();
    return () => {
      avbruten = true;
    };
  }, [jobId]);

  async function done(svar: FragorSvar | null, variant: string | null) {
    flode.klick("fragor_skickade");
    if (variant) flode.klick("variant_vald");
    if (failed) return setKlar(true);
    setSaving(true);
    setError(null);
    try {
      if (svar) await saveDisclosures(jobId, svar);
      if (variant) await selectVariant(jobId, variant);
      setKlar(true);
    } catch (err) {
      flode.fel(svar ? "fragor_sparfel" : "variant_sparfel");
      setFailed(true);
      setError(
        `${err instanceof Error ? err.message : t("Vi kunde inte spara svaren just nu.")} ${t("Tryck igen för att gå vidare utan dem.")}`,
      );
    } finally {
      setSaving(false);
    }
  }

  const visaFragor = !job?.sellerDisclosures;
  const valdVariant = job?.variantChosen != null;
  const varianter = job?.variantOptions ?? [];
  const variantFraga = !valdVariant && varianter.length >= 2;
  const variantLaddar = !valdVariant && job?.variantOptions === undefined && !variantTidenUte;
  // Inget att fråga: svaren finns redan, och varianten är vald eller blir ingen fråga.
  const slut = loaded && (klar || (!visaFragor && !variantFraga && !variantLaddar));
  useEffect(() => {
    if (slut) onKlar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slut]);

  // Tills jobbet lästs vet vi inte om frågorna redan är ställda, och en skärm som blinkar förbi är värre än en
  // kort väntan. Bygget pågår ändå bakom.
  if (!loaded || slut) return <BuildingListing identity={job?.identity ?? null} />;
  // Bara varianten kvar och listan är ännu på väg: ingen tom skärm, utan samma väntan som annars.
  if (!visaFragor && !variantFraga && variantLaddar) return <BuildingListing identity={job?.identity ?? null} />;

  return (
    <>
      <Mikro namn="fragor" />
      {variantFraga && <Mikro namn="variant" />}
      <DisclosuresScreen
        onDone={done}
        saving={saving}
        error={error}
        chairLike={!!job?.chairLike}
        visaFragor={visaFragor}
        modell={[job?.identity?.brand, job?.identity?.model].filter(Boolean).join(" ") || null}
        varianter={variantFraga ? varianter : null}
        variantLaddar={variantLaddar}
      />
    </>
  );
}

/**
 * Ett fel som en skärm VISAR, mätt en gång när det visas. Ritar ingenting.
 *
 * För felskärmarna i grindarna: felet är ett tillstånd som ritas, inte ett ögonblick i en hanterare,
 * och en omritning av samma felskärm ska inte räknas som ett nytt fel.
 */
function FelEnGang({ namn, detalj }: { namn: flode.Fel; detalj?: string }) {
  useEffect(() => {
    flode.fel(namn, detalj ? { detalj } : {});
  }, [namn, detalj]);
  return null;
}

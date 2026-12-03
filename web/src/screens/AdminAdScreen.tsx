import { useEffect, useState } from "react";
import { getAnnons, imageUrl, patchAnnons, provRedigering, startaGranskning } from "../api";
import { ArrowLeftIcon, CardIcon } from "../components/icons";
import { formatSek } from "../lib/price";
import { usePageTitle } from "../lib/pageTitle";
import { partnerFran } from "../lib/partner";
import type { AdminAnnonsDetalj, AnnonsAndring, AnnonsGranskning, AnnonsOverstyrning, BlocketPaket, BlocketPublication, ChannelPlan, KanalPrisLage, KvarlamnadAnnons } from "../types";

/**
 * En annons, hela vägen ner — och vägen att ändra den.
 *
 * TVÅ KOLUMNER MED OLIKA SANNINGSANSPRÅK. Vänster är vad vi VET: besiktningen, mätningen,
 * huvudboken, ordrarna. Höger är vad vi BESTÄMT: rättelserna, priset, läget. Att blanda dem hade
 * gjort det omöjligt att se skillnad på ett mått vi läst ur en katalog och ett någon skrivit in.
 *
 * VARJE FÄLT VISAR DET HÄRLEDDA VÄRDET SOM PLACEHOLDER. Ett tomt fält betyder därför "använd det
 * maskinen kom fram till", och den som rättar ser vad de rättar ifrån utan att först behöva leta.
 */
const KATEGORIER = [
  ["soffor", "Soffor"],
  ["fatoljer", "Fåtöljer"],
  ["bord", "Bord"],
  ["stolar", "Stolar"],
  ["forvaring", "Förvaring"],
  ["sangar", "Sängar"],
  ["skrivbord-kontor", "Skrivbord & kontor"],
  ["belysning", "Belysning"],
  ["ovrigt", "Övrigt"],
] as const;

/** Fälten formuläret redigerar, i den ordning de står. */
const TEXTFALT = [
  ["title", "Rubrik", "text"],
  ["brand", "Märke", "text"],
  ["model", "Modell", "text"],
  ["color", "Färg", "text"],
  ["material", "Material", "text"],
  ["widthMm", "Bredd (mm)", "number"],
  ["depthMm", "Djup (mm)", "number"],
  ["heightMm", "Höjd (mm)", "number"],
  ["seatHeightMm", "Sitthöjd (mm)", "number"],
  ["retailPriceSek", "Nypris (kr)", "number"],
  ["imageUrl", "Bild-URL", "text"],
] as const;

export default function AdminAdScreen({
  loopaId,
  onBack,
  onOpenSaljare,
}: {
  loopaId: string;
  onBack: () => void;
  /**
   * Vägen till säljarens profil. Frivillig: skärmen ska gå att rita även där ingen sådan väg finns,
   * och utan den står adressen kvar som text i stället för att bli en knapp som inte leder någonstans.
   */
  onOpenSaljare?: (userId: string) => void;
}) {
  const [annons, setAnnons] = useState<AdminAnnonsDetalj | null>(null);
  const [fel, setFel] = useState<string | null>(null);
  const [sparar, setSparar] = useState(false);
  const [utkast, setUtkast] = useState<Record<string, string>>({});
  const [kvitto, setKvitto] = useState<string | null>(null);
  usePageTitle("Annons");

  const ladda = (a: AdminAnnonsDetalj) => {
    setAnnons(a);
    setUtkast(utkastAv(a.overstyrning));
  };

  useEffect(() => {
    getAnnons(loopaId)
      .then(ladda)
      .catch((err: unknown) => setFel(err instanceof Error ? err.message : "Kunde inte hämta annonsen."));
  }, [loopaId]);

  /** Skickar en ändring och byter ut hela annonsen mot serverns svar. Servern är facit, inte formuläret. */
  const skicka = async (andring: AnnonsAndring, kvittotext: string) => {
    setSparar(true);
    setFel(null);
    setKvitto(null);
    try {
      ladda(await patchAnnons(loopaId, andring));
      setKvitto(kvittotext);
    } catch (err) {
      setFel(err instanceof Error ? err.message : "Ändringen gick inte igenom.");
    } finally {
      setSparar(false);
    }
  };

  if (fel && !annons) return <p className="public-card-error">{fel}</p>;
  if (!annons) {
    return (
      <div className="profile-loading">
        <div className="spinner" />
      </div>
    );
  }

  const h = annons.harlett;
  const s = annons.statistik;

  return (
    <div className="screen screen-light profile admin annons-detalj">
      <button className="btn btn-text btn-back" onClick={onBack}>
        <ArrowLeftIcon /> Alla annonser
      </button>

      <header className="annons-topp">
        {/* Kom möbeln via en spårlänk (Skandiamäklarna) står det i en liten bricka i hörnet. */}
        {annons.partner && partnerFran(annons.partner)?.utanProvision === false && (
          <span className="partner-horn">{partnerFran(annons.partner)?.namn}</span>
        )}
        <span className="annons-bild stor" aria-hidden>
          {annons.imageUrl ? <img src={annons.imageUrl} alt="" /> : <CardIcon size={22} />}
        </span>
        <div>
          <h1 className="profile-name">{annons.titel}</h1>
          <p className="admin-lede">
            {annons.id} · {annons.lage}
            {annons.grade ? ` · betyg ${annons.grade}` : ""}
            {/* Säljaren är en väg vidare och inte bara en uppgift: adressen, postnumret och de andra
                annonserna står på kontot, och det är dem man är ute efter när man läser raden här.
                Utan ownerId finns inget konto att slå upp — då står adressen kvar som text. */}
            {annons.ownerId && onOpenSaljare ? (
              <>
                {" · "}
                säljare{" "}
                <button className="lank-knapp" onClick={() => onOpenSaljare(annons.ownerId!)}>
                  {annons.ownerEmail ?? annons.ownerId}
                </button>
              </>
            ) : annons.ownerEmail || annons.ownerId ? (
              ` · säljare ${annons.ownerEmail ?? annons.ownerId}`
            ) : (
              ""
            )}
          </p>
          {annons.saknas.length > 0 && (
            <p className="admin-note">Saknar {annons.saknas.join(", ")} — kan inte ligga i butiken förrän det är ifyllt.</p>
          )}
          {annons.error && <p className="public-card-error">{annons.error}</p>}
        </div>
      </header>

      {kvitto && <p className="annons-kvitto">{kvitto}</p>}
      {fel && <p className="public-card-error">{fel}</p>}

      {/* ---------------- Mätningen ---------------- */}
      <h2 className="profile-section-title">Mätning</h2>
      <section className="profile-stats admin-stats-wide">
        <Tal etikett="Sidvisningar" varde={s.visningar} />
        <Tal etikett="Unika" varde={s.unikaVisningar} />
        <Tal etikett="I listor" varde={s.listvisningar} />
        <Tal etikett="Klick" varde={s.klick} />
        <Tal etikett="CTR" varde={annons.ctr === null ? "—" : `${(annons.ctr * 100).toFixed(1)} %`} />
        <Tal etikett="Kassor" varde={s.kassor} />
        <Tal etikett="Köp" varde={s.kop} />
        <Tal etikett="Till Tradera" varde={s.utgaende} />
      </section>
      {s.senaste ? (
        <p className="admin-note">
          Först mätt {datum(s.forsta)}, senast {datum(s.senaste)}.
          {Object.keys(s.perHandelse).length > 0 && ` Händelser: ${Object.entries(s.perHandelse).map(([k, v]) => `${k} ${v}`).join(", ")}.`}
        </p>
      ) : (
        <p className="admin-note">Inget mätt än. Mätningen började när panelen byggdes — äldre trafik finns inte sparad.</p>
      )}

      {/* ---------------- Tid och pris ---------------- */}
      <h2 className="profile-section-title">Tid och pris</h2>
      <section className="profile-stats admin-stats-wide">
        <Tal etikett="Filmad" varde={datum(annons.createdAt)} />
        <Tal etikett="I butiken" varde={datum(annons.listedAt)} />
        <Tal etikett="Dygn uppe" varde={annons.dagarUppe ?? "—"} />
        <Tal etikett="Såld" varde={annons.soldAt ? `${datum(annons.soldAt)} (${annons.soldChannel})` : "—"} />
        <Tal etikett="Startpris" varde={annons.prisStart === null ? "—" : formatSek(annons.prisStart)} />
        <Tal etikett="Pris nu" varde={annons.prisNu === null ? "—" : formatSek(annons.prisNu)} />
        <Tal etikett="Golv" varde={annons.prisGolv === null ? "—" : formatSek(annons.prisGolv)} />
        <Tal etikett="Motorns förslag" varde={annons.prisForslag === null ? "—" : formatSek(annons.prisForslag)} />
      </section>
      {annons.ladder && (
        <p className="admin-note">
          {annons.sankningar} sänkning{annons.sankningar === 1 ? "" : "ar"} gjorda, {Math.round(annons.ladder.weeklyDropPct * 100)} % i veckan.
          {annons.nextDropAt ? ` Nästa ${datum(annons.nextDropAt)}.` : annons.ladder.floorReachedAt ? " Golvet är nått." : " Stegen är inte startad."}
        </p>
      )}
      <PrisKanaler annons={annons} sparar={sparar} skicka={skicka} />

      <PrisForm annons={annons} sparar={sparar} skicka={skicka} />

      {/* ---------------- AI-granskningen ---------------- */}
      <AiGranskning loopaId={annons.id} forsta={annons.granskningDetalj ?? null} />

      {/* ---------------- Publiceringen ---------------- */}
      {/*
        RUTAN FINNS SÅ LÄNGE DET FINNS NÅGOT ATT LÄGGA UT, inte bara medan säljaren väntar på ett
        godkännande. Den ritades förut bara för lägena "pending" och "error", och det gjorde två
        vanliga fall osynliga: en annons som redan ligger på Tradera kunde aldrig skickas vidare till
        Blocket, och en annons utan beställning visade ingenting alls — panelen såg tom ut och det gick
        inte att se varför.

        ETT TRYCK lägger ut möbeln på alla kanaler som kan ta emot den. En kanal som redan ligger uppe
        hoppas över, så ett andra tryck publicerar bara det som SAKNAS (se `godkann` i adminAnnonser.ts).

        VAD KNAPPEN GÖR STÅR UTSKRIVET INNAN DEN TRYCKS (`Kanallista`). Det går inte att härleda ur
        annonsen: det hänger på serverns miljö, och skillnaden mellan "läggs ut" och "fylls i men
        publiceras inte" (Blockets torrkörning) är för stor för att gissa sig till.
      */}
      {(() => {
        /** Säljarens beställning. Utan den finns ingenting att godkänna — se grinden i `godkann`. */
        const bestalld = annons.traderaStatus !== null;
        const kanKora = (annons.kanaler ?? []).filter((k) => k.configured && k.ready && !k.alreadyRunning);
        const namn: Record<string, string> = { tradera: "Tradera", blocket: "Blocket", facebook: "Facebook" };

        if (!bestalld) {
          return (
            <section className="card-block">
              <h2 className="profile-section-title">Publicering</h2>
              <p className="admin-note">
                Säljaren har inte tryckt "Sälj med Loopa" på den här annonsen, så det finns ingen
                beställning att godkänna. Möbeln kan fortfarande läggas i butiken under Läge nedan.
              </p>
            </section>
          );
        }

        const rubrik =
          annons.traderaStatus === "pending"
            ? "Väntar på godkännande"
            : annons.traderaStatus === "error"
              ? "Tradera avvisade annonsen"
              : kanKora.length > 0
                ? "Kan läggas ut på fler ställen"
                : "Publicering";

        const inledning =
          annons.traderaStatus === "pending"
            ? `Säljaren tryckte "Sälj med Loopa" ${datum(annons.begardAt)}. Godkänn så går möbeln upp i butiken och på marknadsplatserna i samma tryck.`
            : annons.traderaStatus === "error"
              ? `Godkänd ${datum(annons.tradera?.approvedAt ?? null)}, men Tradera sa nej: ${annons.tradera?.error ?? "okänt fel"}. Möbeln ligger kvar i butiken. Rätta och försök igen.`
              : kanKora.length > 0
                ? `Annonsen är godkänd sedan tidigare. ${kanKora.map((k) => namn[k.channel] ?? k.channel).join(" och ")} har inte fått den än — ett tryck lägger ut den där, och rör inte det som redan ligger uppe.`
                : "Annonsen är godkänd. Ingen kanal kan ta emot den just nu — skälen står nedan.";

        const knapptext =
          annons.traderaStatus === "pending"
            ? "Godkänn och lägg ut"
            : annons.traderaStatus === "error"
              ? "Försök igen"
              : `Lägg ut på ${kanKora.map((k) => namn[k.channel] ?? k.channel).join(" och ")}`;

        return (
          <section className={`card-block${annons.traderaStatus === "pending" ? " annons-godkann" : ""}`}>
            <h2 className="profile-section-title">{rubrik}</h2>
            <p className="admin-note">{inledning}</p>
            <Kanallista kanaler={annons.kanaler} />
            <PostnummerFalt annons={annons} sparar={sparar} skicka={skicka} />
            {annons.saknas.length > 0 && (
              <p className="public-card-error">Kan inte läggas ut än — saknar {annons.saknas.join(", ")}. Fyll i under Innehåll nedan.</p>
            )}
            {/*
              FELET STÅR OCKSÅ HÄR, bredvid knappen som avvisades.
              Det ritas längst upp på sidan (se `fel` ovan), och rutan ligger en bra bit ner — ett
              avvisat tryck såg därför ut som att ingenting hände. Ett besked utanför skärmen är
              inget besked.
            */}
            {fel && <p className="public-card-error">{fel}</p>}
            {kanKora.length > 0 && (
              <button
                className="btn btn-primary"
                disabled={sparar || annons.saknas.length > 0}
                onClick={() => skicka({ lage: "godkann" }, "Godkänd. Möbeln ligger i butiken; marknadsplatserna körs i bakgrunden.")}
              >
                {knapptext}
              </button>
            )}
          </section>
        );
      })()}
      {annons.traderaStatus === "publishing" && (
        <p className="admin-note">Tradera köar annonsen just nu. Ladda om sidan om en minut.</p>
      )}
      {annons.traderaStatus === "published" && annons.tradera?.url && (
        <p className="admin-note">
          Ligger på Tradera sedan {datum(annons.tradera.publishedAt)}:{" "}
          <a href={annons.tradera.url} target="_blank" rel="noreferrer">
            {annons.tradera.url}
          </a>
        </p>
      )}
      <BlocketRuta blocket={annons.blocket} />
      <KvarlamnadeRuta annonser={annons.kvarlamnadeAnnonser ?? []} />
      {annons.blocketPaket && <BlocketPaketRuta paket={annons.blocketPaket} jobId={annons.jobId} loopaId={annons.id} />}
      <KanalStatus annons={annons} />
      <FacebookRuta annons={annons} onKoad={() => getAnnons(loopaId).then(ladda).catch(() => undefined)} setFel={setFel} />
      <ProvRuta annons={annons} onUppdaterad={ladda} />

      {/* ---------------- Läget ---------------- */}
      <h2 className="profile-section-title">Läge</h2>
      <div className="annons-knappar">
        <Lagesknapp lage="publicera" text="Publicera i butiken" sparar={sparar} skicka={skicka} />
        <Lagesknapp lage="ta-ner" text="Ta ner" sparar={sparar} skicka={skicka} />
        <Lagesknapp lage="sald" kanal="butik" text="Såld i butiken" sparar={sparar} skicka={skicka} />
        <Lagesknapp lage="sald" kanal="tradera" text="Såld på Tradera" sparar={sparar} skicka={skicka} />
        <Lagesknapp lage="levererad" text="Levererad" sparar={sparar} skicka={skicka} />
        <Lagesknapp lage="returnerad" text="Returnerad" sparar={sparar} skicka={skicka} />
        <Lagesknapp lage="slapp" text="Släpp reservationen" sparar={sparar} skicka={skicka} />
      </div>
      <p className="admin-note">
        Övergångarna går genom butikens tillståndsmaskin. En som inte är tillåten från nuvarande läge
        avvisas med sitt eget besked — panelen tar sig inte förbi skyddet mot dubbelförsäljning.
      </p>

      {/* ---------------- Innehållet ---------------- */}
      <h2 className="profile-section-title">Innehåll</h2>
      <p className="admin-note">
        Tre lägen per fält, inte två. Tomt fält med grå text = besiktningens värde används. Skriver du
        något går det före. Tömmer du ett fält du rättat blir det uttryckligen tomt — annonsen visar
        då ingenting där, vilket är ett eget beslut. ↺ tar tillbaka just det fältet till besiktningen.
      </p>
      <div className="annons-form">
        {TEXTFALT.map(([falt, etikett, typ]) => (
          <label key={falt} className="annons-falt">
            <span>
              {etikett}
              <FaltAterstall falt={falt} etikett={etikett} annons={annons} sparar={sparar} skicka={skicka} />
            </span>
            <input
              type={typ}
              value={utkast[falt] ?? ""}
              placeholder={platshallare(annons, h, falt)}
              onChange={(e) => setUtkast({ ...utkast, [falt]: e.target.value })}
            />
          </label>
        ))}
        <label className="annons-falt">
          <span>
            Kategori
            <FaltAterstall falt="categorySlug" etikett="Kategori" annons={annons} sparar={sparar} skicka={skicka} />
          </span>
          <select value={utkast.categorySlug ?? ""} onChange={(e) => setUtkast({ ...utkast, categorySlug: e.target.value })}>
            <option value="">Härledd: {h?.categorySlug ?? "—"}</option>
            {KATEGORIER.map(([slug, etikett]) => (
              <option key={slug} value={slug}>
                {etikett}
              </option>
            ))}
          </select>
        </label>
        <label className="annons-falt annons-falt-bred">
          <span>
            Annonstext
            <FaltAterstall falt="description" etikett="Annonstext" annons={annons} sparar={sparar} skicka={skicka} />
          </span>
          <textarea
            rows={6}
            value={utkast.description ?? ""}
            onChange={(e) => setUtkast({ ...utkast, description: e.target.value })}
            placeholder={platshallare(annons, h, "description")}
          />
        </label>
        {/*
          Hela beskrivningen, så som den går ut.

          SKILD FRÅN "Annonstext" OVANFÖR, och det är hela poängen med att båda står här. Det fältet
          byter ut generatorns stycke om möbeln och låter annonsen byggas som vanligt runt det —
          måtten, skicket, skadorna och leveransen följer besiktningen. Det här fältet är annonsen
          SJÄLV: skriver man i det byggs ingenting, texten går ut ordagrant på Tradera och Blocket.

          FÄLTET ÄR FÖRIFYLLT med den byggda texten och inte tomt med grå platshållare som de andra.
          Uppgiften är att ÄNDRA en text man läser, inte att fylla i ett värde man vet — och en
          beskrivning på tjugo rader går inte att redigera ur en placeholder. Förifyllningen sparas
          först när någon rör fältet: `utkast.adText` sätts av onChange, och `faltUr` skickar bara
          det som står där.
        */}
        <label className="annons-falt annons-falt-bred">
          <span>
            Beskrivning som läggs ut
            <FaltAterstall falt="adText" etikett="Beskrivningen" annons={annons} sparar={sparar} skicka={skicka} />
          </span>
          <textarea
            rows={18}
            value={utkast.adText ?? annons.harleddBeskrivning ?? ""}
            onChange={(e) => setUtkast({ ...utkast, adText: e.target.value })}
            placeholder={annons.harleddBeskrivning ? "" : "Annonsen är inte klar än — det finns ingen text att bygga av."}
          />
          <small className="annons-falt-not">
            {arRattat(annons.overstyrning, "adText") && !uttryckligenTom(annons.overstyrning, "adText")
              ? "Handskriven. Den går ut ord för ord på både Tradera och Blocket, och följer inte längre med när en skada rättas eller priset ändras. ↺ lämnar tillbaka annonsen till den byggda texten."
              : "Byggd av besiktningen och uppdateras med den. Ändrar du här ersätts hela texten på både Tradera och Blocket av det du skriver — också måtten, skicket, skadelistan och leveransstycket."}
          </small>
        </label>
        <label className="annons-falt annons-falt-bred">
          <span>Anteckning</span>
          <input
            value={utkast.note ?? ""}
            onChange={(e) => setUtkast({ ...utkast, note: e.target.value })}
            placeholder="Varför ser annonsen ut som den gör?"
          />
        </label>
      </div>
      <div className="annons-knappar">
        <button
          className="btn"
          disabled={sparar}
          onClick={() => skicka({ falt: faltUr(utkast) }, "Rättelserna sparade.")}
        >
          Spara rättelser
        </button>
        {annons.overstyrning && (
          <button
            className="btn btn-outline"
            disabled={sparar}
            onClick={() => skicka({ aterstall: true }, "Rättelserna borttagna — annonsen följer besiktningen igen.")}
          >
            Återställ till besiktningen
          </button>
        )}
      </div>
      {annons.overstyrning && (
        <p className="admin-note">
          Senast rättad {datum(annons.overstyrning.updatedAt)}
          {annons.overstyrning.updatedBy ? ` av ${annons.overstyrdAvEmail ?? annons.overstyrning.updatedBy}` : ""}.
          {annons.overstyrning.note ? ` "${annons.overstyrning.note}"` : ""}
        </p>
      )}

      {/* ---------------- Historiken ---------------- */}
      <h2 className="profile-section-title">Huvudbok</h2>
      {annons.handelser.length === 0 ? (
        <p className="admin-note">Möbeln har aldrig varit i butiken.</p>
      ) : (
        <ul className="annons-logg">
          {annons.handelser.map((h) => (
            <li key={h.id}>
              <span className="annons-logg-tid">{datum(h.at)}</span>
              <span>
                {h.from ?? "—"} → {h.to} · {h.actor.kind}
                {h.note ? ` · ${h.note}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}

      {annons.ordrarRader.length > 0 && (
        <>
          <h2 className="profile-section-title">Ordrar</h2>
          <ul className="annons-logg">
            {annons.ordrarRader.map((o) => (
              <li key={o.id}>
                <span className="annons-logg-tid">{datum(o.createdAt)}</span>
                <span>
                  {o.reference} · {o.status} · {formatSek(o.priceSek + o.deliveryFeeSek)}
                  {o.email ? ` · ${o.email}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {annons.matningar.length > 0 && (
        <>
          <h2 className="profile-section-title">Senaste händelserna</h2>
          <ul className="annons-logg">
            {annons.matningar.slice(0, 40).map((m, i) => (
              <li key={`${m.at}-${i}`}>
                <span className="annons-logg-tid">{datum(m.at)}</span>
                <span>
                  {m.event}
                  {Object.keys(m.props).length ? ` · ${JSON.stringify(m.props)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Tal({ etikett, varde }: { etikett: string; varde: string | number }) {
  return (
    <div className="profile-stat">
      <div className="profile-stat-value">{varde}</div>
      <div className="profile-stat-label">{etikett}</div>
    </div>
  );
}

/**
 * Vad trycket kommer att göra, en rad per kanal.
 *
 * Står FÖRE knappen och inte efter den. Kanalerna är inte varandras kopior: Tradera går genom ett API
 * på under en minut, Blocket genom en robot som klickar i deras formulär och som utan
 * BLOCKET_PUBLICERA=1 stannar före sista knappen. Den som godkänner ska veta vilket av de två som
 * gäller innan de trycker — "publicerad" och "ifylld men inte publicerad" är inte samma besked till
 * en säljare som väntar.
 *
 * En kanal som inte är konfigurerad döljs inte. Att den saknas är själva upplysningen: möbeln går ut
 * på ett ställe mindre än man tror, och raden säger vilken variabel som fattas.
 */
function Kanallista({ kanaler }: { kanaler: ChannelPlan[] }) {
  if (!kanaler?.length) return null;
  const namn: Record<ChannelPlan["channel"], string> = { tradera: "Tradera", blocket: "Blocket", facebook: "Facebook" };
  return (
    <ul className="admin-kanaler">
      {kanaler.map((k) => {
        const gar = k.configured && k.ready && !k.alreadyRunning;
        const text = k.alreadyRunning
          ? "ligger redan uppe — hoppas över"
          : !k.configured
            ? `inte konfigurerat (saknar ${k.missingEnv.join(", ")})`
            : !k.ready
              ? (k.reason ?? "går inte att publicera")
              : k.dryRun
                ? "TORRKÖRNING — allt fylls i, men sista knappen trycks aldrig"
                : "läggs ut";
        return (
          <li key={k.channel} className={gar ? (k.dryRun ? "kanal-torr" : "kanal-gar") : "kanal-nej"}>
            <strong>{namn[k.channel]}</strong> — {text}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Äldre annonser som ligger kvar bredvid den aktuella, för att en köpare skrev till dem när veckans
 * omläggning kom. Samma möbel: Tradera-annonserna tas ner automatiskt när den säljs eller tas bort,
 * Blocket-annonserna måste tas ner för hand — därför står de här.
 */
function KvarlamnadeRuta({ annonser }: { annonser: KvarlamnadAnnons[] }) {
  const uppe = annonser.filter((a) => !a.nedtagenAt);
  if (uppe.length === 0) return null;
  return (
    <section className="card-block">
      <h2 className="profile-section-title">Äldre annonser som ligger kvar</h2>
      <p className="admin-note">
        En köpare skrev till dem, så de togs inte ner vid omläggningen. Möbeln ligger alltså ute på flera
        annonser. Blocket-annonserna tas ner för hand när möbeln är såld.
      </p>
      <ul className="admin-kanaler">
        {uppe.map((a, i) => (
          <li key={`${a.url ?? a.itemId}-${i}`}>
            {a.kanal === "tradera" ? "Tradera" : "Blocket"}
            {a.pris !== null ? `, ${formatSek(a.pris)}` : ""}, kvar sedan {datum(a.lamnadAt)}:{" "}
            {a.url ? (
              <a href={a.url} target="_blank" rel="noreferrer">
                {a.url}
              </a>
            ) : (
              a.itemId
            )}{" "}
            — {a.skal}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Blocket-annonsens utfall.
 *
 * Egen ruta och inte en rad bredvid Traderas, för de två har olika sorters svar. Tradera säger ja
 * eller nej på en minut. Blocket-roboten går genom ett formulär i flera steg, och när något går fel
 * är det stegen som säger var — de är det enda spåret som finns, eftersom ingen människa såg körningen.
 *
 * Torrkörningen får en egen, tydlig rad. Den ser annars ut som en lyckad publicering i allt utom att
 * det inte finns någon annons.
 */
function BlocketRuta({ blocket }: { blocket: BlocketPublication | null }) {
  if (!blocket) return null;
  const problem = blocket.steps?.filter((s) => s.status === "error" || s.status === "warning") ?? [];
  return (
    <section className="card-block">
      <h2 className="profile-section-title">Blocket</h2>
      {blocket.status === "publishing" && (
        <p className="admin-note">Roboten fyller i Blockets formulär just nu. Det tar minuter, inte sekunder.</p>
      )}
      {blocket.status === "dry-run" && (
        <p className="admin-note">
          Torrkörning {datum(blocket.startedAt)}: allt fylldes i, men ingen annons publicerades.
          Sätt BLOCKET_PUBLICERA=1 på servern för skarpt läge.
        </p>
      )}
      {blocket.status === "published" && (
        <p className="admin-note">
          Ligger på Blocket sedan {datum(blocket.publishedAt)}
          {blocket.url ? (
            <>
              :{" "}
              <a href={blocket.url} target="_blank" rel="noreferrer">
                {blocket.url}
              </a>
            </>
          ) : blocket.receiptUrl ? (
            <> — adressen gick inte att härleda, kvittot ligger på {blocket.receiptUrl}</>
          ) : (
            "."
          )}
        </p>
      )}
      {blocket.status === "error" && (
        <p className="public-card-error">Blocket: {blocket.error ?? "okänt fel"}</p>
      )}
      {problem.length > 0 && (
        <ul className="admin-kanaler">
          {problem.slice(-6).map((steg, i) => (
            <li key={`${steg.name}-${i}`} className={steg.status === "error" ? "kanal-nej" : "kanal-torr"}>
              {steg.name}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Blocket-annonsen för hand: varje fält som ska in i Blockets formulär, med en kopieraknapp, och
 * bilderna i uppladdningsordning.
 *
 * Finns för annonser där säljaren tryckt "Sälj med Loopa". Innehållet byggs på servern av samma
 * funktioner som roboten använder (blocketPaket i integrations/blocket/publish.ts), så en annons lagd
 * härifrån är samma annons som roboten hade lagt — rubrik, pris med hemleverans, text ord för ord.
 *
 * FÄLTEN STÅR I FORMULÄRETS ORDNING: kategori, rubrik, beskrivning, skick, pris, mått, postnummer.
 * Den som lägger annonsen ska kunna gå uppifrån och ner i båda fönstren samtidigt.
 */
function BlocketPaketRuta({ paket, jobId, loopaId }: { paket: BlocketPaket; jobId: string; loopaId: string }) {
  const [kopierat, setKopierat] = useState<string | null>(null);
  const [laddar, setLaddar] = useState(false);

  const kopiera = async (nyckel: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setKopierat(nyckel);
      setTimeout(() => setKopierat((k) => (k === nyckel ? null : k)), 1500);
    } catch {
      setKopierat(null);
    }
  };

  const filnamn = (i: number) => `${loopaId}-${String(i + 1).padStart(2, "0")}.jpg`;

  /**
   * Alla bilder, en fil i taget och numrerade i uppladdningsordning.
   *
   * Hämtas som blob och inte som en rad `<a download>`-klick: bildvägen kräver inloggningskakan, och
   * en nedladdning som går via en blob-adress får filnamnet vi sätter i stället för bildens id.
   */
  const laddaNerAlla = async () => {
    setLaddar(true);
    try {
      for (const [i, bild] of paket.bilder.entries()) {
        const res = await fetch(imageUrl(jobId, bild.id), { credentials: "same-origin" });
        if (!res.ok) continue;
        const url = URL.createObjectURL(await res.blob());
        const a = document.createElement("a");
        a.href = url;
        a.download = filnamn(i);
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        await new Promise((r) => setTimeout(r, 250));
      }
    } finally {
      setLaddar(false);
    }
  };

  const kategori = [paket.kategori.main, paket.kategori.sub, paket.kategori.product].filter(Boolean).join(" › ");
  const matt = [
    paket.matt.width !== null ? `Bredd ${paket.matt.width} cm` : null,
    paket.matt.depth !== null ? `Djup ${paket.matt.depth} cm` : null,
    paket.matt.height !== null ? `Höjd ${paket.matt.height} cm` : null,
  ].filter(Boolean).join(" · ");

  const rader: Array<[string, string, string | null, string?]> = [
    ["kategori", "Kategori", kategori],
    ["rubrik", "Rubrik", paket.rubrik, paket.rubrik !== paket.rubrikHel ? `Kapad till 50 tecken. Hel: "${paket.rubrikHel}"` : undefined],
    ["skick", "Skick", paket.skick],
    [
      "pris",
      "Pris (kr)",
      paket.pris === null ? null : String(paket.pris),
      paket.prisMobel === null ? undefined : `${formatSek(paket.prisMobel)} för möbeln + ${formatSek(paket.frakt)} hemleverans`,
    ],
    ["bredd", "Bredd (cm)", paket.matt.width === null ? null : String(paket.matt.width)],
    ["djup", "Djup (cm)", paket.matt.depth === null ? null : String(paket.matt.depth)],
    ["hojd", "Höjd (cm)", paket.matt.height === null ? null : String(paket.matt.height)],
    ["marke", "Märke", paket.marke],
    ["farg", "Färg", paket.farg],
    ["material", "Material", paket.material],
    ["postnummer", "Postnummer", paket.postnummer],
  ];

  return (
    <section className="card-block blocket-paket">
      <h2 className="profile-section-title">Blocket-annonsen</h2>
      <p className="admin-note">
        Allt som ska in i Blockets formulär, i formulärets ordning. Samma annons som roboten lägger — rubrik,
        pris med hemleverans och text ord för ord.
      </p>
      {paket.saknas.length > 0 && <p className="public-card-error">Saknas: {paket.saknas.join(", ")}.</p>}

      <dl className="blocket-paket-falt">
        {rader.map(([nyckel, etikett, varde, not]) => (
          <div key={nyckel} className="blocket-paket-rad">
            <dt>{etikett}</dt>
            <dd>
              <span className={varde ? "" : "blocket-paket-tomt"}>{varde ?? "—"}</span>
              {not && <small>{not}</small>}
            </dd>
            {varde && (
              <button type="button" className="btn btn-outline btn-small" onClick={() => kopiera(nyckel, varde)}>
                {kopierat === nyckel ? "Kopierat" : "Kopiera"}
              </button>
            )}
          </div>
        ))}
      </dl>
      {matt === "" && <p className="admin-note">Måtten är uppskattade eller saknas och skrivs därför inte ut — lämna fälten tomma.</p>}

      <div className="blocket-paket-text">
        <div className="blocket-paket-rubrik">
          <strong>Beskrivning</strong>
          <button type="button" className="btn btn-outline btn-small" onClick={() => kopiera("beskrivning", paket.beskrivning)}>
            {kopierat === "beskrivning" ? "Kopierat" : "Kopiera"}
          </button>
        </div>
        <textarea readOnly rows={12} value={paket.beskrivning} onFocus={(e) => e.currentTarget.select()} />
      </div>

      <div className="blocket-paket-rubrik">
        <strong>
          Bilder ({paket.bilder.length}){paket.bilder.length > paket.maxBilder ? ` — Blocket tar ${paket.maxBilder}, ta de första` : ""}
        </strong>
        {paket.bilder.length > 0 && (
          <button type="button" className="btn btn-small" disabled={laddar} onClick={laddaNerAlla}>
            {laddar ? "Laddar ner…" : "Ladda ner alla"}
          </button>
        )}
      </div>
      <ol className="blocket-paket-bilder">
        {paket.bilder.map((bild, i) => (
          <li key={bild.id}>
            <a href={imageUrl(jobId, bild.id)} download={filnamn(i)} target="_blank" rel="noreferrer">
              <img src={imageUrl(jobId, bild.id)} alt={bild.etikett ?? `Bild ${i + 1}`} loading="lazy" />
            </a>
            <span>
              {i + 1}. {i === 0 ? "Omslag" : (bild.etikett ?? "")}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * Kanalerna på en rad var: var möbeln faktiskt ligger just nu.
 *
 * Loopa först — det är den kanoniska kanalen, och de andra pekar tillbaka dit. Tradera och Blocket
 * som förut; Facebook Marketplace med sitt kö-läge och grupperna som "publicerade av köade". Det är
 * den här raden man läser för att svara en säljare på "var syns min möbel".
 */
function KanalStatus({ annons }: { annons: AdminAnnonsDetalj }) {
  const fb = annons.facebook;
  const mp = fb?.marketplace ?? null;
  const pubLabel: Record<string, string> = { QUEUED: "I kö", PREPARING: "Publicerar", WOULD_PUBLISH: "Skulle publiceras (torrkörning)", PUBLISHED: "Publicerad", FAILED: "Föll", NEEDS_MANUAL_ACTION: "Kräver åtgärd" };
  /** Ett läge i klartext: Facebooks granskning skiljs från "publicerad och synlig". */
  const text = (p: { status: string; moderation?: "FACEBOOK_REVIEW" | "ADMIN_APPROVAL" | null } | null | undefined) =>
    !p ? "aldrig köad" : p.status === "PUBLISHED" && p.moderation === "FACEBOOK_REVIEW" ? "Publicerad — granskas av Facebook" : p.status === "PUBLISHED" && p.moderation === "ADMIN_APPROVAL" ? "Publicerad — väntar på gruppens admin" : (pubLabel[p.status] ?? p.status);
  const grupper = fb?.groups ?? [];
  const granskas = grupper.filter((g) => g.status === "PUBLISHED" && g.moderation).length;
  const koade = grupper.filter((g) => g.status === "QUEUED" || g.status === "PREPARING").length;
  const fallna = grupper.filter((g) => g.status === "FAILED" || g.status === "NEEDS_MANUAL_ACTION").length;
  return (
    <section className="card-block">
      <h2 className="profile-section-title">Kanaler</h2>
      <ul className="admin-kanaler">
        <li className={annons.lage === "live" ? "kanal-gar" : "kanal-nej"}><strong>Loopa</strong> — {annons.lage === "live" ? "LIVE" : annons.lage}</li>
        <li className={annons.traderaStatus === "published" ? "kanal-gar" : "kanal-nej"}><strong>Tradera</strong> — {annons.traderaStatus ?? "aldrig beställd"}</li>
        <li className={annons.blocketStatus === "published" ? "kanal-gar" : annons.blocketStatus === "dry-run" ? "kanal-torr" : "kanal-nej"}><strong>Blocket</strong> — {annons.blocketStatus ?? "aldrig försökt"}</li>
        <li className={mp?.status === "PUBLISHED" ? "kanal-gar" : mp?.status === "WOULD_PUBLISH" ? "kanal-torr" : "kanal-nej"}>
          <strong>Facebook Marketplace</strong> — {text(mp)}
          {mp?.facebookUrl ? <> · <a href={mp.facebookUrl} target="_blank" rel="noreferrer">annonsen</a></> : ""}
        </li>
        <li className={fb && fb.groupsPublished > 0 ? "kanal-gar" : fb && fb.groupsWouldPublish > 0 ? "kanal-torr" : "kanal-nej"}>
          <strong>Facebook-grupper</strong> —{" "}
          {fb && fb.groupsTotal > 0
            ? [
                `${fb.groupsPublished} / ${fb.groupsTotal} publicerade`,
                granskas ? `${granskas} granskas` : null,
                koade ? `${koade} i kö` : null,
                fallna ? `${fallna} kräver åtgärd` : null,
                fb.groupsWouldPublish ? `${fb.groupsWouldPublish} torrkörda` : null,
              ]
                .filter(Boolean)
                .join(" · ")
            : fb?.groupSelection?.skipped.length
              ? `inga valda — ${fb.groupSelection.skipped.length} bortvalda (se Facebook nedan)`
              : "inga valda"}
          {grupper.length > 0 && (
            <ul className="admin-kanaler-grupper">
              {grupper.map((g) => (
                <li key={g.groupId}>
                  {g.groupId} — {text(g)}
                  {g.facebookPostUrl ? <> · <a href={g.facebookPostUrl} target="_blank" rel="noreferrer">{g.composer === "listing" ? "säljinlägget" : "inlägget"}</a></> : ""}
                </li>
              ))}
            </ul>
          )}
        </li>
      </ul>
    </section>
  );
}

/**
 * Facebook-kanalerna på annonsen: Marketplace-posten och varje grupp-inlägg, med steg och skäl.
 *
 * "Köa till Facebook" finns för annonser som ligger live men aldrig hamnat i kön — t.ex. för att
 * FACEBOOK_ENABLED slogs på efter att möbeln publicerades. Idempotent på servern: en post som redan
 * finns skapas inte igen.
 */
function FacebookRuta({ annons, onKoad, setFel }: { annons: AdminAnnonsDetalj; onKoad: () => void; setFel: (s: string | null) => void }) {
  const fb = annons.facebook;
  const [visaSteg, setVisaSteg] = useState<string | null>(null);
  const [koar, setKoar] = useState(false);
  if (!fb) return null;
  const pubLabel: Record<string, string> = { QUEUED: "I kö", PREPARING: "Pågår", WOULD_PUBLISH: "Skulle publiceras", PUBLISHED: "Publicerad", FAILED: "Föll", NEEDS_MANUAL_ACTION: "Kräver åtgärd" };
  const koa = async () => {
    setKoar(true);
    setFel(null);
    try {
      const { koaFacebook } = await import("../api");
      const r = await koaFacebook(annons.id);
      if (r.reason) setFel(`Facebook: ${r.reason}`);
      onKoad();
    } catch (err) {
      setFel(err instanceof Error ? err.message : "Gick inte att köa.");
    } finally {
      setKoar(false);
    }
  };
  const steg = visaSteg === "mp" ? fb.marketplace?.steps ?? [] : fb.groups.find((g) => g.groupId === visaSteg)?.steps ?? [];
  const queuedGroupIds = new Set(fb.groups.map((g) => g.groupId));
  return (
    <section className="card-block">
      <h2 className="profile-section-title">Facebook</h2>
      {!fb.marketplace && fb.groups.length === 0 ? (
        <p className="admin-note">Annonsen har inte köats till Facebook. Det sker av sig självt när möbeln blir live och FACEBOOK_ENABLED=1 är satt.</p>
      ) : (
        <ul className="annons-logg">
          {fb.marketplace && (
            <li>
              <span className="annons-logg-tid">{datum(fb.marketplace.attemptedAt ?? fb.marketplace.queuedAt)}</span>
              <span>
                <strong>Marketplace</strong> · {pubLabel[fb.marketplace.status] ?? fb.marketplace.status}{fb.marketplace.dryRun ? " (torrkörning)" : ""}
                {fb.marketplace.facebookUrl ? <> · <a href={fb.marketplace.facebookUrl} target="_blank" rel="noreferrer">annonsen</a></> : ""}
                {fb.marketplace.failureReason ? ` · ${fb.marketplace.failureReason}` : ""}
                {fb.marketplace.steps.length > 0 && <> · <button className="lank-knapp" onClick={() => setVisaSteg(visaSteg === "mp" ? null : "mp")}>{fb.marketplace.steps.length} steg</button></>}
              </span>
            </li>
          )}
          {fb.groups.map((g) => (
            <li key={g.groupId}>
              <span className="annons-logg-tid">{datum(g.attemptedAt ?? g.queuedAt)}</span>
              <span>
                <strong>Grupp {g.groupId}</strong> · {pubLabel[g.status] ?? g.status}{g.dryRun ? " (torrkörning)" : ""}
                {g.composer === "listing" ? " · säljinlägg" : ""}
                {g.facebookPostUrl ? <> · <a href={g.facebookPostUrl} target="_blank" rel="noreferrer">{g.composer === "listing" ? "säljinlägget" : "inlägget"}</a></> : ""}
                {g.failureReason ? ` · ${g.failureReason}` : ""}
                {g.steps.length > 0 && <> · <button className="lank-knapp" onClick={() => setVisaSteg(visaSteg === g.groupId ? null : g.groupId)}>{g.steps.length} steg</button></>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {fb.groupSelection && (fb.groupSelection.selected.length > 0 || fb.groupSelection.skipped.length > 0) && (
        <details className="admin-note">
          <summary>Gruppurval just nu ({fb.groupSelection.selected.length} valda, {fb.groupSelection.skipped.length} bortvalda)</summary>
          <ul className="admin-kanaler">
            {fb.groupSelection.selected.map((s) => (
              <li key={s.id} className={queuedGroupIds.has(s.id) ? "kanal-gar" : "kanal-torr"}>
                {s.name} — valdes ({s.reasons.join(", ")}){queuedGroupIds.has(s.id) ? "" : " · väntar på att köas"}
              </li>
            ))}
            {fb.groupSelection.skipped.map((s) => (
              <li key={s.id} className="kanal-nej">{s.name} — hoppades över: {s.reason}</li>
            ))}
          </ul>
        </details>
      )}
      {visaSteg && steg.length > 0 && (
        <ul className="admin-kanaler">
          {steg.slice(-25).map((s, i) => (
            <li key={`${s.name}-${i}`} className={s.status === "error" ? "kanal-nej" : s.status === "warning" ? "kanal-torr" : "kanal-gar"}>
              {datum(s.at)} · {s.name}
            </li>
          ))}
        </ul>
      )}
      {annons.lage === "live" && (
        <div className="annons-knappar">
          <button className="btn btn-outline btn-small" disabled={koar} onClick={koa}>Köa till Facebook</button>
        </div>
      )}
    </section>
  );
}

/**
 * Provkörning av redigeringsrobotarna på den här annonsen: ett ord i beskrivningen byts mot en synonym
 * och förs ut till Blocket och Facebook på riktigt — ingenting tas bort, Tradera rörs inte. Ångra
 * lägger tillbaka ordet samma väg. Robotarna tar några minuter; rutan frågar servern var femte sekund.
 */
function ProvRuta({ annons, onUppdaterad }: { annons: AdminAnnonsDetalj; onUppdaterad: (a: AdminAnnonsDetalj) => void }) {
  const [skickar, setSkickar] = useState(false);
  const [fel, setFel] = useState<string | null>(null);
  const prov = annons.prov;
  const senaste = prov?.senaste ?? null;
  const pagar = senaste?.status === "pagar";

  useEffect(() => {
    if (!pagar) return;
    const t = setInterval(() => {
      getAnnons(annons.id).then(onUppdaterad).catch(() => undefined);
    }, 5000);
    return () => clearInterval(t);
  }, [pagar, annons.id, onUppdaterad]);

  if (!prov || (!prov.forslag.blocket && !prov.forslag.facebook)) return null;
  const f = prov.forslag;
  const kanaler = [f.blocket ? "Blocket" : null, f.facebook ? "Facebook" : null].filter(Boolean).join(" och ");
  const arAndrad = senaste?.riktning === "andra";

  const kor = async (riktning: "andra" | "angra") => {
    setSkickar(true);
    setFel(null);
    try {
      await provRedigering(annons.id, riktning);
      onUppdaterad(await getAnnons(annons.id));
    } catch (err) {
      setFel(err instanceof Error ? err.message : "Provkörningen gick inte att starta.");
    } finally {
      setSkickar(false);
    }
  };

  const utfallText: Record<string, string> = {
    klar: "ändrad",
    oforandrad: "stod redan så",
    torrkord: "ifylld men inte sparad",
    manuell: "måste göras för hand",
    senare: "upptagen, försök igen",
    fel: "föll",
  };

  return (
    <section className="card-block">
      <h2 className="profile-section-title">Provkör redigering</h2>
      {!arAndrad && (
        <>
          <p className="admin-note">
            Byter ett ord i beskrivningen mot en synonym och ändrar annonsen på plats på {kanaler}. Ingenting tas bort.
            Tradera rörs inte{f.tradera ? " och behåller originalordet" : ""}. Du kan ångra efteråt.
          </p>
          {f.byte ? (
            <p>
              <strong>{f.byte.fran}</strong> → <strong>{f.byte.till}</strong>
              <br />
              <span className="admin-note">…{f.byte.efter}…</span>
            </p>
          ) : (
            <p className="admin-note">Beskrivningen har inget ord med en synonym att byta. Välj en annan annons.</p>
          )}
        </>
      )}
      {senaste && (
        <>
          <p>
            {senaste.riktning === "andra" ? "Ändrade" : "Ångrade"} <strong>{senaste.fran}</strong> → <strong>{senaste.till}</strong>
            {pagar ? " · robotarna arbetar (tar några minuter)…" : ` · klart ${datum(senaste.klar)}`}
          </p>
          <ul className="admin-kanaler">
            {(["blocket", "facebook"] as const).map((k) => {
              const u = senaste.kanaler[k];
              if (!u) return pagar && (k === "blocket" ? f.blocket : f.facebook) ? <li key={k} className="kanal-torr"><strong>{k === "blocket" ? "Blocket" : "Facebook"}</strong> — väntar</li> : null;
              return (
                <li key={k} className={u.status === "klar" || u.status === "oforandrad" ? "kanal-gar" : u.status === "fel" ? "kanal-nej" : "kanal-torr"}>
                  <strong>{k === "blocket" ? "Blocket" : "Facebook"}</strong> — {utfallText[u.status] ?? u.status}: {u.detalj}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {fel && <p className="public-card-error">{fel}</p>}
      <div className="annons-knappar">
        {arAndrad ? (
          <button className="btn btn-outline btn-small" disabled={skickar || pagar} onClick={() => kor("angra")}>
            Ångra (tillbaka till "{senaste!.fran}")
          </button>
        ) : (
          <button className="btn btn-primary btn-small" disabled={skickar || pagar || !f.byte} onClick={() => kor("andra")}>
            Ändra på {kanaler}
          </button>
        )}
      </div>
    </section>
  );
}

function Lagesknapp({
  lage,
  kanal,
  text,
  sparar,
  skicka,
}: {
  lage: NonNullable<AnnonsAndring["lage"]>;
  kanal?: "butik" | "tradera";
  text: string;
  sparar: boolean;
  skicka: (a: AnnonsAndring, kvitto: string) => void;
}) {
  return (
    <button className="btn btn-outline btn-small" disabled={sparar} onClick={() => skicka({ lage, kanal }, `${text} — klart.`)}>
      {text}
    </button>
  );
}

/**
 * Priset och spannet.
 *
 * Två skilda knappar med flit: att sätta priset NU och att flytta spannet är två olika beslut. Den
 * första säger "just den här möbeln ska kosta det här", den andra "sänkningen ska gå från X till Y".
 * En knapp som gjorde båda hade tvingat den som bara vill sänka ett pris att också ta ställning till
 * golvet.
 */
/**
 * Var varje marknadsplats står mot prisstegen.
 *
 * Stegen sänker MÖBELNS pris; kanalerna ska följa. Tradera gör det genom API:t, Blocket genom
 * prisroboten — eller, när roboten är av, genom att en människa ändrar annonsen på Blocket och
 * trycker "Ändrat för hand" här. Utan den här rutan syntes det inte att Blocket låg kvar på förra
 * veckans pris: panelen visade stegens pris och såg nöjd ut.
 *
 * ANNONSPRISER, inte möbelkronor. Den som ska ändra på Blocket skriver in det tal köparen ser —
 * möbeln plus hemleveransen — och det är det talet som står här, med möbelpriset i parentes.
 */
function PrisKanaler({
  annons,
  sparar,
  skicka,
}: {
  annons: AdminAnnonsDetalj;
  sparar: boolean;
  skicka: (a: AnnonsAndring, kvitto: string) => void;
}) {
  if (!annons.prisKanaler || annons.prisKanaler.length === 0) return null;
  const VIA: Record<KanalPrisLage["via"], string> = {
    publicering: "satt vid publiceringen",
    api: "ändrat via API:t",
    robot: "ändrat av roboten",
    manuellt: "ändrat för hand",
    antaget: "antaget",
    omlaggning: "annonsen lagd om",
  };
  return (
    <ul className="admin-kanaler">
      {annons.prisKanaler.map((k) => (
        <li key={k.kanal} className={k.iFas ? "kanal-gar" : "kanal-torr"}>
          {k.iFas ? (
            <>
              {k.namn}: {formatSek(k.bekraftat + k.frakt)} i annonsen ({formatSek(k.bekraftat)} för möbeln) — i fas, {VIA[k.via]}.
            </>
          ) : (
            <>
              {k.namn} ligger på {formatSek(k.bekraftat + k.frakt)}, ska vara {formatSek(k.borVara + k.frakt)} ({formatSek(k.borVara)} för
              möbeln).{" "}
              {k.kraverManuell
                ? `Servern kan inte ändra det själv: ${k.fel ?? "okänt skäl"}`
                : k.fel
                  ? `Senaste försöket: ${k.fel}${k.nastaForsokAt ? ` Nytt försök ${datum(k.nastaForsokAt)}.` : ""}`
                  : "Flyttas vid nästa varv."}{" "}
              {k.url && (
                <a href={k.url} target="_blank" rel="noreferrer">
                  Öppna annonsen
                </a>
              )}{" "}
              <button
                type="button"
                className="btn btn-outline btn-small"
                disabled={sparar}
                onClick={() =>
                  skicka(
                    { kanalPris: { kanal: k.kanal } },
                    `${k.namn} är markerad som ändrad för hand till ${formatSek(k.borVara + k.frakt)}.`,
                  )
                }
              >
                Ändrat för hand
              </button>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function PrisForm({
  annons,
  sparar,
  skicka,
}: {
  annons: AdminAnnonsDetalj;
  sparar: boolean;
  skicka: (a: AnnonsAndring, kvitto: string) => void;
}) {
  const [pris, setPris] = useState("");
  const [start, setStart] = useState("");
  const [golv, setGolv] = useState("");
  const [takt, setTakt] = useState("");

  useEffect(() => {
    setPris(annons.prisNu === null ? "" : String(annons.prisNu));
    setStart(annons.prisStart === null ? "" : String(annons.prisStart));
    setGolv(annons.prisGolv === null ? "" : String(annons.prisGolv));
    setTakt(annons.ladder ? String(Math.round(annons.ladder.weeklyDropPct * 100)) : "15");
  }, [annons]);

  return (
    <div className="annons-form">
      <label className="annons-falt">
        <span>Pris nu (kr)</span>
        <input type="number" value={pris} onChange={(e) => setPris(e.target.value)} />
      </label>
      <div className="annons-falt annons-falt-knapp">
        <button
          className="btn btn-small"
          disabled={sparar || !pris}
          onClick={() =>
            skicka(
              { prisNu: Number(pris) },
              "Priset satt. Tradera följer via API:t och Blocket via roboten — kanaler som inte hängde med står under Tid och pris.",
            )
          }
        >
          Sätt priset
        </button>
      </div>
      <label className="annons-falt">
        <span>Startpris (kr)</span>
        <input type="number" value={start} onChange={(e) => setStart(e.target.value)} />
      </label>
      <label className="annons-falt">
        <span>Golv (kr)</span>
        <input type="number" value={golv} onChange={(e) => setGolv(e.target.value)} />
      </label>
      <label className="annons-falt">
        <span>Sänkning (% / vecka)</span>
        <input type="number" value={takt} onChange={(e) => setTakt(e.target.value)} />
      </label>
      <div className="annons-falt annons-falt-knapp">
        <button
          className="btn btn-outline btn-small"
          disabled={sparar || !start || !golv}
          onClick={() =>
            skicka(
              { ladder: { startPrice: Number(start), floorPrice: Number(golv), weeklyDropPct: Number(takt) / 100 } },
              "Prisstegen uppdaterad. Priset som ligger uppe rördes inte.",
            )
          }
        >
          Spara spannet
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Formuläret <-> överstyrningen
// ---------------------------------------------------------------------------

/**
 * Överstyrningen som formulärvärden.
 *
 * Osatta och uttryckligen tomma fält blir båda ett tomt inmatningsfält — det finns inget tredje sätt
 * att se ut som ett tomt fält. Skillnaden bärs i stället av platshållaren (`platshallare`) och av att
 * ↺ bara syns på fält som faktiskt är rättade. Ett fält som inte finns här skickas heller inte vid
 * spara, så ett uttryckligen tomt fält står kvar tills någon rör det.
 */
function utkastAv(o: AnnonsOverstyrning | null): Record<string, string> {
  const ut: Record<string, string> = {};
  if (!o) return ut;
  for (const [k, v] of Object.entries(o)) {
    if (k === "id" || k === "updatedAt" || k === "updatedBy") continue;
    if (v === null || v === undefined) continue;
    ut[k] = String(v);
  }
  return ut;
}

/**
 * Formuläret som en patch.
 *
 * Ett tomt fält skickas som `null` — "uttryckligen tomt" — och inte som utelämnat. Det är rätt här:
 * den som tömmer ett fält i panelen har gjort något, och alternativet (utelämna) hade gjort tömning
 * omöjlig. Vill man i stället tillbaka till besiktningens värde finns "Återställ".
 */
function faltUr(utkast: Record<string, string>): Record<string, string | number | null> {
  const ut: Record<string, string | number | null> = {};
  const tal = new Set(["widthMm", "depthMm", "heightMm", "seatHeightMm", "retailPriceSek"]);
  for (const [k, v] of Object.entries(utkast)) {
    const rensat = v.trim();
    if (!rensat) ut[k] = null;
    else if (tal.has(k)) ut[k] = Number(rensat);
    else ut[k] = rensat;
  }
  return ut;
}

/** Sant när fältet är satt till UTTRYCKLIGEN TOMT — ett beslut, inte en avsaknad av beslut. */
function uttryckligenTom(o: AnnonsOverstyrning | null, falt: string): boolean {
  return !!o && falt in o && (o as unknown as Record<string, unknown>)[falt] === null;
}

/** Sant när fältet över huvud taget är rättat, tomt eller ifyllt. Styr om ↺ ska synas. */
function arRattat(o: AnnonsOverstyrning | null, falt: string): boolean {
  return !!o && falt in o && (o as unknown as Record<string, unknown>)[falt] !== undefined;
}

/**
 * Den grå texten i ett tomt fält — och därmed det enda stället skillnaden mellan de tre lägena syns.
 *
 * Ett fält som är uttryckligen tomt såg tidigare ut precis som ett osatt: tomt, med besiktningens
 * värde i grått. Panelen påstod alltså att annonsen visar "Ekbrun" när den i själva verket inte
 * visar någon färg alls.
 */
function platshallare(annons: AdminAnnonsDetalj, h: AdminAnnonsDetalj["harlett"], falt: string): string {
  if (uttryckligenTom(annons.overstyrning, falt)) return "tomt med flit — annonsen visar ingenting";
  if (falt === "description") return "Generatorns text";
  return harlettVarde(h, falt) ?? "—";
}

/**
 * ↺ på ett enskilt fält.
 *
 * Syns bara på fält som är rättade, för det är de enda som har något att återvända FRÅN. Utan den
 * var "Återställ till besiktningen" enda vägen ut, och den kastar varje annan rättelse på annonsen.
 */
function FaltAterstall({
  falt,
  etikett,
  annons,
  sparar,
  skicka,
}: {
  falt: string;
  etikett: string;
  annons: AdminAnnonsDetalj;
  sparar: boolean;
  skicka: (a: AnnonsAndring, kvitto: string) => void;
}) {
  if (!arRattat(annons.overstyrning, falt)) return null;
  return (
    <button
      type="button"
      className="annons-falt-aterstall"
      disabled={sparar}
      title={`Ta bort rättelsen på ${etikett.toLowerCase()} — fältet följer besiktningen igen`}
      aria-label={`Återställ ${etikett}`}
      onClick={() => skicka({ aterstallFalt: [falt] }, `${etikett} följer besiktningen igen.`)}
    >
      ↺
    </button>
  );
}

/** Det härledda värdet som placeholder, så den som rättar ser vad de rättar ifrån. */
function harlettVarde(h: AdminAnnonsDetalj["harlett"], falt: string): string | null {
  if (!h) return null;
  switch (falt) {
    case "title": return h.title;
    case "brand": return h.brand;
    case "model": return h.model;
    case "color": return h.color;
    case "material": return h.material;
    case "widthMm": return h.dimensions.widthMm === null ? null : String(h.dimensions.widthMm);
    case "depthMm": return h.dimensions.depthMm === null ? null : String(h.dimensions.depthMm);
    case "heightMm": return h.dimensions.heightMm === null ? null : String(h.dimensions.heightMm);
    case "seatHeightMm": return h.dimensions.seatHeightMm === null ? null : String(h.dimensions.seatHeightMm);
    case "retailPriceSek": return h.retailPriceSek === null ? null : String(h.retailPriceSek);
    case "imageUrl": return h.imageUrl;
    default: return null;
  }
}

function datum(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * Säljarens postnummer — det Blocket-annonsen läggs på.
 *
 * Kommer normalt från säljarens konto (adressen i registreringen) och skrivs på jobbet när säljaren
 * trycker "Sälj med Loopa". Konton från före adressfältet (16 september) har inget, och då står
 * Blocket stilla med "postnumret saknas" i Kanallistan ovanför. Fältet finns för att admin ska kunna
 * fylla i det efter ett samtal med säljaren, utan att säljaren behöver registrera om sig.
 *
 * Ritas bara när Blocket är påkopplat: utan den kanalen finns ingen som frågar efter numret, och ett
 * fält utan mottagare är en gåta.
 */
function PostnummerFalt({
  annons,
  sparar,
  skicka,
}: {
  annons: AdminAnnonsDetalj;
  sparar: boolean;
  skicka: (a: AnnonsAndring, kvitto: string) => void;
}) {
  const [varde, setVarde] = useState("");
  useEffect(() => {
    setVarde(annons.postnummer ?? "");
  }, [annons]);

  const blocket = annons.kanaler?.find((k) => k.channel === "blocket");
  if (!blocket?.configured) return null;

  const kalla =
    annons.postnummerKalla === "jobb" ? "sparat på annonsen" : annons.postnummerKalla === "konto" ? "från säljarens konto" : null;
  const femSiffror = varde.replace(/\D/g, "").length === 5;

  return (
    <div className="annons-form">
      <label className="annons-falt">
        <span>Säljarens postnummer{kalla ? ` (${kalla})` : ""}</span>
        <input type="text" inputMode="numeric" placeholder="Fem siffror" value={varde} onChange={(e) => setVarde(e.target.value)} />
      </label>
      <div className="annons-falt annons-falt-knapp">
        <button
          className="btn btn-outline btn-small"
          disabled={sparar || !femSiffror}
          onClick={() => skicka({ postnummer: varde }, "Postnumret sparat. Blocket-annonsen läggs på det.")}
        >
          Spara postnumret
        </button>
      </div>
      {!annons.postnummer && (
        <p className="admin-note annons-falt-bred">
          Utan postnummer läggs annonsen inte ut på Blocket. Fråga säljaren var möbeln står och fyll i det här.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// AI-granskningen
// ---------------------------------------------------------------------------

const OMRADE: Record<AnnonsGranskning["problem"][number]["omrade"], string> = {
  beskrivning: "Beskrivning",
  rubrik: "Rubrik",
  kategori: "Kategori",
  bilder: "Bilder",
  postnummer: "Postnummer",
  ovrigt: "Övrigt",
};

const VERKTYGSNAMN: Record<string, string> = {
  las_annonsen: "Läste annonsen",
  visa_bilder: "Tittade på bilder",
  lista_kategorier: "Jämförde kategorierna",
  kontrollera_postnummer: "Kontrollerade postnumret",
  lamna_rekommendation: "Lämnade rekommendation",
};

/**
 * Annonsgranskarens besked: borde annonsen godkännas, och i så fall inte — varför.
 *
 * EN REKOMMENDATION, INGET BESLUT. Rutan har ingen godkänn-knapp; den står ovanför publiceringen så
 * att den läses innan någon trycker där. Stegen agenten tog ligger hopfällda under, för den som vill
 * se varför den kom fram till det den kom fram till.
 *
 * Följer en pågående körning på egen hand, utan att ladda om resten av sidan — ett formulär som någon
 * håller på att fylla i ska inte skrivas över av en granskning som blev klar.
 */
function AiGranskning({ loopaId, forsta }: { loopaId: string; forsta: AnnonsGranskning | null }) {
  const [g, setG] = useState<AnnonsGranskning | null>(forsta);
  const [startar, setStartar] = useState(false);
  const [fel, setFel] = useState<string | null>(null);
  const pagar = startar || g?.status === "pagar";

  useEffect(() => setG(forsta), [forsta]);

  useEffect(() => {
    if (!pagar) return;
    const t = window.setInterval(() => {
      getAnnons(loopaId)
        .then((a) => {
          const ny = a.granskningDetalj ?? null;
          setG(ny);
          if (ny && ny.status !== "pagar") setStartar(false);
        })
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(t);
  }, [pagar, loopaId]);

  const starta = async () => {
    setFel(null);
    setStartar(true);
    try {
      await startaGranskning(loopaId);
    } catch (err) {
      setStartar(false);
      setFel(err instanceof Error ? err.message : "Granskningen kunde inte startas.");
    }
  };

  const klar = g?.status === "klar";
  const godkann = klar && g?.beslut === "godkann";

  return (
    <section className={`card-block ai-granskning${klar ? (godkann ? " ai-ok" : " ai-nej") : ""}`}>
      <h2 className="profile-section-title">AI-granskning</h2>
      {pagar ? (
        <p className="admin-note">
          Agenten läser annonsen… {g?.steg.length ? `${g.steg.length} steg hittills, senast: ${VERKTYGSNAMN[g.steg[g.steg.length - 1].verktyg] ?? g.steg[g.steg.length - 1].verktyg}.` : ""}
        </p>
      ) : !g ? (
        <p className="admin-note">Ingen granskning än. Agenten läser annonsen som en människa och rekommenderar om den borde godkännas — den publicerar ingenting själv.</p>
      ) : g.status === "fel" ? (
        <p className="public-card-error">Granskningen blev inte klar: {g.fel}</p>
      ) : (
        <>
          <p className="ai-beslut">{godkann ? "✓ Borde godkännas" : "✗ Borde inte godkännas"}</p>
          {g.sammanfattning && <p>{g.sammanfattning}</p>}
          {g.problem.length > 0 && (
            <ul className="ai-problem">
              {g.problem.map((p, i) => (
                <li key={i}>
                  <strong>{OMRADE[p.omrade] ?? p.omrade}:</strong> {p.vad}
                  {p.forslag && <span className="ai-forslag"> → {p.forslag}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {g && g.steg.length > 0 && !pagar && (
        <details className="ai-steg">
          <summary>
            Så kom agenten fram till det ({g.steg.length} steg, {datum(g.klar ?? g.startad)}
            {g.startadAv === "auto" ? ", startad automatiskt" : ""})
          </summary>
          <ol>
            {g.steg.map((s, i) => (
              <li key={i}>
                {VERKTYGSNAMN[s.verktyg] ?? s.verktyg} — {s.resultat}
              </li>
            ))}
          </ol>
        </details>
      )}
      {fel && <p className="public-card-error">{fel}</p>}
      <button className="btn btn-outline" disabled={pagar} onClick={() => void starta()}>
        {pagar ? "Granskar…" : g ? "Granska igen" : "Låt AI granska annonsen"}
      </button>
    </section>
  );
}

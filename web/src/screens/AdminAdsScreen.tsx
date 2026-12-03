import { useEffect, useMemo, useState } from "react";
import { listAnnonser } from "../api";
import { ArrowLeftIcon, CardIcon, ChevronRight, SearchIcon } from "../components/icons";
import { formatSek } from "../lib/price";
import { usePageTitle } from "../lib/pageTitle";
import { partnerFran } from "../lib/partner";
import type { AdminAnnonsRad, AdminAnnonser, AnnonsLage, PartnerSummering } from "../types";

/**
 * Alla annonser vi fått in.
 *
 * EN RAD PER JOBB. Det är skillnaden mot allt annat i produkten: butiken visar bara det som klarar
 * `shopReadiness`, profilen bara det som blev ett kort, och de 67 av 172 jobb som aldrig blev en
 * annons syns därför ingenstans. Den här listan finns för frågan "vad får vi in", och då måste även
 * det som föll vara med — med orsaken utskriven, inte gömd.
 *
 * SORTERINGEN ÄR EN ÅSIKT. Förvalet är nyast först, för det är i den ordningen intaget läses. Men
 * kolumnerna som går att sortera på är valda för de frågor panelen finns för: vad har legat längst
 * utan att säljas, vad har många sett men ingen klickat på, var har priset vandrat längst ner.
 */
const LAGE_ETIKETT: Record<AnnonsLage, string> = {
  vantar: "Väntar på godkännande",
  intern: "Vår egen – inte i kön",
  live: "Ligger uppe",
  reserverad: "Reserverad",
  sald: "Såld",
  levererad: "Levererad",
  returnerad: "Returnerad",
  utkast: "Utkast",
  "utan-annons": "Ingen annons",
  pagaende: "Pågår",
  misslyckad: "Föll",
  // Säljaren tog bort annonsen. Raden står kvar för att frågan "vad hände med den möbeln" ska ha ett
  // svar — se lageAv i server/src/adminAnnonser.ts.
  borttagen: "Borttagen",
};

type Sortering = "nyast" | "langst-uppe" | "mest-visad" | "sämst-ctr" | "dyrast";

/**
 * Flikarna över listan: det som lever, det som sålts och det som tagits bort.
 *
 * BORTTAGET SKA INTE BLANDAS MED RESTEN. Raderna står kvar för att frågan "vad hände med den möbeln"
 * ska ha ett svar — men den frågan ställs sällan, och i huvudlistan var en borttagen testannons lika
 * stor som en möbel som väntar på godkännande. Nu ligger de under en egen flik, och Aktiva är förvald.
 *
 * Sålda är såld OCH levererad: båda är en affär som gått i hamn, och skillnaden mellan dem är
 * budfirmans, inte säljarens. Reserverad och returnerad står kvar bland de aktiva — den ena är en
 * affär som pågår, den andra en möbel som är till salu igen.
 */
type Vy = "vantar" | "aktiva" | "salda" | "borttagna";
const VY_ETIKETT: Record<Vy, string> = {
  vantar: "Väntar på godkännande",
  aktiva: "Aktiva",
  salda: "Sålda",
  borttagna: "Borttagna",
};
function vyAv(lage: AnnonsLage): Vy {
  // Kön är det enda i listan någon ska GÖRA något åt, och den drunknade bland hundra rader utan annons.
  if (lage === "vantar") return "vantar";
  if (lage === "borttagen") return "borttagna";
  if (lage === "sald" || lage === "levererad") return "salda";
  return "aktiva";
}

export default function AdminAdsScreen({
  onBack,
  onOpenAd,
  inbaddad = false,
}: {
  /** Vägen tillbaka. Saknas när listan ligger som en flik i adminpanelen — den har sin egen. */
  onBack?: () => void;
  onOpenAd: (rad: AdminAnnonsRad) => void;
  /**
   * Listan som en FLIK i adminpanelen i stället för en egen sida.
   *
   * Då rör den inte sidhuvudet: tillbakaknappen, rubriken och sidtiteln hör till skärmen omkring,
   * och två av varje hade sagt för läsaren att de bytt sida när de bara bytt flik. Allt som är
   * listans eget — summeringen, filtren, raderna — är sig likt.
   */
  inbaddad?: boolean;
}) {
  const [data, setData] = useState<AdminAnnonser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fraga, setFraga] = useState("");
  const [vy, setVy] = useState<Vy>("aktiva");
  const [lage, setLage] = useState<AnnonsLage | "alla">("alla");
  const [sortering, setSortering] = useState<Sortering>("nyast");
  // Som flik är sidan fortfarande adminpanelen, och sidtiteln ska säga det. `null` hade betytt
  // appens standardtitel, vilket är fel sida — inte "rör inte titeln".
  usePageTitle(inbaddad ? "Adminpanel" : "Annonser");

  useEffect(() => {
    listAnnonser()
      .then((d) => {
        setData(d);
        // Står något i kön öppnar listan där: det är raden någon ska trycka på nu.
        if (d.rader.some((r) => r.lage === "vantar")) setVy("vantar");
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Kunde inte hämta annonserna."));
  }, []);

  const rader = useMemo(() => {
    const q = fraga.trim().toLowerCase();
    let ut = (data?.rader ?? []).filter((r) => vyAv(r.lage) === vy);
    if (lage !== "alla") ut = ut.filter((r) => r.lage === lage);
    if (q) {
      ut = ut.filter((r) =>
        [r.titel, r.id, r.brand, r.model, r.categorySlug, r.ownerEmail].some((f) => f?.toLowerCase().includes(q)),
      );
    }
    const kopia = [...ut];
    switch (sortering) {
      case "langst-uppe":
        // Osålt först: frågan är vad som ligger och samlar damm, inte vad som tog längst tid att sälja.
        return kopia.sort((a, b) => (b.soldAt ? -1 : 0) - (a.soldAt ? -1 : 0) || (b.dagarUppe ?? -1) - (a.dagarUppe ?? -1));
      case "mest-visad":
        return kopia.sort((a, b) => b.statistik.visningar - a.statistik.visningar);
      case "sämst-ctr":
        // Bara annonser som faktiskt setts. En annons ingen sett har ingen klickfrekvens att vara sämst i.
        return kopia
          .filter((r) => r.statistik.visningar + r.statistik.listvisningar >= 5)
          .sort((a, b) => (a.ctr ?? 1) - (b.ctr ?? 1));
      case "dyrast":
        return kopia.sort((a, b) => (b.prisNu ?? 0) - (a.prisNu ?? 0));
      default:
        // Kön överst, äldst väntande först: det är den raden någon ska trycka på nu. Resten nyast först.
        return kopia.sort((a, b) => {
          const av = a.lage === "vantar" ? 1 : 0;
          const bv = b.lage === "vantar" ? 1 : 0;
          if (av !== bv) return bv - av;
          if (av && a.begardAt && b.begardAt) return a.begardAt < b.begardAt ? -1 : 1;
          return a.createdAt < b.createdAt ? 1 : -1;
        });
    }
  }, [data, fraga, vy, lage, sortering]);

  const antalPerVy = useMemo(() => {
    const n: Record<Vy, number> = { vantar: 0, aktiva: 0, salda: 0, borttagna: 0 };
    for (const r of data?.rader ?? []) n[vyAv(r.lage)]++;
    return n;
  }, [data]);

  function byttVy(ny: Vy) {
    setVy(ny);
    // Ett läge från en annan flik hade gett en tom lista utan förklaring.
    if (lage !== "alla" && vyAv(lage) !== ny) setLage("alla");
  }

  const s = data?.summering;
  /** Partnernas namn per slug, för märkningen på raden. Se server/src/partner/partners.ts. */
  const partnerNamn = new Map((data?.partners ?? []).map((p) => [p.slug, p.namn]));

  return (
    <div className={inbaddad ? "admin-flik" : "screen screen-light profile admin"}>
      {!inbaddad && (
        <>
          <button className="btn btn-text btn-back" onClick={onBack}>
            <ArrowLeftIcon /> Tillbaka
          </button>

          <header className="admin-head">
            <span className="admin-badge">Admin</span>
            <h1 className="profile-name">Annonser</h1>
          </header>
        </>
      )}
      <p className="admin-lede">Allt som filmats, oavsett om det blev en annons.</p>

      <section className="profile-stats admin-stats-wide">
        <div className="profile-stat">
          <div className="profile-stat-value">{s?.antal ?? "—"}</div>
          <div className="profile-stat-label">Totalt</div>
        </div>
        <button
          type="button"
          className={`profile-stat admin-stat-knapp${vy === "vantar" ? " aktiv" : ""}`}
          onClick={() => {
            setVy("vantar");
            setLage("alla");
          }}
          title="Visa bara det som väntar på godkännande"
        >
          <div className="profile-stat-value">{s?.vantar ?? "—"}</div>
          <div className="profile-stat-label">Att godkänna</div>
        </button>
        <div className="profile-stat">
          <div className="profile-stat-value">{s?.live ?? "—"}</div>
          <div className="profile-stat-label">Ligger uppe</div>
        </div>
        <div className="profile-stat">
          <div className="profile-stat-value">{s?.salda ?? "—"}</div>
          <div className="profile-stat-label">Sålda</div>
        </div>
        <div className="profile-stat">
          <div className="profile-stat-value">{s ? formatSek(s.varde) : "—"}</div>
          <div className="profile-stat-label">Värde uppe</div>
        </div>
        <div className="profile-stat">
          <div className="profile-stat-value">{s?.visningar ?? "—"}</div>
          <div className="profile-stat-label">Visningar</div>
        </div>
        <div className="profile-stat">
          <div className="profile-stat-value">
            {s?.medianDagarTillSald === null || s === undefined ? "—" : `${s.medianDagarTillSald} d`}
          </div>
          <div className="profile-stat-label">Median till såld</div>
        </div>
      </section>

      {/*
        PARTNERNA: företag som skickar sina kunder hit med en egen länk — med 0 % provision (Global
        Flytt) eller som ren spårlänk (Skandiamäklarna, som också har en egen flik). En rad per partner, också när allt är noll — då vet man att länken inte använts.
        Besöken räknas från driftsättningen av partnerlänken.
      */}
      {(data?.partners?.length ?? 0) > 0 && (
        <section className="admin-partners">
          {data!.partners!.map((p) => (
            <PartnerKort key={p.slug} partner={p} />
          ))}
        </section>
      )}

      {/*
        Mätningen började när den byggdes, och det måste stå i vyn.
        En nolla i visningskolumnen betyder "ingen har sett den" ELLER "annonsen låg uppe innan vi
        mätte", och den som läser listan kan inte skilja dem åt utan den här raden.
      */}
      {s && s.visningar === 0 && (
        <p className="admin-note">
          Inga visningar registrerade än. Mätningen skrevs aldrig före den här versionen — siffrorna
          börjar på noll vid driftsättningen och säger ingenting om trafiken dessförinnan.
        </p>
      )}

      <div className="admin-flikar admin-underflikar" role="tablist" aria-label="Annonser efter läge">
        {(Object.keys(VY_ETIKETT) as Vy[]).map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={vy === v}
            className={`admin-flik-knapp${vy === v ? " vald" : ""}`}
            onClick={() => byttVy(v)}
          >
            {VY_ETIKETT[v]} <span className="admin-flik-antal">{data ? antalPerVy[v] : "—"}</span>
          </button>
        ))}
      </div>

      <div className="admin-verktyg">
        <label className="admin-sok">
          <SearchIcon size={15} />
          <input
            value={fraga}
            onChange={(e) => setFraga(e.target.value)}
            placeholder="Sök titel, märke, Loopa-ID"
            aria-label="Sök annons"
            autoComplete="off"
          />
        </label>
        <select value={lage} onChange={(e) => setLage(e.target.value as AnnonsLage | "alla")} aria-label="Filtrera på läge">
          <option value="alla">Alla lägen</option>
          {Object.entries(LAGE_ETIKETT)
            .filter(([v]) => vyAv(v as AnnonsLage) === vy)
            .map(([v, etikett]) => (
            <option key={v} value={v}>
              {etikett}
            </option>
          ))}
        </select>
        <select value={sortering} onChange={(e) => setSortering(e.target.value as Sortering)} aria-label="Sortera">
          <option value="nyast">Nyast först</option>
          <option value="langst-uppe">Legat längst</option>
          <option value="mest-visad">Mest visad</option>
          <option value="sämst-ctr">Lägst klickfrekvens</option>
          <option value="dyrast">Dyrast</option>
        </select>
      </div>

      {data === null ? (
        error ? (
          <p className="public-card-error">{error}</p>
        ) : (
          <div className="profile-loading">
            <div className="spinner" />
          </div>
        )
      ) : rader.length === 0 ? (
        <div className="profile-empty">
          <span className="profile-empty-mark">
            <CardIcon size={22} />
          </span>
          <p className="profile-empty-title">Ingen träff</p>
          <p className="profile-empty-hint">Ingen annons matchar filtret.</p>
        </div>
      ) : (
        <ul className="card-list annons-lista">
          {rader.map((r) => (
            <li key={r.id}>
              <AnnonsRadKnapp r={r} onOpen={() => onOpenAd(r)} partnerNamn={partnerNamn} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * En rad i annonslistan. Utbruten för att Skandiamäklarnas flik (AdminPartnerScreen) ska rita sina
 * annonser exakt som listan gör.
 */
export function AnnonsRadKnapp({
  r,
  onOpen,
  partnerNamn,
}: {
  r: AdminAnnonsRad;
  onOpen: () => void;
  partnerNamn: Map<string, string>;
}) {
  return (
    <button className="card-row annons-rad" onClick={onOpen}>
      {/* En SPÅRLÄNK (Skandiamäklarna) märks med en liten bricka i hörnet — se lib/partner.ts. */}
      {r.partner && partnerFran(r.partner)?.utanProvision === false && (
        <span className="partner-horn">{partnerNamn.get(r.partner) ?? partnerFran(r.partner)?.namn ?? r.partner}</span>
      )}
      <span className="annons-bild" aria-hidden>
        {r.imageUrl ? <img src={r.imageUrl} alt="" /> : <CardIcon size={18} />}
      </span>
      <span className="card-row-body">
        <span className="card-row-title">
          {r.titel}
          <span className={`annons-lage annons-lage-${r.lage}`}>{LAGE_ETIKETT[r.lage]}</span>
          {r.overstyrd && <span className="admin-tag">Rättad</span>}
          {r.partner && partnerFran(r.partner)?.utanProvision !== false && (
            <span className="admin-tag partner-tag">Via {partnerNamn.get(r.partner) ?? r.partner}</span>
          )}
          {/* AI-granskningens besked, så att kön går att läsa utan att öppna varje annons. */}
          {r.granskning?.status === "klar" && (
            <span className={`admin-tag ${r.granskning.beslut === "godkann" ? "ai-tag-ok" : "ai-tag-nej"}`}>
              {r.granskning.beslut === "godkann" ? "AI: godkänn" : "AI: godkänn inte"}
            </span>
          )}
          {r.granskning?.status === "pagar" && <span className="admin-tag">AI granskar…</span>}
        </span>
        <span className="card-row-meta">
          {[
            r.id,
            r.ownerEmail ?? r.ownerId,
            r.grade ? `Betyg ${r.grade}` : null,
            prisText(r),
            // Möbeln är sänkt hos oss men någon marknadsplats ligger kvar — se annonsen.
            r.prisUrFas ? "pris ur fas" : null,
            r.dagarUppe !== null ? `${r.dagarUppe} d uppe` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <span className="card-row-meta admin-row-sub">
          {[
            `${r.statistik.visningar} visn`,
            `${r.statistik.listvisningar} expo`,
            `${r.statistik.klick} klick`,
            r.ctr !== null ? `${(r.ctr * 100).toFixed(1)} % CTR` : null,
            r.ordrar ? `${r.ordrar} order` : null,
            // Facebook: Marketplace-läget och grupperna som "publicerade / köade". Bara när något köats.
            r.facebookMarketplaceStatus ? `FB MP ${r.facebookMarketplaceStatus.toLowerCase().replace(/_/g, " ")}` : null,
            r.facebookGroupsTotal ? `FB grupper ${r.facebookGroupsPublished}/${r.facebookGroupsTotal}` : null,
            r.saknas.length ? `saknar ${r.saknas.join(", ")}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <span className="card-row-chevron">
        <ChevronRight size={16} />
      </span>
    </button>
  );
}

/**
 * Priset som en historia och inte ett tal.
 *
 * "4 200 → 2 900 kr" säger på en rad det som är hela poängen med prisstegen: var annonsen började och
 * var den står nu. Ett ensamt pris hade dolt att möbeln sänkts fyra gånger utan att säljas.
 */
function prisText(r: AdminAnnonsRad): string | null {
  if (r.prisNu === null) return null;
  if (r.prisStart !== null && r.prisStart !== r.prisNu) return `${r.prisStart} → ${formatSek(r.prisNu)}`;
  return formatSek(r.prisNu);
}

/**
 * En partner i panelen: länken att kopiera och skicka till dem, och vad den gett.
 *
 * Länken står också utskriven och markerbar: faller urklippet (en webbläsare som nekar det) går den
 * fortfarande att kopiera för hand.
 */
export function PartnerKort({ partner: p }: { partner: PartnerSummering }) {
  const lank = p.lank ?? `https://loopa.nu/p/${p.slug}`;
  const [kopierad, setKopierad] = useState(false);
  async function kopiera() {
    try {
      await navigator.clipboard.writeText(lank);
      setKopierad(true);
      window.setTimeout(() => setKopierad(false), 3000);
    } catch {
      // Urklippet nekat. Länken står utskriven bredvid.
    }
  }
  return (
    <div className="admin-partner">
      <div className="admin-partner-head">
        <strong>{p.namn}</strong>
        <code className="admin-partner-lank">{lank}</code>
        <button type="button" className="btn btn-primary btn-small" onClick={() => void kopiera()}>
          {kopierad ? "Kopierad ✓" : "Kopiera länk"}
        </button>
      </div>
      <div className="admin-partner-tal">
        <span><b>{p.besok}</b> besök</span>
        {p.filmade !== undefined && <span><b>{p.filmade}</b> filmade</span>}
        <span><b>{p.annonser}</b> annonser</span>
        <span><b>{p.live}</b> uppe</span>
        <span><b>{p.salda}</b> sålda</span>
        <span><b>{formatSek(p.saltVarde)}</b> sålt för{p.utanProvision === false ? "" : ", 0 % provision"}</span>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { listAnnonser } from "../api";
import { CardIcon } from "../components/icons";
import { formatSek } from "../lib/price";
import type { AdminAnnonsRad, AdminAnnonser } from "../types";
import { AnnonsRadKnapp, PartnerKort } from "./AdminAdsScreen";

/**
 * En partners egen flik: länken, vad den gett, och varje möbel som kommit via den.
 *
 * Byggd för Skandiamäklarna — en SPÅRLÄNK (loopa.nu/p/skandiamaklarna) som mäklarna ger sina säljare.
 * Säljaren ser startsidan med "loopa × Skandiamäklarna" i topplisten och säljer på vanliga villkor; länken
 * märker besöket och möblerna. Se server/src/partner/partners.ts.
 *
 * SAMMA DATA SOM ANNONSFLIKEN (GET /api/admin/annonser), filtrerad på partnern. Ingen egen väg på
 * servern: siffrorna i kortet och raderna här är samma räkning som annonslistans partnerkort.
 *
 * TRATTEN I FYRA STEG: öppnat länken → filmat en möbel → tryckt "Sälj med Loopa" → sålt. Besöken
 * räknas från driftsättningen, och en besökare som laddar om räknas två gånger.
 */
export default function AdminPartnerScreen({ slug, onOpenAd }: { slug: string; onOpenAd: (rad: AdminAnnonsRad) => void }) {
  const [data, setData] = useState<AdminAnnonser | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listAnnonser()
      .then(setData)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : "Kunde inte hämta annonserna."));
  }, []);

  const partner = data?.partners?.find((p) => p.slug === slug) ?? null;
  const partnerNamn = useMemo(() => new Map((data?.partners ?? []).map((p) => [p.slug, p.namn])), [data]);
  // Nyast först: fliken läses som "vad har kommit in sedan sist".
  const rader = useMemo(
    () => (data?.rader ?? []).filter((r) => r.partner === slug).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [data, slug],
  );
  const annonser = rader.filter((r) => r.begard !== false);
  const barafilmade = rader.filter((r) => r.begard === false);

  if (data === null) {
    return error ? (
      <p className="public-card-error">{error}</p>
    ) : (
      <div className="profile-loading">
        <div className="spinner" />
      </div>
    );
  }

  if (!partner) {
    return <p className="admin-note">Servern känner inte till partnern “{slug}” än — den här versionen är inte utrullad.</p>;
  }

  return (
    <div className="admin-flik">
      <p className="admin-lede">
        Säljare som kommit via {partner.namn}{partner.namn.endsWith("s") ? "" : "s"} länk. De ser "loopa × {partner.namn}" i startsidans topplist och säljer
        på vanliga villkor — länken märker besöket och möblerna.
      </p>

      <section className="profile-stats admin-stats-wide">
        <div className="profile-stat">
          <div className="profile-stat-value">{partner.besok}</div>
          <div className="profile-stat-label">Öppnat länken</div>
        </div>
        <div className="profile-stat">
          <div className="profile-stat-value">{partner.filmade ?? "—"}</div>
          <div className="profile-stat-label">Filmade möbler</div>
        </div>
        <div className="profile-stat">
          <div className="profile-stat-value">{partner.annonser}</div>
          <div className="profile-stat-label">Annonser</div>
        </div>
        <div className="profile-stat">
          <div className="profile-stat-value">{partner.live}</div>
          <div className="profile-stat-label">Ligger uppe</div>
        </div>
        <div className="profile-stat">
          <div className="profile-stat-value">{partner.salda}</div>
          <div className="profile-stat-label">Sålda</div>
        </div>
        <div className="profile-stat">
          <div className="profile-stat-value">{formatSek(partner.saltVarde)}</div>
          <div className="profile-stat-label">Sålt för</div>
        </div>
      </section>

      <section className="admin-partners">
        <PartnerKort partner={partner} />
      </section>

      <h2 className="admin-partner-rubrik">Annonser via länken</h2>
      {annonser.length === 0 ? (
        <div className="profile-empty">
          <span className="profile-empty-mark">
            <CardIcon size={22} />
          </span>
          <p className="profile-empty-title">Inga annonser än</p>
          <p className="profile-empty-hint">När en säljare från {partner.namn} trycker “Sälj med Loopa” hamnar annonsen här.</p>
        </div>
      ) : (
        <ul className="card-list annons-lista">
          {annonser.map((r) => (
            <li key={r.id}>
              <AnnonsRadKnapp r={r} onOpen={() => onOpenAd(r)} partnerNamn={partnerNamn} />
            </li>
          ))}
        </ul>
      )}

      {barafilmade.length > 0 && (
        <>
          <h2 className="admin-partner-rubrik">Filmade, inte iväg än</h2>
          <ul className="card-list annons-lista">
            {barafilmade.map((r) => (
              <li key={r.id}>
                <AnnonsRadKnapp r={r} onOpen={() => onOpenAd(r)} partnerNamn={partnerNamn} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

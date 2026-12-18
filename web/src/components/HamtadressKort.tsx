import { useState } from "react";
import { useAuth, type Adress } from "../auth/AuthProvider";
import AdressFalt from "./AdressFalt";
import NuvarandeAdress from "./NuvarandeAdress";
import type { AdressTraff } from "../api";
import { useT } from "../lib/i18n";

/**
 * "Var hämtar vi möbeln?" — adressen, frågad EFTER att annonsen lagts ut.
 *
 * Kontot skapas vid publiceringen med bara e-post och lösenord (AuthScreen, `publish`), och adressen kommer hit
 * i stället: hämtningen sker först när möbeln är såld, så ingenting hindras av att den kommer en stund efter
 * "Sälj med Loopa" — men sex fält FÖRE trycket kostade annonser. Kortet ritas bara när kontot saknar adress, och
 * försvinner när den är sparad. "Senare" gömmer det för den här visningen; det kommer tillbaka nästa gång annonsen
 * öppnas, så länge adressen saknas.
 */
export default function HamtadressKort() {
  const t = useT();
  const { user, adress, sparaAdress } = useAuth();
  const [gatuadress, setGatuadress] = useState("");
  const [postnummer, setPostnummer] = useState("");
  const [ort, setOrt] = useState("");
  const [boende, setBoende] = useState<Adress["boende"] | null>(null);
  const [vaning, setVaning] = useState("");
  const [portkod, setPortkod] = useState("");
  const [busy, setBusy] = useState(false);
  const [fel, setFel] = useState<string | null>(null);
  const [senare, setSenare] = useState(false);
  const [sparad, setSparad] = useState(false);

  if (sparad) {
    return (
      <p className="hamta-tack" role="status">
        {t("Tack — vi har adressen.")}
      </p>
    );
  }
  if (!user || adress || senare) return null;

  /** Samma regel som i AuthScreen: det Google har skrivs in, och ett fält säljaren redan fyllt skrivs inte över av en automatisk träff. */
  function fyll(traff: AdressTraff, automatiskt = false) {
    const satt = (varde: string | null, nuvarande: string, sattare: (v: string) => void) => {
      if (!varde) return;
      if (automatiskt && nuvarande.trim()) return;
      sattare(varde);
    };
    satt(traff.gatuadress, gatuadress, setGatuadress);
    satt(traff.postnummer && `${traff.postnummer.slice(0, 3)} ${traff.postnummer.slice(3)}`, postnummer, setPostnummer);
    satt(traff.ort, ort, setOrt);
  }

  async function spara(e: React.FormEvent) {
    e.preventDefault();
    setFel(null);
    const siffror = postnummer.replace(/\D/g, "");
    if (siffror.length !== 5) return setFel(t("Postnumret ska vara fem siffror."));
    if (!boende) return setFel(t("Välj om du bor i hus eller lägenhet."));
    setBusy(true);
    const { error } = await sparaAdress({
      gatuadress: gatuadress.trim(),
      postnummer: siffror,
      ort: ort.trim(),
      boende,
      portkod: portkod.trim() || null,
      vaning: boende === "lagenhet" ? vaning.trim() || null : null,
    });
    setBusy(false);
    if (error) return setFel(t("Adressen kunde inte sparas just nu. Försök igen."));
    setSparad(true);
  }

  return (
    <form className="card-block hamta-kort" onSubmit={spara}>
      <h3>{t("Var hämtar vi möbeln?")}</h3>
      <p className="muted small">
        {t("Så kan vi planera hämtningen direkt när den är såld. Annonsen är redan ute — det här tar en halv minut.")}
      </p>

      <div className="auth-field">
        <label className="auth-label" htmlFor="hamta-gatuadress">
          {t("Gatuadress")}
        </label>
        <AdressFalt id="hamta-gatuadress" value={gatuadress} ort={ort} onChange={setGatuadress} onValj={fyll} />
        <NuvarandeAdress onTraff={fyll} auto />
      </div>

      <div className="auth-row">
        <label className="auth-field">
          <span className="auth-label">{t("Postnummer")}</span>
          <span className="auth-input-wrap auth-input-plain">
            <input
              value={postnummer}
              onChange={(e) => setPostnummer(e.target.value)}
              required
              inputMode="numeric"
              autoComplete="postal-code"
              maxLength={6}
              placeholder="123 45"
            />
          </span>
        </label>
        <label className="auth-field">
          <span className="auth-label">{t("Ort")}</span>
          <span className="auth-input-wrap auth-input-plain">
            <input value={ort} onChange={(e) => setOrt(e.target.value)} required autoComplete="address-level2" placeholder="Stockholm" />
          </span>
        </label>
      </div>

      <fieldset className="auth-choice">
        <legend className="auth-label">{t("Boende")}</legend>
        {(["hus", "lagenhet"] as const).map((val) => (
          <label key={val} className="auth-choice-option">
            <input type="radio" name="hamta-boende" value={val} checked={boende === val} onChange={() => setBoende(val)} required />
            <span>{val === "hus" ? t("Hus") : t("Lägenhet")}</span>
          </label>
        ))}
      </fieldset>

      <div className={boende === "lagenhet" ? "auth-row" : undefined}>
        {boende === "lagenhet" && (
          <label className="auth-field">
            <span className="auth-label">{t("Våning")}</span>
            <span className="auth-input-wrap auth-input-plain">
              <input value={vaning} onChange={(e) => setVaning(e.target.value)} required inputMode="numeric" placeholder={t("t.ex. 3")} />
            </span>
          </label>
        )}
        <label className="auth-field">
          <span className="auth-label">
            {t("Portkod")} <span className="auth-label-optional">({t("Valfritt").toLowerCase()})</span>
          </span>
          <span className="auth-input-wrap auth-input-plain">
            <input value={portkod} onChange={(e) => setPortkod(e.target.value)} autoComplete="off" />
          </span>
        </label>
      </div>

      {fel && <p className="auth-message auth-message-error">{fel}</p>}
      <button className="btn btn-primary" type="submit" disabled={busy}>
        {busy ? t("Sparar…") : t("Spara adressen")}
      </button>
      <button type="button" className="btn btn-text" onClick={() => setSenare(true)} disabled={busy}>
        {t("Senare")}
      </button>
    </form>
  );
}

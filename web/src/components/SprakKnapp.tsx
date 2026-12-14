import { useLang } from "../lib/i18n";

/**
 * Språkbytet i topplisten: ett tryck mellan svenska och engelska.
 *
 * Knappen visar språket man byter TILL, skrivet på det språket — den som inte läser svenska ska känna igen den.
 * Franska väljs fortfarande på profilsidan (LanguagePicker).
 */
export default function SprakKnapp() {
  const { lang, setLang } = useLang();
  const till = lang === "en" ? "sv" : "en";
  const namn = till === "en" ? "Switch to English" : "Byt till svenska";
  return (
    <button type="button" className="sprak-knapp" lang={till} onClick={() => setLang(till)} aria-label={namn} title={namn}>
      {till.toUpperCase()}
    </button>
  );
}

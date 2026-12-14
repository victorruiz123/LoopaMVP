import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import { initViewMode } from "./lib/viewMode";
import { fangaInbjudan } from "./lib/referral";
import { fangaAffiliate } from "./lib/affiliate";
import { fangaKalla } from "./lib/besok";
import { fangaInternFlagga } from "./lib/intern";
import { fangaPartner, fangaPartnerKampanj } from "./lib/partner";
import { LanguageProvider } from "./lib/i18n";
import { initSerpApiPanel } from "./lib/serpApiBridge";
import "./styles.css";
// Redesign 2026-12 — ligger SIST så att den vinner över styles.css och sidornas egna CSS.
import "./redesign.css";

// Före render: layoutläget ska ligga på <html> när första bildrutan målas, annars ritas
// telefonkolumnen upp en gång och byter bredd i nästa tick.
initViewMode();
// Besökets källa — referrer, UTM, inbjudan — FÖRST, innan koderna nedan städas ur adressfältet.
// Se lib/besok.ts.
// Före källan: en enhet som just märkts som vår ska inte skicka sin första landning.
fangaInternFlagga();
// En kampanjlänk som är en partners (loopa.nu/k/massproduction), innan fangaKalla städar adressen.
fangaPartnerKampanj();
fangaKalla();
// Inbjudningskoden ur ?ref=, sparad i 30 dagar. Före render, så att ingen vy hinner läsa adressen med
// koden kvar i. Se lib/referral.ts.
fangaInbjudan();
// Partnern ur /p/<slug>, FÖRE affiliate — samma sökväg, se lib/partner.ts.
fangaPartner();
// Affiliate-koden ur /p/KOD, i en cookie i 30 dagar. Se lib/affiliate.ts.
fangaAffiliate();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LanguageProvider>
      <AuthProvider>
        <App />
      </AuthProvider>
    </LanguageProvider>
  </React.StrictMode>,
);

// Bara på en lokal körning: SerpApi-panelen nere till vänster, med läget redan före första uppladdningen.
void initSerpApiPanel();

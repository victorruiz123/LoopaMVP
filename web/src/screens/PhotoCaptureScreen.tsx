import { useMemo, useState } from "react";
import PhotoCaptureFlow from "../components/PhotoCaptureFlow";
import { startaTidigt } from "../lib/tidigAi";
import type { CapturedShot } from "../api";
import type { FurnitureIdentity } from "../types";
import { GUIDE_STEPS, newShotId, toPayload, type GuideShot } from "../lib/photoGuide";
import { usePageTitle } from "../lib/pageTitle";
import * as flode from "../lib/flode";
import { useT } from "../lib/i18n";

/** Frågan ställs en gång per besök: den som backar hit från kontot eller tar om bilderna har redan svarat. */
const AVSIKT_NYCKEL = "loopa.avsikt";

function harSvarat(): boolean {
  try {
    return !!sessionStorage.getItem(AVSIKT_NYCKEL);
  } catch {
    return false;
  }
}

/**
 * Bildguiden i huvudflödet: omslagsbild, vinklar, minst fem bilder, och sedan vidare till uppladdningen
 * (identifiering, mått, pris och skickbedömning, precis som med filmen förut).
 *
 * Bilderna lämnas som `CapturedShot[]` — samma form som resten av flödet redan förstår — så inloggningsrundan
 * (säljaren backar ur kontot och kommer tillbaka hit) fungerar: `initialShots` mappas tillbaka till
 * guidens steg via etiketten.
 */
function fromCaptured(shots: CapturedShot[] | undefined): GuideShot[] | undefined {
  if (!shots?.length) return undefined;
  const taken = new Set<string>();
  return shots.map((s) => {
    const step = GUIDE_STEPS.find((g) => g.label === s.viewLabel && !taken.has(g.id)) ?? null;
    if (step) taken.add(step.id);
    return {
      id: newShotId(),
      dataUrl: s.dataUrl,
      stepId: step?.id ?? null,
      viewLabel: step ? step.label : s.viewLabel,
      origin: "upload" as const,
    };
  });
}

export default function PhotoCaptureScreen({
  identity,
  initialShots,
  onBack,
  onCaptured,
}: {
  identity: FurnitureIdentity;
  initialShots?: CapturedShot[];
  onBack: () => void;
  onCaptured: (shots: CapturedShot[]) => void;
}) {
  usePageTitle("Fotografera möbeln");
  const initial = useMemo(() => fromCaptured(initialShots), [initialShots]);
  // Med bilder sedan förut står säljaren mitt i flödet — då frågas det inte igen.
  const [fragaAvsikt, setFragaAvsikt] = useState(() => !initialShots?.length && !harSvarat());
  const valjAvsikt = (avsikt: "salja" | "kika") => {
    flode.klick(avsikt === "salja" ? "avsikt_salja" : "avsikt_kika");
    try {
      sessionStorage.setItem(AVSIKT_NYCKEL, avsikt);
    } catch {
      /* privat läge: frågan kan komma igen, inget annat händer */
    }
    setFragaAvsikt(false);
  };
  return (
    <>
    <PhotoCaptureFlow
      initialShots={initial}
      // AI-läget får frågan redan nu, med omslaget och märket (lib/tidigAi.ts): svaret väntar in resten av fotograferingen.
      onCover={(dataUrl) => startaTidigt(identity.brand ?? "", dataUrl)}
      onExit={onBack}
      onDone={(chosen) => {
        const payload = toPayload(chosen);
        flode.klick("skicka_bilder", { varde: payload.length });
        onCaptured(payload);
      }}
    />
    {fragaAvsikt && <AvsiktDialog onVal={valjAvsikt} />}
    </>
  );
}

/**
 * "Vill du sälja?" — innan första bilden. Båda svaren leder vidare in i fotograferingen; svaret mäts
 * (klicken `avsikt_salja`/`avsikt_kika`) så att panelen skiljer säljare från dem som bara provar.
 */
function AvsiktDialog({ onVal }: { onVal: (avsikt: "salja" | "kika") => void }) {
  const t = useT();
  return (
    <div className="pg-modal-scrim" role="presentation">
      <div className="pg-modal" role="dialog" aria-modal="true" aria-labelledby="pg-avsikt-title">
        <h3 id="pg-avsikt-title">{t("Vill du sälja din möbel?")}</h3>
        <p className="muted">{t("Berätta gärna vad du vill göra, så vet vi hur vi kan hjälpa dig bäst.")}</p>
        <div className="pg-actions">
          <button className="btn btn-primary" onClick={() => onVal("salja")} autoFocus>{t("Ja, jag vill sälja")}</button>
          <button className="btn btn-outline" onClick={() => onVal("kika")}>{t("Jag vill bara kika på tjänsten")}</button>
        </div>
      </div>
    </div>
  );
}

import { useT } from "../lib/i18n";

/**
 * Var i flödet man står.
 *
 * Stegräkningen fanns redan, men bara på två av fyra skärmar: modellvalet sa "STEG 1 AV 4",
 * måttskärmen "STEG 2 AV 4", och sedan tog den slut — prisvyn sa "PRISFÖRSLAG" och skickvyn
 * ingenting. En räkning som slutar halvvägs är sämre än ingen, för då vet man inte om den tog
 * slut eller om man gick fel.
 *
 * Tre steg: modellen, frågorna och sedan en enda sida där man kollar skick, mått och pris och säljer.
 * Fotograferandet ligger före räkningen (det har ingen väg tillbaka och inget val i sig) och annonsen
 * efter den — kortet är vad de tre stegen blir, inte ett fjärde. (Förut fyra steg: mått, pris och
 * skick var varsin sida. De är nu EN sida, så räkningen följer med.)
 */
const FLOW_STEPS = ["Modell", "Frågor", "Granska och sälj"];

export type FlowStep = 1 | 2 | 3;

export default function FlowSteps({ current }: { current: FlowStep }) {
  const t = useT();
  return (
    <nav className="flow-steps" aria-label={t("Steg i flödet")}>
      {/* Ifylld fram till och med det steg man står på. Att i stället märka ut det aktuella
          segmentet hade krävt att man läser tre färger; en mätare läses på längden. */}
      <ol className="flow-steps-track">
        {FLOW_STEPS.map((label, i) => (
          <li
            key={label}
            className={`flow-step ${i < current ? "flow-step-done" : ""}`}
            aria-current={i + 1 === current ? "step" : undefined}
          >
            <span className="visually-hidden">{t("Steg {nr}: {namn}", { nr: i + 1, namn: t(label) })}</span>
          </li>
        ))}
      </ol>
      <p className="flow-steps-label">
        {t("Steg {nr} av {antal}", { nr: current, antal: FLOW_STEPS.length })}
        <span className="flow-steps-name">{t(FLOW_STEPS[current - 1])}</span>
      </p>
    </nav>
  );
}

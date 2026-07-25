import type { ReactNode } from "react";
import { useAppLocalization } from "../../localization.js";

interface OnboardingStep {
  readonly number: string;
  readonly key: "account" | "routing" | "connect";
  readonly href: string;
}

const steps: readonly OnboardingStep[] = [
  {
    number: "1",
    key: "account",
    href: "#/accounts",
  },
  {
    number: "2",
    key: "routing",
    href: "#/routing",
  },
  {
    number: "3",
    key: "connect",
    href: "#/integration",
  },
];

export function OnboardingPanel(): ReactNode {
  const { t } = useAppLocalization();
  return (
    <section className="onboarding-panel" aria-labelledby="onboarding-title">
      <div className="onboarding-panel__intro">
        <p className="section-kicker">{t("renderer:onboarding.kicker")}</p>
        <h2 id="onboarding-title">{t("renderer:onboarding.title")}</h2>
        <p>{t("renderer:onboarding.description")}</p>
      </div>
      <ol className="onboarding-steps">
        {steps.map((step) => (
          <li key={step.number}>
            <span className="onboarding-step__number" aria-hidden="true">
              {step.number}
            </span>
            <div>
              <strong>{t(`renderer:onboarding.${step.key}Title`)}</strong>
              <small>{t(`renderer:onboarding.${step.key}Description`)}</small>
              <a href={step.href}>{t(`renderer:onboarding.${step.key}Action`)}</a>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

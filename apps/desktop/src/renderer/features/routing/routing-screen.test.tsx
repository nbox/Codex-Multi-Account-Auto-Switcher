import { renderToStaticMarkup } from "react-dom/server";
import * as React from "react";
import { describe, expect, it } from "vitest";

import type { AccountDto, AppStatusResponse } from "@codex-switcher/shared-ipc";
import {
  createLocalizationInstance,
  type LocalizationTranslator,
} from "@codex-switcher/localization";

import { accountAvailabilityLabel, isManuallyEligible, RoutingPanel } from "./routing-screen.js";

const ACCOUNT: AccountDto = {
  id: "00000000-0000-4000-8000-000000000081",
  email: "routing@example.com",
  status: "ready",
  enabled: true,
  createdAt: "2026-07-22T00:00:00.000Z",
  updatedAt: "2026-07-22T00:00:00.000Z",
};
const APP_STATUS: AppStatusResponse = {
  apiVersion: 1,
  appVersion: "0.1.0",
  platform: "darwin",
  router: {
    state: "running",
    host: "127.0.0.1",
    port: 4_242,
    errorCode: null,
  },
  closeToTray: true,
};
const english = createLocalizationInstance("en");
const translate: LocalizationTranslator = (key, options) =>
  options === undefined ? english.t(key) : english.t(key, options);

describe("RoutingPanel", () => {
  it("renders automatic mode and only marks usable accounts eligible", () => {
    const disabled: AccountDto = {
      ...ACCOUNT,
      id: "00000000-0000-4000-8000-000000000082",
      enabled: false,
    };
    expect(isManuallyEligible(ACCOUNT)).toBe(true);
    expect(isManuallyEligible(disabled)).toBe(false);
    const markup = renderToStaticMarkup(
      <RoutingPanel
        accounts={[ACCOUNT, disabled]}
        appStatus={APP_STATUS}
        error={null}
        message={null}
        onAutomatic={() => undefined}
        onStrategy={() => undefined}
        onPin={() => undefined}
        pending={null}
        routing={{
          apiVersion: 1,
          mode: "automatic",
          globalPinAccountId: null,
          automaticStrategy: "active-first",
          activeAccountId: ACCOUNT.id,
        }}
      />,
    );
    expect(markup).toContain("Automatic routing");
    expect(markup).toContain("127.0.0.1:4242");
    expect(markup).toContain("No silent cross-account fallback");
    expect(markup).toContain("Unavailable");
  });

  it("shows an explicit fail-hard warning for an unavailable pin", () => {
    const unavailable: AccountDto = { ...ACCOUNT, status: "quota-exhausted" };
    const markup = renderToStaticMarkup(
      <RoutingPanel
        accounts={[unavailable]}
        appStatus={APP_STATUS}
        error={null}
        message={null}
        onAutomatic={() => undefined}
        onStrategy={() => undefined}
        onPin={() => undefined}
        pending={null}
        routing={{
          apiVersion: 1,
          mode: "manual",
          globalPinAccountId: ACCOUNT.id,
          automaticStrategy: "active-first",
          activeAccountId: ACCOUNT.id,
        }}
      />,
    );
    expect(markup).toContain("The pinned account is unavailable");
    expect(markup).toContain("Manual pin");
  });

  it("explains an exhausted automatic pool without exposing credentials", () => {
    const unavailable: AccountDto = { ...ACCOUNT, status: "quota-exhausted" };
    const markup = renderToStaticMarkup(
      <RoutingPanel
        accounts={[unavailable]}
        appStatus={APP_STATUS}
        error={null}
        message={null}
        onAutomatic={() => undefined}
        onStrategy={() => undefined}
        onPin={() => undefined}
        pending={null}
        routing={{
          apiVersion: 1,
          mode: "automatic",
          globalPinAccountId: null,
          automaticStrategy: "active-first",
          activeAccountId: ACCOUNT.id,
        }}
      />,
    );
    expect(markup).toContain("No eligible account is available");
    expect(markup).toContain("Quota exhausted");
    expect(accountAvailabilityLabel(unavailable, translate)).toBe("Quota exhausted");
  });
});

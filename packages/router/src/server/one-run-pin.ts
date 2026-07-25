import { CODEX_SWITCHER_ONE_RUN_HEADER, type AccountId } from "@codex-switcher/core";

const OPAQUE_RUN_TOKEN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export interface OneRunAccountPinResolver {
  resolve(runToken: string): AccountId | null | Promise<AccountId | null>;
}

export type OneRunAccountPinResolution =
  | { readonly status: "absent" }
  | { readonly status: "invalid" }
  | { readonly status: "resolved"; readonly accountId: AccountId };

export async function resolveOneRunAccountPin(
  headerValue: string | readonly string[] | undefined,
  resolver: OneRunAccountPinResolver | undefined,
): Promise<OneRunAccountPinResolution> {
  if (headerValue === undefined) return { status: "absent" };
  if (
    typeof headerValue !== "string" ||
    !OPAQUE_RUN_TOKEN.test(headerValue) ||
    resolver === undefined
  ) {
    return { status: "invalid" };
  }
  try {
    const resolved = await resolver.resolve(headerValue);
    return resolved === null ? { status: "invalid" } : { status: "resolved", accountId: resolved };
  } catch {
    return { status: "invalid" };
  }
}

export { CODEX_SWITCHER_ONE_RUN_HEADER };

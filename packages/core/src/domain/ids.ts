const STABLE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

declare const accountIdBrand: unique symbol;
declare const requestIdBrand: unique symbol;
declare const runtimeSessionIdBrand: unique symbol;

export type AccountId = string & { readonly [accountIdBrand]: "AccountId" };
export type RequestId = string & { readonly [requestIdBrand]: "RequestId" };
export type RuntimeSessionId = string & { readonly [runtimeSessionIdBrand]: "RuntimeSessionId" };

function parseStableId(value: string, label: string): string {
  if (!STABLE_ID_PATTERN.test(value)) {
    throw new TypeError(`${label} must be a canonical UUID`);
  }
  return value;
}

export function accountId(value: string): AccountId {
  return parseStableId(value, "AccountId") as AccountId;
}

export function requestId(value: string): RequestId {
  return parseStableId(value, "RequestId") as RequestId;
}

export function runtimeSessionId(value: string): RuntimeSessionId {
  return parseStableId(value, "RuntimeSessionId") as RuntimeSessionId;
}

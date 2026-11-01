import { createHash } from "node:crypto";
import type { AccountId } from "@codex-switcher/core";

const TURN_STATE_HEADER = "x-codex-turn-state";

/** Bounded process-local evidence, not guessed from whichever account is selected next. */
export class TurnStateOwnership {
  readonly #owners = new Map<string, AccountId>();

  public remember(value: unknown, accountId: AccountId): void {
    const key = this.#key(value);
    if (key === null) return;
    this.#owners.delete(key);
    this.#owners.set(key, accountId);
    if (this.#owners.size > 512) this.#owners.delete(this.#owners.keys().next().value!);
  }

  public rememberHeaders(
    headers: Readonly<Record<string, string>> | undefined,
    accountId: AccountId,
  ): void {
    for (const [name, value] of Object.entries(headers ?? {})) {
      if (name.toLowerCase() === TURN_STATE_HEADER) this.remember(value, accountId);
    }
  }

  public allows(headers: Readonly<Record<string, string>>, accountId: AccountId): boolean {
    return Object.entries(headers).every(([name, value]) => {
      if (name.toLowerCase() !== TURN_STATE_HEADER) return true;
      const key = this.#key(value);
      return key !== null && this.#owners.get(key) === accountId;
    });
  }

  public filter(
    headers: Readonly<Record<string, string>>,
    accountId: AccountId,
  ): Readonly<Record<string, string>> {
    if (this.allows(headers, accountId)) return headers;
    return Object.fromEntries(
      Object.entries(headers).filter(([name]) => name.toLowerCase() !== TURN_STATE_HEADER),
    );
  }

  #key(value: unknown): string | null {
    return typeof value === "string" &&
      value.length > 0 &&
      value.length <= 8192 &&
      /^[\t\x20-\x7e]+$/u.test(value)
      ? createHash("sha256").update(value).digest("hex")
      : null;
  }
}

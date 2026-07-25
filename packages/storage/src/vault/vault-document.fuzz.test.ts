import { describe, expect, it } from "vitest";

import { parseVaultDocument } from "./encrypted-vault.js";

const CASES = 512;
const ALPHABET = "\u0000\t\n\r !\"#$%&'()*+,-./0123456789:;<=>?@AZ[]\\^_`az{|}~";

class Corpus {
  private state = 0x85ebca6b;

  public next(): number {
    let value = this.state;
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    this.state = value >>> 0;
    return this.state;
  }

  public string(maxLength = 512): string {
    const length = this.next() % (maxLength + 1);
    let result = "";
    for (let index = 0; index < length; index += 1) {
      result += ALPHABET[this.next() % ALPHABET.length];
    }
    return result;
  }

  public value(depth = 0): unknown {
    const kind = this.next() % (depth >= 3 ? 5 : 7);
    if (kind === 0) return null;
    if (kind === 1) return this.next() % 2 === 0;
    if (kind === 2) return this.next();
    if (kind === 3) return this.string();
    if (kind === 4) return undefined;
    if (kind === 5) {
      return Array.from({ length: this.next() % 8 }, () => this.value(depth + 1));
    }
    const record: Record<string, unknown> = {};
    for (let index = 0; index < this.next() % 8; index += 1) {
      record[this.string(32)] = this.value(depth + 1);
    }
    return record;
  }
}

describe("vault document parser fuzzing", () => {
  it("fails closed for arbitrary document trees", () => {
    const corpus = new Corpus();
    for (let index = 0; index < CASES; index += 1) {
      const parsed = parseVaultDocument(corpus.value());
      if (parsed === null) continue;
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.keyVersion).toBe(1);
      expect(parsed.protectedMasterKey.length).toBeGreaterThan(0);
      for (const [id, envelope] of Object.entries(parsed.records)) {
        expect(id).toMatch(/^[0-9a-f-]{36}$/u);
        expect(envelope).toMatchObject({
          version: 1,
          algorithm: "aes-256-gcm",
        });
      }
    }
  });
});

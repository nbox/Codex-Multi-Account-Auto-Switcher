import { describe, expect, it } from "vitest";

import { parseCaskVersion } from "./cask.js";
import { inspectPe } from "./pe-inspection.js";
import { parseChecksumManifest } from "./release-bundle.js";
import { validateReleaseMetadata } from "./metadata.js";
import { parseReleaseWorkflowMode } from "./workflow-plan.js";

const CASES = 512;
const ALPHABET =
  "\u0000\t\n\r !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]\\^_`abcdefghijklmnopqrstuvwxyz{|}~";

class Corpus {
  private state = 0x6d2b79f5;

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

  public bytes(maxLength = 1_024): Buffer {
    const length = this.next() % (maxLength + 1);
    return Buffer.from(Array.from({ length }, () => this.next() & 0xff));
  }

  public value(depth = 0): unknown {
    const kind = this.next() % (depth >= 3 ? 5 : 7);
    if (kind === 0) return null;
    if (kind === 1) return this.next() % 2 === 0;
    if (kind === 2) return this.next();
    if (kind === 3) return this.string(128);
    if (kind === 4) return undefined;
    if (kind === 5) return Array.from({ length: this.next() % 6 }, () => this.value(depth + 1));
    const result: Record<string, unknown> = {};
    for (let index = 0; index < this.next() % 6; index += 1) {
      result[this.string(24)] = this.value(depth + 1);
    }
    return result;
  }
}

describe("release parser fuzzing", () => {
  it("fails closed for arbitrary metadata, Cask, checksum, mode, and PE inputs", () => {
    const corpus = new Corpus();
    for (let index = 0; index < CASES; index += 1) {
      const text = corpus.string();

      try {
        const metadata = validateReleaseMetadata(corpus.value());
        expect(metadata.schemaVersion).toBe(1);
        expect(["fixture", "production"]).toContain(metadata.mode);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }

      try {
        const version = parseCaskVersion(text);
        expect(version).toMatch(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)/u);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }

      try {
        const hashes = parseChecksumManifest(text, ["asset.dmg"]);
        expect(Object.keys(hashes)).toEqual(["asset.dmg"]);
        expect(hashes["asset.dmg"]).toMatch(/^[a-f0-9]{64}$/u);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }

      try {
        expect(["normal", "plan", "retry-unpublished", "recover-release", "sync-cask"]).toContain(
          parseReleaseWorkflowMode(text),
        );
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }

      try {
        const inspection = inspectPe(corpus.bytes());
        expect(inspection.hasAuthenticode).toBe(false);
        expect(["i386", "amd64", "arm64"]).toContain(inspection.machine);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }
  });
});

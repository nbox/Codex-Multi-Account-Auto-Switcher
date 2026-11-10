import {
  DEFAULT_MAX_INGRESS_BODY_BYTES,
  ReplayableJsonBodyWriter,
  type ReplayableJsonBody,
} from "../body/replayable-json-body.js";
import { classifyWebSocketRequestTraceKind } from "../diagnostics/request-classification.js";
import type { RouterTraceRequestKind } from "../diagnostics/protocol-trace.js";

const MAX_CONTROL_MEMBER_BYTES = 64 * 1024;

interface RootMember {
  readonly key: string;
  readonly start: number;
  readonly valueStart: number;
  readonly end: number;
}

export interface PreparedWebSocketCreateBody {
  readonly body: ReplayableJsonBody;
  readonly clientMetadata: unknown;
  readonly requestKind: RouterTraceRequestKind;
  /** Witness of the emitted HTTP body order, not the incoming frame order. */
  readonly streamBeforeInput?: boolean;
}

type RootPhase = "start" | "key" | "colon" | "value" | "after-value" | "done";
type ValueMode = "string" | "nested" | "primitive";

function isWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

export class InvalidWebSocketCreateBodyError extends Error {
  public constructor(
    public readonly reason:
      | "invalid-envelope"
      | "root-key-too-large"
      | "control-member-too-large"
      | "invalid-control-member"
      | "missing-message-type"
      | "duplicate-message-type"
      | "unexpected-message-type"
      | "duplicate-client-metadata"
      | "duplicate-background"
      | "duplicate-response-anchor"
      | "incomplete-body-copy",
  ) {
    super("invalid-websocket-create-body");
  }
}

function invalidCreateBody(
  reason: InvalidWebSocketCreateBodyError["reason"] = "invalid-envelope",
): InvalidWebSocketCreateBodyError {
  return new InvalidWebSocketCreateBodyError(reason);
}

/**
 * Finds byte ranges for root object members without retaining nested payloads.
 * The source has already passed the bounded JSON body inspector, so this
 * scanner only needs the structure required to rewrite the WebSocket envelope.
 */
class RootMemberScanner {
  readonly #members: RootMember[] = [];
  #phase: RootPhase = "start";
  #offset = 0;
  #memberStart = 0;
  #valueStart = 0;
  #valueEnd = 0;
  #keyBytes: number[] = [];
  #key = "";
  #inKey = false;
  #keyEscape = false;
  #valueMode: ValueMode | undefined;
  #valueDepth = 0;
  #valueInString = false;
  #valueEscape = false;
  #lastPrimitiveByte = 0;

  write(chunk: Uint8Array): void {
    for (const byte of chunk) {
      this.#consume(byte);
      this.#offset += 1;
    }
  }

  finish(): readonly RootMember[] {
    if (this.#phase !== "done") throw invalidCreateBody();
    return this.#members;
  }

  #consume(byte: number): void {
    if (this.#phase === "done") {
      if (!isWhitespace(byte)) throw invalidCreateBody();
      return;
    }
    if (this.#phase === "start") {
      if (isWhitespace(byte)) return;
      if (byte !== 0x7b) throw invalidCreateBody();
      this.#phase = "key";
      return;
    }
    if (this.#phase === "key") {
      this.#consumeKey(byte);
      return;
    }
    if (this.#phase === "colon") {
      if (isWhitespace(byte)) return;
      if (byte !== 0x3a) throw invalidCreateBody();
      this.#phase = "value";
      return;
    }
    if (this.#phase === "value") {
      this.#consumeValue(byte);
      return;
    }
    this.#consumeAfterValue(byte);
  }

  #consumeKey(byte: number): void {
    if (!this.#inKey) {
      if (isWhitespace(byte)) return;
      if (byte === 0x7d) {
        this.#phase = "done";
        return;
      }
      if (byte !== 0x22) throw invalidCreateBody();
      this.#memberStart = this.#offset;
      this.#keyBytes = [];
      this.#keyEscape = false;
      this.#inKey = true;
      return;
    }
    if (this.#keyEscape) {
      this.#keyBytes.push(byte);
      this.#keyEscape = false;
      return;
    }
    if (byte === 0x5c) {
      this.#keyBytes.push(byte);
      this.#keyEscape = true;
      return;
    }
    if (byte !== 0x22) {
      this.#keyBytes.push(byte);
      if (this.#keyBytes.length > 8_192) throw invalidCreateBody("root-key-too-large");
      return;
    }
    try {
      this.#key = JSON.parse(`"${Buffer.from(this.#keyBytes).toString("utf8")}"`) as string;
    } catch {
      throw invalidCreateBody();
    }
    this.#inKey = false;
    this.#phase = "colon";
  }

  #consumeValue(byte: number): void {
    if (this.#valueMode === undefined) {
      if (isWhitespace(byte)) return;
      this.#valueStart = this.#offset;
      if (byte === 0x22) {
        this.#valueMode = "string";
        this.#valueInString = true;
        this.#valueEscape = false;
        return;
      }
      if (byte === 0x7b || byte === 0x5b) {
        this.#valueMode = "nested";
        this.#valueDepth = 1;
        this.#valueInString = false;
        this.#valueEscape = false;
        return;
      }
      if (byte === 0x2c || byte === 0x7d) throw invalidCreateBody();
      this.#valueMode = "primitive";
      this.#lastPrimitiveByte = this.#offset + 1;
      return;
    }
    if (this.#valueMode === "string") {
      if (this.#valueEscape) {
        this.#valueEscape = false;
        return;
      }
      if (byte === 0x5c) {
        this.#valueEscape = true;
        return;
      }
      if (byte === 0x22) {
        this.#valueEnd = this.#offset + 1;
        this.#phase = "after-value";
      }
      return;
    }
    if (this.#valueMode === "nested") {
      if (this.#valueInString) {
        if (this.#valueEscape) {
          this.#valueEscape = false;
        } else if (byte === 0x5c) {
          this.#valueEscape = true;
        } else if (byte === 0x22) {
          this.#valueInString = false;
        }
        return;
      }
      if (byte === 0x22) {
        this.#valueInString = true;
      } else if (byte === 0x7b || byte === 0x5b) {
        this.#valueDepth += 1;
      } else if (byte === 0x7d || byte === 0x5d) {
        this.#valueDepth -= 1;
        if (this.#valueDepth === 0) {
          this.#valueEnd = this.#offset + 1;
          this.#phase = "after-value";
        }
      }
      return;
    }
    if (byte === 0x2c || byte === 0x7d) {
      this.#valueEnd = this.#lastPrimitiveByte;
      this.#finishMember();
      this.#phase = byte === 0x2c ? "key" : "done";
      return;
    }
    if (!isWhitespace(byte)) this.#lastPrimitiveByte = this.#offset + 1;
  }

  #consumeAfterValue(byte: number): void {
    if (isWhitespace(byte)) return;
    if (byte !== 0x2c && byte !== 0x7d) throw invalidCreateBody();
    this.#finishMember();
    this.#phase = byte === 0x2c ? "key" : "done";
  }

  #finishMember(): void {
    this.#members.push({
      key: this.#key,
      start: this.#memberStart,
      valueStart: this.#valueStart,
      end: this.#valueEnd,
    });
    this.#key = "";
    this.#valueMode = undefined;
    this.#valueDepth = 0;
    this.#valueInString = false;
    this.#valueEscape = false;
  }
}

async function scanMembers(body: ReplayableJsonBody): Promise<readonly RootMember[]> {
  const scanner = new RootMemberScanner();
  for await (const chunk of body.open()) scanner.write(chunk);
  return scanner.finish();
}

async function readRange(
  body: ReplayableJsonBody,
  start: number,
  end: number,
): Promise<Uint8Array> {
  if (end < start || end - start > MAX_CONTROL_MEMBER_BYTES)
    throw invalidCreateBody("control-member-too-large");
  const chunks: Uint8Array[] = [];
  let offset = 0;
  for await (const chunk of body.open()) {
    const chunkEnd = offset + chunk.byteLength;
    if (chunkEnd > start && offset < end) {
      chunks.push(
        chunk.subarray(Math.max(0, start - offset), Math.min(chunk.byteLength, end - offset)),
      );
    }
    offset = chunkEnd;
    if (offset >= end) break;
  }
  return Buffer.concat(chunks);
}

async function parsedMemberValue(body: ReplayableJsonBody, member: RootMember): Promise<unknown> {
  const bytes = await readRange(body, member.valueStart, member.end);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw invalidCreateBody("invalid-control-member");
  }
}

async function writeSelectedMembers(
  source: ReplayableJsonBody,
  members: readonly RootMember[],
  writer: ReplayableJsonBodyWriter,
): Promise<void> {
  await writer.write("{");
  let memberIndex = 0;
  let memberStarted = false;
  let offset = 0;
  for await (const chunk of source.open()) {
    const chunkEnd = offset + chunk.byteLength;
    while (memberIndex < members.length) {
      const member = members[memberIndex];
      if (member === undefined || member.start >= chunkEnd) break;
      if (member.end <= offset) {
        memberIndex += 1;
        memberStarted = false;
        continue;
      }
      if (!memberStarted) {
        if (memberIndex > 0) await writer.write(",");
        memberStarted = true;
      }
      const start = Math.max(member.start, offset) - offset;
      const end = Math.min(member.end, chunkEnd) - offset;
      if (end > start) await writer.write(chunk.subarray(start, end));
      if (chunkEnd >= member.end) {
        memberIndex += 1;
        memberStarted = false;
      } else {
        break;
      }
    }
    offset = chunkEnd;
  }
  if (memberIndex !== members.length) throw invalidCreateBody("incomplete-body-copy");
  if (members.length > 0) await writer.write(",");
  await writer.write('"stream":true}');
}

/**
 * Converts a large downstream `response.create` WebSocket message to the
 * ordinary Responses HTTP body while keeping the potentially huge `input`
 * member on disk and replayable for account failover.
 */
export async function prepareWebSocketCreateBody(
  source: ReplayableJsonBody,
): Promise<PreparedWebSocketCreateBody> {
  const members = await scanMembers(source);
  const typeMembers = members.filter((member) => member.key === "type");
  const [typeMember] = typeMembers;
  if (typeMember === undefined) throw invalidCreateBody("missing-message-type");
  if (typeMembers.length > 1) throw invalidCreateBody("duplicate-message-type");
  if ((await parsedMemberValue(source, typeMember)) !== "response.create")
    throw invalidCreateBody("unexpected-message-type");
  const metadataMembers = members.filter((member) => member.key === "client_metadata");
  if (metadataMembers.length > 1) throw invalidCreateBody("duplicate-client-metadata");
  const clientMetadata =
    metadataMembers[0] === undefined
      ? undefined
      : await parsedMemberValue(source, metadataMembers[0]);
  const backgroundMembers = members.filter((member) => member.key === "background");
  if (backgroundMembers.length > 1) throw invalidCreateBody("duplicate-background");
  const background =
    backgroundMembers[0] === undefined
      ? false
      : (await parsedMemberValue(source, backgroundMembers[0])) === true;
  const anchorMembers = members.filter((member) => member.key === "previous_response_id");
  if (anchorMembers.length > 1) throw invalidCreateBody("duplicate-response-anchor");
  const retained = members.filter(
    (member) =>
      member.key !== "type" &&
      member.key !== "client_metadata" &&
      member.key !== "background" &&
      member.key !== "stream" &&
      !(member.key === "previous_response_id" && source.metadata.previousResponseId === null),
  );
  const writer = new ReplayableJsonBodyWriter({ maxBytes: DEFAULT_MAX_INGRESS_BODY_BYTES });
  try {
    await writeSelectedMembers(source, retained, writer);
    const body = await writer.finish();
    return {
      body,
      clientMetadata,
      requestKind: classifyWebSocketRequestTraceKind({ body: source, background }),
      ...(retained.some((member) => member.key === "input") ? { streamBeforeInput: false } : {}),
    };
  } catch (error) {
    await writer.abort();
    throw error;
  }
}

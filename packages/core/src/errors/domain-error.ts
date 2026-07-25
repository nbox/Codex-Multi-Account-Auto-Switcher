export type DomainErrorCode =
  | "INVALID_STATE_TRANSITION"
  | "INVALID_DOMAIN_VALUE"
  | "ENTITY_NOT_FOUND"
  | "REVISION_CONFLICT"
  | "OPERATION_ABORTED"
  | "ACCOUNT_ALREADY_EXISTS";

export class DomainError extends Error {
  public constructor(
    public readonly code: DomainErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "DomainError";
  }
}

export class InvalidStateTransitionError extends DomainError {
  public constructor(
    public readonly machine: "account-availability" | "request-lifecycle",
    public readonly from: string,
    public readonly to: string,
  ) {
    super("INVALID_STATE_TRANSITION", `${machine} cannot transition from ${from} to ${to}`);
    this.name = "InvalidStateTransitionError";
  }
}

export class EntityNotFoundError extends DomainError {
  public constructor(entityKind: string) {
    super("ENTITY_NOT_FOUND", `${entityKind} was not found`);
    this.name = "EntityNotFoundError";
  }
}

export class RevisionConflictError extends DomainError {
  public constructor(
    entityKind: string,
    public readonly expectedRevision: number,
    public readonly actualRevision: number,
  ) {
    super(
      "REVISION_CONFLICT",
      `${entityKind} revision conflict: expected ${expectedRevision}, actual ${actualRevision}`,
    );
    this.name = "RevisionConflictError";
  }
}

export class AccountAlreadyExistsError extends DomainError {
  public constructor() {
    super("ACCOUNT_ALREADY_EXISTS", "An account with this normalized identity already exists");
    this.name = "AccountAlreadyExistsError";
  }
}

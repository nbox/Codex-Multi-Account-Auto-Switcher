export interface LifecycleService {
  readonly name: string;
  start(): Promise<void> | void;
  stop(): Promise<void> | void;
}

export type LifecycleState = "idle" | "starting" | "running" | "stopping" | "stopped";

export class ServiceLifecycle {
  readonly #services: readonly LifecycleService[];
  readonly #startedServices: LifecycleService[] = [];
  #state: LifecycleState = "idle";

  constructor(services: readonly LifecycleService[]) {
    this.#services = [...services];
  }

  get state(): LifecycleState {
    return this.#state;
  }

  async start(): Promise<void> {
    if (this.#state !== "idle") {
      throw new Error(`Cannot start services from ${this.#state} state`);
    }

    this.#state = "starting";
    try {
      for (const service of this.#services) {
        await service.start();
        this.#startedServices.push(service);
      }
      this.#state = "running";
    } catch (startError: unknown) {
      const rollbackErrors = await this.#stopStartedServices();
      this.#state = "stopped";
      if (rollbackErrors.length > 0) {
        throw new AggregateError(
          [startError, ...rollbackErrors],
          "Service startup failed and rollback was incomplete",
        );
      }
      throw startError;
    }
  }

  async stop(): Promise<void> {
    if (this.#state === "idle" || this.#state === "stopped") {
      this.#state = "stopped";
      return;
    }
    if (this.#state !== "running") {
      throw new Error(`Cannot stop services from ${this.#state} state`);
    }

    this.#state = "stopping";
    const errors = await this.#stopStartedServices();
    this.#state = "stopped";
    if (errors.length > 0) {
      throw new AggregateError(errors, "One or more services failed to stop cleanly");
    }
  }

  async #stopStartedServices(): Promise<unknown[]> {
    const errors: unknown[] = [];
    for (const service of this.#startedServices.reverse()) {
      try {
        await service.stop();
      } catch (error: unknown) {
        errors.push(error);
      }
    }
    this.#startedServices.length = 0;
    return errors;
  }
}

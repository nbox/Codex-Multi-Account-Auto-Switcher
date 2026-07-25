export interface QuitEvent {
  preventDefault(): void;
}

export interface ShutdownCoordinatorOptions {
  readonly stopServices: () => Promise<void>;
  readonly exit: (code: number) => void;
  readonly reportFailure: (error: unknown) => void;
}

export type ShutdownState = "idle" | "stopping" | "stopped";

export class ShutdownCoordinator {
  readonly #options: ShutdownCoordinatorOptions;
  #state: ShutdownState = "idle";
  #shutdown: Promise<void> | undefined;

  constructor(options: ShutdownCoordinatorOptions) {
    this.#options = options;
  }

  get state(): ShutdownState {
    return this.#state;
  }

  handleBeforeQuit(event: QuitEvent): void {
    if (this.#state === "stopped") return;
    event.preventDefault();
    if (!this.#shutdown) {
      this.#state = "stopping";
      this.#shutdown = this.#run();
    }
  }

  async waitForShutdown(): Promise<void> {
    await this.#shutdown;
  }

  async #run(): Promise<void> {
    let exitCode = 0;
    try {
      await this.#options.stopServices();
    } catch (error: unknown) {
      exitCode = 1;
      this.#options.reportFailure(error);
    } finally {
      this.#state = "stopped";
      this.#options.exit(exitCode);
    }
  }
}

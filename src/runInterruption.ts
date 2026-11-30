export type RunInterruptSignal = "SIGINT" | "SIGTERM";

const runInterruptSignalNumbers: Record<RunInterruptSignal, number> = { SIGINT: 2, SIGTERM: 15 };

export class RunInterruptedError extends Error {
  readonly signal: RunInterruptSignal;

  constructor(signal: RunInterruptSignal, step?: string) {
    super(`interrupted by ${signal}${step === undefined ? "" : ` during ${step}`}`);
    this.name = "RunInterruptedError";
    this.signal = signal;
  }
}

export function interruptedRunOutcome(signal: RunInterruptSignal, step: string): string {
  return `error: interrupted by ${signal} during ${step}`;
}

export function interruptExitCode(signal: RunInterruptSignal): number {
  return 128 + runInterruptSignalNumbers[signal];
}

// A signal listener is not delivered while a synchronous child runs, but a terminal Ctrl+C
// reaches the child too, and the child's death is what the sync call reports first. A
// timeout also kills with SIGTERM; that is the gate's own timeout, never an interrupt.
export function interruptSignalOfChildError(childError: unknown): RunInterruptSignal | undefined {
  const { signal, code } = (childError ?? {}) as { signal?: unknown; code?: unknown };
  if (code === "ETIMEDOUT") return undefined;
  return signal === "SIGINT" || signal === "SIGTERM" ? signal : undefined;
}

// A listener replaces Node's default exit-on-signal, which skips every `finally`: the
// caller writes its record and exits itself. The returned remover matters when one process
// runs many pipelines (the eval harness).
export function installRunInterruptListeners(onInterrupt: (signal: RunInterruptSignal) => void): () => void {
  const signalListeners = (Object.keys(runInterruptSignalNumbers) as RunInterruptSignal[]).map(
    (signal) => [signal, () => onInterrupt(signal)] as const,
  );
  for (const [signal, listener] of signalListeners) process.once(signal, listener);
  return () => {
    for (const [signal, listener] of signalListeners) process.removeListener(signal, listener);
  };
}

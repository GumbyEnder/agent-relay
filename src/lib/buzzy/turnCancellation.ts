import { AsyncLocalStorage } from "node:async_hooks";

// A turn also starts nested completions (extraction, agents and readout). Keep
// cancellation request-scoped, just like the person's own provider key.
const turns = new AsyncLocalStorage<AbortSignal>();

export function turnSignal(signal?: AbortSignal): AbortSignal | undefined {
  const current = turns.getStore();
  return signal && current && signal !== current ? AbortSignal.any([signal, current]) : signal ?? current;
}

export function throwIfTurnAborted(): void {
  turns.getStore()?.throwIfAborted();
}

export function withTurnSignal<T>(signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  const combined = turnSignal(signal);
  combined?.throwIfAborted();
  return combined ? turns.run(combined, run) : run();
}

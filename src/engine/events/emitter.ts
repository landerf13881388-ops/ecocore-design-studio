export type Listener<T> = (event: T) => void;

/**
 * Minimal synchronous event emitter.
 *
 * `emit` iterates a copy of the listener set, so a listener may safely
 * unsubscribe itself (or subscribe another) while being notified.
 *
 * A throwing listener never starves the listeners after it: every subscriber is
 * notified first, and only then is the failure rethrown — the original error
 * when exactly one listener threw, an `AggregateError` when several did.
 */
export class Emitter<T> {
  private readonly listeners = new Set<Listener<T>>();

  subscribe(listener: Listener<T>): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: T): void {
    const errors: unknown[] = [];
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) {
      throw new AggregateError(errors, 'One or more event listeners threw');
    }
  }

  get size(): number {
    return this.listeners.size;
  }

  clear(): void {
    this.listeners.clear();
  }
}

/**
 * Serialises async work per key (e.g. per user). Billing operations span an `await` on the
 * payment gateway, so without this two concurrent requests could both pass a precondition
 * check (e.g. "no active subscription") and both charge the card.
 *
 * This is sufficient for a single process. A multi-instance deployment would use a database
 * row lock (SELECT … FOR UPDATE) or an advisory lock instead — see DECISIONS.md.
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(fn);
    const tail = result.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}

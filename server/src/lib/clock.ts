/**
 * All business logic reads time through a Clock so that billing cycles can be simulated
 * ("time travel") and tests are deterministic. Nothing in services calls `new Date()` directly.
 */
export interface Clock {
  now(): Date;
  advanceBy(ms: number): void;
  advanceTo(date: Date): void;
  reset(): void;
}

export interface OffsetStore {
  getOffsetMs(): number;
  setOffsetMs(ms: number): void;
}

/** Real wall-clock time plus a persisted offset. Used by the running app. */
export class SimulatedClock implements Clock {
  constructor(private readonly store: OffsetStore) {}

  now(): Date {
    return new Date(Date.now() + this.store.getOffsetMs());
  }

  advanceBy(ms: number): void {
    if (ms < 0) throw new Error('Clock cannot move backwards');
    this.store.setOffsetMs(this.store.getOffsetMs() + ms);
  }

  advanceTo(date: Date): void {
    const delta = date.getTime() - this.now().getTime();
    if (delta > 0) this.advanceBy(delta);
  }

  reset(): void {
    this.store.setOffsetMs(0);
  }
}

/** Fully controlled clock for tests. */
export class ManualClock implements Clock {
  private current: Date;

  /**
   * @param tickMs advance this much on every read, to mimic real time passing between calls
   *               (catches code that reads the clock twice and expects the same instant)
   */
  constructor(
    private readonly start: Date,
    private readonly tickMs = 0,
  ) {
    this.current = new Date(start);
  }

  now(): Date {
    const value = new Date(this.current);
    if (this.tickMs) this.current = new Date(this.current.getTime() + this.tickMs);
    return value;
  }

  advanceBy(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }

  advanceTo(date: Date): void {
    if (date > this.current) this.current = new Date(date);
  }

  reset(): void {
    this.current = new Date(this.start);
  }
}

export const DAY_MS = 24 * 60 * 60 * 1000;

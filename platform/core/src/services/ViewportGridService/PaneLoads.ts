import type { PaneLoadState } from '../../types/ViewportGridType';

export type LoadOutcome = 'loaded' | 'failed' | 'aborted';

type LoadEntry = {
  controller: AbortController;
  progress?: number;
  promise: Promise<LoadOutcome>;
};

/**
 * The fraction of a load progress: a number, `{ fraction }`, or the
 * `{ loaded, total }` of the display set service. Undefined when unknown.
 */
function toFraction(progress: unknown): number | undefined {
  let value: unknown = progress;
  if (progress && typeof progress === 'object') {
    const { fraction, loaded, total } = progress as {
      fraction?: unknown;
      loaded?: unknown;
      total?: unknown;
    };
    value =
      typeof fraction === 'number'
        ? fraction
        : typeof loaded === 'number' && typeof total === 'number' && total > 0
          ? loaded / total
          : undefined;
  }
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : undefined;
}

/** Whether a row has its data. It can say so after it left the catalog. */
export function isRowReady(row: AppTypes.DisplaySet | undefined): boolean {
  return !!row && (typeof row.load !== 'function' || row.isLoaded === true);
}

/**
 * One consumer of DisplaySetService per pending display set in the grid.
 * Panes can join or leave in any order. Releasing the last pane cancels only
 * the grid's subscription. Other consumers of the same data are independent.
 */
export default class PaneLoads {
  private readonly pending = new Map<string, LoadEntry>();
  private readonly failures = new Map<string, Error>();

  constructor(
    private readonly catalog: () => AppTypes.DisplaySetService,
    private readonly changed: () => void,
    private readonly settled: (displaySetId: string, loaded: boolean) => void
  ) {}

  isReady(id: string): boolean {
    return isRowReady(this.catalog()?.getDisplaySetByUID(id));
  }

  errorFor(id: string): Error | undefined {
    return this.failures.get(id);
  }

  forgetFailure(id: string): void {
    this.failures.delete(id);
  }

  statusFor(ids: string[]): Omit<PaneLoadState, 'viewportId'> | undefined {
    const failed = ids.find(id => this.failures.has(id));
    if (failed) {
      return {
        displaySetId: failed,
        status: 'failed',
        error: { message: this.failures.get(failed).message },
      };
    }
    const loading = ids.find(id => this.pending.has(id));
    if (loading) {
      const { progress } = this.pending.get(loading);
      return {
        displaySetId: loading,
        status: 'loading',
        ...(progress === undefined ? {} : { progress }),
      };
    }
  }

  reconcile(needed: ReadonlySet<string>): void {
    for (const [id, entry] of this.pending) {
      if (!needed.has(id)) {
        this.pending.delete(id);
        entry.controller.abort();
      }
    }
    for (const id of needed) {
      if (
        !this.pending.has(id) &&
        !this.failures.has(id) &&
        this.catalog()?.getDisplaySetByUID(id)
      ) {
        this.start(id);
      }
    }
  }

  reset(): void {
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    this.failures.clear();
    entries.forEach(entry => entry.controller.abort());
  }

  async waitFor(id: string): Promise<LoadOutcome> {
    const entry = this.pending.get(id);
    if (entry) {
      return entry.promise;
    }
    if (this.failures.has(id)) {
      return 'failed';
    }
    return this.isReady(id) ? 'loaded' : 'aborted';
  }

  private start(id: string): void {
    const controller = new AbortController();
    const { signal } = controller;
    const entry: LoadEntry = {
      controller,
      // Defer calling the handler until the entire layout has been committed.
      promise: Promise.resolve().then(() => this.load(id, entry)),
    };
    this.pending.set(id, entry);
    entry.promise.then(outcome => {
      // Late completion must not remount a new request with the same id.
      if (signal.aborted || this.pending.get(id) !== entry) {
        return;
      }
      this.pending.delete(id);
      this.settled(id, outcome === 'loaded');
    });
  }

  private async load(id: string, entry: LoadEntry): Promise<LoadOutcome> {
    const { signal } = entry.controller;
    if (signal.aborted) {
      return 'aborted';
    }
    const aborted = new Promise<void>(resolve => {
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    try {
      await Promise.race([
        this.catalog().load(id, {
          signal,
          onProgress: progress => {
            if (this.pending.get(id) !== entry) {
              return;
            }
            const fraction = toFraction(progress);
            if (fraction !== undefined && fraction !== entry.progress) {
              entry.progress = fraction;
              this.changed();
            }
          },
        }),
        aborted,
      ]);
      if (signal.aborted) {
        return 'aborted';
      }
      if (!this.isReady(id)) {
        throw new Error(`The loader for ${id} finished without providing its data`);
      }
      return 'loaded';
    } catch (error) {
      if (signal.aborted) {
        return 'aborted';
      }
      console.warn(`ViewportGridService: loading ${id} failed`, error);
      this.failures.set(id, error instanceof Error ? error : new Error(String(error)));
      return 'failed';
    }
  }
}

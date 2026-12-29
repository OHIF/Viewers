import type { DisplaySet, DisplaySetLoadProgress } from '../../types';

/**
 * An error with the name `AbortError`, as `fetch` and `AbortSignal` give.
 */
export function createAbortError(message = 'The load was cancelled.'): Error {
  if (typeof DOMException === 'function') {
    return new DOMException(message, 'AbortError');
  }
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/** Why a signal was aborted: its reason, else an `AbortError`. */
function abortReasonOf(signal: AbortSignal): unknown {
  return signal.reason !== undefined
    ? signal.reason
    : createAbortError('The display set load was cancelled.');
}

/** What one caller of a load gave, and how to answer it. */
type Waiter = {
  resolve: (displaySet: DisplaySet) => void;
  reject: (reason: unknown) => void;
  onProgress?: (progress: DisplaySetLoadProgress) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};

/** One load in flight: the display set, its controller and its callers. */
type Entry = {
  displaySet: DisplaySet;
  controller: AbortController;
  waiters: Set<Waiter>;
  lastProgress?: DisplaySetLoadProgress;
};

/** What a caller of {@link DisplaySetLoads.load} passes. */
export type DisplaySetLoadRequest = {
  signal?: AbortSignal;
  onProgress?: (progress: DisplaySetLoadProgress) => void;
};

/** Starts the load of a display set, with the signal and progress of all callers. */
export type StartDisplaySetLoad = (options: {
  signal: AbortSignal;
  onProgress: (progress: DisplaySetLoadProgress) => void;
}) => unknown;

/**
 * The loads of the display sets of one catalog. At most one load runs for a
 * display set at a time, and every caller that asks while it runs waits for
 * that same load:
 *
 * - each caller gets every progress report from the time it asks, and the
 *   last report before that;
 * - a caller whose signal aborts gets its signal's reason at once; the load
 *   goes on while another caller waits, and is aborted when none is left;
 * - when the load fails, every caller gets the error, and the next call starts
 *   a new load: a failure is not kept;
 * - {@link abort} and {@link abortAll} end a load for the catalog: when its
 *   display set leaves the catalog, or the viewer session ends. A load that
 *   ends after that reports to no one.
 *
 * A load that finished is not kept either. The `load` of the display set
 * decides itself whether there is work left the next time.
 */
export class DisplaySetLoads {
  private readonly entries = new Map<string, Entry>();

  /** Whether a load of the display set runs. */
  public isLoading(displaySetId: string): boolean {
    return this.entries.has(displaySetId);
  }

  /**
   * Joins the load of the display set, or starts it with `start`.
   *
   * @returns resolves with the display set when the load ends; rejects with
   *   the error of the load, or with the reason of an abort.
   */
  public load(
    displaySetId: string,
    displaySet: DisplaySet,
    { signal, onProgress }: DisplaySetLoadRequest,
    start: StartDisplaySetLoad
  ): Promise<DisplaySet> {
    if (signal?.aborted) {
      return Promise.reject(abortReasonOf(signal));
    }
    let entry = this.entries.get(displaySetId);
    if (entry && entry.displaySet !== displaySet) {
      // Another object took the id: its load is not the load of this one.
      this.abort(displaySetId, createAbortError(`The display set "${displaySetId}" changed.`));
      entry = undefined;
    }
    entry ??= this.start(displaySetId, displaySet, start);
    return this.join(displaySetId, entry, signal, onProgress);
  }

  /** Ends the load of a display set: its callers get `reason`. */
  public abort(displaySetId: string, reason: unknown): void {
    const entry = this.entries.get(displaySetId);
    if (!entry) {
      return;
    }
    this.entries.delete(displaySetId);
    entry.controller.abort(reason);
    this.settle(entry, waiter => waiter.reject(reason));
  }

  /** Ends every load: the session is over. */
  public abortAll(reason: unknown): void {
    for (const displaySetId of [...this.entries.keys()]) {
      this.abort(displaySetId, reason);
    }
  }

  private start(displaySetId: string, displaySet: DisplaySet, start: StartDisplaySetLoad): Entry {
    const entry: Entry = {
      displaySet,
      controller: new AbortController(),
      waiters: new Set(),
    };
    this.entries.set(displaySetId, entry);

    let running: Promise<unknown>;
    try {
      running = Promise.resolve(
        start({
          signal: entry.controller.signal,
          onProgress: progress => this.progress(displaySetId, entry, progress),
        })
      );
    } catch (error) {
      running = Promise.reject(error);
    }
    running.then(
      () => this.finish(displaySetId, entry, waiter => waiter.resolve(displaySet)),
      error => this.finish(displaySetId, entry, waiter => waiter.reject(error))
    );
    return entry;
  }

  private join(
    displaySetId: string,
    entry: Entry,
    signal: AbortSignal | undefined,
    onProgress: ((progress: DisplaySetLoadProgress) => void) | undefined
  ): Promise<DisplaySet> {
    return new Promise<DisplaySet>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, onProgress, signal };
      entry.waiters.add(waiter);
      if (signal) {
        waiter.onAbort = () => this.leave(displaySetId, entry, waiter, abortReasonOf(signal));
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      if (onProgress && entry.lastProgress) {
        const { lastProgress } = entry;
        // Later than the call, as every other report.
        Promise.resolve().then(() => {
          if (entry.waiters.has(waiter)) {
            report(waiter, lastProgress);
          }
        });
      }
    });
  }

  /** A caller gave up: answer it, and end the load when no caller is left. */
  private leave(displaySetId: string, entry: Entry, waiter: Waiter, reason: unknown): void {
    if (!entry.waiters.delete(waiter)) {
      return;
    }
    waiter.signal?.removeEventListener('abort', waiter.onAbort);
    waiter.reject(reason);
    if (!entry.waiters.size && this.entries.get(displaySetId) === entry) {
      this.entries.delete(displaySetId);
      entry.controller.abort(reason);
    }
  }

  private progress(displaySetId: string, entry: Entry, progress: DisplaySetLoadProgress): void {
    if (this.entries.get(displaySetId) !== entry) {
      return;
    }
    entry.lastProgress = progress;
    for (const waiter of entry.waiters) {
      report(waiter, progress);
    }
  }

  /** The load ended: answer its callers, unless the catalog ended it before. */
  private finish(displaySetId: string, entry: Entry, answer: (waiter: Waiter) => void): void {
    if (this.entries.get(displaySetId) !== entry) {
      return;
    }
    this.entries.delete(displaySetId);
    this.settle(entry, answer);
  }

  private settle(entry: Entry, answer: (waiter: Waiter) => void): void {
    const waiters = [...entry.waiters];
    entry.waiters.clear();
    for (const waiter of waiters) {
      waiter.signal?.removeEventListener('abort', waiter.onAbort);
      answer(waiter);
    }
  }
}

/** A progress callback that throws must not stop the load or the other callers. */
function report(waiter: Waiter, progress: DisplaySetLoadProgress): void {
  try {
    waiter.onProgress?.(progress);
  } catch (error) {
    console.error('DisplaySetService: a load progress callback failed', error);
  }
}

/** Throws the reason of an aborted signal. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason ?? createAbortError();
  }
}

/**
 * Settles with `promise`, or rejects with the reason of `signal` as soon as it
 * aborts. The work behind `promise` goes on; its result is dropped.
 */
export function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    // A source may abort the signal while creating its promise. Observe any
    // eventual rejection even if the caller has already stopped waiting.
    promise.catch(() => undefined);
    return Promise.reject(signal.reason ?? createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? createAbortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

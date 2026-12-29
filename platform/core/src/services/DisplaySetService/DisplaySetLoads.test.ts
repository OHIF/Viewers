import { createAbortError, DisplaySetLoads } from './DisplaySetLoads';

const displaySet = { displaySetInstanceUID: 'ds-1' } as never;

const deferred = () => {
  let resolve: (value?: unknown) => void;
  let reject: (reason: unknown) => void;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
};

describe('DisplaySetLoads', () => {
  it('makes an AbortError', () => {
    expect(createAbortError('stopped')).toMatchObject({ name: 'AbortError', message: 'stopped' });
  });

  it('reports a load while it runs, and not after it ends', async () => {
    const loads = new DisplaySetLoads();
    const pending = deferred();
    const loading = loads.load('ds-1', displaySet, {}, () => pending.promise);
    expect(loads.isLoading('ds-1')).toBe(true);
    pending.resolve();
    await expect(loading).resolves.toBe(displaySet);
    expect(loads.isLoading('ds-1')).toBe(false);
  });

  it('accepts a start that returns no promise', async () => {
    const loads = new DisplaySetLoads();
    await expect(loads.load('ds-1', displaySet, {}, () => undefined)).resolves.toBe(displaySet);
  });

  it('keeps reporting to the other callers when a progress callback throws', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const loads = new DisplaySetLoads();
    const pending = deferred();
    let report;
    const start = jest.fn(({ onProgress }) => {
      report = onProgress;
      return pending.promise;
    });
    const quiet = jest.fn();
    const first = loads.load(
      'ds-1',
      displaySet,
      {
        onProgress: () => {
          throw new Error('bad callback');
        },
      },
      start
    );
    const second = loads.load('ds-1', displaySet, { onProgress: quiet }, start);
    report({ loaded: 1 });
    pending.resolve();

    await Promise.all([first, second]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(quiet).toHaveBeenCalledWith({ loaded: 1 });
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it('ends a load with a reason: its callers get the reason and its signal aborts', async () => {
    const loads = new DisplaySetLoads();
    let signal: AbortSignal;
    const loading = loads.load('ds-1', displaySet, {}, options => {
      signal = options.signal;
      return new Promise(() => undefined);
    });
    const reason = createAbortError('removed');
    loads.abort('ds-1', reason);

    await expect(loading).rejects.toBe(reason);
    expect(signal.aborted).toBe(true);
    expect(loads.isLoading('ds-1')).toBe(false);
  });

  it('ends every load at once', async () => {
    const loads = new DisplaySetLoads();
    const never = () => new Promise(() => undefined);
    const a = loads.load('ds-1', displaySet, {}, never);
    const b = loads.load('ds-2', { displaySetInstanceUID: 'ds-2' } as never, {}, never);
    loads.abortAll(createAbortError('session ended'));
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    await expect(b).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not join the load of another object under the same id', async () => {
    const loads = new DisplaySetLoads();
    const old = loads.load('ds-1', displaySet, {}, () => new Promise(() => undefined));
    const replacement = { displaySetInstanceUID: 'ds-1' } as never;
    const fresh = loads.load('ds-1', replacement, {}, () => Promise.resolve());

    await expect(old).rejects.toMatchObject({ name: 'AbortError' });
    await expect(fresh).resolves.toBe(replacement);
  });

  it('uses the reason of the signal of a caller that gives up', async () => {
    const loads = new DisplaySetLoads();
    const controller = new AbortController();
    const loading = loads.load('ds-1', displaySet, { signal: controller.signal }, () => {
      return new Promise(() => undefined);
    });
    const reason = new Error('the pane closed');
    controller.abort(reason);
    await expect(loading).rejects.toBe(reason);
  });
});

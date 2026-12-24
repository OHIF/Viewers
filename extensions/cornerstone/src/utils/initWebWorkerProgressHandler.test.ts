import { eventTarget, EVENTS } from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';
import { initializeWebWorkerProgressHandler } from './initWebWorkerProgressHandler';

jest.mock('@cornerstonejs/core', () => ({
  eventTarget: {
    addEventListener: jest.fn(),
  },
  EVENTS: {
    WEB_WORKER_PROGRESS: 'WEB_WORKER_PROGRESS',
  },
}));

jest.mock('@cornerstonejs/tools', () => ({
  Enums: {
    WorkerTypes: {
      COMPUTE_STATISTICS: 'Computing Statistics',
      POLYSEG_LABELMAP_TO_SURFACE: 'Converting Labelmap to Surface',
      POLYSEG_CONTOUR_TO_SURFACE: 'Converting Contour to Surface',
      SURFACE_CLIPPING: 'Clipping Surfaces',
    },
  },
}));

describe('initializeWebWorkerProgressHandler', () => {
  const mockUINotificationService = {
    show: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockUINotificationService.show.mockReset();
    jest.spyOn(console, 'error').mockImplementation();
    jest.spyOn(console, 'debug').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('should register event listener for WEB_WORKER_PROGRESS', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    expect(eventTarget.addEventListener).toHaveBeenCalledWith(
      EVENTS.WEB_WORKER_PROGRESS,
      expect.any(Function)
    );
  });

  it('should skip notifications for COMPUTE_STATISTICS worker type', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 0,
      type: cornerstoneTools.Enums.WorkerTypes.COMPUTE_STATISTICS,
      id: 'test-id',
    };

    eventHandler({ detail });

    expect(mockUINotificationService.show).not.toHaveBeenCalled();
  });

  it('should show notification when progress is 0 for new task', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 0,
      type: 'TEST_WORKER',
      id: 'test-id',
    };

    eventHandler({ detail });

    expect(mockUINotificationService.show).toHaveBeenCalledWith({
      id: 'worker-task-test_worker',
      title: 'TEST_WORKER',
      message: 'Computing...',
      autoClose: false,
      allowDuplicates: false,
      deduplicationInterval: 60000,
      promise: expect.any(Promise),
      promiseMessages: {
        loading: 'Computing...',
        success: 'Completed successfully',
        error: expect.any(Function),
      },
    });

    const { promiseMessages } = mockUINotificationService.show.mock.calls[0][0];
    expect(promiseMessages.error('Detailed failure')).toBe('Detailed failure');
    expect(promiseMessages.error(new Error('Error object failure'))).toBe('Error object failure');
    expect(promiseMessages.error(undefined)).toBe('Web Worker failed');
  });

  it('should not show duplicate notification for same task type', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 0,
      type: 'TEST_WORKER',
      id: 'test-id-1',
    };

    eventHandler({ detail });
    eventHandler({ detail: { ...detail, id: 'test-id-2' } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);
    expect(console.debug).toHaveBeenCalledWith(
      'Already tracking a "TEST_WORKER" task, skipping duplicate notification'
    );
  });

  it('should resolve promise when progress is 100', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    const startDetail = {
      progress: 0,
      type: 'TEST_WORKER',
      id: 'test-id',
    };

    eventHandler({ detail: startDetail });

    const completeDetail = {
      progress: 100,
      type: 'TEST_WORKER',
      id: 'test-id',
    };

    eventHandler({ detail: completeDetail });

    expect(console.debug).toHaveBeenCalledWith('Worker task "TEST_WORKER" completed successfully');
  });

  it('should handle completion for non-tracked task gracefully', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 100,
      type: 'UNKNOWN_WORKER',
      id: 'test-id',
    };

    eventHandler({ detail });

    expect(console.debug).not.toHaveBeenCalledWith(
      'Worker task "UNKNOWN_WORKER" completed successfully'
    );
  });

  it('should normalize task keys correctly', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 0,
      type: 'Test Worker Type',
      id: 'test-id',
    };

    eventHandler({ detail });

    expect(mockUINotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'worker-task-test-worker-type',
      })
    );
  });

  it('should handle error when setting active worker task', () => {
    jest.spyOn(global, 'Promise').mockImplementationOnce(() => {
      throw new Error('Promise creation failed');
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 0,
      type: 'TEST_WORKER',
      id: 'test-id',
    };

    expect(() => eventHandler({ detail })).not.toThrow();
    expect(console.error).toHaveBeenCalledWith(
      'Error in web worker progress handler for type "TEST_WORKER":',
      expect.any(Error)
    );

    jest.restoreAllMocks();
  });

  it('should handle error when showing notification', () => {
    mockUINotificationService.show.mockImplementationOnce(() => {
      throw new Error('Notification service failed');
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 0,
      type: 'TEST_WORKER',
      id: 'test-id',
    };

    expect(() => eventHandler({ detail })).not.toThrow();
    expect(console.error).toHaveBeenCalledWith(
      'Error showing web worker notification for type "TEST_WORKER":',
      expect.any(Error)
    );
  });

  it('should handle missing detail object', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    expect(() => eventHandler({})).not.toThrow();
    expect(console.error).toHaveBeenCalledWith(
      'Error in web worker progress handler for type "undefined":',
      expect.any(Error)
    );
  });

  it('should handle undefined detail', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    expect(() => eventHandler({ detail: undefined })).not.toThrow();
    expect(console.error).toHaveBeenCalledWith(
      'Error in web worker progress handler for type "undefined":',
      expect.any(Error)
    );
  });

  it('should handle cleanup error gracefully', () => {
    const mockMap = new Map();
    mockMap.delete = jest.fn(() => {
      throw new Error('Delete failed');
    });

    jest.spyOn(global, 'Map').mockImplementationOnce(() => mockMap);

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 0,
      type: 'TEST_WORKER',
      id: 'test-id',
    };

    mockUINotificationService.show.mockImplementationOnce(() => {
      throw new Error('Notification failed');
    });

    expect(() => eventHandler({ detail })).not.toThrow();
    expect(console.error).toHaveBeenCalledWith(
      'Error cleaning up active worker task for type "TEST_WORKER":',
      expect.any(Error)
    );

    jest.restoreAllMocks();
  });

  it('should handle fractional and object intermediate progress values without breaking tracking', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 50, type, id: 1 } });
    eventHandler({ detail: { progress: { progress: 0.5 }, type, id: 1 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    let settled = false;
    promises[0].then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);

    eventHandler({ detail: { progress: 100, type, id: 1 } });

    await expect(promises[0]).resolves.toEqual({ progress: 100, type });
    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);
  });

  it('should handle multiple different worker types simultaneously', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    const detail1 = {
      progress: 0,
      type: 'WORKER_TYPE_1',
      id: 'test-id-1',
    };

    const detail2 = {
      progress: 0,
      type: 'WORKER_TYPE_2',
      id: 'test-id-2',
    };

    eventHandler({ detail: detail1 });
    eventHandler({ detail: detail2 });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(mockUINotificationService.show).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        id: 'worker-task-worker_type_1',
        title: 'WORKER_TYPE_1',
      })
    );
    expect(mockUINotificationService.show).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        id: 'worker-task-worker_type_2',
        title: 'WORKER_TYPE_2',
      })
    );
  });

  it('should complete multiple worker types independently', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    eventHandler({ detail: { progress: 0, type: 'WORKER_1', id: 'id-1' } });
    eventHandler({ detail: { progress: 0, type: 'WORKER_2', id: 'id-2' } });
    eventHandler({ detail: { progress: 100, type: 'WORKER_1', id: 'id-1' } });

    expect(console.debug).toHaveBeenCalledWith('Worker task "WORKER_1" completed successfully');

    eventHandler({ detail: { progress: 100, type: 'WORKER_2', id: 'id-2' } });

    expect(console.debug).toHaveBeenCalledWith('Worker task "WORKER_2" completed successfully');
  });

  it('should handle special characters in worker type names', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 0,
      type: 'Test-Worker_Type@123',
      id: 'test-id',
    };

    eventHandler({ detail });

    expect(mockUINotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'worker-task-test-worker_type@123',
      })
    );
  });

  it('should handle empty worker type', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const detail = {
      progress: 0,
      type: '',
      id: 'test-id',
    };

    eventHandler({ detail });

    expect(mockUINotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'worker-task-',
        title: '',
      })
    );
  });

  it('should only show one notification for sequential task cycles within the deduplication interval', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    jest.advanceTimersByTime(1000);

    eventHandler({ detail: { progress: 0, type, id: 2 } });
    eventHandler({ detail: { progress: 100, type, id: 2 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);
    expect(console.debug).toHaveBeenCalledWith(
      `Skipping duplicate notification for "${type}" task within deduplication interval`
    );
  });

  it('should anchor the deduplication cooldown to task completion for a task longer than 60 seconds', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    jest.advanceTimersByTime(90000);
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(10000);
    eventHandler({ detail: { progress: 0, type, id: 2 } });
    eventHandler({ detail: { progress: 100, type, id: 2 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);
  });

  it('should show a new notification after the deduplication interval elapses', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(60000);

    eventHandler({ detail: { progress: 0, type, id: 2 } });
    eventHandler({ detail: { progress: 100, type, id: 2 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
  });

  it('should keep the notification active until concurrent contour-to-surface tasks complete', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_CONTOUR_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 0, type, id: 2 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    let settled = false;
    promises[0].then(() => {
      settled = true;
    });

    eventHandler({ detail: { progress: 100, type, id: 1 } });

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);
    expect(console.debug).not.toHaveBeenCalledWith(`Worker task "${type}" completed successfully`);

    eventHandler({ detail: { progress: 100, type, id: 2 } });

    await expect(promises[0]).resolves.toEqual({ progress: 100, type });
    expect(console.debug).toHaveBeenCalledWith(`Worker task "${type}" completed successfully`);
  });

  it('should ignore duplicate completions for concurrent contour-to-surface tasks', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_CONTOUR_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 0, type, id: 2 } });
    eventHandler({ detail: { progress: 5, type, id: 1 } });

    // Segment 1 emits a WASM completion followed by the wrapper's duplicate 100.
    eventHandler({ detail: { progress: 100, type, id: 1 } });
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    let settled = false;
    promises[0].then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);
    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);
    expect(console.debug).not.toHaveBeenCalledWith(`Worker task "${type}" completed successfully`);

    // Segment 2 emits its own duplicate pair; completion happens on the first.
    eventHandler({ detail: { progress: 100, type, id: 2 } });
    eventHandler({ detail: { progress: 100, type, id: 2 } });

    await expect(promises[0]).resolves.toEqual({ progress: 100, type });
    expect(console.debug).toHaveBeenCalledWith(`Worker task "${type}" completed successfully`);
  });

  it('should keep live tracking when the sibling error notification throws', async () => {
    const promises: Promise<unknown>[] = [];
    const toastError = new Error('Error notification failed');
    mockUINotificationService.show
      .mockImplementationOnce(({ promise }) => {
        promises.push(promise);
      })
      .mockImplementationOnce(() => {
        throw toastError;
      });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_CONTOUR_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 0, type, id: 2 } });

    const workerError = 'The 3D surface of segment 1 failed (300 MiB).';
    expect(() =>
      eventHandler({ detail: { progress: 100, type, id: 1, error: workerError } })
    ).not.toThrow();

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledWith(
      `Error showing web worker error notification for type "${type}":`,
      toastError
    );

    let settled = false;
    promises[0].then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);

    eventHandler({ detail: { progress: 100, type, id: 2 } });

    await expect(promises[0]).rejects.toBe(workerError);
    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(console.debug).toHaveBeenCalledWith(`Worker task "${type}" failed`, workerError);
    expect(console.debug).not.toHaveBeenCalledWith(`Worker task "${type}" completed successfully`);
  });

  it('should reject the notification promise when a notified task reports a string error', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;
    const workerError = 'The 3D surface of segment 1 failed (12 MiB).';

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 100, type, id: 1, error: workerError } });

    await expect(promises[0]).rejects.toBe(workerError);
    expect(console.debug).toHaveBeenCalledWith(`Worker task "${type}" failed`, workerError);
    expect(console.debug).not.toHaveBeenCalledWith(`Worker task "${type}" completed successfully`);
  });

  it('should surface a worker error reported at progress 100 within the deduplication interval', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;
    const normalizedKey = 'worker-task-converting-labelmap-to-surface';

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    jest.advanceTimersByTime(1000);

    eventHandler({ detail: { progress: 0, type, id: 2 } });
    const workerError = 'The 3D surface of segment 2 failed (12 MiB).';
    eventHandler({ detail: { progress: 100, type, id: 2, error: workerError } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(mockUINotificationService.show).toHaveBeenNthCalledWith(2, {
      id: `${normalizedKey}-error`,
      title: type,
      message: workerError,
      type: 'error',
      allowDuplicates: false,
      deduplicationInterval: 60000,
    });
  });

  it('should surface an oversize segment error reported at progress 100 without a start event', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;
    const normalizedKey = 'worker-task-converting-labelmap-to-surface';
    const workerError = 'Segment 3 is too large for a 3D surface (4096 MiB, limit 2048 MiB).';

    eventHandler({ detail: { progress: 100, type, id: 3, error: workerError } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);
    expect(mockUINotificationService.show).toHaveBeenCalledWith({
      id: `${normalizedKey}-error`,
      title: type,
      message: workerError,
      type: 'error',
      allowDuplicates: false,
      deduplicationInterval: 60000,
    });
  });

  it('should surface a concurrent sibling error immediately without aborting the remaining task', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_CONTOUR_TO_SURFACE;
    const normalizedKey = 'worker-task-converting-contour-to-surface';

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 0, type, id: 2 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    const workerError = 'The 3D surface of segment 1 failed (300 MiB).';
    eventHandler({ detail: { progress: 100, type, id: 1, error: workerError } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(mockUINotificationService.show).toHaveBeenNthCalledWith(2, {
      id: `${normalizedKey}-error`,
      title: type,
      message: workerError,
      type: 'error',
      allowDuplicates: false,
      deduplicationInterval: 60000,
    });

    let settled = false;
    promises[0].then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);

    eventHandler({ detail: { progress: 100, type, id: 2 } });

    await expect(promises[0]).rejects.toBe(workerError);
    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(console.debug).toHaveBeenCalledWith(`Worker task "${type}" failed`, workerError);
    expect(console.debug).not.toHaveBeenCalledWith(`Worker task "${type}" completed successfully`);
  });

  it('should reject aggregate promise when a concurrent id-less sibling fails before the last succeeds', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementation(({ promise }) => {
      if (promise) {
        promises.push(promise);
      }
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.SURFACE_CLIPPING;
    const workerError = 'Surface clipping sibling failed';

    eventHandler({ detail: { progress: 0, type } });
    eventHandler({ detail: { progress: 0, type } });

    eventHandler({ detail: { progress: 100, type, error: workerError } });

    let settled = false;
    promises[0].then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);
    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);

    eventHandler({ detail: { progress: 100, type } });

    await expect(promises[0]).rejects.toBe(workerError);
    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(console.debug).not.toHaveBeenCalledWith(`Worker task "${type}" completed successfully`);
  });

  it('should not emit a duplicate error toast when concurrent cooldown-suppressed tasks finish after a sibling failure', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_CONTOUR_TO_SURFACE;

    // Complete an initial task to start the 60s cooldown.
    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    jest.advanceTimersByTime(1000);

    // Start two concurrent tasks during cooldown (no progress toast created).
    eventHandler({ detail: { progress: 0, type, id: 2 } });
    eventHandler({ detail: { progress: 0, type, id: 3 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    const siblingError = 'Segment 2 failed during cooldown';
    eventHandler({ detail: { progress: 100, type, id: 2, error: siblingError } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);

    // Final sibling completes cleanly; no duplicate error toast should be emitted.
    eventHandler({ detail: { progress: 100, type, id: 3 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
  });

  it('should recover cleanly for subsequent task groups after a concurrent sibling failure', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementation(({ promise }) => {
      if (promise) {
        promises.push(promise);
      }
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_CONTOUR_TO_SURFACE;
    const siblingError = 'Segment 1 failed';

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 0, type, id: 2 } });
    eventHandler({ detail: { progress: 100, type, id: 1, error: siblingError } });
    eventHandler({ detail: { progress: 100, type, id: 2 } });

    await expect(promises[0]).rejects.toBe(siblingError);

    jest.advanceTimersByTime(60000);

    eventHandler({ detail: { progress: 0, type, id: 3 } });
    eventHandler({ detail: { progress: 100, type, id: 3 } });

    expect(promises).toHaveLength(2);
    await expect(promises[1]).resolves.toEqual({ progress: 100, type });
  });

  it('should preserve the first sibling failure when multiple siblings fail before a clean final completion', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementation(({ promise }) => {
      if (promise) {
        promises.push(promise);
      }
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_CONTOUR_TO_SURFACE;
    const firstError = 'First sibling error';
    const secondError = 'Second sibling error';

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 0, type, id: 2 } });
    eventHandler({ detail: { progress: 0, type, id: 3 } });

    eventHandler({ detail: { progress: 100, type, id: 1, error: firstError } });
    eventHandler({ detail: { progress: 100, type, id: 2, error: secondError } });
    eventHandler({ detail: { progress: 100, type, id: 3 } });

    await expect(promises[0]).rejects.toBe(firstError);
  });

  it('should reject with the final task error when the final task also fails after a sibling error', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementation(({ promise }) => {
      if (promise) {
        promises.push(promise);
      }
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_CONTOUR_TO_SURFACE;
    const firstError = 'First sibling error';
    const finalError = 'Final task error';

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 0, type, id: 2 } });

    eventHandler({ detail: { progress: 100, type, id: 1, error: firstError } });
    eventHandler({ detail: { progress: 100, type, id: 2, error: finalError } });

    await expect(promises[0]).rejects.toBe(finalError);
  });

  it('should keep the notification pending for concurrent id-less surface clipping tasks until all complete', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.SURFACE_CLIPPING;

    eventHandler({ detail: { progress: 0, type, id: undefined } });
    eventHandler({ detail: { progress: 0, type, id: undefined } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    let settled = false;
    promises[0].then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    eventHandler({ detail: { progress: 100, type, id: undefined } });

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);

    eventHandler({ detail: { progress: 100, type, id: undefined } });

    await expect(promises[0]).resolves.toEqual({ progress: 100, type });
  });

  it('should track id-less tasks started during cooldown without prematurely completing later notifications', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementation(({ promise }) => {
      if (promise) {
        promises.push(promise);
      }
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.SURFACE_CLIPPING;

    // Task A starts and completes at t=0.
    eventHandler({ detail: { progress: 0, type } });
    eventHandler({ detail: { progress: 100, type } });

    await expect(promises[0]).resolves.toEqual({ progress: 100, type });

    // Task B starts during the cooldown at t=1s.
    jest.advanceTimersByTime(1000);
    eventHandler({ detail: { progress: 0, type } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    // Task C starts when the cooldown expires at t=60s.
    jest.advanceTimersByTime(59000);
    eventHandler({ detail: { progress: 0, type } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(promises).toHaveLength(2);

    let settled = false;
    promises[1].then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    // Task B completes while task C is still running.
    eventHandler({ detail: { progress: 100, type } });

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);

    // Only the remaining completion may settle the notification.
    eventHandler({ detail: { progress: 100, type } });

    await expect(promises[1]).resolves.toEqual({ progress: 100, type });
    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
  });

  it('should track identified tasks across the cooldown boundary', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementation(({ promise }) => {
      if (promise) {
        promises.push(promise);
      }
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    jest.advanceTimersByTime(1000);
    eventHandler({ detail: { progress: 0, type, id: 2 } });

    expect(promises).toHaveLength(1);

    jest.advanceTimersByTime(59000);
    eventHandler({ detail: { progress: 0, type, id: 3 } });

    expect(promises).toHaveLength(2);

    let settled = false;
    promises[1].then(() => {
      settled = true;
    });

    eventHandler({ detail: { progress: 100, type, id: 3 } });

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);

    eventHandler({ detail: { progress: 100, type, id: 2 } });

    await expect(promises[1]).resolves.toEqual({ progress: 100, type });
  });

  it('should report errors from id-less tasks suppressed during cooldown', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.SURFACE_CLIPPING;

    eventHandler({ detail: { progress: 0, type } });
    eventHandler({ detail: { progress: 100, type } });

    jest.advanceTimersByTime(1000);

    eventHandler({ detail: { progress: 0, type } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    eventHandler({
      detail: {
        progress: 100,
        type,
        error: 'Surface clipping failed',
      },
    });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(mockUINotificationService.show).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'error',
        message: 'Surface clipping failed',
      })
    );
  });

  it('should not extend cooldown when a suppressed task completes', () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.SURFACE_CLIPPING;

    eventHandler({ detail: { progress: 0, type } });
    eventHandler({ detail: { progress: 100, type } });

    jest.advanceTimersByTime(1000);
    eventHandler({ detail: { progress: 0, type } });

    jest.advanceTimersByTime(58000);
    eventHandler({ detail: { progress: 100, type } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1000);
    eventHandler({ detail: { progress: 0, type } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);

    eventHandler({ detail: { progress: 100, type } });
  });

  it('should not reject a healthy long-running task after 120 seconds', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });

    const outcome = promises[0].then(
      value => ({ value }),
      error => ({ error })
    );

    jest.advanceTimersByTime(180000);
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    await expect(outcome).resolves.toEqual({ value: { progress: 100, type } });
    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);
  });

  it('should keep subsequent tasks healthy after a long-running task and a stray completion event', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementation(({ promise }) => {
      if (promise) {
        promises.push(promise);
      }
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const type = cornerstoneTools.Enums.WorkerTypes.POLYSEG_LABELMAP_TO_SURFACE;

    eventHandler({ detail: { progress: 0, type, id: 1 } });

    const firstOutcome = promises[0].then(
      value => ({ value }),
      error => ({ error })
    );

    jest.advanceTimersByTime(180000);
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    await expect(firstOutcome).resolves.toEqual({ value: { progress: 100, type } });

    // A stray extra completion event after the task finished must not corrupt
    // tracking or surface a spurious error.
    eventHandler({ detail: { progress: 100, type, id: 1 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(60001);
    eventHandler({ detail: { progress: 0, type, id: 2 } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
    expect(promises).toHaveLength(2);

    let secondSettled = false;
    promises[1].then(
      () => {
        secondSettled = true;
      },
      () => {
        secondSettled = true;
      }
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(secondSettled).toBe(false);

    eventHandler({ detail: { progress: 100, type, id: 2 } });

    await expect(promises[1]).resolves.toEqual({ progress: 100, type });
    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
  });
});

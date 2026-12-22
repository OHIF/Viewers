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
      COMPUTE_STATISTICS: 'COMPUTE_STATISTICS',
    },
  },
}));

describe('initializeWebWorkerProgressHandler', () => {
  const mockUINotificationService = {
    show: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation();
    jest.spyOn(console, 'debug').mockImplementation();
  });

  afterEach(() => {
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
        error: 'Web Worker failed',
      },
    });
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

  it('should handle intermediate progress values', () => {
    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    const startDetail = {
      progress: 0,
      type: 'TEST_WORKER',
      id: 'test-id',
    };

    eventHandler({ detail: startDetail });

    const intermediateDetail = {
      progress: 50,
      type: 'TEST_WORKER',
      id: 'test-id',
    };

    eventHandler({ detail: intermediateDetail });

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
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    eventHandler({ detail: { progress: 0, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'segment-1' } });
    eventHandler({
      detail: { progress: 100, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'segment-1' },
    });

    now += 1000;

    eventHandler({ detail: { progress: 0, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'segment-2' } });
    eventHandler({
      detail: { progress: 100, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'segment-2' },
    });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);
    expect(console.debug).toHaveBeenCalledWith(
      'Skipping duplicate notification for "CONVERT_LABELMAP_TO_SURFACE" task within deduplication interval'
    );
  });

  it('should show a new notification after the deduplication interval elapses', () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    eventHandler({ detail: { progress: 0, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'segment-1' } });
    eventHandler({
      detail: { progress: 100, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'segment-1' },
    });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    now += 60000;

    eventHandler({ detail: { progress: 0, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'segment-2' } });
    eventHandler({
      detail: { progress: 100, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'segment-2' },
    });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(2);
  });

  it('should keep the notification active until all concurrent tasks of the same type complete', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    eventHandler({ detail: { progress: 0, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'task-1' } });
    eventHandler({ detail: { progress: 0, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'task-2' } });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    let settled = false;
    promises[0].then(() => {
      settled = true;
    });

    eventHandler({
      detail: { progress: 100, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'task-1' },
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);
    expect(console.debug).not.toHaveBeenCalledWith(
      'Worker task "CONVERT_LABELMAP_TO_SURFACE" completed successfully'
    );

    eventHandler({
      detail: { progress: 100, type: 'CONVERT_LABELMAP_TO_SURFACE', id: 'task-2' },
    });

    await expect(promises[0]).resolves.toEqual({
      progress: 100,
      type: 'CONVERT_LABELMAP_TO_SURFACE',
    });
    expect(console.debug).toHaveBeenCalledWith(
      'Worker task "CONVERT_LABELMAP_TO_SURFACE" completed successfully'
    );
  });

  it('should reject the notification promise when a notified task reports an error', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];
    const workerError = new Error('Worker failed');

    eventHandler({ detail: { progress: 0, type: 'TEST_WORKER', id: 'task-1' } });
    eventHandler({
      detail: { progress: 100, type: 'TEST_WORKER', id: 'task-1', error: workerError },
    });

    await expect(promises[0]).rejects.toBe(workerError);
    expect(console.debug).toHaveBeenCalledWith('Worker task "TEST_WORKER" failed', workerError);
    expect(console.debug).not.toHaveBeenCalledWith(
      'Worker task "TEST_WORKER" completed successfully'
    );
  });

  it('should not create an orphan rejected promise for an error within the deduplication interval', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    const unhandledRejection = jest.fn();
    process.on('unhandledRejection', unhandledRejection);

    try {
      initializeWebWorkerProgressHandler(mockUINotificationService);

      const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

      eventHandler({ detail: { progress: 0, type: 'TEST_WORKER', id: 'task-1' } });
      eventHandler({ detail: { progress: 100, type: 'TEST_WORKER', id: 'task-1' } });

      now += 1000;

      eventHandler({ detail: { progress: 0, type: 'TEST_WORKER', id: 'task-2' } });
      const workerError = new Error('Worker failed');
      eventHandler({
        detail: { progress: 100, type: 'TEST_WORKER', id: 'task-2', error: workerError },
      });

      expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);
      expect(promises).toHaveLength(1);
      expect(console.debug).toHaveBeenCalledWith('Worker task "TEST_WORKER" failed', workerError);

      await new Promise(resolve => setTimeout(resolve, 0));
      expect(unhandledRejection).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandledRejection);
    }
  });

  it('should keep the notification pending for concurrent id-less tasks until all complete', async () => {
    const promises: Promise<unknown>[] = [];
    mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
      promises.push(promise);
    });

    initializeWebWorkerProgressHandler(mockUINotificationService);

    const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

    eventHandler({
      detail: { progress: 0, type: 'CONVERT_LABELMAP_TO_SURFACE', id: undefined },
    });
    eventHandler({
      detail: { progress: 0, type: 'CONVERT_LABELMAP_TO_SURFACE', id: undefined },
    });

    expect(mockUINotificationService.show).toHaveBeenCalledTimes(1);

    let settled = false;
    promises[0].then(() => {
      settled = true;
    });

    eventHandler({
      detail: { progress: 100, type: 'CONVERT_LABELMAP_TO_SURFACE', id: undefined },
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);

    eventHandler({
      detail: { progress: 100, type: 'CONVERT_LABELMAP_TO_SURFACE', id: undefined },
    });

    await expect(promises[0]).resolves.toEqual({
      progress: 100,
      type: 'CONVERT_LABELMAP_TO_SURFACE',
    });
  });

  it('should refresh the timeout window when a concurrent task starts', async () => {
    jest.useFakeTimers();

    try {
      const promises: Promise<unknown>[] = [];
      mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
        promises.push(promise);
      });

      initializeWebWorkerProgressHandler(mockUINotificationService);

      const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

      eventHandler({ detail: { progress: 0, type: 'TEST_WORKER', id: 'task-1' } });

      let settled = false;
      promises[0].then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        }
      );

      jest.advanceTimersByTime(90000);
      eventHandler({ detail: { progress: 0, type: 'TEST_WORKER', id: 'task-2' } });

      jest.advanceTimersByTime(60000);
      await Promise.resolve();
      await Promise.resolve();

      expect(settled).toBe(false);

      jest.advanceTimersByTime(60000);

      const error = await promises[0].catch(err => err);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Worker task "TEST_WORKER" timed out');
    } finally {
      jest.useRealTimers();
    }
  });

  it('should clean up and reject a task that times out without progress 100', async () => {
    jest.useFakeTimers();

    try {
      const promises: Promise<unknown>[] = [];
      mockUINotificationService.show.mockImplementationOnce(({ promise }) => {
        promises.push(promise);
      });

      initializeWebWorkerProgressHandler(mockUINotificationService);

      const eventHandler = (eventTarget.addEventListener as jest.Mock).mock.calls[0][1];

      eventHandler({ detail: { progress: 0, type: 'TEST_WORKER', id: 'task-1' } });

      const rejection = promises[0].catch(error => error);

      jest.advanceTimersByTime(120000);

      const error = await rejection;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Worker task "TEST_WORKER" timed out');

      eventHandler({ detail: { progress: 100, type: 'TEST_WORKER', id: 'task-1' } });
      expect(console.debug).not.toHaveBeenCalledWith(
        'Worker task "TEST_WORKER" completed successfully'
      );
    } finally {
      jest.useRealTimers();
    }
  });
});

import { eventTarget, EVENTS } from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';

const NOTIFICATION_DEDUPLICATION_INTERVAL_MS = 60000;

/**
 * Initializes a handler for web worker progress events.
 * Tracks active worker tasks and shows notifications for their progress.
 *
 * @param uiNotificationService - The UI notification service for showing progress notifications
 */
export function initializeWebWorkerProgressHandler(uiNotificationService: any) {
  // Use a single map to track all active worker tasks
  const activeWorkerTasks = new Map();

  // Track the last time a notification was shown per normalized task key so
  // sequential task cycles within the deduplication interval do not re-notify.
  const lastNotifiedAt: Record<string, number> = Object.create(null);

  // Create a normalized task key that doesn't include the random ID
  // This helps us identify and deduplicate the same type of task
  const getNormalizedTaskKey = (type: string) => {
    return `worker-task-${type.toLowerCase().replace(/\s+/g, '-')}`;
  };

  const formatWorkerErrorMessage = (error: any) => {
    return typeof error === 'string' ? error : error?.message || 'Web Worker failed';
  };

  const showWorkerError = (type: string, normalizedKey: string, error: any) => {
    try {
      uiNotificationService.show({
        id: `${normalizedKey}-error`,
        title: `${type}`,
        message: formatWorkerErrorMessage(error),
        type: 'error',
        allowDuplicates: false,
        deduplicationInterval: NOTIFICATION_DEDUPLICATION_INTERVAL_MS,
      });
    } catch (showError) {
      // A failing error toast must not tear down tracking for still-active tasks.
      console.error(`Error showing web worker error notification for type "${type}":`, showError);
    }
  };

  eventTarget.addEventListener(EVENTS.WEB_WORKER_PROGRESS, ({ detail }) => {
    let normalizedKey: string | undefined;
    let shouldCleanup = false;

    try {
      const { progress, type, id } = detail;
      const hasId = id !== undefined && id !== null;

      // Skip notifications for compute statistics
      if (type === cornerstoneTools.Enums.WorkerTypes.COMPUTE_STATISTICS) {
        return;
      }

      normalizedKey = getNormalizedTaskKey(type);

      if (progress === 0) {
        let activeTask = activeWorkerTasks.get(normalizedKey);

        if (!activeTask) {
          activeTask = {
            activeIds: new Set<string>(),
            idlessCount: 0,
            resolve: undefined,
            reject: undefined,
            error: undefined as unknown,
          };
          activeWorkerTasks.set(normalizedKey, activeTask);
        }

        // Track every task, even when its notification is suppressed.
        if (hasId) {
          activeTask.activeIds.add(String(id));
        } else {
          activeTask.idlessCount += 1;
        }

        if (activeTask.resolve) {
          console.debug(`Already tracking a "${type}" task, skipping duplicate notification`);
          return;
        }

        const lastNotified = lastNotifiedAt[normalizedKey] ?? -Infinity;
        const withinCooldown = Date.now() - lastNotified < NOTIFICATION_DEDUPLICATION_INTERVAL_MS;

        if (withinCooldown) {
          console.debug(
            `Skipping duplicate notification for "${type}" task within deduplication interval`
          );
          return;
        }

        const progressPromise = new Promise((resolve, reject) => {
          activeTask.resolve = resolve;
          activeTask.reject = reject;
        });

        try {
          uiNotificationService.show({
            id: normalizedKey,
            title: `${type}`,
            message: `Computing...`,
            autoClose: false,
            allowDuplicates: false,
            deduplicationInterval: NOTIFICATION_DEDUPLICATION_INTERVAL_MS,
            promise: progressPromise,
            promiseMessages: {
              loading: `Computing...`,
              success: `Completed successfully`,
              error: formatWorkerErrorMessage,
            },
          });
          lastNotifiedAt[normalizedKey] = Date.now();
        } catch (error) {
          console.error(`Error showing web worker notification for type "${type}":`, error);
          shouldCleanup = true;
          throw error;
        }
      }
      // Task completed
      else if (progress === 100) {
        const taskData = activeWorkerTasks.get(normalizedKey);

        if (!taskData) {
          // A task can report errors without ever emitting progress 0 (for
          // example oversize segments) or within the deduplication cooldown.
          if (detail.error) {
            showWorkerError(type, normalizedKey, detail.error);
          }
          return;
        }

        if (hasId) {
          const taskId = String(id);
          if (!taskData.activeIds.has(taskId)) {
            // Duplicate/extra completion (e.g. wrapper 100 after a WASM 100) or
            // an error from a task that never reported progress 0. Neither
            // should decrement the count for other active tasks.
            if (detail.error) {
              showWorkerError(type, normalizedKey, detail.error);
            }
            return;
          }
          taskData.activeIds.delete(taskId);
        } else {
          if (taskData.idlessCount <= 0) {
            if (detail.error) {
              showWorkerError(type, normalizedKey, detail.error);
            }
            return;
          }
          taskData.idlessCount -= 1;
        }

        const isComplete = taskData.activeIds.size === 0 && taskData.idlessCount === 0;

        if (isComplete) {
          // Anchor the cooldown to the completion time so long-running tasks
          // still respect the deduplication interval after they finish.
          if (taskData.resolve) {
            lastNotifiedAt[normalizedKey] = Date.now();
          }

          const finalError = detail.error || taskData.error;

          if (finalError) {
            if (taskData.reject) {
              taskData.reject(finalError);
            } else if (detail.error) {
              showWorkerError(type, normalizedKey, detail.error);
            }
            console.debug(`Worker task "${type}" failed`, finalError);
          } else {
            taskData.resolve?.({ progress, type });
            console.debug(`Worker task "${type}" completed successfully`);
          }

          shouldCleanup = true;
        } else if (detail.error) {
          // Preserve the first sibling failure so the aggregate notification
          // rejects when the remaining tasks finish.
          taskData.error ??= detail.error;
          // Surface a failing concurrent sibling without aborting the tasks
          // that are still active.
          showWorkerError(type, normalizedKey, detail.error);
        }
      }
    } catch (error) {
      console.error(`Error in web worker progress handler for type "${detail?.type}":`, error);
      shouldCleanup = true;
    } finally {
      // Clean up if needed
      if (shouldCleanup && normalizedKey) {
        try {
          activeWorkerTasks.delete(normalizedKey);
        } catch (cleanupError) {
          console.error(
            `Error cleaning up active worker task for type "${detail?.type}":`,
            cleanupError
          );
        }
      }
    }
  });
}

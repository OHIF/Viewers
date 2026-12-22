import { eventTarget, EVENTS } from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';

const NOTIFICATION_DEDUPLICATION_INTERVAL_MS = 60000;
const TASK_TIMEOUT_MS = 120000;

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

  const scheduleTaskTimeout = (normalizedKey: string, entry: any) => {
    const timeoutId = setTimeout(() => {
      if (activeWorkerTasks.get(normalizedKey) === entry) {
        activeWorkerTasks.delete(normalizedKey);
        if (entry.notified) {
          entry.reject(new Error(`Worker task "${entry.type}" timed out`));
        }
      }
    }, TASK_TIMEOUT_MS);
    // Allow Node/Jest to exit without waiting for an outstanding task timer.
    timeoutId?.unref?.();
    return timeoutId;
  };

  eventTarget.addEventListener(EVENTS.WEB_WORKER_PROGRESS, ({ detail }) => {
    let normalizedKey: string | undefined;
    let shouldCleanup = false;

    try {
      const { progress, type, id } = detail;

      // Skip notifications for compute statistics
      if (type === cornerstoneTools.Enums.WorkerTypes.COMPUTE_STATISTICS) {
        return;
      }

      normalizedKey = getNormalizedTaskKey(type);

      if (progress === 0) {
        // Check if we're already tracking a task of this type
        if (!activeWorkerTasks.has(normalizedKey)) {
          const lastNotified = lastNotifiedAt[normalizedKey] ?? -Infinity;
          const withinCooldown = Date.now() - lastNotified < NOTIFICATION_DEDUPLICATION_INTERVAL_MS;

          if (withinCooldown) {
            console.debug(
              `Skipping duplicate notification for "${type}" task within deduplication interval`
            );

            // Track the task so concurrent tasks and completion are counted,
            // without creating a promise or showing a notification.
            const entry: any = {
              type,
              activeCount: 1,
              notified: false,
              lastError: undefined,
              timeoutId: undefined,
            };
            entry.timeoutId = scheduleTaskTimeout(normalizedKey, entry);
            activeWorkerTasks.set(normalizedKey, entry);
          } else {
            let entry: any;
            const progressPromise = new Promise((resolve, reject) => {
              try {
                entry = {
                  resolve,
                  reject,
                  originalId: id,
                  type,
                  activeCount: 1,
                  notified: true,
                  lastError: undefined,
                  timeoutId: undefined,
                };
                entry.timeoutId = scheduleTaskTimeout(normalizedKey, entry);
                activeWorkerTasks.set(normalizedKey, entry);
              } catch (error) {
                if (entry?.timeoutId) {
                  clearTimeout(entry.timeoutId);
                }
                console.error(`Error setting active worker task for type "${type}":`, error);
                reject(error);
                throw error; // Re-throw to trigger outer catch and cleanup
              }
            });

            try {
              uiNotificationService.show({
                id: normalizedKey, // Use the normalized key as ID for better deduplication
                title: `${type}`,
                message: `Computing...`,
                autoClose: false,
                allowDuplicates: false,
                deduplicationInterval: NOTIFICATION_DEDUPLICATION_INTERVAL_MS, // 60 seconds - prevent frequent notifications of same type
                promise: progressPromise,
                promiseMessages: {
                  loading: `Computing...`,
                  success: `Completed successfully`,
                  error: 'Web Worker failed',
                },
              });
              lastNotifiedAt[normalizedKey] = Date.now();
            } catch (error) {
              console.error(`Error showing web worker notification for type "${type}":`, error);
              shouldCleanup = true;
              throw error;
            }
          }
        } else {
          // Already tracking this type of task; count this task so the
          // notification stays active until all concurrent tasks finish.
          const activeTask = activeWorkerTasks.get(normalizedKey);
          activeTask.activeCount += 1;
          if (activeTask.timeoutId) {
            clearTimeout(activeTask.timeoutId);
          }
          activeTask.timeoutId = scheduleTaskTimeout(normalizedKey, activeTask);
          console.debug(`Already tracking a "${type}" task, skipping duplicate notification`);
        }
      }
      // Task completed
      else if (progress === 100) {
        // Check if we have this task type in our tracking map
        const taskData = activeWorkerTasks.get(normalizedKey);

        if (taskData) {
          if (detail.error) {
            taskData.lastError = detail.error;
          }

          taskData.activeCount -= 1;

          if (taskData.activeCount <= 0) {
            if (taskData.timeoutId) {
              clearTimeout(taskData.timeoutId);
            }

            if (taskData.notified) {
              if (taskData.lastError) {
                taskData.reject(taskData.lastError);
                console.debug(`Worker task "${type}" failed`, taskData.lastError);
              } else {
                taskData.resolve({ progress, type });
                console.debug(`Worker task "${type}" completed successfully`);
              }
            } else if (taskData.lastError) {
              console.debug(`Worker task "${type}" failed`, taskData.lastError);
            } else {
              console.debug(`Worker task "${type}" completed successfully`);
            }

            // Mark for cleanup
            shouldCleanup = true;
          }
        }
      }
    } catch (error) {
      console.error(`Error in web worker progress handler for type "${detail?.type}":`, error);
      shouldCleanup = true;
    } finally {
      // Clean up if needed
      if (shouldCleanup && normalizedKey) {
        try {
          const taskData = activeWorkerTasks.get(normalizedKey);
          if (taskData?.timeoutId) {
            clearTimeout(taskData.timeoutId);
          }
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

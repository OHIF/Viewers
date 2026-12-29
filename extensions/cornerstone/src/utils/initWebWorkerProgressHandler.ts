import { eventTarget, EVENTS } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/tools';
import i18n from '@ohif/i18n';

type WorkerProgress = {
  /** 0 when a task starts and 100 when it ends, whatever its outcome. */
  progress: number;
  /** The kind of task, in words for the reader. */
  type: string;
  /** Tells tasks of one type apart, such as the segment. Most producers send none. */
  id?: string | number;
  /** A failure of the task or, with an `id` that never started, of one part of it. */
  error?: unknown;
};

type Indication = {
  notificationId: string;
  /** How many tasks run, by their `id`. */
  running: Map<WorkerProgress['id'], number>;
  closing?: ReturnType<typeof setTimeout>;
};

/**
 * A type that starts again this soon, such as the next segment, keeps its
 * notification. The delay also gives the toast time to appear: a `hide` in the
 * tick of its `show` does nothing, and the toast would stay for good.
 */
const CLOSE_DELAY = 250;

/**
 * Shows which kinds of worker tasks run: one notification for each type, which
 * the reader can close, and which goes when the last task of that type ends.
 *
 * The end of a task says nothing of its result. Cornerstone sends it before an
 * edit is stored, and also after a cancel or for a result that it then refuses,
 * so success is never announced here. `initEditRefusals` tells of refusals.
 *
 * @returns Stops listening and closes what is on display.
 */
export function initializeWebWorkerProgressHandler(
  uiNotificationService: AppTypes.Services['uiNotificationService']
): () => void {
  const indications = new Map<string, Indication>();
  let shown = 0;

  const close = (type: string, { notificationId, closing }: Indication) => {
    clearTimeout(closing);
    indications.delete(type);
    uiNotificationService.hide(notificationId);
  };

  const start = (type: string, id: WorkerProgress['id']) => {
    let indication = indications.get(type);
    if (!indication) {
      // A new id each time: the toast that is closing would take a reused one with it.
      const notificationId = `worker-task-${type}-${++shown}`;
      uiNotificationService.show({
        id: notificationId,
        title: type,
        message: i18n.t('Messages:Computing...'),
        type: 'loading',
        autoClose: false,
        // A loading toast has no other way to close it.
        action: {
          label: i18n.t('Common:Close'),
          onClick: () => uiNotificationService.hide(notificationId),
        },
      });
      indication = { notificationId, running: new Map() };
      indications.set(type, indication);
    }
    clearTimeout(indication.closing);
    indication.running.set(id, (indication.running.get(id) ?? 0) + 1);
  };

  const end = (type: string, id: WorkerProgress['id']) => {
    const indication = indications.get(type);
    const count = indication?.running.get(id);
    if (!count) {
      return;
    }
    if (count > 1) {
      indication.running.set(id, count - 1);
      return;
    }
    indication.running.delete(id);
    if (!indication.running.size) {
      indication.closing = setTimeout(() => close(type, indication), CLOSE_DELAY);
    }
  };

  const onProgress = ({ detail }: { detail: WorkerProgress }) => {
    const { progress, type, id, error } = detail;
    // Statistics follow every edit by themselves.
    if (type === Enums.WorkerTypes.COMPUTE_STATISTICS) {
      return;
    }
    if (progress === 100) {
      end(type, id);
    } else if (progress === 0 && !error) {
      start(type, id);
    }
    if (error) {
      // The error can name internal ids, so it is for the console only.
      console.warn(`${type} failed`, id ?? '', error);
      uiNotificationService.show({
        // The failures of several segments are one message.
        id: `worker-task-${type}-failed`,
        title: type,
        message: i18n.t('Messages:This could not be completed. Some results may be missing.'),
        type: 'error',
        // The default hides a second failure for a while, also after a new attempt.
        allowDuplicates: true,
      });
    }
  };

  eventTarget.addEventListener(EVENTS.WEB_WORKER_PROGRESS, onProgress);
  return () => {
    eventTarget.removeEventListener(EVENTS.WEB_WORKER_PROGRESS, onProgress);
    [...indications].forEach(([type, indication]) => close(type, indication));
  };
}

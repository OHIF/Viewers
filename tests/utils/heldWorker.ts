import type { Page } from '@playwright/test';

type WorkerTask = 'interpolateLabelmap' | 'getSegmentLargestBidirectionalInternal';

/**
 * Keeps the answers to a task of Cornerstone's workers back until `release`, which ends when
 * Cornerstone has used the answer or dropped it.
 *
 * An interpolation gives the first drawn slice for every slice up to the last drawn one,
 * instead of running the ITK pipeline. Any other task runs in its real worker.
 */
export async function holdWorkerTask(page: Page, task: WorkerTask) {
  await page.evaluate(task => {
    const win = window as any;
    const manager = win.cornerstone.getWebWorkerManager();
    const execute = manager.executeTask.bind(manager);
    const held = (win.__heldTask = { started: 0, open: () => undefined as void });
    manager.executeTask = async (worker: string, method: string, input: any, ...rest: any[]) => {
      if (method !== task) {
        return execute(worker, method, input, ...rest);
      }
      const gate = new Promise<void>(open => (held.open = open));
      held.started++;
      await gate;
      if (method !== 'interpolateLabelmap') {
        return execute(worker, method, input, ...rest);
      }
      const { mask, geometry } = input;
      const [width, height, depth] = geometry.dimensions;
      const size = width * height;
      const drawn = Array.from({ length: depth }, (_, k) => k).filter(k =>
        mask.subarray(k * size, (k + 1) * size).includes(1)
      );
      const filled = mask.slice();
      for (let k = drawn[0] + 1; k < drawn.at(-1)!; k++) {
        filled.set(mask.subarray(drawn[0] * size, (drawn[0] + 1) * size), k * size);
      }
      return filled;
    };
  }, task);
  return {
    started: () => page.evaluate(() => (window as any).__heldTask.started as number),
    release: () =>
      page.evaluate(task => {
        const { cornerstone, cornerstoneTools, __heldTask } = window as any;
        const { INTERPOLATE_LABELMAP, COMPUTE_LARGEST_BIDIRECTIONAL } =
          cornerstoneTools.Enums.WorkerTypes;
        const type =
          task === 'interpolateLabelmap' ? INTERPOLATE_LABELMAP : COMPUTE_LARGEST_BIDIRECTIONAL;
        const { WEB_WORKER_PROGRESS } = cornerstone.Enums.Events;
        return new Promise<void>(resolve => {
          const onProgress = ({ detail }: CustomEvent) => {
            if (detail.type === type && detail.progress === 100) {
              cornerstone.eventTarget.removeEventListener(WEB_WORKER_PROGRESS, onProgress);
              // The result is checked and stored in the microtasks after this event.
              setTimeout(resolve);
            }
          };
          cornerstone.eventTarget.addEventListener(WEB_WORKER_PROGRESS, onProgress);
          __heldTask.open();
        });
      }, task),
  };
}

import { getWebWorkerManager } from '@cornerstonejs/core';
import type { calculateHistogram } from './histogram';

const workerManager = getWebWorkerManager();
const workerName = 'histogram-worker';
workerManager.registerWorker(
  workerName,
  () => new Worker(new URL('./histogramWorker.js', import.meta.url), { name: workerName }),
  {
    maxWorkerInstances: 1,
    autoTerminateOnIdle: { enabled: true, idleTimeThreshold: 1000 },
  }
);

export async function getHistogram(data: ArrayLike<number>, modality: string) {
  const limits =
    modality === 'PT' ? { min: 0.1, max: 5 } : modality === 'CT' ? { min: -999, max: 10000 } : {};
  return workerManager.executeTask(workerName, 'calculateHistogram', {
    data,
    ...limits,
  }) as Promise<ReturnType<typeof calculateHistogram>>;
}

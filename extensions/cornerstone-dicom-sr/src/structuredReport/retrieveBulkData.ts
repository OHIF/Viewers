import type { ContentItem } from './types';

import { derivedDisplaySets } from '@ohif/core';

const { throwIfAborted } = derivedDisplaySets;

type BulkDataReference = { parent: ContentItem; key: string | number; BulkDataURI: string };

/**
 * The values of the content tree that the data source left as `BulkDataURI`
 * references. A naturalized sequence can reach an item twice (by its index
 * and by an accessor); each node is visited once.
 */
function findBulkData(
  node: unknown,
  parent?: ContentItem,
  key?: string | number,
  found: BulkDataReference[] = [],
  visited = new WeakSet<object>()
) {
  if (!node || typeof node !== 'object' || visited.has(node) || ArrayBuffer.isView(node)) {
    return found;
  }
  visited.add(node);
  const { BulkDataURI } = node as { BulkDataURI?: unknown };
  if (typeof BulkDataURI === 'string' && parent && key !== undefined) {
    found.push({ parent, key, BulkDataURI });
    return found;
  }
  for (const [childKey, child] of Object.entries(node)) {
    const childIndex = Array.isArray(node) ? Number(childKey) : childKey;
    findBulkData(child, node as ContentItem, childIndex, found, visited);
  }
  return found;
}

/**
 * Retrieves the bulk data values of a report's content (large point lists),
 * and puts them in place as `Float32Array`s. Reports `{ loaded, total }` in
 * values, and stops between values when the signal aborts.
 */
export async function retrieveBulkData(
  instance: ContentItem,
  dataSource: {
    retrieve?: { bulkDataURI?: (options: Record<string, unknown>) => Promise<ArrayBuffer> };
  },
  {
    signal,
    onProgress,
  }: {
    signal?: AbortSignal;
    onProgress?: (progress: { loaded: number; total: number }) => void;
  } = {}
): Promise<void> {
  const references = findBulkData(instance?.ContentSequence, instance, 'ContentSequence');
  if (!references.length) {
    return;
  }
  const retrieve = dataSource?.retrieve?.bulkDataURI;
  if (typeof retrieve !== 'function') {
    throw new Error('The data source of the structured report cannot retrieve bulk data.');
  }
  const total = references.length;
  let loaded = 0;
  onProgress?.({ loaded, total });
  for (const { parent, key, BulkDataURI } of references) {
    throwIfAborted(signal);
    const value = await retrieve({
      BulkDataURI,
      StudyInstanceUID: instance.StudyInstanceUID,
      SeriesInstanceUID: instance.SeriesInstanceUID,
      SOPInstanceUID: instance.SOPInstanceUID,
      signal,
    });
    throwIfAborted(signal);
    parent[key] = new Float32Array(value);
    loaded += 1;
    onProgress?.({ loaded, total });
  }
}

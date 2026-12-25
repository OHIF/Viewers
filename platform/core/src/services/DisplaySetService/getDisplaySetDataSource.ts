import type { DisplaySet } from '../../types';

/**
 * Pick the owner before resolving any image ids, thumbnails or object URLs.
 * Only a row with no named source uses the active source. A missing owner
 * must never route a request to another server.
 */
export function getDisplaySetDataSource(
  displaySet: Pick<DisplaySet, 'dataSourceName'>,
  extensionManager: Partial<
    Pick<AppTypes.ExtensionManager, 'getDataSources' | 'getActiveDataSource'>
  >
) {
  const { dataSourceName } = displaySet;
  return dataSourceName
    ? extensionManager?.getDataSources?.(dataSourceName)?.[0]
    : extensionManager?.getActiveDataSource?.()?.[0];
}

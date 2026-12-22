import { resolveViewportFamily } from '../services/ViewportService/resolveViewportRequest';

type Sync = AppTypes.ViewportGrid.SyncGroup | string;
type Options = {
  type: 'imageSlice' | 'voi';
  syncId?: string;
  viewportIds?: string[];
};

export function syncGroupId(group: Sync) {
  return typeof group === 'string' ? group : (group.id ?? group.type);
}

/**
 * A toggle changes the layout. No live viewport is required. Cornerstone
 * checks coplanarity, performs registration and maps the edited scalar layer
 * when it propagates events between the mounted panes.
 */
export function toggleSynchronization(
  {
    viewportGridService: grid,
    displaySetService: catalog,
  }: Pick<AppTypes.Services, 'viewportGridService' | 'displaySetService'>,
  { type, syncId, viewportIds }: Options
) {
  if (type !== 'voi' && type !== 'imageSlice') {
    throw new Error(`Unknown synchronization type ${type}`);
  }
  const panes = Array.from(grid.getState().viewports.values());
  const members = panes.flatMap(pane => {
    const { viewportId, viewportOptions, assignment } = pane;
    if (!assignment || (viewportIds && !viewportIds.includes(viewportId))) {
      return [];
    }
    const source = catalog.getDisplaySetByUID(assignment.source);
    if (!source || resolveViewportFamily(source, viewportOptions) !== 'planar') {
      return [];
    }
    if (type === 'voi' && !source.Modality) {
      return [];
    }
    const groups = viewportOptions.syncGroups ?? [];
    const id = syncId ?? (type === 'voi' ? 'VOI_SYNC' : 'IMAGE_SLICE_SYNC');
    return [{ viewportId, groups, id }];
  });

  const enabled = new Set(
    members
      .filter(({ id, groups }) => groups.some(group => syncGroupId(group) === id))
      .map(member => member.id)
  );

  if (members.length) {
    grid.setSyncGroups(
      members.map(({ viewportId, groups, id }) => ({
        viewportId,
        syncGroups: enabled.has(id)
          ? groups.filter(group => syncGroupId(group) !== id)
          : [...groups, type === 'voi' ? { type, id, groupBy: 'modality' as const } : { type, id }],
      }))
    );
  }
}

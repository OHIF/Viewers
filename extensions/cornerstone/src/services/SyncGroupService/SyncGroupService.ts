import { synchronizers, SynchronizerManager, Synchronizer } from '@cornerstonejs/tools';

import type { Types } from '@ohif/core';
import { RENDERING_ENGINE_ID } from '../ViewportService/constants';
import { resolveViewportFamily, stableStringify } from '../ViewportService/resolveViewportRequest';
import { groupForSource, syncGroupId } from '../../utils/syncGroups';

/**
 * @params options - are an optional set of options associated with the first
 * sync group declared.
 */
export type SyncCreator = (id: string, options?: Record<string, unknown>) => Synchronizer;

export type SyncGroup = AppTypes.ViewportGrid.SyncGroup;

const POSITION = 'cameraposition';
const VOI = 'voi';
const ZOOMPAN = 'zoompan';
const IMAGE_SLICE = 'imageslice';

const asSyncGroup = (syncGroup: string | SyncGroup): SyncGroup =>
  typeof syncGroup === 'string' ? { type: syncGroup } : syncGroup;

export default class SyncGroupService {
  static REGISTRATION = {
    name: 'syncGroupService',
    altName: 'SyncGroupService',
    create: ({ servicesManager }: Types.Extensions.ExtensionParams): SyncGroupService => {
      return new SyncGroupService(servicesManager);
    },
  };

  private readonly servicesManager: AppTypes.ServicesManager;
  private readonly types = new Map<string, string>();
  private readonly synchronizerCreators: Record<string, SyncCreator> = {
    [POSITION]: synchronizers.createCameraPositionSynchronizer,
    [VOI]: synchronizers.createVOISynchronizer,
    [ZOOMPAN]: synchronizers.createZoomPanSynchronizer,
    [IMAGE_SLICE]: synchronizers.createImageSliceSynchronizer,
    viewframing: synchronizers.createViewFramingSynchronizer,
    slabthickness: synchronizers.createSlabThicknessSynchronizer,
  };

  constructor(servicesManager: AppTypes.ServicesManager) {
    this.servicesManager = servicesManager;
  }

  private _createSynchronizer(type: string, id: string, options): Synchronizer | undefined {
    const create = this.getSyncCreatorForType(type);
    if (!create) {
      console.warn(`Unknown synchronizer type: ${type}`);
      return;
    }
    const synchronizer = create(id, options);
    if (synchronizer) {
      this.types.set(id, type.toLowerCase());
    }
    return synchronizer;
  }

  public getSyncCreatorForType(type: string): SyncCreator {
    return this.synchronizerCreators[type.toLowerCase()];
  }

  /**
   * Creates a synchronizer type.
   * @param type is the type of the synchronizer to create
   * @param creator
   */
  public addSynchronizerType(type: string, creator: SyncCreator): void {
    this.synchronizerCreators[type.toLowerCase()] = creator;
  }

  public getSynchronizer(id: string): Synchronizer | void {
    return SynchronizerManager.getSynchronizer(id);
  }

  /**
   * Registers a custom synchronizer.
   * @param id - The id of the synchronizer.
   * @param createFunction - The function that creates the synchronizer.
   */
  public registerCustomSynchronizer(id: string, createFunction: SyncCreator): void {
    this.addSynchronizerType(id, createFunction);
  }

  /**
   * Retrieves an array of synchronizers of a specific type.
   * @param type - The type of synchronizers to retrieve.
   * @returns An array of synchronizers of the specified type.
   */
  public getSynchronizersOfType(type: string): Synchronizer[] {
    return SynchronizerManager.getAllSynchronizers().filter(
      sync => this.types.get(sync.id) === type.toLowerCase()
    );
  }

  protected _getOrCreateSynchronizer(
    type: string,
    id: string,
    options: Record<string, unknown>
  ): Synchronizer | undefined {
    let synchronizer = SynchronizerManager.getSynchronizer(id);

    if (synchronizer && this.types.get(id) !== type.toLowerCase()) {
      throw new Error(`Synchronizer ${id} is already in use by a different group`);
    }
    if (!synchronizer) {
      synchronizer = this._createSynchronizer(type, id, options);
    }
    return synchronizer;
  }

  /**
   * Adds a viewport to synchronization groups. The change lasts: the grid keeps
   * the groups of its viewports, and a viewport joins them again when it is
   * mounted again, as after a layout change. A viewport that is in a group
   * already keeps its roles there and takes the new options.
   *
   * A viewport that is not in the grid joins until it is disabled.
   */
  public addViewportToSyncGroup(
    viewportId: string,
    renderingEngineId: string,
    syncGroups?: SyncGroup | string | Array<SyncGroup | string>
  ): void {
    if (!syncGroups) {
      return;
    }
    // Copies: a caller can fill one object for several viewports.
    const added = [syncGroups]
      .flat()
      .map(group => (typeof group === 'string' ? group : { ...group }));
    const pane = this.getPane(viewportId, renderingEngineId);
    if (!pane) {
      this.connectViewport(viewportId, renderingEngineId, added);
      return;
    }

    const { cornerstoneViewportService, viewportGridService } = this.servicesManager.services;
    const modality = this.getModality(pane);
    // The mount connects a viewport that is not there yet.
    if (cornerstoneViewportService.getCornerstoneViewport(viewportId)) {
      const groups = added.map(group => groupForSource(group, modality)).filter(Boolean);
      this.connectViewport(viewportId, renderingEngineId, groups);
    }

    const next = [...(pane.viewportOptions.syncGroups ?? [])];
    for (const group of added) {
      const index = next.findIndex(known => isSameGroup(known, syncGroupId(group), modality));
      if (index === -1) {
        next.push(group);
      } else {
        next[index] = joinAgain(next[index], group);
      }
    }
    viewportGridService.update(viewportId, { syncGroups: next });
  }

  /**
   * Adds a viewport to its synchronizers, which it leaves when it is disabled.
   *
   * @internal The viewport service connects each viewport that it mounts.
   */
  public connectViewport(
    viewportId: string,
    renderingEngineId: string,
    syncGroups: Array<SyncGroup | string>
  ): void {
    syncGroups.forEach(syncGroup => {
      const syncGroupObj = asSyncGroup(syncGroup);
      const { type, target = true, source = true, options = {}, id = type } = syncGroupObj;

      const synchronizer = this._getOrCreateSynchronizer(type, id, options);

      if (!synchronizer) {
        return;
      }

      synchronizer.setOptions(viewportId, options, renderingEngineId);

      const viewportInfo = { viewportId, renderingEngineId };
      if (target && source) {
        synchronizer.add(viewportInfo);
        return;
      } else if (source) {
        synchronizer.addSource(viewportInfo);
      } else if (target) {
        synchronizer.addTarget(viewportInfo);
      }
    });
  }

  public onModeExit(): void {
    this.destroy();
  }

  public destroy(): void {
    for (const id of this.types.keys()) {
      if (SynchronizerManager.getSynchronizer(id)) {
        SynchronizerManager.destroySynchronizer(id);
      }
    }
    this.types.clear();
  }

  public getSynchronizersForViewport(viewportId: string): Synchronizer[] {
    const engineId =
      this.servicesManager.services.cornerstoneViewportService.getCornerstoneViewport(
        viewportId
      )?.renderingEngineId;
    return engineId
      ? SynchronizerManager.getAllSynchronizers().filter(
          sync =>
            sync.hasSourceViewport(engineId, viewportId) ||
            sync.hasTargetViewport(engineId, viewportId)
        )
      : [];
  }

  /**
   * Removes a viewport from a synchronization group, or from all of them. The
   * change lasts, as with `addViewportToSyncGroup`.
   *
   * @param id - of the group, or of a synchronizer of the viewport
   */
  public removeViewportFromSyncGroup(
    viewportId: string,
    renderingEngineId: string,
    id?: string
  ): void {
    const pane = this.getPane(viewportId, renderingEngineId);
    const modality = pane && this.getModality(pane);
    const groups = pane?.viewportOptions.syncGroups ?? [];
    const removed = groups.filter(group => !id || isSameGroup(group, id, modality));

    this.disconnectViewport(viewportId, renderingEngineId, id);
    if (!removed.length) {
      return;
    }
    for (const group of removed) {
      const joined = groupForSource(group, modality);
      if (joined) {
        this.disconnectViewport(viewportId, renderingEngineId, syncGroupId(joined));
      }
    }
    this.servicesManager.services.viewportGridService.update(viewportId, {
      syncGroups: groups.filter(group => !removed.includes(group)),
    });
  }

  /**
   * Removes a viewport from one synchronizer, or from all of them, and leaves
   * the groups that the grid keeps for it.
   *
   * @internal The viewport service disconnects each viewport that it tears down.
   */
  public disconnectViewport(
    viewportId: string,
    renderingEngineId: string,
    synchronizerId?: string
  ): void {
    for (const sync of SynchronizerManager.getAllSynchronizers().slice()) {
      if (
        (synchronizerId && sync.id !== synchronizerId) ||
        (!sync.hasSourceViewport(renderingEngineId, viewportId) &&
          !sync.hasTargetViewport(renderingEngineId, viewportId))
      ) {
        continue;
      }
      // Core retires calculated registration pairs when the pane or its
      // frame of reference changes. A user-supplied registration outlives sync.
      sync.remove({ viewportId, renderingEngineId });
      if (
        this.types.has(sync.id) &&
        !sync.getSourceViewports().length &&
        !sync.getTargetViewports().length
      ) {
        SynchronizerManager.destroySynchronizer(sync.id);
        this.types.delete(sync.id);
      }
    }
  }

  public getSynchronizerType(synchronizer: Synchronizer): string | undefined {
    return this.types.get(synchronizer.id);
  }

  /** The grid's record of a viewport that OHIF mounts, also of one behind a one-up view. */
  private getPane(viewportId: string, renderingEngineId: string) {
    const { viewportGridService } = this.servicesManager.services;
    return renderingEngineId === RENDERING_ENGINE_ID
      ? viewportGridService.getLayoutState().viewports.get(viewportId)
      : undefined;
  }

  /** The modality that decides which synchronizer of a group by modality a viewport is in. */
  private getModality({
    viewportId,
    viewportOptions,
    assignment,
  }: AppTypes.ViewportGrid.Viewport): string | undefined {
    const { cornerstoneViewportService, displaySetService } = this.servicesManager.services;
    // While another series opens, the viewport is still in the groups of its last request.
    const requested = cornerstoneViewportService.getRenderState(viewportId)?.requested;
    const source = (requested ?? assignment)?.source;
    const displaySet = source ? displaySetService.getDisplaySetByUID(source) : undefined;
    return resolveViewportFamily(displaySet, viewportOptions) === 'planar'
      ? displaySet?.Modality
      : undefined;
  }
}

/** Whether an id names a group of the layout: its own id, or the one of its synchronizer. */
function isSameGroup(group: SyncGroup | string, id: string, modality: string | undefined): boolean {
  const joined = groupForSource(group, modality);
  return syncGroupId(group) === id || (!!joined && syncGroupId(joined) === id);
}

/** As a synchronizer does it: the roles add up, the last options win. */
function joinAgain(known: SyncGroup | string, added: SyncGroup | string): SyncGroup | string {
  const before = asSyncGroup(known);
  const { source = true, target = true, options } = asSyncGroup(added);
  const joined: SyncGroup = {
    ...before,
    source: before.source !== false || source,
    target: before.target !== false || target,
    options: options ?? {},
  };
  const isUnchanged =
    joined.source === (before.source ?? true) &&
    joined.target === (before.target ?? true) &&
    stableStringify(joined.options) === stableStringify(before.options ?? {});
  return isUnchanged ? known : joined;
}

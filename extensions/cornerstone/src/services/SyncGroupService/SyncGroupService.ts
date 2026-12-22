import { synchronizers, SynchronizerManager, Synchronizer } from '@cornerstonejs/tools';

import type { Types } from '@ohif/core';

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

  public addViewportToSyncGroup(
    viewportId: string,
    renderingEngineId: string,
    syncGroups?: SyncGroup | string | Array<SyncGroup | string>
  ): void {
    if (!syncGroups) {
      return;
    }

    const syncGroupsArray = Array.isArray(syncGroups) ? syncGroups : [syncGroups];

    syncGroupsArray.forEach(syncGroup => {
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

  public removeViewportFromSyncGroup(
    viewportId: string,
    renderingEngineId: string,
    syncGroupId?: string
  ): void {
    for (const sync of SynchronizerManager.getAllSynchronizers().slice()) {
      if (
        (syncGroupId && sync.id !== syncGroupId) ||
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
}

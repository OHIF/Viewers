import { updateLayerAppearance } from '../../utils/updateLayerAppearance';
import { PubSubService, Types as OhifTypes } from '@ohif/core';
import { Enums, PlanarViewport, VolumeViewport3D } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { ColorbarOptions, ChangeTypes } from '../../types/Colorbar';

type ImageViewport = PlanarViewport | VolumeViewport3D;

/** The colorbar of one image layer of a pane. */
type ColorbarEntry = {
  displaySetInstanceUID: string;
  colorbar: {
    activeColormapName: string;
    colormaps: ColorbarOptions['colormaps'];
  };
};

/** The listeners of a pane that shows a colorbar, on the element of its viewport. */
type Watch = { element: HTMLDivElement; stop: () => void };

/** The image layers that a viewport draws, source first, as Cornerstone committed them. */
function imageLayerIds(viewport: ImageViewport): string[] {
  return viewport.getDisplaySets({ includeSegmentations: false }).map(layer => layer.displaySetId);
}

/** The name of the colormap that a layer is drawn with. */
function colormapNameOf(viewport: ImageViewport, displaySetId: string): string | undefined {
  return viewport.getEffectiveDisplaySetAppearance(displaySetId)?.colormap?.name;
}

export default class ColorbarService extends PubSubService {
  static EVENTS = {
    STATE_CHANGED: 'event::ColorbarService:stateChanged',
  };

  public static REGISTRATION = {
    name: 'colorbarService',
    create: ({ servicesManager }: OhifTypes.Extensions.ExtensionParams) => {
      return new ColorbarService(servicesManager);
    },
  };

  /**
   * The colorbars of the panes, by viewport id: one entry for each image layer
   * that the pane draws, source first.
   * {
   *   [viewportId]: [
   *     {
   *       displaySetInstanceUID: string,
   *       colorbar: {
   *         activeColormapName: string,
   *         colormaps: array,
   *       }
   *     }
   *   ]
   * }
   *
   * A colorbar follows the layers that Cornerstone commits to its pane: the bar
   * of a layer that leaves goes, the bar of a layer that stays is kept, and a
   * layer that joins gets a bar as the colorbar was turned on. A pane that draws
   * no image layer, a pane that is torn down and the exit of the mode end it.
   */
  colorbars: Record<string, ColorbarEntry[]> = {};
  servicesManager: AppTypes.ServicesManager;

  /** What each colorbar was turned on with, for the layers that join its pane later. */
  private colorbarOptions: Record<string, Partial<ColorbarOptions>> = {};
  private watches: Record<string, Watch> = {};
  private teardownSubscription: { unsubscribe: () => void } | null = null;

  constructor(servicesManager: AppTypes.ServicesManager) {
    super(ColorbarService.EVENTS);
    this.servicesManager = servicesManager;
  }

  /**
   * Adds a colorbar to a specific viewport identified by `viewportId`, using the provided `displaySetInstanceUIDs` and `options`.
   * This method prepares the colorbar state that will be used by the ViewportColorbarsContainer component.
   * Only the layers that the viewport draws get a bar.
   *
   * @param viewportId The identifier for the viewport where the colorbar will be added.
   * @param displaySetInstanceUIDs An array of display set instance UIDs to associate with the colorbar.
   * @param options Configuration options for the colorbar, including position, colormaps, active colormap name, ticks, and width.
   */
  public addColorbar(
    viewportId: string,
    displaySetInstanceUIDs: string[],
    options: Partial<ColorbarOptions> = {}
  ) {
    const viewport = this.getImageViewport(viewportId);
    if (!viewport) {
      return;
    }
    const layers = imageLayerIds(viewport).filter(displaySetId =>
      displaySetInstanceUIDs.includes(displaySetId)
    );
    if (!layers.length) {
      return;
    }

    this.colorbars[viewportId] = layers.map(displaySetId =>
      this.createEntry(viewport, displaySetId, options)
    );
    this.colorbarOptions[viewportId] = options;
    this.watch(viewportId, viewport);
    this.applyInitialColormap(viewport, layers, options);

    // Notify listeners about the state change
    this._broadcastEvent(ColorbarService.EVENTS.STATE_CHANGED, {
      viewportId,
      changeType: ChangeTypes.Added,
    });
  }

  /**
   * Removes a colorbar from a specific viewport. If displaySetInstanceUID is provided,
   * only the colorbar associated with that specific displaySetInstanceUID will be removed.
   * Otherwise, all colorbars for the given viewport will be removed.
   *
   * @param viewportId The identifier for the viewport from which the colorbar will be removed.
   * @param displaySetInstanceUID Optional. The specific display set instance UID associated with the colorbar to remove.
   */
  public removeColorbar(viewportId, displaySetInstanceUID?: string) {
    const colorbarInfo = this.colorbars[viewportId];
    if (!colorbarInfo) {
      return;
    }

    const remaining = displaySetInstanceUID
      ? colorbarInfo.filter(info => info.displaySetInstanceUID !== displaySetInstanceUID)
      : [];
    if (remaining.length) {
      this.colorbars[viewportId] = remaining;
    } else {
      delete this.colorbars[viewportId];
      this.unwatch(viewportId);
    }

    this._broadcastEvent(ColorbarService.EVENTS.STATE_CHANGED, {
      viewportId,
      displaySetInstanceUID,
      changeType: ChangeTypes.Removed,
    });
  }

  /**
   * Checks whether a colorbar is associated with a given viewport ID.
   *
   * @param viewportId The identifier for the viewport to check.
   * @returns `true` if a colorbar exists for the specified viewport, otherwise `false`.
   */
  public hasColorbar(viewportId) {
    return this.colorbars[viewportId] ? true : false;
  }

  /**
   * Retrieves the current state of colorbars, including all active colorbars and their configurations.
   *
   * @returns An object representing the current state of all colorbars managed by this service.
   */
  public getState() {
    return this.colorbars;
  }

  /**
   * Retrieves colorbar information for a specific viewport ID.
   *
   * @param viewportId The identifier for the viewport to retrieve colorbar information for.
   * @returns The colorbar information associated with the specified viewport, if available.
   */
  public getViewportColorbar(viewportId) {
    return this.colorbars[viewportId];
  }

  /**
   * Handles the cleanup and removal of all colorbars from the viewports. This is typically called
   * when exiting the mode or context in which the colorbars are used, ensuring that no DOM
   * elements or references are left behind.
   */
  public onModeExit() {
    const viewportIds = Object.keys(this.colorbars);
    viewportIds.forEach(viewportId => {
      this.removeColorbar(viewportId);
    });
    // Also the listeners of a pane whose entries a caller deleted from getState().
    Object.keys(this.watches).forEach(viewportId => this.unwatch(viewportId));
  }

  private getImageViewport(viewportId: string): ImageViewport | undefined {
    const viewport =
      this.servicesManager.services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
    return viewport instanceof PlanarViewport || viewport instanceof VolumeViewport3D
      ? viewport
      : undefined;
  }

  /** The bar of a layer, with the colormap that the layer is drawn with. */
  private createEntry(
    viewport: ImageViewport,
    displaySetId: string,
    options: Partial<ColorbarOptions>
  ): ColorbarEntry {
    return {
      displaySetInstanceUID: displaySetId,
      colorbar: {
        activeColormapName:
          colormapNameOf(viewport, displaySetId) || options.activeColormapName || 'Grayscale',
        colormaps: options.colormaps ?? [],
      },
    };
  }

  /** A layer drawn without a colormap takes the colormap that the colorbar starts with. */
  private applyInitialColormap(
    viewport: ImageViewport,
    displaySetIds: string[],
    { activeColormapName }: Partial<ColorbarOptions>
  ) {
    if (!activeColormapName || activeColormapName === 'Grayscale') {
      return;
    }
    for (const displaySetId of displaySetIds) {
      if (!viewport.getEffectiveDisplaySetAppearance(displaySetId)?.colormap) {
        updateLayerAppearance(viewport, displaySetId, { colormap: { name: activeColormapName } });
      }
    }
  }

  /**
   * Follows the pane of a colorbar: the layers that Cornerstone commits to its
   * viewport, the colormaps they are drawn with, and the end of the pane. A
   * viewport made again for the pane, as for another viewport type, keeps the
   * element of the pane, so the listeners stay.
   */
  private watch(viewportId: string, viewport: ImageViewport) {
    const { element } = viewport;
    if (this.watches[viewportId]?.element === element) {
      return;
    }
    this.watches[viewportId]?.stop();

    const onDisplaySetsChanged = (evt: Types.EventTypes.DisplaySetsChangedEvent) => {
      if (evt.detail.viewportId === viewportId) {
        this.followLayers(viewportId);
      }
    };
    const onAppearanceChanged = (evt: Types.EventTypes.DisplaySetAppearanceChangedEvent) => {
      if (evt.detail.viewportId === viewportId) {
        this.followColormap(viewportId, evt.detail);
      }
    };
    element.addEventListener(Enums.Events.DISPLAY_SETS_CHANGED, onDisplaySetsChanged);
    element.addEventListener(Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED, onAppearanceChanged);
    this.watches[viewportId] = {
      element,
      stop: () => {
        element.removeEventListener(Enums.Events.DISPLAY_SETS_CHANGED, onDisplaySetsChanged);
        element.removeEventListener(
          Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED,
          onAppearanceChanged
        );
      },
    };

    if (!this.teardownSubscription) {
      // A pane that is torn down (a layout without it, an unmount) ends its colorbar.
      const { cornerstoneViewportService } = this.servicesManager.services;
      this.teardownSubscription = cornerstoneViewportService.subscribe(
        cornerstoneViewportService.EVENTS.VIEWPORT_STATE_CHANGED,
        ({ viewportId: changedViewportId, status }: { viewportId: string; status: string }) => {
          if (status === 'empty') {
            this.removeColorbar(changedViewportId);
          }
        }
      );
    }
  }

  private unwatch(viewportId: string) {
    this.watches[viewportId]?.stop();
    delete this.watches[viewportId];
    delete this.colorbarOptions[viewportId];
    if (!Object.keys(this.watches).length) {
      this.teardownSubscription?.unsubscribe();
      this.teardownSubscription = null;
    }
  }

  /**
   * Keeps the bars of a pane on the image layers that its viewport draws after a
   * committed change: a bar stays as it is while its layer stays, the bar of a
   * layer that left goes, and a layer that joined gets a bar. A pane that draws
   * no image layer has no colorbar.
   */
  private followLayers(viewportId: string) {
    const entries = this.colorbars[viewportId];
    if (!entries) {
      return;
    }
    const viewport = this.getImageViewport(viewportId);
    const layers = viewport ? imageLayerIds(viewport) : [];
    if (!layers.length) {
      this.removeColorbar(viewportId);
      return;
    }

    const options = this.colorbarOptions[viewportId] ?? {};
    const joined = layers.filter(
      displaySetId => !entries.some(entry => entry.displaySetInstanceUID === displaySetId)
    );
    const next = layers.map(displaySetId => {
      const kept = entries.find(entry => entry.displaySetInstanceUID === displaySetId);
      if (!kept) {
        return this.createEntry(viewport, displaySetId, options);
      }
      // A mount gives the layer its colormap again: the bar shows what is drawn.
      const name = colormapNameOf(viewport, displaySetId) || 'Grayscale';
      return name === kept.colorbar.activeColormapName ? kept : withColormapName(kept, name);
    });
    if (next.length === entries.length && next.every((entry, index) => entry === entries[index])) {
      return;
    }

    this.colorbars[viewportId] = next;
    this.applyInitialColormap(viewport, joined, options);
    this._broadcastEvent(ColorbarService.EVENTS.STATE_CHANGED, {
      viewportId,
      changeType: ChangeTypes.Modified,
    });
  }

  /** The bar of a layer shows the colormap that the layer is drawn with, whoever changed it. */
  private followColormap(
    viewportId: string,
    {
      displaySetId,
      changedKeys,
      effective,
    }: Types.EventTypes.DisplaySetAppearanceChangedEventDetail
  ) {
    const entries = this.colorbars[viewportId];
    const index = entries?.findIndex(entry => entry.displaySetInstanceUID === displaySetId) ?? -1;
    if (index < 0 || !changedKeys.includes('colormap')) {
      return;
    }
    const name = effective?.colormap?.name || 'Grayscale';
    if (entries[index].colorbar.activeColormapName === name) {
      return;
    }

    this.colorbars[viewportId] = entries.map((entry, at) =>
      at === index ? withColormapName(entry, name) : entry
    );
    this._broadcastEvent(ColorbarService.EVENTS.STATE_CHANGED, {
      viewportId,
      displaySetInstanceUID: displaySetId,
      changeType: ChangeTypes.Modified,
    });
  }
}

function withColormapName(entry: ColorbarEntry, activeColormapName: string): ColorbarEntry {
  return { ...entry, colorbar: { ...entry.colorbar, activeColormapName } };
}

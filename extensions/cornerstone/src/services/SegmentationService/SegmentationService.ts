import { calculateSegmentStats } from '../../utils/updateSegmentationStats';
import {
  cache,
  Enums as csEnums,
  eventTarget,
  geometryLoader,
  imageLoader,
  Types as csTypes,
  utilities as csUtils,
  metaData,
} from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';

import {
  Enums as csToolsEnums,
  segmentation as cstSegmentation,
  display,
  Types as cstTypes,
  annotation as cstAnnotation,
  utilities as cstUtils,
} from '@cornerstonejs/tools';

import { PubSubService, Types as OHIFTypes } from '@ohif/core';
import i18n from '@ohif/i18n';

import { mapROIContoursToRTStructData } from './RTSTRUCT/mapROIContoursToRTStructData';
import type { SegmentationPresentation } from '../../types/Presentation';
import { EasingFunctionEnum, EasingFunctionMap } from '../../utils/transitions';
import { ViewReference } from '@cornerstonejs/core/types';
import { ViewportReadings } from './ViewportReadings';
import { assembleSegmentationDataForSEG } from './assembleSegmentationDataForSEG';
import { statisticsGroup, statsForGroup } from '../../utils/segmentStatistics';
import { navigateToReference } from '../../utils/viewReferenceDimensionGroup';

const { Labelmap: LABELMAP, Contour: CONTOUR } = csToolsEnums.SegmentationRepresentations;

export type SegmentRepresentation = {
  segmentIndex: number;
  color: csTypes.Color;
  opacity: number;
  visible: boolean;
  canEdit: boolean;
  canChange: boolean;
  canDelete: boolean;
  canLock: boolean;
};

export type SegmentationData = cstTypes.Segmentation;

export type SegmentationRepresentation = {
  segmentationId: string;
  type: csToolsEnums.SegmentationRepresentations;
  active: boolean;
  visible: boolean;
  canEdit: boolean;
  canChange: boolean;
  canDelete: boolean;
  viewportId: string;
  id: string;
  label: string;
  fallbackLabel?: string;
  styles: cstTypes.DisplayStyle;
  segments: {
    [key: number]: SegmentRepresentation;
  };
};

export type SegmentationInfo = {
  segmentation: SegmentationData;
  representation?: SegmentationRepresentation;
};

type StyleSpecifier = {
  type: csToolsEnums.SegmentationRepresentations;
  viewportId?: string;
  segmentationId?: string;
  segmentIndex?: number;
};

function styleTarget(
  segmentationId: string | undefined,
  segmentIndex: number | undefined,
  type: csToolsEnums.SegmentationRepresentations
): cstTypes.StyleTarget {
  if (!segmentationId) return type;
  return segmentIndex == null ? { segmentationId } : { segmentationId, segmentIndex };
}

const EVENTS = {
  SEGMENTATION_MODIFIED: 'event::segmentation_modified',
  // fired when the segmentation is added
  SEGMENTATION_ADDED: 'event::segmentation_added',
  //
  SEGMENTATION_DATA_MODIFIED: 'event::segmentation_data_modified',
  // fired when the segmentation is removed
  SEGMENTATION_REMOVED: 'event::segmentation_removed',
  //
  // A presentation, visibility or access setting changed.
  DISPLAY_MODIFIED: 'event::segmentation_display_modified',
  // LOADING EVENTS
  // fired when the active segment is loaded in SEG or RTSTRUCT
  SEGMENT_LOADING_COMPLETE: 'event::segment_loading_complete',
  // loading completed for all segments
  SEGMENTATION_LOADING_COMPLETE: 'event::segmentation_loading_complete',
  // fired when a contour annotation cut merge process is completed
  SEGMENTATION_ANNOTATION_CUT_MERGE_PROCESS_COMPLETED:
    'event::annotation_cut_merge_process_completed',
  SEGMENTATION_STYLE_MODIFIED: 'event::segmentation_style_modified',
};

const VALUE_TYPES = {};

type SegmentHighlight = {
  segmentationId: string;
  segment: cstTypes.Segment;
  viewport: csTypes.IViewport;
  type: csToolsEnums.SegmentationRepresentations;
  stop: () => void;
};

class SegmentationService extends PubSubService {
  static REGISTRATION = {
    name: 'segmentationService',
    altName: 'SegmentationService',
    create: ({ servicesManager }: OHIFTypes.Extensions.ExtensionParams): SegmentationService => {
      return new SegmentationService({ servicesManager });
    },
  };

  private _segmentationGroupStatsMap: Map<string, any>;
  readonly readings: ViewportReadings;
  private loads = new WeakMap<
    AppTypes.DisplaySet,
    {
      current: () => boolean;
      register: boolean;
      promise: Promise<void>;
    }
  >();
  readonly servicesManager: AppTypes.ServicesManager;
  private _segmentHighlights = new Map<string, SegmentHighlight>();
  readonly EVENTS = EVENTS;

  constructor({ servicesManager }) {
    super(EVENTS);

    this.servicesManager = servicesManager;
    this.readings = new ViewportReadings(servicesManager);

    this._segmentationGroupStatsMap = new Map();
  }

  public onModeEnter(): void {
    this._initSegmentationService();
  }

  public onModeExit(): void {
    this.destroy();
  }

  /**
   * Retrieves a segmentation by its ID.
   *
   * @param segmentationId - The unique identifier of the segmentation to retrieve.
   * @returns The segmentation object if found, or undefined if not found.
   *
   * @remarks
   * This method directly accesses the cornerstone tools segmentation state to fetch
   * the segmentation data. It's useful when you need to access specific properties
   * or perform operations on a particular segmentation.
   */
  public getSegmentation(segmentationId: string): cstTypes.Segmentation | undefined {
    return cstSegmentation.state.getSegmentation(segmentationId);
  }

  /**
   * Retrieves all segmentations from the cornerstone tools segmentation state.
   *
   * @returns An array of all segmentations currently stored in the state
   *
   * @remarks
   * This is a convenience method that directly accesses the cornerstone tools
   * segmentation state to get all available segmentations. It returns the raw
   * segmentation objects without any additional processing or filtering.
   */
  public getSegmentations(): cstTypes.Segmentation[] | [] {
    return cstSegmentation.state.getSegmentations();
  }

  /** The actual instance disambiguates two engines with the same viewport ID. */
  public getViewportDisplay(viewportId: string) {
    const viewport =
      this.servicesManager.services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (viewport && !viewport.isDestroyed) return display.forViewport(viewport);
  }

  /** A viewport id can be mounted again with a new instance. Subscribe
   * again when its images are ready, even if the id never changed. */
  public subscribeToViewport(viewportId: string, notify: (event?: Event) => void) {
    const { cornerstoneViewportService: service } = this.servicesManager.services;
    let stop = this.getViewportDisplay(viewportId)?.subscribe(notify);
    const mounted = service.subscribe(
      service.EVENTS.VIEWPORT_DATA_CHANGED,
      ({ viewportId: id }) => {
        if (id !== viewportId) return;
        stop?.();
        stop = this.getViewportDisplay(viewportId)?.subscribe(notify);
        notify();
      }
    );
    return () => {
      stop?.();
      mounted.unsubscribe();
    };
  }

  public getPresentation(viewportId: string): SegmentationPresentation | undefined {
    const view = this.getViewportDisplay(viewportId);
    if (!view) return;
    const { collections, drawTo, ...presentation } = view.snapshot();
    return {
      ...presentation,
      activeSegmentationId: presentation.activeSegmentationId ?? view.activeSegmentationId,
    };
  }

  /** An eye-off or inactive segmentation is still a panel row. */
  public getPanelSegmentations(
    viewportId: string,
    filter: { segmentationId?: string; type?: csToolsEnums.SegmentationRepresentations } = {}
  ): SegmentationRepresentation[] {
    return this._listSegmentations(viewportId, false, filter);
  }

  /** The overlay menu lists only what can draw in this viewport. */
  public getDrawnSegmentations(viewportId: string): SegmentationRepresentation[] {
    return this._listSegmentations(viewportId, true, {});
  }

  private _listSegmentations(
    viewportId: string,
    drawn: boolean,
    filter: { segmentationId?: string; type?: csToolsEnums.SegmentationRepresentations }
  ): SegmentationRepresentation[] {
    const view = this.getViewportDisplay(viewportId);
    if (!view) return [];
    const rows: SegmentationRepresentation[] = [];
    const active = view.activeSegmentationId;
    for (const item of view.list('segmentation')) {
      const {
        representation: type,
        target: { segmentationId },
      } = item;
      if (
        !type ||
        !segmentationId ||
        (drawn && !item.wouldDraw) ||
        (filter.segmentationId && segmentationId !== filter.segmentationId) ||
        (filter.type && type !== filter.type)
      )
        continue;
      const mask = this.getSegmentation(segmentationId);
      if (!mask) continue;
      const segments: Record<number, SegmentRepresentation> = {};
      for (const segmentIndex of Object.keys(mask.segments).map(Number)) {
        if (!segmentIndex) continue;
        const target = { segmentationId, segmentIndex };
        const color = view.getSegmentColor(target);
        const status = view.inspect(target);
        if (!status) continue;
        segments[segmentIndex] = {
          segmentIndex,
          color,
          opacity: color[3],
          visible: item.eye && status.eye,
          canEdit: status.mode === 'edit' && !status.readOnly && !status.locked,
          canChange: !status.locked && !status.readOnly,
          canDelete: display.check('delete', target).allowed,
          canLock: !status.readOnly,
        };
      }
      rows.push({
        id: JSON.stringify([viewportId, segmentationId]),
        segmentationId,
        viewportId,
        type,
        segments,
        label: mask.label,
        fallbackLabel: mask.fallbackLabel,
        visible: item.eye,
        active: active === segmentationId,
        canEdit: item.mode === 'edit' && !item.readOnly && !item.locked,
        canChange: !item.locked && !item.readOnly,
        canDelete:
          display.check('delete', { segmentationId }).allowed ||
          this.readings.canUnload(segmentationId),
        styles: view.getStyle({ segmentationId }, type),
      });
    }
    return rows;
  }

  public destroy = () => {
    eventTarget.removeEventListener(
      csToolsEnums.Events.SEGMENTATION_MODIFIED,
      this._onSegmentationModifiedFromSource
    );

    eventTarget.removeEventListener(
      csToolsEnums.Events.SEGMENTATION_REMOVED,
      this._onSegmentationRemovedFromSource
    );

    eventTarget.removeEventListener(
      csToolsEnums.Events.SEGMENTATION_DATA_MODIFIED,
      this._onSegmentationDataModifiedFromSource
    );

    eventTarget.removeEventListener(
      csToolsEnums.Events.SEGMENTATION_ADDED,
      this._onSegmentationAddedFromSource
    );

    eventTarget.removeEventListener(csToolsEnums.Events.DISPLAY_MODIFIED, this._onDisplayModified);
    eventTarget.removeEventListener(
      csToolsEnums.Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
      this._onAnnotationCutMergeProcessCompletedFromSource
    );
    this.loads = new WeakMap();
    this.readings.clear();
    for (const animation of this._segmentHighlights.values()) animation.stop();
    this._segmentationGroupStatsMap.clear();
    this.reset();
  };

  /**
   * Creates a labelmap segmentation for a given display set
   *
   * @param displaySet - The display set to create the segmentation for.
   * @param options - Optional parameters for creating the segmentation.
   * @param options.segmentationId - Custom segmentation ID. If not provided, a UUID will be generated.
   * @param options.FrameOfReferenceUID - Frame of reference UID for the segmentation.
   * @param options.label - Label for the segmentation.
   * @returns A promise that resolves to the created segmentation ID.
   */
  public async createLabelmapForDisplaySet(
    displaySet: AppTypes.DisplaySet,
    options?: {
      segmentationId?: string;
      segments?: { [segmentIndex: number]: Partial<cstTypes.Segment> };
      FrameOfReferenceUID?: string;
      label?: string;
      /** The caller invented the label, so the user has not chosen a name. */
      labelIsGenerated?: boolean;
      collectionId?: string;
      /** One shared mask by default. Choose 'each' to edit groups independently. */
      timePointScope?: 'all' | 'each';
      /** Zero-based source group for a shared labelmap. */
      timePointIndex?: number;
    }
  ): Promise<string> {
    return this._createSegmentationForDisplaySet(displaySet, LABELMAP, options);
  }

  public async createContourForDisplaySet(
    displaySet: AppTypes.DisplaySet,
    options?: {
      segmentationId?: string;
      segments?: { [segmentIndex: number]: Partial<cstTypes.Segment> };
      FrameOfReferenceUID?: string;
      label?: string;
      /** The caller invented the label, so the user has not chosen a name. */
      labelIsGenerated?: boolean;
      collectionId?: string;
    }
  ): Promise<string> {
    return this._createSegmentationForDisplaySet(displaySet, CONTOUR, options);
  }

  /**
   * Private method to create segmentation for a display set with the specified type
   *
   * @param displaySet - The display set to create the segmentation for
   * @param segmentationType - The type of segmentation (SegmentationRepresentations enum)
   * @param options - Optional parameters for creating the segmentation
   * @returns A promise that resolves to the created segmentation ID
   */
  private async _createSegmentationForDisplaySet(
    displaySet: AppTypes.DisplaySet,
    segmentationType: csToolsEnums.SegmentationRepresentations,
    options?: {
      segmentationId?: string;
      segments?: { [segmentIndex: number]: Partial<cstTypes.Segment> };
      FrameOfReferenceUID?: string;
      label?: string;
      /** The caller invented the label, so the user has not chosen a name. */
      labelIsGenerated?: boolean;
      collectionId?: string;
      /** One shared mask by default. Choose 'each' to edit groups independently. */
      timePointScope?: 'all' | 'each';
      /** Zero-based source group for a shared labelmap. */
      timePointIndex?: number;
    }
  ): Promise<string> {
    // Todo: random does not makes sense, make this better, like
    // labelmap 1, 2, 3 etc
    const segmentationId = options?.segmentationId ?? `${csUtils.uuidv4()}`;

    const groups = displaySet.isDynamicVolume && displaySet.dynamicVolumeInfo?.dimensionGroups;
    const separate =
      groups?.length && segmentationType === LABELMAP && options?.timePointScope === 'each';
    const referenceImageIds =
      groups?.length && !separate
        ? groups[options?.timePointIndex ?? Math.floor(groups.length / 2)]
        : displaySet.imageIds;
    if (!referenceImageIds?.length) {
      throw new Error(
        'Cannot create a segmentation without source images for this dimension group'
      );
    }
    const derivedImages =
      segmentationType === CONTOUR
        ? []
        : await (separate
            ? imageLoader.createAndCacheDerivedLabelmapImages(referenceImageIds, {
                voxelRepresentation: csEnums.VoxelManagerEnum.RLE,
              })
            : imageLoader.createAndCacheDerivedLabelmapImages(referenceImageIds));

    const segs = this.getSegmentations();
    const label = options?.label || `Segmentation ${segs.length + 1}`;

    const segments =
      options?.segments && Object.keys(options.segments).length > 0
        ? options.segments
        : { 1: { label: `${i18n.t('Segment')} 1` } };
    const segmentationPublicInput: cstTypes.SegmentationPublicInput = {
      segmentationId,
      label,
      segments,
      collectionId: options?.collectionId ?? 'default',
      source: {
        FrameOfReferenceUID: options?.FrameOfReferenceUID ?? displaySet.FrameOfReferenceUID,
        displaySetId: displaySet.displaySetInstanceUID,
      },
      representation: {
        type: segmentationType,
        data:
          segmentationType === CONTOUR
            ? { geometryIds: [], referencedImageIds: displaySet.imageIds }
            : {
                imageIds: derivedImages.map(image => image.imageId),
                referencedImageIds: referenceImageIds,
              },
      },
      labelIsGenerated: options?.labelIsGenerated ?? !options?.label,
      fallbackLabel: `S:${displaySet.SeriesNumber} ${displaySet.Modality}`,
      cachedStats: { info: `S${displaySet.SeriesNumber}: ${displaySet.SeriesDescription}` },
    };
    this.addOrUpdateSegmentation(segmentationPublicInput);
    return segmentationId;
  }

  /** Share one decode between panes. A display set object can be reused for
   * a new SOP instance, so neither the UID nor a global promise is sufficient. */
  loadRead(
    read: AppTypes.DisplaySet,
    decode: (isCurrent: () => boolean) => Promise<object>,
    register = true
  ): Promise<void> {
    const pending = this.loads.get(read);
    if (pending?.current()) {
      pending.register ||= register;
      return pending.promise;
    }
    const {
      displaySetInstanceUID: id,
      SOPInstanceUID: sop,
      instance,
      referencedDisplaySetInstanceUID: reference,
    } = read;
    const existing = cstSegmentation.state.getSegmentation(id);
    if (read.isLoaded && existing) return Promise.resolve();
    const registry = this.servicesManager.services.displaySetService;
    const source = registry.getDisplaySetByUID(reference);
    const registered = registry.getDisplaySetByUID(id);
    const current = () =>
      this.loads.get(read)?.current === current &&
      read.instance === instance &&
      read.SOPInstanceUID === sop &&
      read.displaySetInstanceUID === id &&
      read.referencedDisplaySetInstanceUID === reference &&
      (!registered || registry.getDisplaySetByUID(id) === read) &&
      registry.getDisplaySetByUID(reference) === source;
    const check = () => {
      if (!current())
        throw new DOMException('The read changed while it was loading.', 'AbortError');
      if (cstSegmentation.state.getSegmentation(id)) {
        throw new Error('A different segmentation already uses this display set ID.');
      }
    };
    read.loading = true;
    const promise = Promise.resolve()
      .then(async () => {
        check();
        const decoded = await decode(current);
        check();
        Object.assign(read, decoded);
        if (!this.loads.get(read).register) return;
        if (read.Modality === 'RTSTRUCT') {
          await this.createSegmentationForRTDisplaySet(read, { type: CONTOUR, check });
        } else {
          await this.createSegmentationForSEGDisplaySet(read);
        }
      })
      .finally(() => {
        if (this.loads.get(read)?.current !== current) return;
        this.loads.delete(read);
        read.loading = false;
      });
    this.loads.set(read, { current, register, promise });
    return promise;
  }

  public async createSegmentationForSEGDisplaySet(
    segDisplaySet,
    options: {
      segmentationId?: string;
      type: csToolsEnums.SegmentationRepresentations;
    } = {
      type: LABELMAP,
    }
  ): Promise<string> {
    const { type } = options;
    let { segmentationId } = options;
    const { labelMapImages } = segDisplaySet;

    if (type !== LABELMAP) {
      throw new Error('Only labelmap type is supported for SEG display sets right now');
    }

    if (!labelMapImages || !labelMapImages.length) {
      throw new Error('SEG reading failed');
    }

    segmentationId = segmentationId ?? segDisplaySet.displaySetInstanceUID;
    const referencedDisplaySetInstanceUID = segDisplaySet.referencedDisplaySetInstanceUID;
    const referencedDisplaySet = this.servicesManager.services.displaySetService.getDisplaySetByUID(
      referencedDisplaySetInstanceUID
    );

    const images = referencedDisplaySet.instances;

    if (!images.length) {
      throw new Error('No instances were provided for the referenced display set of the SEG');
    }

    // Use the same imageIds as SEG parse (_loadSegments stores these on segDisplaySet).
    const imageIds =
      segDisplaySet.referencedImageIds ||
      (referencedDisplaySet.imageIds as string[] | undefined) ||
      images.map(image => image.imageId);

    if (!imageIds?.length) {
      throw new Error('referencedDisplaySet has no imageIds for SEG');
    }
    const derivedImages = labelMapImages?.flat();
    const derivedImageIds = derivedImages.map(image => image.imageId);

    // Note: instance runtime props (frameNumber, imageId, url, ...) are
    // intentionally non-enumerable, so this spread deliberately does NOT copy
    // them — frameNumber must not be carried onto these derived image entries.
    // Read such props off the original instance, never off a copy.
    segDisplaySet.images = derivedImages.map(image => ({
      ...image,
      ...metaData.get('instance', image.referencedImageId),
    }));

    segDisplaySet.imageIds = derivedImageIds;

    // We should parse the segmentation as separate slices to support overlapping segments.
    // This parsing should occur in the CornerstoneJS library adapters.
    // For now, we use the volume returned from the library and chop it here.
    let firstSegmentedSliceImageId = null;
    for (let i = 0; i < derivedImages.length; i++) {
      const voxelManager = derivedImages[i].voxelManager as csTypes.IVoxelManager<number>;
      const scalarData = voxelManager.getScalarData();
      voxelManager.setScalarData(scalarData);

      // Check if this slice has any non-zero voxels and we haven't found one yet
      if (!firstSegmentedSliceImageId && scalarData.some(value => value !== 0)) {
        firstSegmentedSliceImageId = derivedImages[i].referencedImageId;
      }
    }

    // assign the first non zero voxel image id to the segDisplaySet
    segDisplaySet.firstSegmentedSliceImageId = firstSegmentedSliceImageId;

    const segmentsInfo = segDisplaySet.segMetadata.data;

    const segments: { [segmentIndex: string]: cstTypes.Segment } = {};

    segmentsInfo.forEach((segmentInfo, index) => {
      if (index === 0) {
        return;
      }

      const {
        SegmentedPropertyCategoryCodeSequence,
        SegmentNumber,
        SegmentLabel,
        SegmentAlgorithmType,
        SegmentAlgorithmName,
        SegmentedPropertyTypeCodeSequence,
        rgba,
      } = segmentInfo;

      const segmentIndex = Number(SegmentNumber);

      const centroid = segDisplaySet.centroids?.get(index);
      const imageCentroidXYZ = centroid?.image || { x: 0, y: 0, z: 0 };
      const worldCentroidXYZ = centroid?.world || { x: 0, y: 0, z: 0 };

      segments[segmentIndex] = {
        segmentIndex,
        color: rgba,
        label: SegmentLabel || `Segment ${SegmentNumber}`,
        locked: false,
        cachedStats: {
          center: {
            image: [imageCentroidXYZ.x, imageCentroidXYZ.y, imageCentroidXYZ.z],
            world: [worldCentroidXYZ.x, worldCentroidXYZ.y, worldCentroidXYZ.z],
          },
          modifiedTime: segDisplaySet.SeriesDate,
          category: SegmentedPropertyCategoryCodeSequence
            ? SegmentedPropertyCategoryCodeSequence.CodeMeaning
            : '',
          type: SegmentedPropertyTypeCodeSequence
            ? SegmentedPropertyTypeCodeSequence.CodeMeaning
            : '',
          algorithmType: SegmentAlgorithmType,
          algorithmName: SegmentAlgorithmName,
        },
      };
    });

    // An overlapping SEG is registered as multiple labelmap layers (slice
    // rendering), and any other SEG as a single layer.
    const seg = assembleSegmentationDataForSEG({
      segmentationId,
      segDisplaySet,
      derivedImageIds,
      referencedImageIds: imageIds as string[],
      label: segDisplaySet.SeriesDescription,
      fallbackLabel: `S:${segDisplaySet.SeriesNumber} ${segDisplaySet.Modality}`,
      segments,
    });

    seg.source = {
      displaySetId: referencedDisplaySetInstanceUID,
      FrameOfReferenceUID: referencedDisplaySet.FrameOfReferenceUID,
    };
    seg.predecessorImageId = segDisplaySet.instance?.imageId;
    this.addOrUpdateSegmentation(seg);
    segDisplaySet.isLoaded = true;

    this._broadcastEvent(EVENTS.SEGMENTATION_LOADING_COMPLETE, {
      segmentationId,
      segDisplaySet,
    });

    return segmentationId;
  }

  public async createSegmentationForRTDisplaySet(
    rtDisplaySet,
    options: {
      check?: () => void;
      segmentationId?: string;
      type: csToolsEnums.SegmentationRepresentations;
    } = {
      type: CONTOUR,
    }
  ): Promise<string> {
    const { type } = options;
    let { segmentationId } = options;

    // Currently, only contour representation is supported for RT display
    if (type !== CONTOUR) {
      throw new Error('Only contour type is supported for RT display sets right now');
    }

    // Assign segmentationId if not provided
    segmentationId = segmentationId ?? rtDisplaySet.displaySetInstanceUID;
    const { structureSet } = rtDisplaySet;

    if (!structureSet) {
      throw new Error(
        'To create the contours from RT displaySet, the displaySet should be loaded first. You can perform rtDisplaySet.load() before calling this method.'
      );
    }

    const rtDisplaySetUID = rtDisplaySet.displaySetInstanceUID;
    const referencedDisplaySet = this.servicesManager.services.displaySetService.getDisplaySetByUID(
      rtDisplaySet.referencedDisplaySetInstanceUID
    );

    const referencedImageIds = referencedDisplaySet.imageIds ?? [];
    const frameOfReferenceUID =
      structureSet.frameOfReferenceUID ??
      rtDisplaySet.FrameOfReferenceUID ??
      referencedDisplaySet.FrameOfReferenceUID;
    // Match SOP + frame, independently of the image-id scheme. A missing
    // frame in a multiframed instance is resolved by plane in Cornerstone.
    const byInstance = new Map<string, Map<number, string>>();
    for (const imageId of referencedImageIds) {
      const instance = metaData.get('instance', imageId);
      const uid = instance?.SOPInstanceUID;
      if (!uid) continue;
      if (!byInstance.has(uid)) byInstance.set(uid, new Map());
      byInstance.get(uid).set(Number(instance.frameNumber ?? 1), imageId);
    }
    // Opening the report follows the order of its source images. ROI order
    // and the order of contour points vary across RT writers.
    const segmentedFrames = new Set<string>();
    if (!structureSet.ROIContours?.length) {
      throw new Error(
        'The structureSet does not contain any ROIContours. Please ensure the structureSet is loaded first.'
      );
    }

    // Map ROI contours to RT Struct Data
    // The geometry cache can outlive a cancelled read of the same display set.
    const allRTStructData = mapROIContoursToRTStructData(
      structureSet,
      rtDisplaySetUID + ':' + csUtils.uuidv4()
    );

    // Sort by segmentIndex for consistency
    allRTStructData.sort((a, b) => a.segmentIndex - b.segmentIndex);

    const geometryIds: string[] = [];
    const segments: Record<number, cstTypes.Segment & { group?: unknown }> = {};
    // Process each segment similarly to the SEG function
    for (let i = 0; i < allRTStructData.length; i++) {
      const rtStructData = allRTStructData[i];

      const { data, id, color, segmentIndex, geometryId, group } = rtStructData;

      for (const contour of data ?? []) {
        const images = byInstance.get(contour.referencedSOPInstanceUID);
        if (!images) continue;
        contour.referencedImageId = contour.referencedFrameNumber
          ? images.get(contour.referencedFrameNumber)
          : images.size === 1
            ? images.values().next().value
            : undefined;
      }

      options.check?.();
      let geometry: csTypes.IGeometry;
      try {
        geometry = await geometryLoader.createAndCacheGeometry(geometryId, {
          geometryData: {
            data,
            id,
            color,
            frameOfReferenceUID,
            segmentIndex,
          },
          type: csEnums.GeometryType.CONTOUR,
        });
      } catch (e) {
        console.warn(`Error initializing contour for segment ${segmentIndex}:`, e);
        continue;
      }
      options.check?.();
      const contourSet = geometry.data as csTypes.IContourSet;
      const centroid = contourSet.centroid;

      geometryIds.push(geometryId);
      for (const contour of data ?? []) {
        if (contour.referencedImageId) segmentedFrames.add(contour.referencedImageId);
      }
      const segmentsCachedStats = {
        center: { world: centroid },
        modifiedTime: rtDisplaySet.SeriesDate, // Using SeriesDate as modifiedTime
      };

      segments[segmentIndex] = {
        label: id,
        segmentIndex,
        color,
        cachedStats: segmentsCachedStats,
        locked: false,
        group,
      };

      // Broadcast segment loading progress
      const numInitialized = geometryIds.length;
      const percentComplete = Math.round((numInitialized / allRTStructData.length) * 100);
      this._broadcastEvent(EVENTS.SEGMENT_LOADING_COMPLETE, {
        segmentationId,
        percentComplete,
        numSegments: allRTStructData.length,
      });
    }

    options.check?.();
    if (!geometryIds.length) throw new Error('No contour geometry was loaded for the RTSTRUCT');
    if (!segmentedFrames.size) {
      for (const uid of structureSet.ReferencedSOPInstanceUIDsSet ?? []) {
        const images = byInstance.get(uid);
        if (images?.size === 1) {
          segmentedFrames.add(images.values().next().value);
        }
      }
    }
    rtDisplaySet.firstSegmentedSliceImageId =
      referencedImageIds.find(id => segmentedFrames.has(id)) ?? null;
    this.addOrUpdateSegmentation({
      segmentationId,
      collectionId: rtDisplaySetUID,
      segments,
      source: {
        FrameOfReferenceUID: frameOfReferenceUID,
        displaySetId: rtDisplaySet.referencedDisplaySetInstanceUID,
      },
      activeSegmentIndex: Object.keys(segments)
        .map(Number)
        .find(index => index > 0),
      label: rtDisplaySet.SeriesDescription,
      fallbackLabel: `S:${rtDisplaySet.SeriesNumber} ${rtDisplaySet.Modality}`,
      predecessorImageId: rtDisplaySet.instance?.imageId,
      representation: { type: CONTOUR, data: { geometryIds, referencedImageIds } },
    });
    rtDisplaySet.isLoaded = true;
    this._broadcastEvent(EVENTS.SEGMENTATION_LOADING_COMPLETE, { segmentationId, rtDisplaySet });

    return segmentationId;
  }

  /**
   * Adds or updates a segmentation in the state
   * @param segmentationId - The ID of the segmentation to add or update
   * @param data - The data to add or update the segmentation with
   *
   * @remarks
   * This method handles the addition or update of a segmentation in the state.
   * If the segmentation already exists, it updates the existing segmentation.
   * If the segmentation does not exist, it adds a new segmentation.
   */
  public addOrUpdateSegmentation(
    data: cstTypes.SegmentationPublicInput | Partial<cstTypes.Segmentation>
  ) {
    const segmentationId = data.segmentationId;
    const existingSegmentation = cstSegmentation.state.getSegmentation(segmentationId);

    if (existingSegmentation) {
      // Update the existing segmentation
      this.updateSegmentationInSource(segmentationId, data as Partial<cstTypes.Segmentation>);
    } else if (
      'representation' in data &&
      (data as cstTypes.SegmentationPublicInput).representation
    ) {
      // Add a new segmentation
      this.addSegmentationToSource(data as cstTypes.SegmentationPublicInput);
    } else {
      console.warn(
        `addOrUpdateSegmentation: skipping add for ${segmentationId} — missing representation`
      );
    }
  }

  public setActiveSegmentation(viewportId: string, segmentationId: string): void {
    this.getViewportDisplay(viewportId)?.update({ activeSegmentationId: segmentationId });
  }

  /**
   * Gets the active segmentation for a viewport
   * @param viewportId - The ID of the viewport to get the active segmentation for
   * @returns The active segmentation object, or null if no segmentation is active
   *
   * @remarks
   * This method retrieves the currently active segmentation for the specified viewport.
   * The active segmentation is the one that is currently selected for editing operations.
   * Returns null if no segmentation is active in the viewport.
   */
  public getActiveSegmentation(viewportId: string): cstTypes.Segmentation | null {
    const id = this.getViewportDisplay(viewportId)?.activeSegmentationId;
    return id ? (this.getSegmentation(id) ?? null) : null;
  }

  /**
   * Gets the active segment from the active segmentation in a viewport
   * @param viewportId - The ID of the viewport to get the active segment from
   * @returns The active segment object, or undefined if no segment is active
   *
   * @remarks
   * This method retrieves the currently active segment from the active segmentation
   * in the specified viewport. The active segment is the one that is currently
   * selected for editing operations. Returns undefined if no segment is active or
   * if there is no active segmentation.
   */
  public getActiveSegment(viewportId: string): cstTypes.Segment | undefined {
    const activeSegmentation = this.getActiveSegmentation(viewportId);

    if (!activeSegmentation) {
      return;
    }

    const { segments, activeSegmentIndex } = activeSegmentation;
    return activeSegmentIndex ? segments[activeSegmentIndex] : undefined;
  }

  public hasCustomStyles(specifier: StyleSpecifier) {
    return !csUtils.deepEqual(this.getStyle(specifier), display.getStyle(specifier.type));
  }

  public getStyle = ({ viewportId, segmentationId, segmentIndex, type }: StyleSpecifier) => {
    const settings = viewportId ? this.getViewportDisplay(viewportId) : display;
    return (
      settings?.getStyle(styleTarget(segmentationId, segmentIndex, type), type) ??
      display.getStyle(type)
    );
  };

  public setStyle = (specifier: StyleSpecifier, style: cstTypes.DisplayStyle, merge = true) => {
    const { viewportId, segmentationId, segmentIndex, type } = specifier;
    const settings = viewportId ? this.getViewportDisplay(viewportId) : display;
    if (!settings) return;
    const target = styleTarget(segmentationId, segmentIndex, type);
    if (!merge) settings.setStyle(target, null, type);
    if (Object.keys(style).length) settings.setStyle(target, style, type);
    this._broadcastEvent(EVENTS.SEGMENTATION_STYLE_MODIFIED, { specifier, style, merge });
  };

  public resetToGlobalStyle = () => {
    const { cornerstoneViewportService } = this.servicesManager.services;
    for (const id of cornerstoneViewportService.getViewportIds())
      this.getViewportDisplay(id)?.resetStyles();
  };

  public getNextAvailableSegmentIndex(segmentationId: string): number {
    const csSegmentation = this.getCornerstoneSegmentation(segmentationId);
    // grab the next available segment index based on the object keys,
    // so basically get the highest segment index value + 1

    const segmentKeys = Object.keys(csSegmentation.segments);
    return segmentKeys.length === 0 ? 1 : Math.max(...segmentKeys.map(Number)) + 1;
  }

  /** Cornerstone owns metadata, label bindings, pixels and undo as one edit. */
  public addSegment(
    segmentationId: string,
    config: {
      segmentIndex?: number;
      label?: string;
      isLocked?: boolean;
      active?: boolean;
      color?: csTypes.Color;
      visibility?: boolean;
      cachedStats?: Record<string, unknown>;
    } = {}
  ): number | false {
    const { isLocked, active, visibility, ...properties } = config;
    const segmentIndex =
      properties.segmentIndex ?? this.getNextAvailableSegmentIndex(segmentationId);
    if (segmentIndex === 0)
      throw new Error(i18n.t('Segment') + ' index 0 is reserved for "no label"');
    const index = cstSegmentation.addSegment(
      segmentationId,
      {
        ...properties,
        segmentIndex,
        locked: isLocked,
        label: properties.label ?? `${i18n.t('Segment')} ${segmentIndex}`,
      },
      { recordHistory: true, select: active }
    );
    if (index && visibility !== undefined)
      display.setVisible({ segmentationId, segmentIndex: index }, visibility);
    return index;
  }

  public removeSegment(
    segmentationId: string,
    segmentIndex: number,
    options?: { skipRecordingHistory?: boolean }
  ) {
    return cstSegmentation.removeSegment(segmentationId, segmentIndex, {
      recordHistory: !options?.skipRecordingHistory,
    });
  }

  public setSegmentVisibility(
    viewportId: string,
    segmentationId: string,
    segmentIndex: number,
    isVisible: boolean,
    type?: csToolsEnums.SegmentationRepresentations
  ): void {
    this.getViewportDisplay(viewportId)?.setVisible({ segmentationId, segmentIndex }, isVisible);
  }

  /**
   * Sets the locked status of a segment in a segmentation.
   *
   * @param segmentationId - The ID of the segmentation containing the segment.
   * @param segmentIndex - The index of the segment to set the locked status for.
   * @param isLocked - The new locked status of the segment.
   *
   * @remarks
   * This method updates the locked status of a specific segment within a segmentation.
   * A locked segment cannot be modified or edited.
   */
  public setSegmentLocked(segmentationId: string, segmentIndex: number, isLocked: boolean): void {
    display.setLocked({ segmentationId, segmentIndex }, isLocked);
  }

  public toggleSegmentLocked(segmentationId: string, segmentIndex: number) {
    const segment = this.getSegmentation(segmentationId)?.segments[segmentIndex];
    return !!segment && display.setLocked({ segmentationId, segmentIndex }, !segment.locked);
  }

  public toggleSegmentVisibility(viewportId: string, segmentationId: string, segmentIndex: number) {
    const view = this.getViewportDisplay(viewportId);
    const target = { segmentationId, segmentIndex };
    const segment = view?.inspect(target);
    if (!segment?.eligible) return;
    if (view.inspect({ segmentationId })?.eye === false) {
      // The reader hid all rows, then asked to see this one. Reopen the
      // parent and isolate this segment in one viewport update.
      const indices = Object.keys(this.getSegmentation(segmentationId).segments)
        .map(Number)
        .filter(Boolean);
      view.update({
        overrides: [
          { target: { segmentationId }, visible: true },
          ...indices.map(index => ({
            target: { segmentationId, segmentIndex: index },
            visible: index === segmentIndex,
          })),
        ],
      });
      return;
    }
    view.setVisible(target, !segment.eye);
  }

  /**
   * Sets the color of a specific segment in a segmentation.
   *
   * @param viewportId - The ID of the viewport containing the segmentation
   * @param segmentationId - The ID of the segmentation containing the segment
   * @param segmentIndex - The index of the segment to set the color for
   * @param color - The new color to apply to the segment as an array of RGBA values
   *
   * @remarks
   * This method updates the color of a specific segment within a segmentation.
   * The color parameter should be an array of 4 numbers representing RGBA values.
   */
  public setSegmentColor(
    viewportId: string,
    segmentationId: string,
    segmentIndex: number,
    color: csTypes.Color
  ): void {
    cstSegmentation.updateSegment(
      { segmentationId, segmentIndex },
      { color },
      { recordHistory: true }
    );
  }

  public getSegmentColor(viewportId: string, segmentationId: string, segmentIndex: number) {
    return (this.getViewportDisplay(viewportId) ?? display).getSegmentColor({
      segmentationId,
      segmentIndex,
    });
  }

  /**
   * Gets the labelmap volume for a segmentation
   * @param segmentationId - The ID of the segmentation to get the labelmap volume for
   * @returns The labelmap volume for the segmentation, or null if not found
   *
   * @remarks
   * This method retrieves the labelmap volume data for a specific segmentation.
   * The labelmap volume contains the actual segmentation data in the form of a 3D volume.
   * Returns null if the segmentation does not have valid labelmap volume data.
   */
  public getLabelmapVolume(segmentationId: string) {
    const csSegmentation = cstSegmentation.state.getSegmentation(segmentationId);
    const labelmapData = csSegmentation.representationData[
      LABELMAP
    ] as cstTypes.LabelmapToolOperationDataVolume;

    if (!labelmapData || !labelmapData.volumeId) {
      return null;
    }

    const { volumeId } = labelmapData;
    const labelmapVolume = cache.getVolume(volumeId);

    return labelmapVolume;
  }

  /**
   * Sets the label for a specific segment in a segmentation
   * @param segmentationId - The ID of the segmentation containing the segment
   * @param segmentIndex - The index of the segment to set the label for
   * @param label - The new label to apply to the segment
   *
   * @remarks
   * This method updates the text label of a specific segment within a segmentation.
   * The label is used to identify and describe the segment in the UI.
   */
  public setSegmentLabel(segmentationId: string, segmentIndex: number, label: string) {
    return cstSegmentation.updateSegment(
      { segmentationId, segmentIndex },
      { label },
      { recordHistory: true }
    );
  }

  /**
   * Sets the active segment for a segmentation
   * @param segmentationId - The ID of the segmentation containing the segment
   * @param segmentIndex - The index of the segment to set as active
   *
   * @remarks
   * This method updates which segment is considered "active" within a segmentation.
   * The active segment is typically highlighted and available for editing operations.
   */
  public setActiveSegment(segmentationId: string, segmentIndex: number): void {
    this._setActiveSegment(segmentationId, segmentIndex);
  }

  /**
   * Controls whether inactive segmentations should be rendered in a viewport
   * @param viewportId - The ID of the viewport to update
   * @param renderInactive - Whether inactive segmentations should be rendered
   *
   * @remarks
   * This method configures if segmentations that are not currently active
   * should still be visible in the specified viewport. This can be useful
   * for comparing or viewing multiple segmentations simultaneously.
   */
  public setRenderInactiveSegmentations(viewportId: string, renderInactive: boolean): void {
    this.getViewportDisplay(viewportId)?.update({ renderInactiveSegmentations: renderInactive });
  }

  /**
   * Gets whether inactive segmentations are being rendered for a viewport
   * @param viewportId - The ID of the viewport to check
   * @returns boolean indicating if inactive segmentations are rendered
   *
   * @remarks
   * This method retrieves the current rendering state for inactive segmentations
   * in the specified viewport. Returns true if inactive segmentations are visible.
   */
  public getRenderInactiveSegmentations(viewportId: string): boolean {
    return (
      this.getViewportDisplay(viewportId)?.renderInactiveSegmentations ??
      display.renderInactiveSegmentations
    );
  }
  /** Exports can start during a debounce. Compute directly from committed
   * pixels and let the caller check the revision before publishing. */
  public async getSegmentStatistics(segmentationId: string, viewportId: string) {
    const { cornerstoneViewportService, customizationService } = this.servicesManager.services;
    const result = await calculateSegmentStats({
      segmentationId,
      segmentation: this.getSegmentation(segmentationId),
      readableText: customizationService.getCustomization('panelSegmentation.readableText'),
      viewport: cornerstoneViewportService.getCornerstoneViewport(viewportId),
    });
    return result?.changes;
  }

  /**
   * Sets statistics for a group of segmentations
   * @param segmentationIds - Array of segmentation IDs that form the group
   * @param stats - Statistics object containing metrics for the segmentation group
   *
   * @remarks
   * This method stores statistical data for a group of related segmentations.
   * The stats are stored using a composite key created from the sorted and joined
   */
  public setSegmentationGroupStats(segmentationIds: string[], stats: any, group?: number) {
    const groupId = this.getGroupId(segmentationIds, group);
    this._segmentationGroupStatsMap.set(groupId, stats);
  }

  /**
   * Gets statistics for a group of segmentations
   * @param segmentationIds - Array of segmentation IDs that form the group
   * @returns The stored statistics object for the segmentation group if found, undefined otherwise
   */
  public getSegmentationGroupStats(segmentationIds: string[], group?: number) {
    const groupId = this.getGroupId(segmentationIds, group);
    return this._segmentationGroupStatsMap.get(groupId);
  }

  private getGroupId(segmentationIds: string[], group?: number) {
    return JSON.stringify([group, [...segmentationIds].sort()]);
  }

  private invalidateGroupStats(segmentationId: string) {
    for (const key of this._segmentationGroupStatsMap.keys()) {
      const [, ids] = JSON.parse(key);
      if (ids.includes(segmentationId)) this._segmentationGroupStatsMap.delete(key);
    }
  }

  public toggleSegmentationVisibility(viewportId: string, segmentationId: string) {
    const view = this.getViewportDisplay(viewportId);
    const target = { segmentationId };
    const mask = view?.inspect(target);
    if (!mask?.eligible) return;
    const hidden = Object.keys(this.getSegmentation(segmentationId).segments)
      .map(Number)
      .filter(Boolean)
      .map(segmentIndex => ({ segmentationId, segmentIndex }))
      .filter(child => view.inspect(child)?.eye === false);
    // The panel control means "show all" for a mixed selection.
    if (!hidden.length) {
      view.setVisible(target, !mask.eye);
      return;
    }
    const targets: cstTypes.DisplayTarget[] = mask.eye ? hidden : [target, ...hidden];
    view.update({ overrides: targets.map(target => ({ target, visible: true })) });
  }

  public getViewportIdsWithSegmentation(segmentationId: string) {
    return this.servicesManager.services.cornerstoneViewportService
      .getViewportIds()
      .filter(id => this.getViewportDisplay(id)?.inspect({ segmentationId })?.wouldDraw);
  }

  /**
   * Completely removes a segmentation from the state
   * @param segmentationId - The ID of the segmentation to remove.
   */
  public remove(segmentationId: string): void {
    cstSegmentation.removeSegmentation(segmentationId);
  }

  public removeAllSegmentations(): void {
    cstSegmentation.removeAllSegmentations();
  }

  /**
   * Jumps to the next slice that contains the specified segment in the viewport.
   * For labelmaps, it jumps to the segment center. For contours, it cycles through
   * all slices that contain contour data for the segment.
   *
   * @param segmentationId - The ID of the segmentation
   * @param segmentIndex - The index of the segment to jump to
   * @param viewportId - Optional viewport ID. If not provided, applies to all viewports with this segmentation
   * @param highlightAlpha - Alpha value for highlighting (0-1)
   * @param highlightSegment - Whether to highlight the segment after jumping
   * @param animationLength - Length of highlight animation in milliseconds
   * @param highlightHideOthers - Whether to hide other segments during highlight
   * @param animationFunctionType - The easing function to use for animation
   */
  public jumpToSegmentNext(
    segmentationId: string,
    segmentIndex: number,
    forViewportId?: string,
    direction = 1,
    highlightAlpha = 0.9,
    highlightSegment = true,
    animationLength = 750,
    highlightHideOthers = false,
    animationFunctionType: EasingFunctionEnum = EasingFunctionEnum.EASE_IN_OUT
  ): void {
    const viewportIds = forViewportId
      ? [forViewportId]
      : this.getViewportIdsWithSegmentation(segmentationId);

    viewportIds.forEach(viewportId => {
      const representations = this.getPanelSegmentations(viewportId, {
        segmentationId,
      });

      if (!representations || representations.length === 0) {
        return;
      }

      const representation = representations[0];
      const { type } = representation;

      // For contours, check if we have a segment center.
      const center =
        type === CONTOUR
          ? this._getSegmentCenter(
              this.getSegmentation(segmentationId),
              segmentIndex,
              this.servicesManager.services.cornerstoneViewportService.getCornerstoneViewport(
                viewportId
              )
            )
          : undefined;
      const canUseSegmentCenter = type !== CONTOUR || !!center;
      if (canUseSegmentCenter) {
        this.jumpToSegmentCenter(
          segmentationId,
          segmentIndex,
          viewportId,
          highlightAlpha,
          highlightSegment,
          animationLength,
          highlightHideOthers,
          animationFunctionType,
          center
        );
        return;
      }

      const viewport =
        this.servicesManager.services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
      if (!viewport) {
        return;
      }

      const viewRefs = this._getContourViewReferences(segmentationId, viewport, segmentIndex);
      if (!viewRefs) {
        return;
      }

      // Get the current slice index
      const currentSliceIndex = (viewport as PlanarViewport).getCurrentImageIdIndex();
      let nearestSliceIndex = null;
      let loopSliceIndex = null;

      for (const [sliceIndex] of viewRefs.entries()) {
        // Track loop index for wraparound (smallest for forward, largest for backward)
        if (direction > 0) {
          if (loopSliceIndex === null || sliceIndex < loopSliceIndex) {
            loopSliceIndex = sliceIndex;
          }
        } else {
          if (loopSliceIndex === null || sliceIndex > loopSliceIndex) {
            loopSliceIndex = sliceIndex;
          }
        }

        if (direction > 0) {
          // Forward direction: find nearest slice after current
          if (sliceIndex <= currentSliceIndex) {
            continue;
          }
          if (nearestSliceIndex === null || sliceIndex < nearestSliceIndex) {
            nearestSliceIndex = sliceIndex;
          }
        } else {
          // Backward direction: find nearest slice before current
          if (sliceIndex >= currentSliceIndex) {
            continue;
          }
          if (nearestSliceIndex === null || sliceIndex > nearestSliceIndex) {
            nearestSliceIndex = sliceIndex;
          }
        }
      }

      // Wraparound: if no slice found in direction, use loop index
      nearestSliceIndex = nearestSliceIndex ?? loopSliceIndex;
      if (nearestSliceIndex === null) {
        return;
      }
      const viewRef = viewRefs.get(nearestSliceIndex);
      navigateToReference(viewport, viewRef);
      viewport.render();
    });
  }

  /**
   * Jumps the viewport to the center of hte given segment.
   * Only works for labelmaps, and may result in not showing any contours.
   */
  public jumpToSegmentCenter(
    segmentationId: string,
    segmentIndex: number,
    viewportId?: string,
    highlightAlpha = 0.9,
    highlightSegment = true,
    animationLength = 750,
    highlightHideOthers = false,
    animationFunctionType: EasingFunctionEnum = EasingFunctionEnum.EASE_IN_OUT,
    center?: { image?: csTypes.Point3; world: csTypes.Point3 }
  ): void {
    const segmentation = center ? undefined : this.getSegmentation(segmentationId);
    if (!center && !segmentation?.segments[segmentIndex]?.cachedStats) {
      console.warn('No center found for segmentation', segmentationId, segmentIndex);
      return;
    }
    const viewportIds = viewportId
      ? [viewportId]
      : this.getViewportIdsWithSegmentation(segmentationId);

    viewportIds.forEach(viewportId => {
      const viewport =
        this.servicesManager.services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
      if (!viewport) {
        return;
      }

      const resolvedCenter = center ?? this._getSegmentCenter(segmentation, segmentIndex, viewport);
      if (!resolvedCenter?.world?.every(Number.isFinite)) {
        console.warn('No center found for segmentation', segmentationId, segmentIndex);
        return;
      }
      cstUtils.navigatePlanarViewportToPoint(viewport, resolvedCenter.world);
      viewport.render();

      highlightSegment &&
        this.highlightSegment(
          segmentationId,
          segmentIndex,
          viewportId,
          highlightAlpha,
          animationLength,
          highlightHideOthers,
          animationFunctionType
        );
    });
  }

  /** One independent animation per pane. A flash changes only transient
   * rendering state and never restores a stale presentation snapshot. */
  public highlightSegment(
    segmentationId: string,
    segmentIndex: number,
    viewportId?: string,
    alpha = 0.9,
    animationLength = 750,
    hideOthers = false,
    animationFunctionType: EasingFunctionEnum = EasingFunctionEnum.EASE_IN_OUT
  ): void {
    const segment = this.getCornerstoneSegmentation(segmentationId)?.segments[segmentIndex];
    if (!segment) return;
    const target = { segmentationId, segmentIndex };
    const { cornerstoneViewportService: panes } = this.servicesManager.services;
    const ids = viewportId ? [viewportId] : this.getViewportIdsWithSegmentation(segmentationId);

    for (const id of ids) {
      const viewport = panes.getCornerstoneViewport(id);
      const view = this.getViewportDisplay(id);
      if (!view) continue;
      const [row] = this.getPanelSegmentations(id, { segmentationId });
      if (!row || (row.type !== LABELMAP && row.type !== CONTOUR)) continue;
      const previous = this._segmentHighlights.get(id);
      if (
        previous?.viewport === viewport &&
        previous.segment === segment &&
        previous.type === row.type
      )
        continue;
      previous?.stop();
      const base = view.getStyle(target, row.type);
      const easing = EasingFunctionMap.get(animationFunctionType);
      const siblings = hideOthers
        ? Object.keys(row.segments)
            .map(Number)
            .filter(n => n > 0 && n !== segmentIndex)
            .map(index => ({ segmentationId, segmentIndex: index }))
        : [];
      let start: number;
      const animation: SegmentHighlight = {
        segmentationId,
        segment,
        viewport,
        type: row.type,
        stop: () => {
          if (this._segmentHighlights.get(id) !== animation) return;
          this._segmentHighlights.delete(id);
          if (viewport.isDestroyed) return;
          for (const sibling of siblings) view.setHighlight(sibling, null);
          view.setHighlight(target, null);
        },
      };
      const frame = (time: number) => {
        if (this._segmentHighlights.get(id) !== animation) return;
        try {
          const current = this.getCornerstoneSegmentation(segmentationId)?.segments[segmentIndex];
          if (
            !current ||
            current.segmentUID !== segment.segmentUID ||
            panes.getCornerstoneViewport(id) !== viewport ||
            viewport.isDestroyed
          ) {
            animation.stop();
            return;
          }
          if (start === undefined) {
            start = time;
            for (const sibling of siblings)
              view.setHighlight(sibling, {
                renderFill: true,
                renderFillInactive: true,
                fillAlpha: 0,
                fillAlphaInactive: 0,
                renderOutline: false,
                renderOutlineInactive: false,
              });
          }
          const progress = animationLength > 0 ? (time - start) / animationLength : 1;
          if (progress >= 1) {
            animation.stop();
            return;
          }
          const pulse = 1 - Math.abs(2 * easing(progress) - 1);
          if (row.type === LABELMAP) {
            const initial =
              (row.active ? base.fillAlpha : base.fillAlphaInactive) ?? base.fillAlpha ?? 0;
            const fill = initial + (alpha - initial) * pulse;
            view.setHighlight(target, { fillAlpha: fill, fillAlphaInactive: fill });
          } else {
            const width =
              ((row.active ? base.outlineWidth : base.outlineWidthInactive) ??
                base.outlineWidth ??
                1) *
              (1 + 4 * pulse);
            view.setHighlight(target, {
              outlineWidth: width,
              outlineWidthInactive: width,
              outlineWidthAutoGenerated: width,
            });
          }
          requestAnimationFrame(frame);
        } catch (error) {
          try {
            animation.stop();
          } catch {
            /* Preserve the first rendering error. */
          }
          throw error;
        }
      };
      this._segmentHighlights.set(id, animation);
      requestAnimationFrame(frame);
    }
  }

  private addSegmentationToSource(segmentationPublicInput: cstTypes.SegmentationPublicInput) {
    cstSegmentation.addSegmentations([segmentationPublicInput]);
  }

  private updateSegmentationInSource(
    segmentationId: string,
    payload: Partial<cstTypes.Segmentation>
  ) {
    cstSegmentation.updateSegmentations([{ segmentationId, payload }]);
  }

  private _initSegmentationService() {
    eventTarget.addEventListener(csToolsEnums.Events.DISPLAY_MODIFIED, this._onDisplayModified);
    eventTarget.addEventListener(
      csToolsEnums.Events.SEGMENTATION_MODIFIED,
      this._onSegmentationModifiedFromSource
    );

    eventTarget.addEventListener(
      csToolsEnums.Events.SEGMENTATION_REMOVED,
      this._onSegmentationRemovedFromSource
    );

    eventTarget.addEventListener(
      csToolsEnums.Events.SEGMENTATION_DATA_MODIFIED,
      this._onSegmentationDataModifiedFromSource
    );

    eventTarget.addEventListener(
      csToolsEnums.Events.SEGMENTATION_ADDED,
      this._onSegmentationAddedFromSource
    );

    eventTarget.addEventListener(
      csToolsEnums.Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
      this._onAnnotationCutMergeProcessCompletedFromSource
    );
  }

  private getCornerstoneSegmentation(segmentationId: string) {
    return cstSegmentation.state.getSegmentation(segmentationId);
  }

  private _setActiveSegment(segmentationId: string, segmentIndex: number) {
    cstSegmentation.segmentIndex.setActiveSegmentIndex(segmentationId, segmentIndex);
  }

  private _getSegmentCenter(
    segmentation: cstTypes.Segmentation,
    segmentIndex: number,
    viewport: csTypes.IViewport
  ): { image?: csTypes.Point3; world: csTypes.Point3 } | undefined {
    if (!segmentation) return;
    const { segments } = segmentation;
    const cachedStats = statsForGroup(
      segments[segmentIndex]?.cachedStats,
      statisticsGroup(viewport, segmentation)
    );

    if (cachedStats?.center) {
      const { center } = cachedStats;

      return center as { image: csTypes.Point3; world: csTypes.Point3 };
    }

    if (cachedStats?.namedStats?.center) {
      return {
        world: cachedStats.namedStats.center.value,
      };
    }
  }

  private _onSegmentationDataModifiedFromSource = evt => {
    if (!evt.detail.voxelsUnchanged) this.invalidateGroupStats(evt.detail.segmentationId);
    this._broadcastEvent(this.EVENTS.SEGMENTATION_DATA_MODIFIED, evt.detail);
  };

  private _onDisplayModified = (event: cstTypes.EventTypes.DisplayModifiedEventType) => {
    const { target, viewportId, renderingEngineId } = event.detail;
    if (viewportId && renderingEngineId) {
      const viewport =
        this.servicesManager.services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
      if (!viewport || viewport.renderingEngineId !== renderingEngineId) return;
    }
    this._broadcastEvent(this.EVENTS.DISPLAY_MODIFIED, {
      segmentationId: target?.segmentationId,
      viewportId,
    });
  };

  private _onSegmentationModifiedFromSource = (
    evt: cstTypes.EventTypes.SegmentationModifiedEventType
  ) => {
    const { segmentationId } = evt.detail;

    this._broadcastEvent(this.EVENTS.SEGMENTATION_MODIFIED, {
      segmentationId,
    });
  };

  private _onSegmentationAddedFromSource = (
    evt: cstTypes.EventTypes.SegmentationAddedEventType
  ) => {
    const { segmentationId } = evt.detail;

    this._broadcastEvent(this.EVENTS.SEGMENTATION_ADDED, {
      segmentationId,
    });
  };

  private _onSegmentationRemovedFromSource = (
    evt: cstTypes.EventTypes.SegmentationRemovedEventType
  ) => {
    const { segmentationId } = evt.detail;

    this.invalidateGroupStats(segmentationId);
    for (const animation of this._segmentHighlights.values()) {
      if (animation.segmentationId === segmentationId) animation.stop();
    }

    this._broadcastEvent(this.EVENTS.SEGMENTATION_REMOVED, {
      segmentationId,
    });
  };

  private _onAnnotationCutMergeProcessCompletedFromSource = evt => {
    const { segmentationId } = evt.detail;
    this._broadcastEvent(this.EVENTS.SEGMENTATION_ANNOTATION_CUT_MERGE_PROCESS_COMPLETED, {
      segmentationId,
    });
  };

  /**
   * Gets slice indices for contour segmentations by checking view references from annotation metadata
   * @private
   */
  protected _getContourViewReferences(
    segmentationId: string,
    viewport: csTypes.IViewport,
    segmentIndex?: number
  ): Map<number, ViewReference> | undefined {
    const segmentation = cstSegmentation.state.getSegmentation(segmentationId);
    const contourData = segmentation.representationData[CONTOUR];

    if (!contourData || !contourData.annotationUIDsMap) {
      return;
    }

    const viewReferences = new Map<number, ViewReference>();
    // Iterate through the annotationUIDsMap
    contourData.annotationUIDsMap.forEach((annotationUIDs, currentSegmentIndex) => {
      // Filter by segment index if specified
      if (segmentIndex !== undefined && currentSegmentIndex !== segmentIndex) {
        return;
      }
      // Process each annotation UID
      annotationUIDs.forEach(annotationUID => {
        const annotation = cstAnnotation.state.getAnnotation(annotationUID);

        if (!annotation?.metadata) {
          return;
        }
        const { metadata } = annotation;
        // Check if the viewport can view this annotation's view reference with navigation
        const isViewable = viewport.isReferenceViewable(metadata, {
          withNavigation: true,
        });

        if (!isViewable) {
          return;
        }

        const { sliceIndex } = metadata;
        if (sliceIndex === undefined) {
          console.warn("Can't find slice index:", metadata);
          return;
        }

        viewReferences.set(sliceIndex, metadata);
      });
    });

    if (viewReferences.size === 0) {
      return;
    }
    return viewReferences;
  }
}

export default SegmentationService;
export { EVENTS, VALUE_TYPES };

import {
  cache,
  Enums as csEnums,
  eventTarget,
  geometryLoader,
  getEnabledElementByViewportId,
  imageLoader,
  Types as csTypes,
  utilities as csUtils,
  metaData,
} from '@cornerstonejs/core';
import { ViewportType } from '@cornerstonejs/core/enums';
import { isVolume3DViewportType } from '../../utils/getLegacyViewportType';

import {
  Enums as csToolsEnums,
  segmentation as cstSegmentation,
  Types as cstTypes,
  annotation as cstAnnotation,
} from '@cornerstonejs/tools';

import { PubSubService, Types as OHIFTypes } from '@ohif/core';
import i18n from '@ohif/i18n';

import { VOLUME_LOADER_SCHEME } from '../../constants';
import { mapROIContoursToRTStructData } from './RTSTRUCT/mapROIContoursToRTStructData';
import { SegmentationPresentation, SegmentationPresentationItem } from '../../types/Presentation';
import { EasingFunctionEnum, EasingFunctionMap } from '../../utils/transitions';
import { ViewReference } from '@cornerstonejs/core/types';
import {
  LegacySegmentationBackend,
  NextSegmentationBackend,
  type ISegmentationBackend,
  type ISegmentationServiceInternals,
} from './backends';
// Sanctioned flag read: the SEG data shape (single- vs multi-layer) is fixed at
// load time, before any target viewport exists, so this one seg-backend dispatch
// cannot use a per-viewport capability check and reads the session flag instead.
import { isNextViewportsEnabled } from '../../utils/nextViewports';
import { isNextViewport } from '../ViewportService/adapter';

const { DefaultHistoryMemo } = csUtils.HistoryMemo;

const {
  Labelmap: LABELMAP,
  Contour: CONTOUR,
  Surface: SURFACE,
} = csToolsEnums.SegmentationRepresentations;

const {
  getLabelmapImageIds,
  helpers: { convertStackToVolumeLabelmap },
  state: { addColorLUT },
  triggerSegmentationEvents: { triggerSegmentationRepresentationModified },
} = cstSegmentation;

export type SegmentRepresentation = {
  segmentIndex: number;
  color: csTypes.Color;
  opacity: number;
  visible: boolean;
};

export type SegmentationData = cstTypes.Segmentation;

export type SegmentationRepresentation = cstTypes.SegmentationRepresentation & {
  viewportId: string;
  id: string;
  label: string;
  fallbackLabel?: string;
  styles: cstTypes.RepresentationStyle;
  segments: {
    [key: number]: SegmentRepresentation;
  };
};

export type SegmentationInfo = {
  segmentation: SegmentationData;
  representation?: SegmentationRepresentation;
};

const EVENTS = {
  SEGMENTATION_MODIFIED: 'event::segmentation_modified',
  // fired when the segmentation is added
  SEGMENTATION_ADDED: 'event::segmentation_added',
  //
  SEGMENTATION_DATA_MODIFIED: 'event::segmentation_data_modified',
  // fired when the segmentation is removed
  SEGMENTATION_REMOVED: 'event::segmentation_removed',
  //
  // fired when segmentation representation is added
  SEGMENTATION_REPRESENTATION_MODIFIED: 'event::segmentation_representation_modified',
  // fired when segmentation representation is removed
  SEGMENTATION_REPRESENTATION_REMOVED: 'event::segmentation_representation_removed',
  //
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

// A selected segment's highlight: animating, or finished and still selected.
type SegmentHighlight = {
  segmentationId: string;
  segmentIndex: number;
  type: csToolsEnums.SegmentationRepresentations;
  state: 'highlighting' | 'selected';
};

const segmentHighlightKey = (
  segmentationId: string,
  segmentIndex: number,
  type: csToolsEnums.SegmentationRepresentations
) => `${segmentationId}:${segmentIndex}:${type}`;

class SegmentationService extends PubSubService implements ISegmentationServiceInternals {
  static REGISTRATION = {
    name: 'segmentationService',
    altName: 'SegmentationService',
    create: ({ servicesManager }: OHIFTypes.Extensions.ExtensionParams): SegmentationService => {
      return new SegmentationService({ servicesManager });
    },
  };

  private _segmentationIdToColorLUTIndexMap: Map<string, number>;
  private _segmentationSourceInfoMap: Map<
    string,
    {
      displaySetInstanceUID?: string;
      isReconstructable?: boolean;
      FrameOfReferenceUID?: string;
    }
  >;
  private _segmentationGroupStatsMap: Map<string, any>;
  private readonly _legacySegBackend: ISegmentationBackend;
  private readonly _nextSegBackend: ISegmentationBackend;
  readonly servicesManager: AppTypes.ServicesManager;
  // The highlighted segment's animation state, keyed by segmentHighlightKey. A
  // segment that is not selected has no entry. Each highlight runs as a
  // requestAnimationFrame loop that stops as soon as its entry is no longer current.
  private _segmentHighlights = new Map<string, SegmentHighlight>();
  readonly EVENTS = EVENTS;

  constructor({ servicesManager }) {
    super(EVENTS);

    this._segmentationIdToColorLUTIndexMap = new Map();
    this._segmentationSourceInfoMap = new Map();

    this.servicesManager = servicesManager;

    this._segmentationGroupStatsMap = new Map();

    // Segmentation backend twins (mirror the viewport backend family). Routed PER
    // VIEWPORT via _segBackend() using the adapter's isNextViewport predicate,
    // because a flag-on session can mix native and legacy viewports. Both are
    // constructed eagerly:
    // per-viewport dispatch has no per-session flag to defer on, and the twins read
    // state at call time (post-init), not at construction.
    this._legacySegBackend = new LegacySegmentationBackend(this);
    this._nextSegBackend = new NextSegmentationBackend();
  }

  /**
   * Picks the segmentation backend lane for a specific viewport: the native
   * ("next") twin for a raw GenericViewport (PlanarViewport), the legacy twin
   * otherwise. Mirrors viewportOperations' per-viewport dispatch.
   */
  private _segBackend(viewport: csTypes.IViewport): ISegmentationBackend {
    return isNextViewport(viewport) ? this._nextSegBackend : this._legacySegBackend;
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

  public getPresentation(viewportId: string): SegmentationPresentation {
    const segmentationPresentations: SegmentationPresentation = [];
    const segmentationsMap = new Map<string, SegmentationPresentationItem>();

    const representations = this.getSegmentationRepresentations(viewportId);
    for (const representation of representations) {
      if (!representation) {
        continue;
      }

      const { segmentationId, type } = representation;

      segmentationsMap.set(segmentationId, {
        segmentationId,
        type,
        hydrated: true,
        config: representation.config || {},
      });
    }

    // Check inside the removedDisplaySetAndRepresentationMaps to see if any of the representations are not hydrated
    // const hydrationMap = this._segmentationRepresentationHydrationMaps.get(presentationId);

    // if (hydrationMap) {
    //   hydrationMap.forEach(rep => {
    //     segmentationsMap.set(rep.segmentationId, {
    //       segmentationId: rep.segmentationId,
    //       type: rep.type,
    //       hydrated: rep.hydrated,
    //       config: rep.config || {},
    //     });
    //   });
    // }

    // // Convert the Map to an array
    segmentationPresentations.push(...segmentationsMap.values());

    return segmentationPresentations;
  }

  public getRepresentationsForSegmentation(
    segmentationId: string
  ): { viewportId: string; representations: any[] }[] {
    const representations =
      cstSegmentation.state.getSegmentationRepresentationsBySegmentationId(segmentationId);

    return representations;
  }

  /**
   * Retrieves segmentation representations (labelmap, contour, surface) based on specified criteria.
   *
   * @param viewportId - The ID of the viewport.
   * @param specifier - An object containing optional `segmentationId` and `type` to filter the representations.
   * @returns An array of `SegmentationRepresentation` matching the criteria, or an empty array if none are found.
   *
   * @remarks
   * This method filters the segmentation representations according to the provided `specifier`:
   * - **No `segmentationId` or `type` provided**: Returns all representations associated with the given `viewportId`.
   * - **Only `segmentationId` provided**: Returns all representations with that `segmentationId`, regardless of `viewportId`.
   * - **Only `type` provided**: Returns all representations of that `type` associated with the given `viewportId`.
   * - **Both `segmentationId` and `type` provided**: Returns representations matching both criteria, regardless of `viewportId`.
   */
  public getSegmentationRepresentations(
    viewportId: string,
    specifier: {
      segmentationId?: string;
      type?: csToolsEnums.SegmentationRepresentations;
    } = {}
  ): SegmentationRepresentation[] {
    // Get all representations for the viewportId
    const representations = cstSegmentation.state.getSegmentationRepresentations(
      viewportId,
      specifier
    );

    // Map to our SegmentationRepresentation type
    const ohifRepresentations = representations.map(repr =>
      this._toOHIFSegmentationRepresentation(viewportId, repr)
    );

    return ohifRepresentations;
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
      csToolsEnums.Events.SEGMENTATION_REPRESENTATION_MODIFIED,
      this._onSegmentationRepresentationModifiedFromSource
    );

    eventTarget.removeEventListener(
      csToolsEnums.Events.SEGMENTATION_REPRESENTATION_ADDED,
      this._onSegmentationRepresentationModifiedFromSource
    );

    eventTarget.removeEventListener(
      csToolsEnums.Events.SEGMENTATION_REPRESENTATION_REMOVED,
      this._onSegmentationRepresentationRemovedFromSource
    );

    eventTarget.removeEventListener(
      csToolsEnums.Events.SEGMENTATION_ADDED,
      this._onSegmentationAddedFromSource
    );

    this.reset();
  };

  public async addSegmentationRepresentation(
    viewportId: string,
    {
      segmentationId,
      predecessorImageId,
      type,
      config,
      suppressEvents = false,
    }: {
      segmentationId: string;
      predecessorImageId?: string;
      type?: csToolsEnums.SegmentationRepresentations;
      config?: {
        blendMode?: csEnums.BlendModes;
        useSliceRendering?: boolean;
      };
      suppressEvents?: boolean;
    }
  ): Promise<void> {
    const segmentation = this.getSegmentation(segmentationId);

    if (!segmentation) {
      console.warn(
        `addSegmentationRepresentation: segmentation "${segmentationId}" is not in state yet`
      );
      return;
    }

    if (!segmentation.predecessorImageId && predecessorImageId) {
      segmentation.predecessorImageId = predecessorImageId;
    }
    const csViewport = this.getAndValidateViewport(viewportId);

    if (!csViewport) {
      return;
    }

    // A stale/invalid segmentationId yields no segmentation; fail fast with a clear
    // message instead of dereferencing representationData deep inside the backend
    // classification below.
    if (!segmentation) {
      throw new Error(
        `SegmentationService: cannot add representation - segmentation "${segmentationId}" not found.`
      );
    }

    const colorLUTIndex = this._segmentationIdToColorLUTIndexMap.get(segmentationId);

    let isConverted = false;

    const defaultRepresentationType: csToolsEnums.SegmentationRepresentations =
      isVolume3DViewportType(csViewport) ? SURFACE : LABELMAP;
    let representationTypeToUse = type || defaultRepresentationType;

    if (
      (representationTypeToUse === LABELMAP || segmentation.representationData?.[LABELMAP]) &&
      !this._canAddLabelmapToViewport(viewportId, csViewport, segmentationId, segmentation)
    ) {
      return;
    }

    if (representationTypeToUse === LABELMAP) {
      let shouldSkip = false;
      ({
        representationTypeToUse,
        isConverted,
        shouldSkip = false,
      } = await this._segBackend(csViewport).classifyAndPrepareLabelmapAdd(
        csViewport,
        segmentation,
        viewportId,
        segmentationId,
        representationTypeToUse
      ));

      if (shouldSkip) {
        return;
      }

      // Overlap precondition: an overlapping SEG is registered as multiple labelmap
      // layers, but cornerstone only stacks them (slice rendering) when the viewport
      // renders as a volume slice (VTK_VOLUME_SLICE) — i.e. an MPR/volume viewport. On
      // a stack/acquisition viewport the render plan falls back to a single layer, so
      // only the primary group is visible. Warn rather than fail silently.
      const labelmapLayers = segmentation?.representationData?.[LABELMAP]?.labelmaps;
      const isOverlapping = labelmapLayers && Object.keys(labelmapLayers).length > 1;
      if (
        isOverlapping &&
        isNextViewport(csViewport) &&
        !csUtils.viewportIsInVolumeMode(csViewport)
      ) {
        console.warn(
          `Overlapping segmentation ${segmentationId} has multiple labelmap layers, but ` +
            `viewport ${viewportId} does not render as a volume slice (VTK_VOLUME_SLICE); ` +
            `only the primary layer will be visible. Display the segmentation in an ` +
            `MPR/volume layout to see all overlapping segments.`
        );
      }
    }

    await this._addSegmentationRepresentation(
      viewportId,
      segmentationId,
      representationTypeToUse,
      colorLUTIndex,
      isConverted,
      config
    );

    if (!suppressEvents) {
      this._broadcastEvent(this.EVENTS.SEGMENTATION_REPRESENTATION_MODIFIED, { segmentationId });
    }
  }

  /**
   * Creates an labelmap segmentation for a given display set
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
      /**
       * For a 4D display set.  'all' (the default) makes one 3D labelmap that
       * all time points share; 'each' makes a labelmap for each time point.
       */
      timePointScope?: 'all' | 'each';
      /** For 'all': the 0-based time point of the labelmap.  Default: the middle one. */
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
    segmentationType: SegmentationRepresentations,
    options?: {
      segmentationId?: string;
      segments?: { [segmentIndex: number]: Partial<cstTypes.Segment> };
      FrameOfReferenceUID?: string;
      label?: string;
      /** The caller invented the label, so the user has not chosen a name. */
      labelIsGenerated?: boolean;
      timePointScope?: 'all' | 'each';
      timePointIndex?: number;
    }
  ): Promise<string> {
    // Todo: random does not makes sense, make this better, like
    // labelmap 1, 2, 3 etc
    const segmentationId = options?.segmentationId ?? `${csUtils.uuidv4()}`;

    // A 4D segmentation is one 3D labelmap of one time point, which shows on
    // every time point.  A labelmap with 'each' has one labelmap image for each
    // frame of every time point; Cornerstone tools shows and edits the images
    // of the time point on display, and RLE keeps the many images small.
    const timePoints = displaySet.isDynamicVolume && displaySet.dynamicVolumeInfo?.timePoints;
    const eachTimePoint =
      timePoints && segmentationType === LABELMAP && options?.timePointScope === 'each';
    const referenceImageIds =
      timePoints && !eachTimePoint
        ? timePoints[options?.timePointIndex ?? Math.floor(timePoints.length / 2)]
        : displaySet.imageIds;
    const derivedImages = await (eachTimePoint
      ? imageLoader.createAndCacheDerivedLabelmapImages(referenceImageIds, {
          voxelRepresentation: csEnums.VoxelManagerEnum.RLE,
        })
      : imageLoader.createAndCacheDerivedLabelmapImages(referenceImageIds));

    const segs = this.getSegmentations();
    const label = options?.label || `Segmentation ${segs.length + 1}`;

    const segImageIds = derivedImages.map(image => image.imageId);

    const segmentationPublicInput: cstTypes.SegmentationPublicInput = {
      segmentationId,
      representation: {
        type: segmentationType,
        data: {
          imageIds: segImageIds,
          // referencedVolumeId: this._getVolumeIdForDisplaySet(displaySet),
          referencedImageIds: referenceImageIds,
        },
      },
      config: {
        label,
        // Explicit, because `label` below always has a value by this point.
        labelIsGenerated: options?.labelIsGenerated ?? !options?.label,
        fallbackLabel: `S:${displaySet.SeriesNumber} ${displaySet.Modality}`,
        segments:
          options?.segments && Object.keys(options.segments).length > 0
            ? options.segments
            : {
                1: {
                  label: `${i18n.t('Segment')} 1`,
                  active: true,
                },
              },
        cachedStats: {
          info: `S${displaySet.SeriesNumber}: ${displaySet.SeriesDescription}`,
        },
      },
    };

    // Create a dedicated color LUT up front and remember its index so that every
    // representation of this segmentation (one per viewport) reuses the same LUT.
    // Otherwise each viewport would get its own default LUT copy and editing a
    // segment color on one viewport would not be reflected on the others (the
    // segment color appears to revert to the default when interacting elsewhere).
    // The caller may pass the id of an existing segmentation, which this method
    // updates rather than replaces; keep its LUT so representations already
    // rendering it don't diverge from the ones created afterwards.
    if (!this._segmentationIdToColorLUTIndexMap.has(segmentationId)) {
      const colorLUTIndex = addColorLUT([[0, 0, 0, 0]] as csTypes.ColorLUT);
      this._segmentationIdToColorLUTIndexMap.set(segmentationId, colorLUTIndex);
    }

    this._recordSegmentationSourceInfo(segmentationId, displaySet);

    this.addOrUpdateSegmentation(segmentationPublicInput);
    return segmentationId;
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
    const colorLUT = [];

    segmentsInfo.forEach((segmentInfo, index) => {
      if (index === 0) {
        colorLUT.push([0, 0, 0, 0]);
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

      colorLUT.push(rgba);

      const segmentIndex = Number(SegmentNumber);

      const centroid = segDisplaySet.centroids?.get(index);
      const imageCentroidXYZ = centroid?.image || { x: 0, y: 0, z: 0 };
      const worldCentroidXYZ = centroid?.world || { x: 0, y: 0, z: 0 };

      segments[segmentIndex] = {
        segmentIndex,
        label: SegmentLabel || `Segment ${SegmentNumber}`,
        locked: false,
        active: false,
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

    const colorLUTIndex = addColorLUT(colorLUT);
    this._segmentationIdToColorLUTIndexMap.set(segmentationId, colorLUTIndex);
    this._recordSegmentationSourceInfo(segmentationId, referencedDisplaySet);

    // Build the segmentation input via the backend twin. At SEG-load there is no
    // target viewport yet, so the lane is chosen by the session flag (the one
    // viewport-less seg-backend dispatch): the next twin registers overlapping SEGs
    // as multiple labelmap layers (slice rendering); the legacy twin keeps the single
    // flattened layer (byte-identical).
    const segBackend = isNextViewportsEnabled() ? this._nextSegBackend : this._legacySegBackend;
    const seg = segBackend.assembleSegmentationDataForSEG({
      segmentationId,
      segDisplaySet,
      derivedImageIds,
      referencedImageIds: imageIds as string[],
      label: segDisplaySet.SeriesDescription,
      fallbackLabel: `S:${segDisplaySet.SeriesNumber} ${segDisplaySet.Modality}`,
      segments,
    });

    segDisplaySet.isLoaded = true;

    // Add the segmentation to cornerstone state BEFORE broadcasting that loading is
    // complete. Subscribers (e.g. CornerstoneViewportService) react synchronously and
    // call addSegmentationRepresentation, which now early-returns when the segmentation
    // is not yet in cornerstone state. Broadcasting first would make that guard always
    // fire on initial load, silently preventing the representation from being attached.
    this.addOrUpdateSegmentation(seg);

    this._broadcastEvent(EVENTS.SEGMENTATION_LOADING_COMPLETE, {
      segmentationId,
      segDisplaySet,
    });

    return segmentationId;
  }

  public async createSegmentationForRTDisplaySet(
    rtDisplaySet,
    options: {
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

    const referencedImageIdsWithGeometry = Array.from(structureSet.ReferencedSOPInstanceUIDsSet);

    const referencedImageIds = referencedDisplaySet.imageIds;
    // find the first image id that contains a referenced SOP instance UID
    const firstSegmentedSliceImageId =
      referencedImageIds?.find(imageId =>
        referencedImageIdsWithGeometry.some(referencedId =>
          imageId.includes(referencedId as string)
        )
      ) || null;

    rtDisplaySet.firstSegmentedSliceImageId = firstSegmentedSliceImageId;

    if (!structureSet.ROIContours?.length) {
      throw new Error(
        'The structureSet does not contain any ROIContours. Please ensure the structureSet is loaded first.'
      );
    }

    // Map ROI contours to RT Struct Data
    const allRTStructData = mapROIContoursToRTStructData(structureSet, rtDisplaySetUID);

    // Sort by segmentIndex for consistency
    allRTStructData.sort((a, b) => a.segmentIndex - b.segmentIndex);

    const geometryIds = allRTStructData.map(({ geometryId }) => geometryId);

    // Initialize SegmentationPublicInput similar to SEG function
    const segmentation: cstTypes.SegmentationPublicInput = {
      segmentationId,
      representation: {
        type: CONTOUR,
        data: {
          geometryIds,
        },
      },
      config: {
        label: rtDisplaySet.SeriesDescription,
        fallbackLabel: `S:${rtDisplaySet.SeriesNumber} ${rtDisplaySet.Modality}`,
      },
    };

    const segments: { [segmentIndex: string]: cstTypes.Segment } = {};
    let segmentsCachedStats = {};

    // Create colorLUT array for RT structures
    const colorLUT = [[0, 0, 0, 0]]; // First entry is transparent for index 0

    // Process each segment similarly to the SEG function
    for (let i = 0; i < allRTStructData.length; i++) {
      const rtStructData = allRTStructData[i];

      const { data, id, color, segmentIndex, geometryId, group } = rtStructData;

      // Add the color to the colorLUT array
      colorLUT.push(color);

      try {
        const geometry = await geometryLoader.createAndCacheGeometry(geometryId, {
          geometryData: {
            data,
            id,
            color,
            frameOfReferenceUID: structureSet.frameOfReferenceUID,
            segmentIndex,
          },
          type: csEnums.GeometryType.CONTOUR,
        });

        const contourSet = geometry.data as csTypes.IContourSet;
        const centroid = contourSet.centroid;

        segmentsCachedStats = {
          center: { world: centroid },
          modifiedTime: rtDisplaySet.SeriesDate, // Using SeriesDate as modifiedTime
        };

        segments[segmentIndex] = {
          label: id,
          segmentIndex,
          cachedStats: segmentsCachedStats,
          locked: false,
          active: false,
          group,
        };

        // Broadcast segment loading progress
        const numInitialized = Object.keys(segmentsCachedStats).length;
        const percentComplete = Math.round((numInitialized / allRTStructData.length) * 100);
        this._broadcastEvent(EVENTS.SEGMENT_LOADING_COMPLETE, {
          percentComplete,
          numSegments: allRTStructData.length,
        });
      } catch (e) {
        console.warn(`Error initializing contour for segment ${segmentIndex}:`, e);
        continue; // Continue processing other segments even if one fails
      }
    }

    // Create and register the colorLUT
    const colorLUTIndex = addColorLUT(colorLUT);
    this._segmentationIdToColorLUTIndexMap.set(segmentationId, colorLUTIndex);
    this._recordSegmentationSourceInfo(segmentationId, referencedDisplaySet);

    // Assign processed segments to segmentation config
    segmentation.config.segments = segments;

    // Broadcast segmentation loading complete event
    this._broadcastEvent(EVENTS.SEGMENTATION_LOADING_COMPLETE, {
      segmentationId,
      rtDisplaySet,
    });

    // Mark the RT display set as loaded
    rtDisplaySet.isLoaded = true;
    // Add or update the segmentation in the state
    this.addOrUpdateSegmentation(segmentation);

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
    cstSegmentation.activeSegmentation.setActiveSegmentation(viewportId, segmentationId);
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
    return cstSegmentation.activeSegmentation.getActiveSegmentation(viewportId);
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

    const { segments } = activeSegmentation;

    let activeSegment;
    for (const segment of Object.values(segments)) {
      if (segment.active) {
        activeSegment = segment;
        break;
      }
    }

    return activeSegment;
  }

  public hasCustomStyles(specifier: {
    viewportId: string;
    segmentationId: string;
    type: csToolsEnums.SegmentationRepresentations;
  }): boolean {
    return cstSegmentation.config.style.hasCustomStyle(specifier);
  }

  public getStyle = (specifier: {
    viewportId: string;
    segmentationId: string;
    type: csToolsEnums.SegmentationRepresentations;
    segmentIndex?: number;
  }) => {
    const style = cstSegmentation.config.style.getStyle(specifier);

    return style;
  };

  public setStyle = (
    specifier: {
      type: csToolsEnums.SegmentationRepresentations;
      viewportId?: string;
      segmentationId?: string;
      segmentIndex?: number;
    },
    style: cstTypes.LabelmapStyle | cstTypes.ContourStyle | cstTypes.SurfaceStyle,
    merge: boolean = true
  ) => {
    cstSegmentation.config.style.setStyle(specifier, style, merge);
    this._broadcastEvent(EVENTS.SEGMENTATION_STYLE_MODIFIED, {
      specifier,
      style,
      merge,
    });
  };

  public resetToGlobalStyle = () => {
    cstSegmentation.config.style.resetToGlobalStyle();
  };

  public getNextAvailableSegmentIndex(segmentationId: string): number {
    const csSegmentation = this.getCornerstoneSegmentation(segmentationId);
    // grab the next available segment index based on the object keys,
    // so basically get the highest segment index value + 1

    const segmentKeys = Object.keys(csSegmentation.segments);
    return segmentKeys.length === 0 ? 1 : Math.max(...segmentKeys.map(Number)) + 1;
  }

  /**
   * Adds a new segment to the specified segmentation.
   * @param segmentationId - The ID of the segmentation to add the segment to.
   * @param viewportId: The ID of the viewport to add the segment to, it is used to get the representation, if it is not
   * provided, the first available representation for the segmentationId will be used.
   * @param config - An object containing the configuration options for the new segment.
   *   - segmentIndex: (optional) The index of the segment to add. If not provided, the next available index will be used.
   *   - properties: (optional) An object containing the properties of the new segment.
   *     - label: (optional) The label of the new segment. If not provided, a default label will be used.
   *     - color: (optional) The color of the new segment in RGB format. If not provided, a default color will be used.
   *     - visibility: (optional) Whether the new segment should be visible. If not provided, the segment will be visible by default.
   *     - isLocked: (optional) Whether the new segment should be locked for editing. If not provided, the segment will not be locked by default.
   *     - active: (optional) Whether the new segment should be the active segment to be edited. If not provided, the segment will not be active by default.
   */
  public addSegment(
    segmentationId: string,
    config: {
      segmentIndex?: number;
      label?: string;
      isLocked?: boolean;
      active?: boolean;
      color?: csTypes.Color; // Add color type
      visibility?: boolean; // Add visibility option
      cachedStats?: Record<string, unknown>;
    } = {}
  ): void {
    if (config?.segmentIndex === 0) {
      throw new Error(i18n.t('Segment') + ' index 0 is reserved for "no label"');
    }

    const csSegmentation = this.getCornerstoneSegmentation(segmentationId);

    let segmentIndex = config.segmentIndex;
    if (!segmentIndex) {
      segmentIndex = this.getNextAvailableSegmentIndex(segmentationId);
    }

    // update the segmentation
    if (!config.label) {
      config.label = `${i18n.t('Segment')} ${segmentIndex}`;
    }

    const currentSegments = csSegmentation.segments;

    cstSegmentation.updateSegmentations([
      {
        segmentationId,
        payload: {
          segments: {
            ...currentSegments,
            [segmentIndex]: {
              ...currentSegments[segmentIndex],
              segmentIndex,
              cachedStats: {},
              locked: false,
              ...config,
            },
          },
        },
      },
    ]);

    this.setActiveSegment(segmentationId, segmentIndex);

    // Apply additional configurations
    if (config.isLocked !== undefined) {
      this._setSegmentLockedStatus(segmentationId, segmentIndex, config.isLocked);
    }

    // Get all viewports that have this segmentation
    const viewportIds = this.getViewportIdsWithSegmentation(segmentationId);

    viewportIds.forEach(viewportId => {
      // Set color if provided
      if (config.color !== undefined) {
        this.setSegmentColor(viewportId, segmentationId, segmentIndex, config.color);
      }

      // Set visibility if provided
      if (config.visibility !== undefined) {
        this.setSegmentVisibility(viewportId, segmentationId, segmentIndex, config.visibility);
      }
    });
  }

  /**
   * Creates a memo that records the current state of a segment (segmentationId/segmentIndex)
   * so that undo can restore it via addSegment and redo can call removeSegment again
   * without recording history.
   *
   * @param segmentationId - The ID of the segmentation.
   * @param segmentIndex - The index of the segment (must still exist when called).
   * @param _options - Reserved (e.g. deleting) for future use.
   * @returns A Memo with restoreMemo(undo): undo => addSegment, redo => removeSegment (skipRecordingHistory).
   */
  public createSegmentIndexMemo(
    segmentationId: string,
    segmentIndex: number,
    _options?: { deleting?: boolean }
  ): csTypes.Memo | null {
    const csSegmentation = this.getCornerstoneSegmentation(segmentationId);
    const segment = csSegmentation?.segments?.[segmentIndex];
    if (!segment) {
      return null;
    }

    let color: csTypes.Color | undefined;
    let visibility: boolean | undefined;
    const viewportIds = this.getViewportIdsWithSegmentation(segmentationId);
    if (viewportIds.length > 0) {
      const firstViewportId = viewportIds[0];
      const representations = this.getSegmentationRepresentations(firstViewportId, {
        segmentationId,
      });
      const repType = representations[0]?.type ?? LABELMAP;
      color = this.getSegmentColor(firstViewportId, segmentationId, segmentIndex);
      visibility = cstSegmentation.config.visibility.getSegmentIndexVisibility(
        firstViewportId,
        { segmentationId, type: repType },
        segmentIndex
      );
    }

    const segmentState = {
      segmentIndex,
      label: segment.label,
      isLocked: segment.locked,
      active: segment.active,
      color,
      visibility,
    };

    const service = this;
    const memo: csTypes.Memo = {
      id: csUtils.uuidv4(),
      operationType: 'segmentIndex',
      restoreMemo(undo?: boolean) {
        if (undo === true) {
          service.addSegment(segmentationId, segmentState);
        } else {
          // Redo: remove the segment via cornerstone without recording history
          cstSegmentation.removeSegment(segmentationId, segmentIndex, { recordHistory: false });
        }
      },
    };
    return memo;
  }

  /**
   * Removes a segment from a segmentation and updates the active segment index if necessary.
   *
   * @param segmentationId - The ID of the segmentation containing the segment to remove.
   * @param segmentIndex - The index of the segment to remove.
   * @param options - Optional. skipRecordingHistory: if true, do not push undo memo (used when redoing).
   *
   * @remarks
   * This method performs the following actions:
   * 1. Clears the segment value in the Cornerstone segmentation.
   * 2. Updates all related segmentation representations to remove the segment.
   * 3. If the removed segment was the active segment, it updates the active segment index.
   *
   */
  public removeSegment(
    segmentationId: string,
    segmentIndex: number,
    options?: { skipRecordingHistory?: boolean }
  ): void {
    let memo;
    if (!options?.skipRecordingHistory) {
      memo = this.createSegmentIndexMemo(segmentationId, segmentIndex, { deleting: true });
      DefaultHistoryMemo.startGroupRecording();
      cstSegmentation.removeSegment(segmentationId, segmentIndex, { recordHistory: true });
      DefaultHistoryMemo.push(memo);
      DefaultHistoryMemo.endGroupRecording();
    } else {
      cstSegmentation.removeSegment(segmentationId, segmentIndex, { recordHistory: false });
    }
  }

  public setSegmentVisibility(
    viewportId: string,
    segmentationId: string,
    segmentIndex: number,
    isVisible: boolean,
    type?: csToolsEnums.SegmentationRepresentations
  ): void {
    this._setSegmentVisibility(viewportId, segmentationId, segmentIndex, isVisible, type);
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
    this._setSegmentLockedStatus(segmentationId, segmentIndex, isLocked);
  }

  /**
   * Toggles the locked state of a segment in a segmentation.
   * @param segmentationId - The ID of the segmentation.
   * @param segmentIndex - The index of the segment to toggle.
   */
  public toggleSegmentLocked(segmentationId: string, segmentIndex: number): void {
    const isLocked = cstSegmentation.segmentLocking.isSegmentIndexLocked(
      segmentationId,
      segmentIndex
    );
    this._setSegmentLockedStatus(segmentationId, segmentIndex, !isLocked);
  }

  public toggleSegmentVisibility(
    viewportId: string,
    segmentationId: string,
    segmentIndex: number,
    type: csToolsEnums.SegmentationRepresentations
  ): void {
    const isVisible = cstSegmentation.config.visibility.getSegmentIndexVisibility(
      viewportId,
      {
        segmentationId,
        type,
      },
      segmentIndex
    );
    this._setSegmentVisibility(viewportId, segmentationId, segmentIndex, !isVisible, type);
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
    const segmentationRepresentations = this.getSegmentationRepresentations(viewportId, {
      segmentationId,
    });
    if (!segmentationRepresentations?.length) {
      return;
    }
    const preferredRepresentation =
      segmentationRepresentations.find(rep => rep.type === LABELMAP) ??
      segmentationRepresentations[0];
    const { colorLUTIndex } = preferredRepresentation;
    this._segmentationIdToColorLUTIndexMap.set(segmentationId, colorLUTIndex);

    // Cornerstone's setSegmentIndexColor mutates representations[0]'s LUT, so align
    // mixed representations to the recorded LUT first when they differ.
    if (segmentationRepresentations.some(rep => rep.colorLUTIndex !== colorLUTIndex)) {
      cstSegmentation.config.color.setColorLUT(viewportId, segmentationId, colorLUTIndex);
    }

    cstSegmentation.config.color.setSegmentIndexColor(
      viewportId,
      segmentationId,
      segmentIndex,
      color
    );
  }

  /**
   * Gets the current color of a specific segment in a segmentation.
   *
   * @param viewportId - The ID of the viewport containing the segmentation
   * @param segmentationId - The ID of the segmentation containing the segment
   * @param segmentIndex - The index of the segment to get the color for
   * @returns An array of 4 numbers representing the RGBA color values of the segment
   *
   * @remarks
   * This method retrieves the current color of a specific segment within a segmentation.
   * The returned color is an array of 4 numbers representing RGBA values.
   */
  public getSegmentColor(viewportId: string, segmentationId: string, segmentIndex: number) {
    return cstSegmentation.config.color.getSegmentIndexColor(
      viewportId,
      segmentationId,
      segmentIndex
    );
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
    this._setSegmentLabel(segmentationId, segmentIndex, label);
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
    cstSegmentation.config.style.setRenderInactiveSegmentations(viewportId, renderInactive);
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
    return cstSegmentation.config.style.getRenderInactiveSegmentations(viewportId);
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
  public setSegmentationGroupStats(segmentationIds: string[], stats: any) {
    const groupId = this.getGroupId(segmentationIds);
    this._segmentationGroupStatsMap.set(groupId, stats);
  }

  /**
   * Gets statistics for a group of segmentations
   * @param segmentationIds - Array of segmentation IDs that form the group
   * @returns The stored statistics object for the segmentation group if found, undefined otherwise
   */
  public getSegmentationGroupStats(segmentationIds: string[]) {
    const groupId = this.getGroupId(segmentationIds);
    return this._segmentationGroupStatsMap.get(groupId);
  }

  private getGroupId(segmentationIds: string[]) {
    return segmentationIds.sort().join(',');
  }

  /**
   * Toggles the visibility of a segmentation in the state, and broadcasts the event.
   * Note: this method does not update the segmentation state in the source. It only
   * updates the state, and there should be separate listeners for that.
   * @param ids segmentation ids
   */
  public toggleSegmentationRepresentationVisibility = (
    viewportId: string,
    {
      segmentationId,
      type,
    }: { segmentationId: string; type: csToolsEnums.SegmentationRepresentations }
  ): void => {
    this._toggleSegmentationRepresentationVisibility(viewportId, segmentationId, type);
  };

  public getViewportIdsWithSegmentation = (segmentationId: string): string[] => {
    const viewportIds = cstSegmentation.state.getViewportIdsWithSegmentation(segmentationId);
    return viewportIds;
  };

  /**
   * Clears segmentation representations from the viewport.
   * Unlike removeRepresentationsFromViewport, this doesn't update
   * removed display set and representation maps.
   * We track removed segmentations manually to avoid re-adding them
   * when the display set is added again.
   * @param viewportId - The viewport ID to clear segmentation representations from.
   */
  public clearSegmentationRepresentations(viewportId: string): void {
    this.removeRepresentationsFromViewport(viewportId);
  }

  /**
   * Completely removes a segmentation from the state
   * @param segmentationId - The ID of the segmentation to remove.
   */
  public remove(segmentationId: string): void {
    this._segmentationSourceInfoMap.delete(segmentationId);
    cstSegmentation.state.removeSegmentation(segmentationId);
  }

  public removeAllSegmentations(): void {
    this._segmentationSourceInfoMap.clear();
    cstSegmentation.state.removeAllSegmentations();
  }

  /**
   * Removes segmentation representations from the viewport.
   * @param viewportId - The viewport id to remove the segmentation representations from.
   * @param specifier - The specifier to remove the segmentation representations.
   *
   * @remarks
   * If no specifier is provided, all segmentation representations for the viewport are removed.
   * If a segmentationId specifier is provided, only the segmentation representation with the specified segmentationId and type are removed.
   * If a type specifier is provided, only the segmentation representation with the specified type are removed.
   * If both a segmentationId and type specifier are provided, only the segmentation representation with the specified segmentationId and type are removed.
   */
  public removeRepresentationsFromViewport(
    viewportId: string,
    specifier: {
      segmentationId?: string;
      type?: csToolsEnums.SegmentationRepresentations;
    } = {}
  ): void {
    cstSegmentation.removeSegmentationRepresentations(viewportId, specifier);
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
      const representations = this.getSegmentationRepresentations(viewportId, {
        segmentationId,
      });

      if (!representations || representations.length === 0) {
        return;
      }

      const representation = representations[0];
      const { type } = representation;

      // For contours, check if we have a segment center.
      const center =
        type === CONTOUR ? this._getSegmentCenter(segmentationId, segmentIndex) : undefined;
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

      const { viewport } = getEnabledElementByViewportId(viewportId);
      if (!viewport) {
        return;
      }

      const viewRefs = this._getContourViewReferences(segmentationId, viewport, segmentIndex);
      if (!viewRefs) {
        return;
      }

      // Get the current slice index
      const currentSliceIndex = viewport.getCurrentImageIdIndex();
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
      viewport.setViewReference(viewRef);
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
    const resolvedCenter = center ?? this._getSegmentCenter(segmentationId, segmentIndex);
    if (!resolvedCenter) {
      console.warn('No center found for segmentation', segmentationId, segmentIndex);
      return;
    }

    const { world } = resolvedCenter as { world: csTypes.Point3 };

    // need to find which viewports are displaying the segmentation
    const viewportIds = viewportId
      ? [viewportId]
      : this.getViewportIdsWithSegmentation(segmentationId);

    viewportIds.forEach(viewportId => {
      const { viewport } = getEnabledElementByViewportId(viewportId);
      if (!viewport) {
        return;
      }

      // Recenter via the backend twin: legacy jumpToWorld, or native setViewReference
      // (a native PlanarViewport has no jumpToWorld). Skip the highlight when the
      // recenter did not happen, matching the previous guarded behavior.
      const didJump = this._segBackend(viewport).jumpToSegmentCenter(viewport, world);

      didJump &&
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

  public highlightSegment(
    segmentationId: string,
    segmentIndex: number,
    viewportId?: string,
    alpha = 0.9,
    animationLength = 750,
    hideOthers = true,
    animationFunctionType: EasingFunctionEnum = EasingFunctionEnum.EASE_IN_OUT
  ): void {
    const csSegmentation = this.getCornerstoneSegmentation(segmentationId);

    this._endSegmentHighlightsOtherThan(segmentationId, segmentIndex);

    const viewportIds = viewportId
      ? [viewportId]
      : this.getViewportIdsWithSegmentation(segmentationId);

    viewportIds.forEach(viewportId => {
      const segmentationRepresentation = this.getSegmentationRepresentations(viewportId, {
        segmentationId,
      });

      const representation = segmentationRepresentation[0];
      const { type } = representation;
      const segments = csSegmentation.segments;

      // Viewports showing the same representation type share the segment's style, and
      // so one animation. Selecting the segment again while it animates continues it.
      const key = segmentHighlightKey(segmentationId, segmentIndex, type);
      if (this._segmentHighlights.get(key)?.state === 'highlighting') {
        return;
      }
      const highlight: SegmentHighlight = {
        segmentationId,
        segmentIndex,
        type,
        state: 'highlighting',
      };

      const highlightFn =
        type === LABELMAP ? this._highlightLabelmap.bind(this) : this._highlightContour.bind(this);

      const adjustedAlpha = type === LABELMAP ? alpha : 1 - alpha;

      highlightFn(
        segmentIndex,
        adjustedAlpha,
        hideOthers,
        segments,
        viewportId,
        animationLength,
        representation,
        animationFunctionType,
        highlight
      );
      // Registered only once the animation is set up, so a highlight that throws
      // does not leave the segment looking as if it were still animating.
      this._segmentHighlights.set(key, highlight);
    });
  }

  /**
   * Deselects every highlighted segment but the given one. A segment still
   * animating has its temporary style reset now, not on its loop's next frame,
   * so a highlight that starts right after reads the segment's real style.
   */
  private _endSegmentHighlightsOtherThan(segmentationId: string, segmentIndex: number): void {
    this._segmentHighlights.forEach((highlight, key) => {
      if (highlight.segmentationId === segmentationId && highlight.segmentIndex === segmentIndex) {
        return;
      }
      this._segmentHighlights.delete(key);
      if (highlight.state === 'highlighting') {
        this._resetSegmentHighlightStyle(highlight);
      }
    });
  }

  private _isCurrentSegmentHighlight(highlight: SegmentHighlight): boolean {
    const { segmentationId, segmentIndex, type } = highlight;
    return (
      this._segmentHighlights.get(segmentHighlightKey(segmentationId, segmentIndex, type)) ===
      highlight
    );
  }

  /**
   * Wraps a highlight's animation frame so it runs only while the highlight is
   * current. A frame that throws ends the highlight, so the segment can be
   * highlighted again, and resets the temporary style an earlier frame may have
   * applied, since nothing else will once the highlight is forgotten.
   */
  private _segmentHighlightFrame(
    highlight: SegmentHighlight,
    frame: FrameRequestCallback
  ): FrameRequestCallback {
    return (time: number) => {
      if (!this._isCurrentSegmentHighlight(highlight)) {
        return;
      }
      try {
        frame(time);
      } catch (error) {
        const { segmentationId, segmentIndex, type } = highlight;
        this._segmentHighlights.delete(segmentHighlightKey(segmentationId, segmentIndex, type));
        if (this.getCornerstoneSegmentation(segmentationId)) {
          try {
            this._resetSegmentHighlightStyle(highlight);
          } catch {
            // The frame's error is the one to report.
          }
        }
        throw error;
      }
    };
  }

  private _completeSegmentHighlight(highlight: SegmentHighlight): void {
    highlight.state = 'selected';
    this._resetSegmentHighlightStyle(highlight);
  }

  private _resetSegmentHighlightStyle({ segmentationId, segmentIndex, type }: SegmentHighlight) {
    cstSegmentation.config.style.setStyle({ segmentationId, segmentIndex, type }, {}, false);
  }

  private getAndValidateViewport(viewportId: string) {
    const csViewport =
      this.servicesManager.services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (!csViewport) {
      console.warn(`Viewport with id ${viewportId} not found.`);
      return null;
    }
    return csViewport;
  }

  /**
   * Sets the visibility of a segmentation representation.
   *
   * @param viewportId - The ID of the viewport.
   * @param segmentationId - The ID of the segmentation.
   * @param isVisible - The new visibility state.
   */
  private _setSegmentationRepresentationVisibility(
    viewportId: string,
    segmentationId: string,
    type: csToolsEnums.SegmentationRepresentations,
    isVisible: boolean
  ): void {
    const representations = this.getSegmentationRepresentations(viewportId, {
      segmentationId,
      type,
    });
    const representation = representations[0];

    if (!representation) {
      console.debug(
        'No segmentation representation found for the given viewportId and segmentationId'
      );
      return;
    }

    cstSegmentation.config.visibility.setSegmentationRepresentationVisibility(
      viewportId,
      {
        segmentationId,
        type,
      },
      isVisible
    );
  }

  // Labelmap-add classification (determineViewportAndSegmentationType +
  // handleViewportConversion + the stack/volume case handlers) now lives in the
  // segmentation backend twins (backends/{Legacy,Next}SegmentationBackend), routed
  // per viewport via _segBackend(). The legacy twin reaches the viewport-recreation
  // and data-volume-conversion helpers below through ISegmentationServiceInternals.

  private async _addSegmentationRepresentation(
    viewportId: string,
    segmentationId: string,
    representationType: csToolsEnums.SegmentationRepresentations,
    colorLUTIndex: number,
    isConverted: boolean,
    config?: {
      blendMode?: csEnums.BlendModes;
      useSliceRendering?: boolean;
    }
  ): Promise<void> {
    const representation = {
      type: representationType,
      segmentationId,
      config: { colorLUTOrIndex: colorLUTIndex, ...config },
    };

    const addRepresentation = () =>
      cstSegmentation.addSegmentationRepresentations(viewportId, [representation]);

    if (isConverted) {
      const { viewportGridService } = this.servicesManager.services;
      await new Promise<void>(resolve => {
        const { unsubscribe } = viewportGridService.subscribe(
          viewportGridService.EVENTS.GRID_STATE_CHANGED,
          () => {
            addRepresentation();
            unsubscribe();
            resolve();
          }
        );
      });
    } else {
      addRepresentation();
    }
  }
  private _recordSegmentationSourceInfo(
    segmentationId: string,
    displaySet?: {
      displaySetInstanceUID?: string;
      isReconstructable?: boolean;
      FrameOfReferenceUID?: string;
    }
  ): void {
    if (!displaySet) {
      return;
    }
    this._segmentationSourceInfoMap.set(segmentationId, {
      displaySetInstanceUID: displaySet.displaySetInstanceUID,
      isReconstructable: displaySet.isReconstructable,
      FrameOfReferenceUID: displaySet.FrameOfReferenceUID,
    });
  }

  /**
   * Returns whether a segmentation's source/referenced series is reconstructable
   * as a 3D volume, or `undefined` when no reconstructability metadata is present.
   * Callers fail open on `undefined` to preserve compatibility with partial/mocked
   * segmentations that omit display-set metadata.
   */
  public isSegmentationReconstructable(segmentationId: string): boolean | undefined {
    const sourceInfo = this._segmentationSourceInfoMap.get(segmentationId);
    if (typeof sourceInfo?.isReconstructable === 'boolean') {
      return sourceInfo.isReconstructable;
    }

    const segDisplaySet = this.servicesManager.services.displaySetService?.getDisplaySetByUID?.(
      segmentationId
    ) as { isReconstructable?: boolean } | undefined;
    if (typeof segDisplaySet?.isReconstructable === 'boolean') {
      return segDisplaySet.isReconstructable;
    }

    const segmentation = this.getSegmentation(segmentationId);
    const labelmapData = segmentation?.representationData?.[LABELMAP] as
      | { volumeId?: string; referencedImageIds?: string[] }
      | undefined;
    if (labelmapData?.volumeId) {
      return true;
    }

    const referencedImageIds = labelmapData?.referencedImageIds;
    if (referencedImageIds?.length) {
      if (referencedImageIds.length <= 1) {
        return false;
      }
      if (metaData.get(csEnums.MetadataModules.IMAGE_PLANE, referencedImageIds[0])) {
        return csUtils.isValidVolume(referencedImageIds);
      }
    }

    return undefined;
  }

  /**
   * Returns whether a target viewport's displayed series is reconstructable as a
   * 3D volume, or `undefined` when no reconstructability metadata is present.
   * An explicit `displaySet.isReconstructable` boolean from the grid takes
   * precedence over the `isValidVolume` fallback because `isValidVolume` has no
   * minimum-slice or uniform-spacing check (it returns `true` for 1-slice or
   * single-location cine stacks).
   */
  public isViewportReconstructable(
    viewportId: string,
    viewport: csTypes.IViewport,
    checkGridDisplaySet = true
  ): boolean | undefined {
    if (checkGridDisplaySet) {
      const { viewportGridService, displaySetService } = this.servicesManager.services;
      const displaySetUIDs = viewportGridService
        ?.getState?.()
        ?.viewports?.get(viewportId)?.displaySetInstanceUIDs;
      const displaySets = displaySetUIDs
        ?.map(uid => displaySetService?.getDisplaySetByUID?.(uid))
        .filter(Boolean);

      if (
        displaySets?.length &&
        displaySets.some(ds => typeof ds.isReconstructable === 'boolean')
      ) {
        return displaySets.some(ds => ds.isReconstructable === true);
      }
    }

    const imageIds = (viewport as csTypes.IStackViewport)?.getImageIds?.();
    if (imageIds?.length) {
      if (imageIds.length <= 1) {
        return false;
      }
      if (metaData.get(csEnums.MetadataModules.IMAGE_PLANE, imageIds[0])) {
        return csUtils.isValidVolume(imageIds);
      }
    }

    return undefined;
  }

  private _sharesReferencedDisplaySet(
    viewportId: string,
    segmentationId: string,
    segmentation: cstTypes.Segmentation,
    viewport: csTypes.IViewport
  ): boolean {
    const { viewportGridService, displaySetService } = this.servicesManager.services;
    const sourceInfo = this._segmentationSourceInfoMap.get(segmentationId);
    const segDisplaySet = displaySetService?.getDisplaySetByUID?.(segmentationId) as
      | { referencedDisplaySetInstanceUID?: string }
      | undefined;
    const referencedDisplaySetUID =
      sourceInfo?.displaySetInstanceUID ?? segDisplaySet?.referencedDisplaySetInstanceUID;

    if (referencedDisplaySetUID) {
      const viewportDisplaySetUIDs = viewportGridService
        ?.getState?.()
        ?.viewports?.get(viewportId)?.displaySetInstanceUIDs;
      if (viewportDisplaySetUIDs?.includes(referencedDisplaySetUID)) {
        return true;
      }
    }

    const referencedImageIds = (
      segmentation?.representationData?.[LABELMAP] as { referencedImageIds?: string[] } | undefined
    )?.referencedImageIds;
    const viewportImageIds = (viewport as csTypes.IStackViewport)?.getImageIds?.();

    if (referencedImageIds?.length && viewportImageIds?.length) {
      const referencedSet = new Set(referencedImageIds);
      return viewportImageIds.some(imageId => referencedSet.has(imageId));
    }

    return false;
  }

  private _canAddLabelmapToViewport(
    viewportId: string,
    viewport: csTypes.IViewport,
    segmentationId: string,
    segmentation: cstTypes.Segmentation
  ): boolean {
    const segReconstructable = this.isSegmentationReconstructable(segmentationId);
    const hasTrackedSource = this._segmentationSourceInfoMap.has(segmentationId);
    const hasTargetImageIds =
      typeof (viewport as csTypes.IStackViewport)?.getImageIds === 'function';
    const shouldCheckGridDisplaySet = hasTrackedSource || hasTargetImageIds;

    if (this._sharesReferencedDisplaySet(viewportId, segmentationId, segmentation, viewport)) {
      return true;
    }

    if (segReconstructable === false) {
      return false;
    }

    return (
      this.isViewportReconstructable(viewportId, viewport, shouldCheckGridDisplaySet) !== false
    );
  }

  public canConvertStackViewportForSegmentation(
    viewport: csTypes.IStackViewport,
    segmentation: SegmentationData,
    viewportId: string
  ): boolean {
    return this._canAddLabelmapToViewport(
      viewportId,
      viewport,
      segmentation.segmentationId,
      segmentation
    );
  }

  public async handleVolumeViewport(
    viewport: csTypes.IVolumeViewport,
    segmentation: SegmentationData,
    isVolumeSegmentation: boolean
  ): Promise<void> {
    if (isVolumeSegmentation) {
      return; // Volume Labelmap on Volume Viewport is natively supported
    }

    if (
      this.isSegmentationReconstructable(segmentation.segmentationId) === false &&
      !this._sharesReferencedDisplaySet(
        viewport.id,
        segmentation.segmentationId,
        segmentation,
        viewport
      )
    ) {
      return;
    }

    const frameOfReferenceUID = viewport.getFrameOfReferenceUID();
    const imageIds = getLabelmapImageIds(segmentation.segmentationId);
    const segImage = cache.getImage(imageIds[0]);

    if (segImage?.FrameOfReferenceUID === frameOfReferenceUID) {
      await convertStackToVolumeLabelmap(segmentation);
    }
  }

  public async convertStackToVolumeViewport(viewport: csTypes.IViewport): Promise<boolean> {
    const { viewportGridService, cornerstoneViewportService } = this.servicesManager.services;
    const state = viewportGridService.getState();
    const gridViewport = state.viewports.get(viewport.id);

    const prevViewPresentation = viewport.getViewPresentation();
    const prevViewReference = viewport.getViewReference();
    const stackViewport = cornerstoneViewportService.getCornerstoneViewport(viewport.id);
    const { element } = stackViewport;

    const volumeViewportNewVolumeHandler = () => {
      const volumeViewport = cornerstoneViewportService.getCornerstoneViewport(viewport.id);
      volumeViewport.setViewPresentation(prevViewPresentation);
      volumeViewport.setViewReference(prevViewReference);
      volumeViewport.render();

      element.removeEventListener(
        csEnums.Events.VOLUME_VIEWPORT_NEW_VOLUME,
        volumeViewportNewVolumeHandler
      );
    };

    element.addEventListener(
      csEnums.Events.VOLUME_VIEWPORT_NEW_VOLUME,
      volumeViewportNewVolumeHandler
    );

    viewportGridService.setDisplaySetsForViewport({
      viewportId: viewport.id,
      displaySetInstanceUIDs: gridViewport.displaySetInstanceUIDs,
      viewportOptions: {
        ...gridViewport.viewportOptions,
        viewportType: ViewportType.ORTHOGRAPHIC,
      },
    });

    return true;
  }

  public async attemptStackToVolumeConversion(
    viewport: csTypes.IStackViewport,
    segmentation: SegmentationData,
    viewportId: string,
    segmentationId: string
  ): Promise<boolean> {
    if (!this.canConvertStackViewportForSegmentation(viewport, segmentation, viewportId)) {
      return false;
    }

    const imageIds = getLabelmapImageIds(segmentation.segmentationId);
    const frameOfReferenceUID = viewport.getFrameOfReferenceUID();
    const segImage = cache.getImage(imageIds[0]);

    if (
      segImage?.FrameOfReferenceUID &&
      frameOfReferenceUID &&
      segImage.FrameOfReferenceUID === frameOfReferenceUID
    ) {
      const isConverted = await this.convertStackToVolumeViewport(viewport);
      triggerSegmentationRepresentationModified(viewportId, segmentationId, LABELMAP);

      return isConverted;
    }

    // Frame-of-reference mismatch (or missing): no conversion happened. Return an
    // explicit boolean so the Promise<boolean> contract holds for callers.
    return false;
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

  private _toOHIFSegmentationRepresentation(
    viewportId: string,
    csRepresentation: cstTypes.SegmentationRepresentation
  ): SegmentationRepresentation {
    const { segmentationId, type, active, visible } = csRepresentation;
    const { colorLUTIndex } = csRepresentation;

    const segmentsRepresentations: { [segmentIndex: number]: SegmentRepresentation } = {};

    const segmentation = cstSegmentation.state.getSegmentation(segmentationId);

    if (!segmentation) {
      throw new Error(`Segmentation with ID ${segmentationId} not found.`);
    }

    const segmentIds = Object.keys(segmentation.segments);

    for (const segmentId of segmentIds) {
      const segmentIndex = parseInt(segmentId, 10);

      const color = cstSegmentation.config.color.getSegmentIndexColor(
        viewportId,
        segmentationId,
        segmentIndex
      );

      const isVisible = cstSegmentation.config.visibility.getSegmentIndexVisibility(
        viewportId,
        {
          segmentationId,
          type,
        },
        segmentIndex
      );

      segmentsRepresentations[segmentIndex] = {
        color,
        segmentIndex,
        opacity: color[3],
        visible: isVisible,
      };
    }

    const styles = cstSegmentation.config.style.getStyle({
      viewportId,
      segmentationId,
      type,
    });

    const id = `${segmentationId}-${type}-${viewportId}`;

    return {
      id: id,
      segmentationId,
      label: segmentation.label,
      fallbackLabel: segmentation.fallbackLabel,
      active,
      type,
      visible,
      segments: segmentsRepresentations,
      styles,
      viewportId,
      colorLUTIndex,
      config: {},
    };
  }

  private _initSegmentationService() {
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
      csToolsEnums.Events.SEGMENTATION_REPRESENTATION_MODIFIED,
      this._onSegmentationRepresentationModifiedFromSource
    );

    eventTarget.addEventListener(
      csToolsEnums.Events.SEGMENTATION_REPRESENTATION_ADDED,
      this._onSegmentationRepresentationModifiedFromSource
    );

    eventTarget.addEventListener(
      csToolsEnums.Events.SEGMENTATION_REPRESENTATION_REMOVED,
      this._onSegmentationRepresentationRemovedFromSource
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

  private _highlightLabelmap(
    segmentIndex: number,
    alpha: number,
    hideOthers: boolean,
    segments: cstTypes.Segment[],
    viewportId: string,
    animationLength: number,
    representation: cstTypes.SegmentationRepresentation,
    animationFunctionType: EasingFunctionEnum,
    highlight: SegmentHighlight
  ) {
    const { segmentationId } = representation;
    const newSegmentSpecificConfig = {
      fillAlpha: alpha,
    };

    if (hideOthers) {
      throw new Error('hideOthers is not working right now');
    }

    const { fillAlpha } = this.getStyle({
      viewportId,
      segmentationId,
      type: LABELMAP,
      segmentIndex,
    }) as cstTypes.LabelmapStyle;

    let startTime: number = null;
    const animation = this._segmentHighlightFrame(highlight, (timestamp: number) => {
      if (startTime === null) {
        startTime = timestamp;
      }

      const elapsed = timestamp - startTime;
      const progress = Math.min(elapsed / animationLength, 1);

      const easingFunction = EasingFunctionMap.get(animationFunctionType);

      cstSegmentation.config.style.setStyle(
        {
          segmentationId,
          segmentIndex,
          type: LABELMAP,
        },
        {
          fillAlpha: easingFunction(progress, fillAlpha),
        }
      );

      if (progress < 1) {
        requestAnimationFrame(animation);
      } else {
        this._completeSegmentHighlight(highlight);
      }
    });

    requestAnimationFrame(animation);
  }

  private _highlightContour(
    segmentIndex: number,
    alpha: number,
    hideOthers: boolean,
    segments: cstTypes.Segment[],
    viewportId: string,
    animationLength: number,
    representation: cstTypes.SegmentationRepresentation,
    animationFunctionType: EasingFunctionEnum,
    highlight: SegmentHighlight
  ) {
    const { segmentationId } = representation;
    const startTime = performance.now();

    const prevStyle = cstSegmentation.config.style.getStyle({
      type: CONTOUR,
    }) as cstTypes.ContourStyle;

    const prevOutlineWidth = prevStyle.outlineWidth;

    const animate = this._segmentHighlightFrame(highlight, (currentTime: number) => {
      const progress = (currentTime - startTime) / animationLength;
      if (progress >= 1) {
        this._completeSegmentHighlight(highlight);
        return;
      }

      const OUTLINE_ANIMATION_SCALE_FACTOR = 5;
      const easingFunction = EasingFunctionMap.get(animationFunctionType);

      cstSegmentation.config.style.setStyle(
        {
          segmentationId,
          segmentIndex,
          type: CONTOUR,
        },
        {
          outlineWidth: easingFunction(progress, prevOutlineWidth, OUTLINE_ANIMATION_SCALE_FACTOR),
        }
      );

      requestAnimationFrame(animate);
    });

    requestAnimationFrame(animate);
  }

  private _toggleSegmentationRepresentationVisibility = (
    viewportId: string,
    segmentationId: string,
    type: csToolsEnums.SegmentationRepresentations
  ): void => {
    const segmentsHidden = cstSegmentation.config.visibility.getHiddenSegmentIndices(viewportId, {
      segmentationId,
      type,
    });

    const currentVisibility = segmentsHidden.size === 0;
    this._setSegmentationRepresentationVisibility(
      viewportId,
      segmentationId,
      type,
      !currentVisibility
    );
  };

  private _setActiveSegment(segmentationId: string, segmentIndex: number) {
    cstSegmentation.segmentIndex.setActiveSegmentIndex(segmentationId, segmentIndex);
  }

  private _getVolumeIdForDisplaySet(displaySet) {
    const volumeLoaderSchema = displaySet.volumeLoaderSchema ?? VOLUME_LOADER_SCHEME;

    return `${volumeLoaderSchema}:${displaySet.displaySetInstanceUID}`;
  }

  private _getSegmentCenter(
    segmentationId: string,
    segmentIndex: number
  ): { image?: csTypes.Point3; world: csTypes.Point3 } | undefined {
    const segmentation = this.getSegmentation(segmentationId);

    if (!segmentation) {
      return;
    }

    const { segments } = segmentation;

    const { cachedStats } = segments[segmentIndex];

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

  private _setSegmentLockedStatus(segmentationId: string, segmentIndex: number, isLocked: boolean) {
    cstSegmentation.segmentLocking.setSegmentIndexLocked(segmentationId, segmentIndex, isLocked);
  }

  private _setSegmentVisibility(
    viewportId: string,
    segmentationId: string,
    segmentIndex: number,
    isVisible: boolean,
    type?: csToolsEnums.SegmentationRepresentations
  ) {
    cstSegmentation.config.visibility.setSegmentIndexVisibility(
      viewportId,
      {
        segmentationId,
        type,
      },
      segmentIndex,
      isVisible
    );
  }

  private _setSegmentLabel(segmentationId: string, segmentIndex: number, segmentLabel: string) {
    const segmentation = this.getCornerstoneSegmentation(segmentationId);
    const { segments } = segmentation;

    segments[segmentIndex].label = segmentLabel;

    cstSegmentation.updateSegmentations([
      {
        segmentationId,
        payload: {
          segments,
        },
      },
    ]);
  }

  private _onSegmentationDataModifiedFromSource = evt => {
    const { segmentationId } = evt.detail;
    this._broadcastEvent(this.EVENTS.SEGMENTATION_DATA_MODIFIED, {
      segmentationId,
    });
  };

  private _onSegmentationRepresentationModifiedFromSource = evt => {
    const { segmentationId, viewportId } = evt.detail;
    this._broadcastEvent(this.EVENTS.SEGMENTATION_REPRESENTATION_MODIFIED, {
      segmentationId,
      viewportId,
    });
  };

  private _onSegmentationRepresentationRemovedFromSource = evt => {
    const { segmentationId, viewportId } = evt.detail;
    this._broadcastEvent(this.EVENTS.SEGMENTATION_REPRESENTATION_REMOVED, {
      segmentationId,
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

    this._segmentationSourceInfoMap.delete(segmentationId);

    this._segmentHighlights.forEach((highlight, key) => {
      if (highlight.segmentationId === segmentationId) {
        this._segmentHighlights.delete(key);
      }
    });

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

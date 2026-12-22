import {
  Enums as csEnums,
  cache,
  eventTarget,
  geometryLoader,
  getEnabledElementByViewportId,
  imageLoader,
  metaData,
  utilities as csUtils,
  type Types as csTypes,
} from '@cornerstonejs/core';
import {
  annotation as cstAnnotation,
  batch,
  collections as cstCollections,
  context as cstContext,
  display as cstDisplay,
  Enums as csToolsEnums,
  segmentation as cstSegmentation,
  setReadOnly,
  unload as cstUnload,
  utilities as cstUtils,
  type LiveSegment,
  type LiveSegmentation,
  type Types as cstTypes,
} from '@cornerstonejs/tools';

import { PubSubService, type Types as OHIFTypes } from '@ohif/core';
import i18n from '@ohif/i18n';

import { EasingFunctionEnum, EasingFunctionMap } from '../../utils/transitions';
import { mapROIContoursToRTStructData } from './RTSTRUCT/mapROIContoursToRTStructData';
import { createImageIdLookup } from './RTSTRUCT/contourImageReferences';
import {
  RT_ROI_PROVENANCE,
  RT_STRUCTURE_SET_PROVENANCE,
  asArray,
  copyDicomAttributes,
} from './RTSTRUCT/rtStructProvenance';
import {
  buildSEGLabelmapData,
  buildSEGSegments,
  firstSegmentedReferencedImageId,
  type SegLabelmapImage,
} from './segAssembly';
import {
  isSameInstance,
  SaveStates,
  type SaveState,
  type SavedInstance,
  type StoredInstance,
} from './SaveStates';

const {
  Labelmap: LABELMAP,
  Contour: CONTOUR,
  Surface: SURFACE,
} = csToolsEnums.SegmentationRepresentations;

// A segment index must fit both an editable Uint16 labelmap and a DICOM SEG number.
const MAX_SEGMENT_INDEX = 0xffff;

type RepresentationType = csToolsEnums.SegmentationRepresentations;
type ViewportDisplay = cstTypes.ViewportDisplay;
type CollectionMode = cstTypes.CollectionMode;
type SegmentRow = Partial<cstTypes.Segment>;

/** A segment as one viewport shows it. */
export type SegmentRepresentation = {
  segmentIndex: number;
  label: string | undefined;
  /** Effective RGBA, 0 to 255, without a temporary highlight. */
  color: csTypes.Color;
  /** The alpha of `color`, 0 to 255. */
  opacity: number;
  /** Visible after the segmentation's eye, the scope and the segment's own eye. */
  visible: boolean;
  /** Effective user lock, including the segmentation's. */
  locked: boolean;
};

export type SegmentationData = cstTypes.Segmentation;

/**
 * A segmentation as one viewport shows it, computed on request from the
 * viewport's display list. Nothing here is stored by OHIF.
 */
export type SegmentationRepresentation = {
  id: string;
  viewportId: string;
  segmentationId: string;
  /** What this viewport draws; null while a 3D viewport waits for a surface. */
  type: RepresentationType | null;
  label: string | undefined;
  fallbackLabel?: string;
  /** The viewport's edit target. */
  active: boolean;
  /** Its own eye in this viewport. */
  eye: boolean;
  /** Shown after the eye, the collection and the scope. */
  visible: boolean;
  /** Access of its collection in this viewport. */
  mode?: CollectionMode;
  readOnly: boolean;
  locked: boolean;
  segments: { [segmentIndex: number]: SegmentRepresentation };
};

export type SegmentationInfo = {
  segmentation: SegmentationData;
  representation?: SegmentationRepresentation;
};

/** What a loaded SEG or RTSTRUCT came from. Identifiers only. */
export type SegmentationImport = Readonly<{
  segmentationId: string;
  collectionId: string;
  Modality: 'SEG' | 'RTSTRUCT';
  displaySetInstanceUID: string;
  referencedDisplaySetInstanceUID?: string;
  dataSourceName?: string;
  StudyInstanceUID?: string;
  SeriesInstanceUID?: string;
  SOPInstanceUID?: string;
}>;

export type StyleSpecifier = {
  type: RepresentationType;
  viewportId?: string;
  segmentationId?: string;
  segmentIndex?: number;
};

type CreateOptions = {
  segmentationId?: string;
  /** Owning collection. Defaults to Cornerstone's `default` collection. */
  collectionId?: string;
  segments?: cstTypes.SegmentationPublicInput['segments'];
  activeSegmentIndex?: number;
  label?: string;
  /** The caller invented the label, so the user has not chosen a name. */
  labelIsGenerated?: boolean;
  FrameOfReferenceUID?: string;
};

type ImportOptions = {
  segmentationId?: string;
  /** Defaults to the display set's displaySetInstanceUID. */
  collectionId?: string;
  /** Application protection of the import. Defaults to true. */
  readOnly?: boolean;
  /** Initial shared eye. */
  visible?: boolean;
  type?: RepresentationType;
  /**
   * The display set row that loads the import. Only that row releases it
   * (`releaseImport`), and an import that another row made under the same id
   * is never taken for this one.
   */
  owner?: object;
};

const EVENTS = {
  SEGMENTATION_MODIFIED: 'event::segmentation_modified',
  SEGMENTATION_ADDED: 'event::segmentation_added',
  SEGMENTATION_DATA_MODIFIED: 'event::segmentation_data_modified',
  SEGMENTATION_REMOVED: 'event::segmentation_removed',
  // A viewport's display of segmentations changed: eye, style, scope, edit
  // target or representation. Carries viewportId when one viewport changed.
  SEGMENTATION_REPRESENTATION_MODIFIED: 'event::segmentation_representation_modified',
  // A segmentation was left out of a viewport.
  SEGMENTATION_REPRESENTATION_REMOVED: 'event::segmentation_representation_removed',
  // Progress of a SEG or RTSTRUCT import.
  SEGMENTATION_ANNOTATION_CUT_MERGE_PROCESS_COMPLETED:
    'event::annotation_cut_merge_process_completed',
  SEGMENTATION_STYLE_MODIFIED: 'event::segmentation_style_modified',
  // `getSaveState` changed: { segmentationId, saveState }.
  SAVE_STATE_CHANGED: 'event::segmentation_save_state_changed',
};

const CONTOUR_EDIT_EVENTS = [
  csToolsEnums.Events.ANNOTATION_ADDED,
  csToolsEnums.Events.ANNOTATIONS_ADDED,
  csToolsEnums.Events.ANNOTATION_MODIFIED,
  csToolsEnums.Events.ANNOTATION_COMPLETED,
  csToolsEnums.Events.ANNOTATION_REMOVED,
];

type Highlight = { stop: () => void };

export type SegmentHighlight = {
  enabled?: boolean;
  opacity?: number;
  durationMs?: number;
  easing?: EasingFunctionEnum;
};

/**
 * OHIF's segmentation operations on Cornerstone 6. Cornerstone owns the data,
 * its collections, locks, read-only protection, history and every viewport's
 * presentation. This service adds the OHIF pieces: creating and importing
 * segmentations from display sets, where an import came from, which edits are
 * not saved, and the release of the frames it allocated.
 */
class SegmentationService extends PubSubService {
  static REGISTRATION = {
    name: 'segmentationService',
    altName: 'SegmentationService',
    create: ({ servicesManager }: OHIFTypes.Extensions.ExtensionParams): SegmentationService => {
      return new SegmentationService({ servicesManager });
    },
  };

  readonly servicesManager: AppTypes.ServicesManager;
  readonly EVENTS = EVENTS;

  /** Frames this service allocated, by segmentation id. Released with the segmentation. */
  private readonly _ownedImageIds = new Map<string, string[]>();
  private readonly _ownedGeometryIds = new Map<string, string[]>();
  private readonly _imports = new Map<string, SegmentationImport>();
  /** The owner of each import record; it goes with the record. */
  private readonly _importOwners = new WeakMap<SegmentationImport, object>();
  /** Imports with unsaved changes whose row left the catalog. */
  private readonly _leftBehind = new WeakSet<SegmentationImport>();
  private readonly _saveStates = new SaveStates((segmentationId, saveState) =>
    this._broadcastEvent(EVENTS.SAVE_STATE_CHANGED, { segmentationId, saveState })
  );
  /** Segmentations made here that nothing was drawn in: there is nothing to lose. */
  private readonly _undrawn = new Set<string>();
  /** Contours that came with their segmentation. Cornerstone announces them after it. */
  private readonly _importedContours = new WeakSet<cstTypes.Annotation>();
  private readonly _highlights = new Map<string, Highlight>();
  private _listening = false;

  constructor({ servicesManager }: { servicesManager: AppTypes.ServicesManager }) {
    super(EVENTS);
    this.servicesManager = servicesManager;
  }

  public onModeEnter(): void {
    this._addListeners();
  }

  public onModeExit(): void {
    this.destroy();
  }

  /**
   * End of a session: stop listening, and forget what was not saved. The
   * segmentations stay until removeAllSegmentations.
   */
  public destroy = (): void => {
    this._removeListeners();
    this._stopHighlights();
    this._saveStates.clear();
    this._undrawn.clear();
    for (const segmentationId of [...this._ownedImageIds.keys()]) {
      if (!this.getSegmentation(segmentationId)) {
        this._forget(segmentationId);
      }
    }
    this.reset();
  };

  // ---------------------------------------------------------------------------
  // Queries

  public getSegmentation(segmentationId: string): cstTypes.Segmentation | undefined {
    return cstSegmentation.state.getSegmentation(segmentationId);
  }

  public getSegmentations(): cstTypes.Segmentation[] {
    return cstSegmentation.state.getSegmentations();
  }

  /**
   * The SEG or RTSTRUCT that a segmentation was loaded from, also after edits
   * and saves. Undefined for other segmentations.
   */
  public getImport(segmentationId: string): SegmentationImport | undefined {
    return this._imports.get(segmentationId);
  }

  /**
   * Whether the segmentation under this id is loaded and belongs to `owner`, a
   * display set row. Another row under the same UID gets false.
   *
   * @internal
   */
  public isImportedBy(segmentationId: string, owner: object): boolean {
    const imported = this._imports.get(segmentationId);
    return !!imported && this._isOwner(imported, owner) && !!this.getSegmentation(segmentationId);
  }

  /**
   * Whether the edits of a segmentation are saved. The same object until it
   * changes (`SAVE_STATE_CHANGED`); undefined for an unknown id.
   */
  public getSaveState(segmentationId: string): SaveState | undefined {
    return this.getSegmentation(segmentationId) && this._saveStates.get(segmentationId);
  }

  /**
   * The segmentation that was stored as this instance, by any of its
   * saves. It opens in place of the stored one, with the edits made since, until
   * it is removed. A segmentation made in the viewer has no display set to open.
   *
   * @internal `resolveOpen` of a SEG or RTSTRUCT display set asks.
   */
  public findLoadedRevision(
    instance: StoredInstance & { Modality?: string }
  ): ReturnType<AppTypes.DisplaySet['resolveOpen']> {
    const segmentationId = this._saveStates.findStoredAs(instance);
    const representation = segmentationId && this._editedAs(segmentationId);
    // A format conversion is a separate object. Opening its row must show
    // the stored contours or labelmap, not the data they were derived from.
    if (
      !representation ||
      (instance.Modality === 'RTSTRUCT' && representation !== CONTOUR) ||
      (instance.Modality === 'SEG' && representation !== LABELMAP)
    ) {
      return;
    }
    return this._imports.has(segmentationId) ? segmentationId : { segmentationId };
  }

  /** Whether any segmentation has edits that leaving the viewer would lose. */
  public hasUnsavedChanges(): boolean {
    return this._saveStates.hasUnsaved();
  }

  /**
   * The segmentations a viewport lists, with their per-viewport eye, color
   * and access, computed from the viewport's display list.
   */
  public getSegmentationRepresentations(
    viewportId: string,
    specifier: { segmentationId?: string; type?: RepresentationType } = {}
  ): SegmentationRepresentation[] {
    const pane = this._pane(viewportId);
    if (!pane) {
      return [];
    }
    const { view, viewport } = pane;
    const rows = view
      .list('segmentation')
      .filter(
        row =>
          (!specifier.segmentationId || row.target.segmentationId === specifier.segmentationId) &&
          (!specifier.type || row.representation === specifier.type)
      );
    if (!rows.length) {
      return [];
    }
    const segmentRows = view.list('segment');
    const active = view.activeSegmentationId;
    return rows.map(row => {
      const { segmentationId } = row.target;
      const data = this.getSegmentation(segmentationId);
      const live = cstSegmentation.get(segmentationId);
      const segments: SegmentationRepresentation['segments'] = {};
      for (const segmentRow of segmentRows) {
        if (segmentRow.target.segmentationId !== segmentationId) {
          continue;
        }
        const { segmentIndex } = segmentRow.target;
        const color = live?.segment(segmentIndex)?.display.forViewport(viewport).getColor() ?? [
          0, 0, 0, 0,
        ];
        segments[segmentIndex] = {
          segmentIndex,
          label: data?.segments[segmentIndex]?.label,
          color,
          opacity: color[3] ?? 255,
          visible: segmentRow.visible,
          locked: segmentRow.locked,
        };
      }
      return {
        id: `${segmentationId}-${viewportId}`,
        viewportId,
        segmentationId,
        type: (row.representation as RepresentationType) ?? null,
        label: data?.label ?? undefined,
        fallbackLabel: data?.fallbackLabel ?? undefined,
        active: segmentationId === active,
        eye: row.eye,
        visible: row.visible,
        mode: row.mode,
        readOnly: row.readOnly,
        locked: row.locked,
        segments,
      };
    });
  }

  public getViewportIdsWithSegmentation = (segmentationId: string): string[] => {
    return cstSegmentation.state
      .getViewportsWithSegmentation(segmentationId)
      .map(viewport => viewport.id);
  };

  /** The segmentation a viewport edits, its brush target. */
  public getActiveSegmentation(viewportId: string): cstTypes.Segmentation | null {
    const segmentationId = this._pane(viewportId)?.view.activeSegmentationId;
    return (segmentationId && this.getSegmentation(segmentationId)) || null;
  }

  /** The selected segment of the viewport's edit target. */
  public getActiveSegment(viewportId: string): cstTypes.Segment | undefined {
    const segmentation = this.getActiveSegmentation(viewportId);
    const index = segmentation?.activeSegmentIndex;
    return index ? segmentation.segments[index] : undefined;
  }

  public getNextAvailableSegmentIndex(segmentationId: string): number | undefined {
    const { segments } = this._require(segmentationId);
    // Continue numbering from the last segment unless the source already
    // used the largest index. Sparse imports may still have many free ones.
    const indices = Object.keys(segments);
    const next = Number(indices.at(-1) ?? 0) + 1;
    if (next <= MAX_SEGMENT_INDEX) {
      return next;
    }
    for (let index = 1; index <= MAX_SEGMENT_INDEX; index++) {
      if (!segments[index]) {
        return index;
      }
    }
    return undefined;
  }

  public getRenderInactiveSegmentations(viewportId: string): boolean {
    return this._pane(viewportId)?.view.renderInactiveSegmentations ?? true;
  }

  /** A volume of the labelmap for tools that sample a grid. */
  public getLabelmapVolume(segmentationId: string): csTypes.IImageVolume | undefined {
    return cstUtils.segmentation.getOrCreateSegmentationVolume(segmentationId) || undefined;
  }

  // ---------------------------------------------------------------------------
  // Creation and import

  /**
   * Create an empty labelmap over a display set. The segmentation owns new
   * frames, released when it is removed. A dynamic display set gets one 3D
   * labelmap of one dimension group, or with 'each' a sparse labelmap for
   * every frame.
   */
  public async createLabelmapForDisplaySet(
    displaySet: AppTypes.DisplaySet,
    options: CreateOptions & {
      dimensionGroupScope?: 'all' | 'each';
      /** For 'all', the one-based dimension group. Default: the middle one. */
      dimensionGroupNumber?: number;
    } = {}
  ): Promise<string> {
    const segmentationId = options.segmentationId ?? csUtils.uuidv4();
    const groups = displaySet.isDynamicVolume
      ? displaySet.dynamicVolumeInfo?.dimensionGroups
      : undefined;
    if (displaySet.isDynamicVolume && !groups?.length) {
      throw new Error('A dynamic display set needs dimension groups to create a labelmap');
    }
    const each = !!groups && options.dimensionGroupScope === 'each';
    const referencedImageIds =
      groups && !each
        ? groups[(options.dimensionGroupNumber ?? Math.floor(groups.length / 2) + 1) - 1]
        : displaySet.imageIds;
    if (!referencedImageIds?.length) {
      throw new Error(`Display set ${displaySet.displaySetInstanceUID} has no images to segment`);
    }
    const imageIds = createLabelFrames(
      referencedImageIds,
      each ? csEnums.VoxelManagerEnum.RLE : undefined
    );
    this._undrawn.add(segmentationId);
    try {
      this._add(
        this._createInput(displaySet, segmentationId, options, {
          type: LABELMAP,
          data: { imageIds, referencedImageIds },
        })
      );
    } catch (error) {
      this._undrawn.delete(segmentationId);
      releaseImages(imageIds);
      throw error;
    }
    this._ownedImageIds.set(segmentationId, imageIds);
    return segmentationId;
  }

  /** Create an empty contour segmentation over a display set. */
  public async createContourForDisplaySet(
    displaySet: AppTypes.DisplaySet,
    options: CreateOptions = {}
  ): Promise<string> {
    const segmentationId = options.segmentationId ?? csUtils.uuidv4();
    this._undrawn.add(segmentationId);
    try {
      this._add(this._createInput(displaySet, segmentationId, options, { type: CONTOUR }));
    } catch (error) {
      this._undrawn.delete(segmentationId);
      throw error;
    }
    return segmentationId;
  }

  /**
   * Register a loaded SEG. It is read-only by default and belongs to a
   * collection named after the SEG display set; its source is the referenced
   * display set. An overlapping SEG keeps one labelmap layer per conflict-free
   * group. Load makes the same segmentation editable (`unlockSegmentation`).
   *
   * `segDisplaySet.segmentNumberOfLabel`, when given, is for each group of
   * `labelMapImages` the segment number of each label its voxels hold: each
   * segment is bound to its layer and label (see `buildSEGLabelmapData`).
   */
  public async createSegmentationForSEGDisplaySet(
    segDisplaySet,
    options: ImportOptions = {}
  ): Promise<string> {
    if ((options.type ?? LABELMAP) !== LABELMAP) {
      throw new Error('Only labelmap type is supported for SEG display sets right now');
    }
    const { labelMapImages } = segDisplaySet;
    if (!labelMapImages?.length) {
      throw new Error('SEG reading failed');
    }
    const groups: SegLabelmapImage[][] = Array.isArray(labelMapImages[0])
      ? labelMapImages
      : [labelMapImages];

    const segmentationId = options.segmentationId ?? segDisplaySet.displaySetInstanceUID;
    if (this._isImported(segmentationId, segDisplaySet, options.owner)) {
      return segmentationId;
    }
    this._claimImportId(segmentationId);
    const collectionId = options.collectionId ?? segDisplaySet.displaySetInstanceUID;
    const { displaySetService } = this.servicesManager.services;
    const referencedDisplaySet = displaySetService.getDisplaySetByUID(
      segDisplaySet.referencedDisplaySetInstanceUID
    );
    const referencedImageIds: string[] =
      segDisplaySet.referencedImageIds ??
      referencedDisplaySet?.imageIds ??
      referencedDisplaySet?.instances?.map(instance => instance.imageId);
    if (!referencedImageIds?.length) {
      throw new Error('The display set referenced by the SEG has no images');
    }

    const segments = buildSEGSegments({
      segmentsInfo: segDisplaySet.segMetadata?.data ?? [],
      centroids: segDisplaySet.centroids,
      modifiedTime: segDisplaySet.SeriesDate,
      segmentLabel: index => `${i18n.t('Tools:Segment')} ${index}`,
    });
    const data = buildSEGLabelmapData({
      segmentationId,
      labelMapImages: groups,
      overlappingSegments: segDisplaySet.overlappingSegments,
      referencedImageIds,
      segmentIndices: Object.keys(segments).map(Number),
      segmentNumberOfLabel: segDisplaySet.segmentNumberOfLabel,
    });

    segDisplaySet.firstSegmentedSliceImageId = firstSegmentedReferencedImageId(
      groups,
      referencedImageIds
    );

    this._addImport(
      segDisplaySet,
      'SEG',
      options.owner,
      {
        segmentationId,
        collectionId,
        readOnly: options.readOnly ?? true,
        visible: options.visible,
        source: this._sourcePlace(
          referencedDisplaySet?.displaySetInstanceUID ??
            segDisplaySet.referencedDisplaySetInstanceUID,
          segDisplaySet.FrameOfReferenceUID ?? referencedDisplaySet?.FrameOfReferenceUID
        ),
        label: segDisplaySet.SeriesDescription || undefined,
        fallbackLabel: `S:${segDisplaySet.SeriesNumber} ${segDisplaySet.Modality}`,
        predecessorImageId: this._predecessorImageId(segDisplaySet),
        cachedStats: segDisplaySet.segMetadata?.cachedStats,
        segments,
        representation: { type: LABELMAP, data },
      },
      { imageIds: groups.flatMap(group => group.map(image => image.imageId)) }
    );

    return segmentationId;
  }

  /**
   * Register a loaded RTSTRUCT as contours. It is read-only by default and
   * belongs to a collection named after the RTSTRUCT display set; its source
   * is the referenced display set. Load makes the same contours editable
   * (`unlockSegmentation`).
   *
   * Every ROI is a segment, an ROI without contours included; a save writes
   * them in file order. Each contour names the source image that its
   * ContourImageSequence names, and Cornerstone gets the source images to
   * place the others. What the
   * RTSTRUCT says beyond points, labels and colors is kept as provenance (see
   * `RTSTRUCT/rtStructProvenance`), so that a save writes the same ROI
   * numbers, observations, generation algorithms and contour references. The
   * contours that Cornerstone cannot hold (POINT, OPEN_NONPLANAR) are kept
   * there too, not shown: `rtDisplaySet.carriedContours` lists them by ROI.
   */
  public async createSegmentationForRTDisplaySet(
    rtDisplaySet,
    options: ImportOptions = {}
  ): Promise<string> {
    if ((options.type ?? CONTOUR) !== CONTOUR) {
      throw new Error('Only contour type is supported for RT display sets right now');
    }
    const { structureSet } = rtDisplaySet;
    if (!structureSet) {
      throw new Error(
        'To create the contours from RT displaySet, the displaySet should be loaded first. You can perform rtDisplaySet.load() before calling this method.'
      );
    }
    if (!structureSet.ROIContours?.length) {
      throw new Error(
        'The structureSet does not contain any ROIContours. Please ensure the structureSet is loaded first.'
      );
    }

    const segmentationId = options.segmentationId ?? rtDisplaySet.displaySetInstanceUID;
    if (this._isImported(segmentationId, rtDisplaySet, options.owner)) {
      return segmentationId;
    }
    this._claimImportId(segmentationId);
    const collectionId = options.collectionId ?? rtDisplaySet.displaySetInstanceUID;
    const { displaySetService } = this.servicesManager.services;
    const referencedDisplaySet = displaySetService.getDisplaySetByUID(
      rtDisplaySet.referencedDisplaySetInstanceUID
    );
    const referencedImageIds: string[] = referencedDisplaySet?.imageIds ?? [];

    const referencedSOPs = structureSet.ReferencedSOPInstanceUIDsSet as Set<string> | undefined;
    rtDisplaySet.firstSegmentedSliceImageId =
      referencedImageIds.find(imageId => {
        const uid =
          metaData.get('sopCommonModule', imageId)?.sopInstanceUID ??
          metaData.get('instance', imageId)?.SOPInstanceUID;
        return uid && referencedSOPs?.has(uid);
      }) ?? null;

    const lookup = createImageIdLookup(referencedImageIds);
    const rois = mapROIContoursToRTStructData(structureSet, rtDisplaySet.displaySetInstanceUID, {
      imageIdOf: reference => lookup.imageIdOf(reference),
      SOPInstanceUID: rtDisplaySet.SOPInstanceUID ?? rtDisplaySet.instance?.SOPInstanceUID,
    }).sort((a, b) => a.segmentIndex - b.segmentIndex);
    const segments: Record<number, SegmentRow> = {};
    const geometryIds: string[] = [];
    const allocated: string[] = [];
    const carriedContours: { ROINumber: number; ROIName?: string; types: string[] }[] = [];
    try {
      rois.forEach(({ data, id, color, segmentIndex, geometryId, group, provenance }, index) => {
        let center: { world: csTypes.Point3 } | undefined;
        if (data.length) {
          const existing = cache.getGeometry(geometryId);
          const geometry = geometryLoader.createAndCacheGeometry(geometryId, {
            // The RT loader's contour points, as Cornerstone's contour set reads them.
            geometryData: {
              data,
              id: String(id),
              color,
              frameOfReferenceUID: structureSet.frameOfReferenceUID,
              segmentIndex,
            } as unknown as csTypes.PublicContourSetData,
            type: csEnums.GeometryType.CONTOUR,
          });
          if (!existing) {
            allocated.push(geometryId);
          }
          center = { world: (geometry.data as csTypes.IContourSet).centroid };
          geometryIds.push(geometryId);
        }
        if (provenance.carriedContours.length) {
          carriedContours.push({
            ROINumber: provenance.ROINumber,
            ROIName: provenance.ROIName,
            types: provenance.carriedContours.map(({ item }) =>
              String(item.ContourGeometricType ?? '')
            ),
          });
        }
        segments[segmentIndex] = {
          segmentIndex,
          label: String(id),
          ...(color ? { color: [...color] as cstTypes.Segment['color'] } : {}),
          cachedStats: {
            ...(center ? { center } : {}),
            modifiedTime: rtDisplaySet.SeriesDate,
          },
          ...(group !== undefined ? { group } : {}),
          // A field of the segment: Cornerstone empties cachedStats on contour edits.
          ...{ [RT_ROI_PROVENANCE]: provenance },
        };
      });

      this._addImport(
        rtDisplaySet,
        'RTSTRUCT',
        options.owner,
        {
          segmentationId,
          collectionId,
          readOnly: options.readOnly ?? true,
          visible: options.visible,
          source: this._sourcePlace(
            referencedDisplaySet?.displaySetInstanceUID ??
              rtDisplaySet.referencedDisplaySetInstanceUID,
            structureSet.frameOfReferenceUID
          ),
          label: rtDisplaySet.SeriesDescription || undefined,
          fallbackLabel: `S:${rtDisplaySet.SeriesNumber} ${rtDisplaySet.Modality}`,
          predecessorImageId: this._predecessorImageId(rtDisplaySet),
          segments,
          cachedStats: {
            [RT_STRUCTURE_SET_PROVENANCE]: {
              SOPInstanceUID: rtDisplaySet.SOPInstanceUID ?? rtDisplaySet.instance?.SOPInstanceUID,
              SeriesInstanceUID: rtDisplaySet.SeriesInstanceUID,
              StudyInstanceUID: rtDisplaySet.StudyInstanceUID,
              ReferencedFrameOfReferenceSequence: asArray(
                structureSet.ReferencedFrameOfReferenceSequence
              ).map(item => copyDicomAttributes(item)),
              ROINumbers: rois.map(({ provenance }) => provenance.ROINumber),
            },
          },
          representation: {
            type: CONTOUR,
            data: {
              geometryIds,
              ...(referencedImageIds.length ? { referencedImageIds: [...referencedImageIds] } : {}),
            },
          },
        },
        { geometryIds: allocated }
      );
    } catch (error) {
      // A failed import must leave no partial structure set behind on retry.
      releaseGeometries(allocated);
      throw error;
    }
    rtDisplaySet.carriedContours = carriedContours;

    return segmentationId;
  }

  /**
   * Let the reader edit a loaded SEG or RTSTRUCT, its contours included. It
   * stays the same segmentation under the same id. Which viewports edit it is
   * their own choice (`display.collections`).
   *
   * @returns whether it can be edited now, also when it could be before; false
   *   for an unknown id, or while the application protects its collection
   * @internal Load calls it.
   */
  public unlockSegmentation(segmentationId: string): boolean {
    const segmentation = this.getSegmentation(segmentationId);
    if (!segmentation) {
      return false;
    }
    if (setReadOnly({ segmentationId }, false)) {
      const segmentIndices = Object.keys(segmentation.segments).map(Number).filter(Boolean);
      this._showStoredColors(segmentationId, segmentIndices);
    }
    return !cstSegmentation.get(segmentationId).isReadOnly;
  }

  // ---------------------------------------------------------------------------
  // Saving

  /**
   * Call it just before a segmentation is exported, and `confirm` once an
   * archive has confirmed that exact instance. A download or a failed store
   * saves nothing, and an edit made in the meantime stays unsaved. The stored
   * instance becomes the predecessor of the next save.
   *
   * `storeSegmentation` does this. An application with its own store calls it,
   * or the viewer keeps warning about unsaved changes.
   */
  public beginSave(segmentationId: string) {
    this._require(segmentationId);
    const confirmSave = this._saveStates.beginSave(segmentationId);
    /** Returns false when the segmentation is gone, or a later save was confirmed before. */
    const confirm = (instance: {
      SOPInstanceUID: string;
      SeriesInstanceUID?: string;
      StudyInstanceUID?: string;
      dataSourceName?: string;
      /** The image id of the stored instance. */
      imageId?: string;
    }): boolean => {
      const { SOPInstanceUID, SeriesInstanceUID, StudyInstanceUID, dataSourceName, imageId } =
        instance;
      if (
        !confirmSave({ SOPInstanceUID, SeriesInstanceUID, StudyInstanceUID, dataSourceName }) ||
        !this.getSegmentation(segmentationId)
      ) {
        return false;
      }
      // It is stored now: from here on a new name is an edit too.
      this._undrawn.delete(segmentationId);
      if (imageId && !cstSegmentation.get(segmentationId).isReadOnly) {
        cstSegmentation.updateSegmentations([
          { segmentationId, payload: { predecessorImageId: imageId } },
        ]);
      }
      return true;
    };
    return { confirm };
  }

  // ---------------------------------------------------------------------------
  // Removal

  /**
   * Remove a segmentation at the user's request, with its frames or contours,
   * unless a lock or the viewport refuses it (false). A SEG or RTSTRUCT that is
   * still read-only is closed, which is no edit of it. A loaded one can be
   * opened again, and then comes from its file.
   */
  public remove(segmentationId: string, viewportId?: string): boolean {
    const imported = this._imports.get(segmentationId);
    if (!imported) {
      return (
        this.checkAccess('delete', { segmentationId }, viewportId).allowed &&
        cstSegmentation.removeSegmentation(segmentationId)
      );
    }
    const readOnly = !!cstSegmentation.get(segmentationId)?.isReadOnly;
    if (!readOnly && !this.checkAccess('delete', { segmentationId }, viewportId).allowed) {
      return false;
    }
    // First, because a viewport that it is open in would load it again.
    this.servicesManager.services.viewportGridService?.forgetCollection(imported.collectionId);
    const removed = readOnly
      ? this._unload({ segmentationId })
      : cstSegmentation.removeSegmentation(segmentationId);
    if (removed) {
      this._removeEmptyCollection(imported.collectionId);
    }
    return removed;
  }

  /**
   * Release an import when the display set row that loaded it ends: the
   * segmentation goes with its frames or contours, and its collection once
   * nothing else is in it. It also works after `destroy`.
   *
   * An import with unsaved changes stays. The row of the same stored instance
   * takes it up again when it comes back (`isImportedBy`).
   *
   * Returns false when the segmentation stays, or the id holds no import of
   * `owner`: the import of another row, a segmentation that is not an import,
   * or nothing.
   *
   * @internal
   */
  public releaseImport(segmentationId: string, owner: object): boolean {
    const imported = this._imports.get(segmentationId);
    if (!imported || !this._isOwner(imported, owner)) {
      return false;
    }
    if (this.getSaveState(segmentationId)?.dirty) {
      this._importOwners.delete(imported);
      this._leftBehind.add(imported);
      return false;
    }
    if (this.getSegmentation(segmentationId)) {
      this._unload({ segmentationId });
      if (this.getSegmentation(segmentationId)) {
        return false;
      }
    }
    // Without listeners, after `destroy`, no one heard of the removal.
    this._forget(segmentationId);
    this._removeEmptyCollection(imported.collectionId);
    return true;
  }

  /**
   * Discard frames an interrupted or superseded SEG read allocated but never attached.
   *
   * @internal
   */
  public releaseUnclaimedLabelmapImages(imageIds: Iterable<string>): void {
    const unclaimed = new Set(imageIds);
    for (const owned of this._ownedImageIds.values()) {
      for (const id of owned) {
        unclaimed.delete(id);
      }
    }
    releaseImages(unclaimed);
  }

  /** End of a session: release every segmentation and owned frame, saved or not. */
  public removeAllSegmentations(): void {
    this._stopHighlights();
    cstSegmentation.removeAllSegmentations();
    for (const imageIds of this._ownedImageIds.values()) {
      releaseImages(imageIds);
    }
    this._ownedImageIds.clear();
    for (const ids of this._ownedGeometryIds.values()) {
      releaseGeometries(ids);
    }
    this._ownedGeometryIds.clear();
    this._imports.clear();
    this._saveStates.clear();
    this._undrawn.clear();
  }

  // ---------------------------------------------------------------------------
  // Viewports

  /**
   * Choose the segmentation that a viewport edits. Undefined clears it. The
   * grid keeps the choice, so it holds after a layout change, and for a
   * viewport that has not mounted yet.
   *
   * @returns whether the choice changed
   */
  public setActiveSegmentation(viewportId: string, segmentationId: string | undefined): boolean {
    if (segmentationId && !this.getSegmentation(segmentationId)) {
      return false;
    }
    const { viewportGridService } = this.servicesManager.services;
    const content = viewportGridService?.get(viewportId);
    // Only a new choice is written, so that a grid update cannot come back here for ever.
    const kept = !!content && content.display?.activeSegmentationId !== segmentationId;
    if (kept) {
      viewportGridService.update(viewportId, { display: { activeSegmentationId: segmentationId } });
    }
    const pane = this._pane(viewportId);
    const shown = !!pane && pane.view.configure({ activeSegmentationId: segmentationId });
    return kept || shown;
  }

  /**
   * Show a segmentation in a viewport again after it was left out, and choose
   * the representation when it differs from what the viewport draws. A 3D
   * viewport shows surfaces only. Compatible segmentations show without this.
   *
   * A SEG or RTSTRUCT lives in its own collection; when the viewport's
   * collection map has neither that collection nor a `'*'` fallback, it is
   * added: for viewing while it is read-only, for editing once it is loaded.
   */
  public async addSegmentationRepresentation(
    viewportId: string,
    {
      segmentationId,
      type,
      suppressEvents = false,
    }: { segmentationId: string; type?: RepresentationType; suppressEvents?: boolean }
  ): Promise<void> {
    if (!this.getSegmentation(segmentationId)) {
      console.warn(`addSegmentationRepresentation: segmentation "${segmentationId}" is not loaded`);
      return;
    }
    const pane = this._pane(viewportId);
    if (!pane) {
      return;
    }
    const { view, viewport } = pane;
    const target = { segmentationId };
    const { collectionId } = this.getSegmentation(segmentationId);
    const shown = view.collections;
    const readOnly = cstSegmentation.get(segmentationId)?.isReadOnly;
    if (
      collectionId &&
      !(collectionId in shown) &&
      !('*' in shown) &&
      (readOnly || this._imports.has(segmentationId))
    ) {
      view.configure({ collections: { ...shown, [collectionId]: readOnly ? 'view' : 'edit' } });
    }
    view.scope.reset(target);
    const wanted = viewport.type === csEnums.ViewportType.VOLUME_3D ? SURFACE : type;
    if (wanted && view.inspect(target)?.representation !== wanted) {
      cstSegmentation.get(segmentationId)?.display.forViewport(viewport).setRepresentation(wanted);
    }
    if (!suppressEvents) {
      this._broadcastEvent(EVENTS.SEGMENTATION_REPRESENTATION_MODIFIED, {
        segmentationId,
        viewportId,
      });
    }
  }

  /**
   * Leave segmentations out of one viewport: one, or all that it lists. The
   * data and the other viewports are untouched. Undo with
   * addSegmentationRepresentation.
   */
  public removeRepresentationsFromViewport(
    viewportId: string,
    { segmentationId }: { segmentationId?: string } = {}
  ): void {
    const pane = this._pane(viewportId);
    if (!pane) {
      return;
    }
    const ids = segmentationId
      ? [segmentationId]
      : pane.view.list('segmentation').map(row => row.target.segmentationId);
    for (const id of ids) {
      if (this.getSegmentation(id) && pane.view.scope.exclude({ segmentationId: id })) {
        this._broadcastEvent(EVENTS.SEGMENTATION_REPRESENTATION_REMOVED, {
          segmentationId: id,
          viewportId,
        });
      }
    }
  }

  public setRenderInactiveSegmentations(viewportId: string, renderInactive: boolean): boolean {
    const pane = this._pane(viewportId);
    return !!pane && pane.view.configure({ renderInactiveSegmentations: renderInactive });
  }

  // ---------------------------------------------------------------------------
  // Segments

  /**
   * Resolve a user edit against the pane that issued it. A missing or released
   * pane must never turn into an unrestricted write. Headless consumers with
   * no grid can still use the data-only check.
   */
  public checkAccess(
    action: 'edit' | 'delete' | 'lock',
    target: cstTypes.SegmentationTarget | cstTypes.SegmentTarget,
    viewportId = this.servicesManager.services.viewportGridService?.getActiveViewportId()
  ): cstTypes.DisplayDecision {
    if (!viewportId && !this.servicesManager.services.viewportGridService) {
      return cstDisplay.check(action, target);
    }
    return (
      (viewportId && this._pane(viewportId)?.view.check(action, target)) || {
        allowed: false,
        reason: 'editingDisabled',
      }
    );
  }

  public setActiveSegment(segmentationId: string, segmentIndex: number): void {
    cstSegmentation.segmentIndex.setActiveSegmentIndex(segmentationId, segmentIndex);
  }

  /**
   * Add one segment, selected unless `active` is false. Undoable. Returns the
   * index, or false when the segmentation refuses the change.
   */
  public addSegment(
    segmentationId: string,
    config: {
      segmentIndex?: number;
      label?: string;
      isLocked?: boolean;
      active?: boolean;
      color?: csTypes.Color | csTypes.RGB;
      visibility?: boolean;
      cachedStats?: Record<string, unknown>;
    } = {},
    viewportId?: string
  ): number | false {
    if (!this.checkAccess('edit', { segmentationId }, viewportId).allowed) {
      return false;
    }
    if (config.segmentIndex === 0) {
      throw new Error(i18n.t('Tools:Segment') + ' index 0 is reserved for "no label"');
    }
    const segmentIndex = config.segmentIndex ?? this.getNextAvailableSegmentIndex(segmentationId);
    if (segmentIndex === undefined) {
      return false;
    }
    if (!Number.isInteger(segmentIndex) || segmentIndex < 1 || segmentIndex > MAX_SEGMENT_INDEX) {
      throw new RangeError('Segment index must be an integer between 1 and 65535');
    }
    if (!this._makeRoomFor(segmentationId, segmentIndex)) {
      return false;
    }
    const added = cstSegmentation.addSegment(
      segmentationId,
      {
        segmentIndex,
        label: config.label || `${i18n.t('Tools:Segment')} ${segmentIndex}`,
        ...(config.color ? { color: [...config.color] as cstTypes.Segment['color'] } : {}),
        ...(config.cachedStats ? { cachedStats: config.cachedStats } : {}),
      },
      { select: config.active !== false, recordHistory: true }
    );
    if (added === false) {
      return false;
    }
    const segment = cstSegmentation.get(segmentationId)?.segment(added);
    if (config.isLocked) {
      segment?.lock();
    }
    if (config.visibility === false) {
      segment?.display.setVisible(false);
    }
    return added;
  }

  /** Delete one segment, undoably. False when a lock or protection refuses it. */
  public removeSegment(
    segmentationId: string,
    segmentIndex: number,
    options: { skipRecordingHistory?: boolean; viewportId?: string } = {}
  ): boolean {
    if (!this.checkAccess('delete', { segmentationId, segmentIndex }, options.viewportId).allowed) {
      return false;
    }
    return cstSegmentation.removeSegment(segmentationId, segmentIndex, {
      recordHistory: !options.skipRecordingHistory,
      setNextSegmentAsActive: true,
    });
  }

  public setSegmentationLabel(segmentationId: string, label: string, viewportId?: string): boolean {
    return (
      this.checkAccess('edit', { segmentationId }, viewportId).allowed &&
      cstSegmentation.updateSegmentations([{ segmentationId, payload: { label } }])
    );
  }

  public setSegmentLabel(
    segmentationId: string,
    segmentIndex: number,
    label: string,
    viewportId?: string
  ): boolean {
    return (
      this.checkAccess('edit', { segmentationId, segmentIndex }, viewportId).allowed &&
      cstSegmentation.updateSegment(
        { segmentationId, segmentIndex },
        { label },
        { recordHistory: true }
      )
    );
  }

  /**
   * Color a segment for every viewport. Editable data stores the color, so an
   * export writes it, as an undoable edit. A read-only import keeps its stored
   * color and gets a pane-local display color instead.
   */
  public setSegmentColor(
    viewportId: string | undefined,
    segmentationId: string,
    segmentIndex: number,
    color: csTypes.Color | csTypes.RGB
  ): boolean {
    const target = { segmentationId, segmentIndex };
    const value = [...color] as cstTypes.Segment['color'];
    if (this.checkAccess('edit', target, viewportId).allowed) {
      this._showStoredColors(segmentationId, [segmentIndex]);
      return cstSegmentation.updateSegment(target, { color: value }, { recordHistory: true });
    }
    const segment = cstSegmentation.get(segmentationId)?.segment(segmentIndex);
    // In a review pane color is presentation only, scoped to that pane.
    if (!segment) {
      return false;
    }
    const id =
      viewportId ?? this.servicesManager.services.viewportGridService?.getActiveViewportId();
    if (!id) {
      return segment.display.setStyle({ color: value });
    }
    const viewport = this._getViewport(id);
    return !!viewport && segment.display.forViewport(viewport).setStyle({ color: value });
  }

  /** The effective RGBA of a segment in a viewport, as a panel swatch shows it. */
  public getSegmentColor(
    viewportId: string | undefined,
    segmentationId: string,
    segmentIndex: number
  ): csTypes.Color | undefined {
    const segment = cstSegmentation.get(segmentationId)?.segment(segmentIndex);
    if (!segment) {
      return undefined;
    }
    const viewport = viewportId ? this._getViewport(viewportId) : undefined;
    return viewport ? segment.display.forViewport(viewport).getColor() : segment.display.getColor();
  }

  /** The segment's own eye in one viewport, or in all viewports without one. */
  public setSegmentVisibility(
    viewportId: string | undefined,
    segmentationId: string,
    segmentIndex: number,
    isVisible: boolean
  ): boolean {
    const segment = cstSegmentation.get(segmentationId)?.segment(segmentIndex);
    if (!segment) {
      return false;
    }
    const viewport = viewportId ? this._getViewport(viewportId) : undefined;
    return viewport
      ? segment.display.forViewport(viewport).setVisible(isVisible)
      : segment.display.setVisible(isVisible);
  }

  public toggleSegmentVisibility(
    viewportId: string,
    segmentationId: string,
    segmentIndex: number
  ): boolean {
    const viewport = this._getViewport(viewportId);
    const segmentation = cstSegmentation.get(segmentationId);
    const segment = segmentation?.segment(segmentIndex);
    if (!viewport || !segment) {
      return false;
    }
    const parent = segmentation.display.forViewport(viewport);
    const local = segment.display.forViewport(viewport);
    if (parent.visible) {
      return local.setVisible(!local.visible);
    }
    // The panel shows effective visibility. Opening one eye under a closed
    // parent reveals just that segment, leaving the other panes untouched.
    return batch(() => {
      for (const key of Object.keys(this.getSegmentation(segmentationId).segments)) {
        const index = Number(key);
        segmentation
          .segment(index)
          ?.display.forViewport(viewport)
          .setVisible(index === segmentIndex);
      }
      parent.setVisible(true);
    }).ok;
  }

  /** Flip the segmentation's own eye in one viewport. */
  public toggleSegmentationRepresentationVisibility = (
    viewportId: string,
    { segmentationId }: { segmentationId: string }
  ): boolean => {
    const viewport = this._getViewport(viewportId);
    const local = viewport
      ? cstSegmentation.get(segmentationId)?.display.forViewport(viewport)
      : undefined;
    return !!local && local.setVisible(!local.visible);
  };

  /** The user's lock on a segment, undoable. */
  public setSegmentLocked(
    segmentationId: string,
    segmentIndex: number,
    isLocked: boolean,
    viewportId?: string
  ): boolean {
    if (!this.checkAccess('lock', { segmentationId, segmentIndex }, viewportId).allowed) {
      return false;
    }
    const segment = cstSegmentation.get(segmentationId)?.segment(segmentIndex);
    if (!segment) {
      return false;
    }
    return isLocked ? segment.lock() : segment.unlock();
  }

  public toggleSegmentLocked(
    segmentationId: string,
    segmentIndex: number,
    viewportId?: string
  ): boolean {
    const segment = cstSegmentation.get(segmentationId)?.segment(segmentIndex);
    if (!segment) {
      return false;
    }
    return this.setSegmentLocked(segmentationId, segmentIndex, !segment.isLocked, viewportId);
  }

  // ---------------------------------------------------------------------------
  // Styles

  /**
   * Set a style at the level the specifier names: a segment or segmentation,
   * in one viewport or shared, or a representation default for one viewport
   * or for the application. Without `merge` the level's earlier choices for
   * that representation are dropped first.
   */
  public setStyle = (
    specifier: StyleSpecifier,
    style: cstTypes.LabelmapStyle | cstTypes.ContourStyle | cstTypes.SurfaceStyle,
    merge = true
  ): boolean => {
    const { type, viewportId, segmentationId, segmentIndex } = specifier;
    const viewport = viewportId ? this._getViewport(viewportId) : undefined;
    if (viewportId && !viewport) {
      return false;
    }
    const patch = style as Record<string, unknown>;
    let apply: () => boolean;
    let clear: () => boolean;
    if (segmentationId) {
      const mask = cstSegmentation.get(segmentationId);
      const item = segmentIndex ? mask?.segment(segmentIndex) : mask;
      if (!item) {
        return false;
      }
      const level = maskLevel(item, viewport);
      apply = () => level.setStyle(patch, type);
      clear = () => level.resetStyle(undefined, type);
    } else if (viewport) {
      const view = cstContext.forViewport(viewport);
      apply = () => view.setDefaultStyle(type, patch as never);
      clear = () => view.resetDefaultStyle(type);
    } else {
      apply = () => cstSegmentation.setDefaultStyle(type, patch as never);
      clear = () => cstSegmentation.resetDefaultStyle(type);
    }
    const changed = merge
      ? apply()
      : batch(() => {
          clear();
          apply();
        }).ok;
    this._broadcastEvent(EVENTS.SEGMENTATION_STYLE_MODIFIED, { specifier, style, merge });
    return changed;
  };

  /** The resolved style at the level the specifier names, inherited fields included. */
  public getStyle = (specifier: StyleSpecifier): Record<string, unknown> | undefined => {
    const { type, viewportId, segmentationId, segmentIndex } = specifier;
    const viewport = viewportId ? this._getViewport(viewportId) : undefined;
    if (segmentationId) {
      const mask = cstSegmentation.get(segmentationId);
      const item = segmentIndex ? mask?.segment(segmentIndex) : mask;
      if (!item) {
        return undefined;
      }
      return maskLevel(item, viewport).getStyle(type);
    }
    if (viewport) {
      return cstContext.forViewport(viewport).getDefaultStyle(type) as Record<string, unknown>;
    }
    return cstSegmentation.getDefaultStyle(type) as Record<string, unknown>;
  };

  // ---------------------------------------------------------------------------
  // Statistics

  /** Native statistics of one segment, for the group or frame the viewport shows. */
  public async computeSegmentStatistics(
    segmentationId: string,
    segmentIndex: number,
    viewportId?: string
  ): Promise<cstTypes.NamedStatistics | undefined> {
    const segment = cstSegmentation.get(segmentationId)?.segment(segmentIndex);
    if (!segment) {
      return undefined;
    }
    const viewport = viewportId ? this._getViewport(viewportId) : undefined;
    return segment.computeStatistics(viewport ? { viewport } : undefined);
  }

  /** Store computed statistics on a segment. Allowed on read-only imports. */
  public setSegmentCachedStats(
    segmentationId: string,
    segmentIndex: number,
    cachedStats: Record<string, unknown>
  ): boolean {
    return cstSegmentation.updateSegment({ segmentationId, segmentIndex }, { cachedStats });
  }

  // ---------------------------------------------------------------------------
  // Navigation and highlight

  /**
   * Visit a segment in one pane, or in all panes that show it. Prefer a known
   * center. Without one a contour cycles through its slices in view order.
   */
  public jumpToSegment(
    segmentationId: string,
    segmentIndex: number,
    {
      viewportId,
      direction = 1,
      highlight = {},
    }: {
      viewportId?: string;
      direction?: number;
      highlight?: SegmentHighlight;
    } = {}
  ): void {
    const center = this._getSegmentCenter(segmentationId, segmentIndex)?.world;
    for (const viewport of this._viewportsFor(segmentationId, viewportId)) {
      const view = cstContext.forViewport(viewport);
      const contour = view.inspect({ segmentationId })?.representation === CONTOUR;
      if (center) {
        if (!cstUtils.navigatePlanarViewportToPoint(viewport, center)) {
          continue;
        }
      } else if (contour) {
        const viewRefs = this._getContourViewReferences(segmentationId, viewport, segmentIndex);
        const current = (
          viewport as csTypes.IViewport & { getCurrentImageIdIndex?: () => number }
        ).getCurrentImageIdIndex?.();
        if (!viewRefs?.size || current === undefined) {
          continue;
        }
        const indices = [...viewRefs.keys()].sort((a, b) => a - b);
        const next =
          direction > 0
            ? (indices.find(index => index > current) ?? indices[0])
            : ([...indices].reverse().find(index => index < current) ??
              indices[indices.length - 1]);
        viewport.setViewReference(viewRefs.get(next));
      } else {
        continue;
      }
      viewport.render();
      if (highlight.enabled !== false) {
        this._highlightSegment(viewport, segmentationId, segmentIndex, highlight);
      }
    }
  }

  /** The pulse is a temporary view style and never changes the saved color or opacity. */
  private _highlightSegment(
    viewport: csTypes.IViewport,
    segmentationId: string,
    segmentIndex: number,
    {
      opacity = 0.9,
      durationMs = 750,
      easing: easingType = EasingFunctionEnum.EASE_IN_OUT,
    }: SegmentHighlight
  ): void {
    const segment = cstSegmentation.get(segmentationId)?.segment(segmentIndex);
    if (!segment) {
      return;
    }
    const prefix = highlightPrefix(segmentationId, segmentIndex);
    this._stopHighlights(key => !key.startsWith(prefix));
    const easing =
      EasingFunctionMap.get(easingType) ?? EasingFunctionMap.get(EasingFunctionEnum.EASE_IN_OUT);
    const key = prefix + viewport.id;
    if (this._highlights.has(key) || durationMs <= 0) {
      return;
    }
    const view = cstContext.forViewport(viewport);
    const local = segment.display.forViewport(viewport);
    const contour = view.inspect({ segmentationId })?.representation === CONTOUR;
    const base = contour
      ? Number(
          local.getStyle('Contour').outlineWidth ??
            view.getDefaultStyle('Contour').outlineWidth ??
            1
        )
      : Number(
          local.getStyle('Labelmap').fillAlpha ??
            view.getDefaultStyle('Labelmap').fillAlpha ??
            opacity / 2
        );
    let start: number | undefined;
    let frame = 0;
    const handle: Highlight = {
      stop: () => {
        cancelAnimationFrame(frame);
        if (this._highlights.get(key) === handle) {
          this._highlights.delete(key);
        }
        try {
          local.setHighlight(null);
        } catch {
          // The viewport or the segment is already gone.
        }
      },
    };
    const step = (time: number) => {
      if (this._highlights.get(key) !== handle) {
        return;
      }
      start ??= time;
      const progress = (time - start) / durationMs;
      if (progress >= 1) {
        handle.stop();
        return;
      }
      try {
        const peak = contour ? Math.max(1, base) * 5 : Math.min(1, Math.max(0, opacity));
        const amount = 1 - Math.abs(2 * easing(progress) - 1);
        const value = base + (peak - base) * amount;
        local.setHighlight(contour ? { outlineWidth: value } : { fillAlpha: value });
      } catch (error) {
        handle.stop();
        throw error;
      }
      frame = requestAnimationFrame(step);
    };
    this._highlights.set(key, handle);
    frame = requestAnimationFrame(step);
  }

  // ---------------------------------------------------------------------------
  // Internals

  private _require(segmentationId: string): cstTypes.Segmentation {
    const segmentation = this.getSegmentation(segmentationId);
    if (!segmentation) {
      throw new Error(`Unknown segmentation ${segmentationId}`);
    }
    return segmentation;
  }

  private _add(input: cstTypes.SegmentationPublicInput): void {
    const added = cstSegmentation.addSegmentations([input]);
    if (!added) {
      throw new Error(`Segmentation ${input.segmentationId} was refused`);
    }
  }

  private _nextLabel(): string {
    const all = this.getSegmentations();
    const labels = new Set(all.map(item => item.label));
    let number = all.length + 1;
    const prefix = i18n.t('Tools:Segmentation');
    while (labels.has(prefix + ' ' + number)) {
      number++;
    }
    return prefix + ' ' + number;
  }

  private _createInput(
    displaySet: AppTypes.DisplaySet,
    segmentationId: string,
    options: CreateOptions,
    representation: cstTypes.SegmentationPublicInput['representation']
  ): cstTypes.SegmentationPublicInput {
    const segments =
      options.segments && Object.keys(options.segments).length
        ? options.segments
        : { 1: { label: `${i18n.t('Tools:Segment')} 1` } };
    const activeSegmentIndex = options.activeSegmentIndex ?? Number(Object.keys(segments)[0]);
    const label = options.label || this._nextLabel();
    return {
      segmentationId,
      collectionId: options.collectionId,
      source: this._sourcePlace(
        displaySet.displaySetInstanceUID,
        options.FrameOfReferenceUID ?? displaySet.FrameOfReferenceUID
      ),
      label,
      labelIsGenerated: options.labelIsGenerated ?? !options.label,
      fallbackLabel: `S:${displaySet.SeriesNumber} ${displaySet.Modality}`,
      segments,
      activeSegmentIndex,
      cachedStats: { info: `S${displaySet.SeriesNumber}: ${displaySet.SeriesDescription}` },
      representation,
    };
  }

  private _sourcePlace(displaySetId?: string, FrameOfReferenceUID?: string) {
    const place: { displaySetId?: string; FrameOfReferenceUID?: string } = {};
    if (displaySetId) {
      place.displaySetId = displaySetId;
    }
    if (FrameOfReferenceUID) {
      place.FrameOfReferenceUID = FrameOfReferenceUID;
    }
    return Object.keys(place).length ? place : undefined;
  }

  private _predecessorImageId(displaySet): string | undefined {
    const imageId = displaySet.predecessorImageId ?? displaySet.instance?.imageId;
    return Array.isArray(imageId) ? imageId[0] : imageId;
  }

  /**
   * The same owner loaded the display set already under this id: a second
   * load keeps it. The import of another owner is never taken for it.
   */
  private _isImported(segmentationId: string, displaySet, owner: object | undefined): boolean {
    const imported = this._imports.get(segmentationId);
    return (
      !!this.getSegmentation(segmentationId) &&
      imported?.displaySetInstanceUID === displaySet.displaySetInstanceUID &&
      (owner ? this._isOwner(imported, owner) : !this._importOwners.has(imported))
    );
  }

  /**
   * An import belongs to the row that loaded it. Once that row left unsaved
   * changes behind, it belongs to whichever row holds the same stored instance.
   */
  private _isOwner(imported: SegmentationImport, owner: StoredInstance | undefined): boolean {
    const loadedBy = this._importOwners.get(imported);
    if (loadedBy || !owner) {
      return !!owner && loadedBy === owner;
    }
    return this._leftBehind.has(imported) && isSameInstance(imported, owner);
  }

  /**
   * Refuse an id that holds a segmentation, the import of another owner
   * included. What this service still keeps under a free id belongs to a
   * segmentation removed while it did not listen: released now, so that the
   * import does not reuse its frames or contours.
   */
  private _claimImportId(segmentationId: string): void {
    if (this.getSegmentation(segmentationId)) {
      throw new Error(`Segmentation ${segmentationId} already exists`);
    }
    this._forget(segmentationId);
  }

  /** Cornerstone publishes the addition synchronously. A listener can
   * inspect or release the import before addSegmentations returns. */
  private _addImport(
    displaySet,
    Modality: SegmentationImport['Modality'],
    owner: object | undefined,
    input: cstTypes.SegmentationPublicInput,
    { imageIds, geometryIds }: { imageIds?: string[]; geometryIds?: string[] }
  ) {
    const { segmentationId, collectionId } = input;
    const imported: SegmentationImport = Object.freeze({
      segmentationId,
      collectionId,
      Modality,
      displaySetInstanceUID: displaySet.displaySetInstanceUID,
      referencedDisplaySetInstanceUID: displaySet.referencedDisplaySetInstanceUID ?? undefined,
      dataSourceName: displaySet.dataSourceName,
      StudyInstanceUID: displaySet.StudyInstanceUID,
      SeriesInstanceUID: displaySet.SeriesInstanceUID,
      SOPInstanceUID: displaySet.SOPInstanceUID ?? displaySet.instance?.SOPInstanceUID,
    });
    this._imports.set(segmentationId, imported);
    if (owner) {
      this._importOwners.set(imported, owner);
    }
    if (imageIds) {
      this._ownedImageIds.set(segmentationId, imageIds);
    }
    if (geometryIds) {
      this._ownedGeometryIds.set(segmentationId, geometryIds);
    }
    try {
      this._add(input);
    } catch (error) {
      // The caller still owns the buffers on failure. A listener may already
      // have released or replaced this import, in which case leave it alone.
      if (this._imports.get(segmentationId) === imported) {
        this._imports.delete(segmentationId);
        this._ownedImageIds.delete(segmentationId);
        this._ownedGeometryIds.delete(segmentationId);
      }
      throw error;
    }
  }

  /**
   * Forget what this service keeps for a segmentation that is gone: its
   * highlights, the frames and contours it owned, its import record and its
   * save state.
   */
  private _forget(segmentationId: string): void {
    this._stopHighlights(key => key.startsWith(`${segmentationId}\u0000`));
    const imageIds = this._ownedImageIds.get(segmentationId);
    if (imageIds) {
      this._ownedImageIds.delete(segmentationId);
      releaseImages(imageIds);
    }
    const geometryIds = this._ownedGeometryIds.get(segmentationId);
    if (geometryIds) {
      this._ownedGeometryIds.delete(segmentationId);
      releaseGeometries(geometryIds);
    }
    this._imports.delete(segmentationId);
    this._saveStates.forget(segmentationId);
    this._undrawn.delete(segmentationId);
  }

  /**
   * Unload a collection with nothing left in it. The default collection,
   * and one that still holds a segmentation or an annotation, stay.
   */
  private _removeEmptyCollection(collectionId: string): void {
    if (
      !collectionId ||
      collectionId === 'default' ||
      !cstCollections.get(collectionId) ||
      this.getSegmentations().some(item => item.collectionId === collectionId) ||
      cstAnnotation.state.getAnnotations({ collectionId }).length
    ) {
      return;
    }
    this._unload({ collectionId });
  }

  /**
   * The frames of a loaded SEG hold 8-bit labels. When the layer that takes new
   * segments has none left, an empty 16-bit layer takes them from here on.
   * Cornerstone refuses that layer while a segment is locked (false).
   */
  private _makeRoomFor(segmentationId: string, segmentIndex: number): boolean {
    const segmentation = this._require(segmentationId);
    const { representationData } = segmentation;
    const labelmap = representationData.Labelmap;
    const layer = labelmap?.labelmaps?.[labelmap.primaryLabelmapId];
    if (!layer?.referencedImageIds?.length || hasFreeLabel(segmentation, segmentIndex)) {
      return true;
    }
    const { referencedImageIds } = layer;
    const imageIds = createLabelFrames(referencedImageIds);
    const labelmapId = `${segmentationId}-layer-${csUtils.uuidv4()}`;
    const labelmaps = {
      ...labelmap.labelmaps,
      [labelmapId]: { labelmapId, storageKind: 'stack' as const, imageIds, referencedImageIds },
    };
    const added = cstSegmentation.updateSegmentations([
      {
        segmentationId,
        payload: {
          representationData: {
            ...representationData,
            Labelmap: { ...labelmap, labelmaps, primaryLabelmapId: labelmapId },
          },
        },
      },
    ]);
    if (!added) {
      releaseImages(imageIds);
      return false;
    }
    const owned = this._ownedImageIds.get(segmentationId) ?? [];
    this._ownedImageIds.set(segmentationId, [...owned, ...imageIds]);
    return true;
  }

  /**
   * Drop the display colors that segments got while they could not be edited.
   * They would hide the stored color, which is the one that a save writes.
   */
  private _showStoredColors(segmentationId: string, segmentIndices: number[]): void {
    const grid = this.servicesManager.services.viewportGridService?.getState();
    const viewports = [...(grid?.viewports.keys() ?? [])]
      .map(viewportId => this._getViewport(viewportId))
      .filter(Boolean);
    batch(() => {
      for (const segmentIndex of segmentIndices) {
        const display = cstSegmentation.get(segmentationId).segment(segmentIndex)?.display;
        display?.resetStyle('color');
        viewports.forEach(viewport => display?.forViewport(viewport).resetStyle('color'));
      }
    });
  }

  /** The names and colors that a save writes, to tell when they change. Not pixels or points. */
  private _describe(segmentationId: string): string {
    const segmentation = this.getSegmentation(segmentationId);
    if (!segmentation) {
      return '';
    }
    const order = segmentation.segmentOrder ?? Object.keys(segmentation.segments).map(Number);
    return JSON.stringify([
      segmentation.label ?? '',
      order,
      order.map(index => {
        const segment = segmentation.segments[index];
        return segment
          ? [index, segment.label ?? '', segment.color ? [...segment.color] : null]
          : [index];
      }),
    ]);
  }

  /** Unload a target, locked or not, and say whether anything went. */
  private _unload(target: { segmentationId: string } | { collectionId: string }): boolean {
    try {
      return cstUnload(target as never);
    } catch (error) {
      console.warn('Could not unload', target, error);
      return false;
    }
  }

  private _getViewport(viewportId: string): csTypes.IViewport | undefined {
    const { cornerstoneViewportService } = this.servicesManager.services;
    const viewport =
      cornerstoneViewportService?.getCornerstoneViewport(viewportId) ??
      getEnabledElementByViewportId(viewportId)?.viewport;
    return viewport && !viewport.isDestroyed ? viewport : undefined;
  }

  private _pane(
    viewportId: string
  ): { viewport: csTypes.IViewport; view: ViewportDisplay } | undefined {
    const viewport = this._getViewport(viewportId);
    if (!viewport) {
      return undefined;
    }
    try {
      return { viewport, view: cstContext.forViewport(viewport) };
    } catch (error) {
      console.warn(`Viewport ${viewportId} has no display yet`, error);
      return undefined;
    }
  }

  private _viewportsFor(segmentationId: string, viewportId?: string): csTypes.IViewport[] {
    if (viewportId) {
      const viewport = this._getViewport(viewportId);
      return viewport ? [viewport] : [];
    }
    return cstSegmentation.state.getViewportsWithSegmentation(segmentationId);
  }

  private _getSegmentCenter(
    segmentationId: string,
    segmentIndex: number
  ): { image?: csTypes.Point3; world: csTypes.Point3 } | undefined {
    const stats = this.getSegmentation(segmentationId)?.segments[segmentIndex]?.cachedStats as
      | {
          center?: { image?: csTypes.Point3; world: csTypes.Point3 };
          namedStats?: { center?: { value: csTypes.Point3 } };
        }
      | undefined;
    if (stats?.center?.world) {
      return stats.center;
    }
    if (stats?.namedStats?.center?.value) {
      return { world: stats.namedStats.center.value };
    }
    return undefined;
  }

  /** The view references of the slices with contours of a segment, by slice index. */
  protected _getContourViewReferences(
    segmentationId: string,
    viewport: csTypes.IViewport,
    segmentIndex?: number
  ): Map<number, csTypes.ViewReference> | undefined {
    const uidsBySegment = cstSegmentation.utilities.getAnnotationsUIDMapFromSegmentation(
      segmentationId
    ) as Map<number, Set<string>> | undefined;
    const viewReferences = new Map<number, csTypes.ViewReference>();
    uidsBySegment?.forEach((annotationUIDs, index) => {
      if (segmentIndex !== undefined && index !== segmentIndex) {
        return;
      }
      annotationUIDs.forEach(annotationUID => {
        const metadata = cstAnnotation.state.getAnnotation(annotationUID)?.metadata;
        if (
          !metadata ||
          metadata.sliceIndex === undefined ||
          !viewport.isReferenceViewable(metadata, { withNavigation: true })
        ) {
          return;
        }
        viewReferences.set(metadata.sliceIndex, metadata as csTypes.ViewReference);
      });
    });
    return viewReferences.size ? viewReferences : undefined;
  }

  private _stopHighlights(match: (key: string) => boolean = () => true) {
    for (const [key, highlight] of [...this._highlights]) {
      if (match(key)) {
        highlight.stop();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Cornerstone events

  private _addListeners() {
    if (this._listening) {
      return;
    }
    this._listening = true;
    this.getSegmentations().forEach(({ segmentationId }) => this._track(segmentationId));
    const { Events } = csToolsEnums;
    eventTarget.addEventListener(Events.SEGMENTATION_ADDED, this._onSegmentationAdded);
    eventTarget.addEventListener(Events.SEGMENTATION_MODIFIED, this._onSegmentationModified);
    eventTarget.addEventListener(
      Events.SEGMENTATION_DATA_MODIFIED,
      this._onSegmentationDataModified
    );
    eventTarget.addEventListener(Events.SEGMENTATION_REMOVED, this._onSegmentationRemoved);
    eventTarget.addEventListener(Events.DISPLAY_MODIFIED, this._onDisplayModified);
    eventTarget.addEventListener(
      Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
      this._onCutMergeCompleted
    );
    for (const name of CONTOUR_EDIT_EVENTS) {
      eventTarget.addEventListener(name, this._onContourEdited);
    }
  }

  private _removeListeners() {
    if (!this._listening) {
      return;
    }
    this._listening = false;
    const { Events } = csToolsEnums;
    eventTarget.removeEventListener(Events.SEGMENTATION_ADDED, this._onSegmentationAdded);
    eventTarget.removeEventListener(Events.SEGMENTATION_MODIFIED, this._onSegmentationModified);
    eventTarget.removeEventListener(
      Events.SEGMENTATION_DATA_MODIFIED,
      this._onSegmentationDataModified
    );
    eventTarget.removeEventListener(Events.SEGMENTATION_REMOVED, this._onSegmentationRemoved);
    eventTarget.removeEventListener(Events.DISPLAY_MODIFIED, this._onDisplayModified);
    eventTarget.removeEventListener(
      Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
      this._onCutMergeCompleted
    );
    for (const name of CONTOUR_EDIT_EVENTS) {
      eventTarget.removeEventListener(name, this._onContourEdited);
    }
  }

  /** Follow the edits of a segmentation from the data that it has now. */
  private _track(segmentationId: string): void {
    this._saveStates.track(segmentationId, this._describe(segmentationId));
    const contours = this.getSegmentation(segmentationId)?.representationData.Contour;
    for (const uids of contours?.annotationUIDsMap?.values() ?? []) {
      for (const uid of uids) {
        this._importedContours.add(cstAnnotation.state.getAnnotation(uid));
      }
    }
  }

  /** What a segmentation is edited as. Undefined while nobody can edit it. */
  private _editedAs(segmentationId: string): RepresentationType | undefined {
    const segmentation = this.getSegmentation(segmentationId);
    return segmentation && !cstSegmentation.get(segmentationId).isReadOnly
      ? segmentation.sourceRepresentation
      : undefined;
  }

  private _markEdited(segmentationId: string): void {
    this._undrawn.delete(segmentationId);
    this._saveStates.markEdited(segmentationId);
  }

  private _onSegmentationAdded = (evt: Event) => {
    const { segmentationId } = (evt as CustomEvent).detail;
    this._track(segmentationId);
    this._broadcastEvent(EVENTS.SEGMENTATION_ADDED, { segmentationId });
  };

  private _onSegmentationModified = (evt: Event) => {
    const { segmentationId } = (evt as CustomEvent).detail;
    if (
      this._editedAs(segmentationId) &&
      this._saveStates.describe(segmentationId, this._describe(segmentationId)) &&
      !this._undrawn.has(segmentationId)
    ) {
      this._markEdited(segmentationId);
    }
    this._broadcastEvent(EVENTS.SEGMENTATION_MODIFIED, { segmentationId });
  };

  private _onSegmentationDataModified = (evt: Event) => {
    const { detail } = evt as CustomEvent;
    const { segmentationId, segmentIndex, voxelsUnchanged, dimensionGroupNumber } = detail;
    if (this._isLabelmapEdit(detail)) {
      this._markEdited(segmentationId);
    }
    this._broadcastEvent(EVENTS.SEGMENTATION_DATA_MODIFIED, {
      segmentationId,
      segmentIndex,
      voxelsUnchanged,
      dimensionGroupNumber,
    });
  };

  /**
   * Cornerstone also sends its data event for a labelmap derived from contours,
   * for a 4D labelmap that moves to another dimension group, and for the
   * deletion of an empty segment. Contours report their own edits.
   */
  private _isLabelmapEdit(detail): boolean {
    const { segmentationId, voxelsUnchanged, dimensionGroupNumber, modifiedSlicesToUse } = detail;
    // Only an edit names its slices, if just as undefined.
    const changedGroup = dimensionGroupNumber !== undefined && !('modifiedSlicesToUse' in detail);
    if (voxelsUnchanged || changedGroup || this._editedAs(segmentationId) !== LABELMAP) {
      return false;
    }
    return (
      !this._undrawn.has(segmentationId) ||
      !!modifiedSlicesToUse ||
      dimensionGroupNumber !== undefined ||
      cstUtils.segmentation.getUniqueSegmentIndices(segmentationId).length > 0
    );
  }

  private _onSegmentationRemoved = (evt: Event) => {
    const { segmentationId } = (evt as CustomEvent).detail;
    this._forget(segmentationId);
    this._broadcastEvent(EVENTS.SEGMENTATION_REMOVED, { segmentationId });
  };

  private _onDisplayModified = (evt: Event) => {
    const { viewportId, target } = (evt as CustomEvent).detail ?? {};
    if (target?.annotationUID) {
      return;
    }
    this._broadcastEvent(EVENTS.SEGMENTATION_REPRESENTATION_MODIFIED, {
      viewportId,
      segmentationId: target?.segmentationId,
    });
  };

  private _onCutMergeCompleted = (evt: Event) => {
    const { segmentationId } = (evt as CustomEvent).detail;
    this._broadcastEvent(EVENTS.SEGMENTATION_ANNOTATION_CUT_MERGE_PROCESS_COMPLETED, {
      segmentationId,
    });
  };

  private _onContourEdited = (evt: Event) => {
    const { annotation, annotations, changeType } = (evt as CustomEvent).detail ?? {};
    if (changeType === csToolsEnums.ChangeTypes.StatsUpdated) {
      return;
    }
    // A list is an import. The contours that a segmentation came with are no edit of it.
    const records: (cstTypes.Annotation | undefined)[] = annotations
      ? annotations.filter(record => !this._importedContours.has(record))
      : [annotation];
    const edited = new Set(
      records.map(
        record =>
          (record?.data?.segmentation as { segmentationId?: string } | undefined)?.segmentationId
      )
    );
    for (const segmentationId of edited) {
      if (segmentationId && this._editedAs(segmentationId) === CONTOUR) {
        this._markEdited(segmentationId);
      }
    }
  };
}

/** The style calls that a segment and a segmentation, shared or in one viewport, have alike. */
type MaskStyleLevel = {
  setStyle(style: Record<string, unknown>, representation: RepresentationType): boolean;
  resetStyle(field: undefined, representation: RepresentationType): boolean;
  getStyle(representation: RepresentationType): Record<string, unknown>;
};

function maskLevel(
  item: LiveSegmentation | LiveSegment,
  viewport?: csTypes.IViewport
): MaskStyleLevel {
  const display = item.display as cstTypes.ItemDisplay<cstTypes.SegmentationTarget>;
  return (viewport ? display.forViewport(viewport) : display) as unknown as MaskStyleLevel;
}

function highlightPrefix(segmentationId: string, segmentIndex: number): string {
  return `${segmentationId}\u0000${segmentIndex}\u0000`;
}

export default SegmentationService;
export { EVENTS };
export type { SavedInstance, SaveState };

/**
 * Empty labelmap frames. Cornerstone's labelmap loader forces 8-bit values, and
 * a layer that is edited must hold labels beyond 255.
 */
function createLabelFrames(
  referencedImageIds: string[],
  voxelRepresentation = imageLoader.getDefaultLabelmapVoxelRepresentation()
): string[] {
  return imageLoader
    .createAndCacheDerivedImages(referencedImageIds, {
      targetBuffer: { type: 'Uint16Array' },
      voxelRepresentation,
    })
    .map(frame => frame.imageId);
}

/** Whether the layer that takes new segments has a label for this one. */
function hasFreeLabel(segmentation: cstTypes.Segmentation, segmentIndex: number): boolean {
  try {
    cstSegmentation.helpers.getLabelValueForSegment(segmentation, segmentIndex);
    return true;
  } catch (error) {
    if (error instanceof RangeError) {
      return false;
    }
    throw error;
  }
}

/** Drop frames this session created. A frame already gone is skipped. */
function releaseImages(imageIds: Iterable<string>): void {
  for (const imageId of imageIds) {
    if (!cache.getImageLoadObject(imageId) && !cache.getImage(imageId)) {
      continue;
    }
    try {
      cache.removeImageLoadObject(imageId, { force: true });
    } catch (error) {
      console.warn(`Could not release labelmap frame ${imageId}`, error);
    }
  }
}

function releaseGeometries(ids: string[]) {
  for (const id of ids) {
    if (cache.getGeometry(id)) {
      cache.removeGeometryLoadObject(id);
    }
  }
}

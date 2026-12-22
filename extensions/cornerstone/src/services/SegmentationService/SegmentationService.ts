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
import { copyLabelmapData, releaseImages } from './copyLabelmap';
import { cloneAnnotationFamilies } from './cloneAnnotations';
import {
  WorkingCopyTracker,
  type StoredInstance,
  type WorkingCopy,
  type WorkingCopyChange,
  type WorkingCopyKind,
  type WorkingCopyProvenance,
} from './WorkingCopyTracker';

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
   * The object the import belongs to: the display set row that loads it.
   * Only that object releases it (`releaseImport`), and an import that another
   * object made under the same id is never taken for this one.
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
  // A working copy was created, edited, saved or removed: { workingCopy, change }.
  WORKING_COPY_MODIFIED: 'event::working_copy_modified',
};

const ANNOTATION_EDIT_EVENTS = [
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
 * segmentations from display sets, working copies of loaded objects with
 * their provenance and saved state, and the release of the frames it allocated.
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
  /** Collections this service created for working copies. */
  private readonly _ownedCollections = new Set<string>();
  private readonly _imports = new Map<string, SegmentationImport>();
  /** The owner of each import record; it goes with the record. */
  private readonly _importOwners = new WeakMap<SegmentationImport, object>();
  private readonly _workingCopies: WorkingCopyTracker;
  private readonly _highlights = new Map<string, Highlight>();
  private _listening = false;

  constructor({ servicesManager }: { servicesManager: AppTypes.ServicesManager }) {
    super(EVENTS);
    this.servicesManager = servicesManager;
    this._workingCopies = new WorkingCopyTracker(
      (workingCopy: WorkingCopy, change: WorkingCopyChange) =>
        this._broadcastEvent(EVENTS.WORKING_COPY_MODIFIED, { workingCopy, change })
    );
  }

  public onModeEnter(): void {
    this._addListeners();
  }

  public onModeExit(): void {
    this.destroy();
  }

  /**
   * End of a session: stop listening, discard every working copy and release
   * its frames. Loaded and user segmentations stay until removeAllSegmentations.
   */
  public destroy = (): void => {
    this._removeListeners();
    this._stopHighlights();
    this._discardAllWorkingCopies();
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

  /** The provenance of a loaded SEG or RTSTRUCT, or undefined for other segmentations. */
  public getImport(segmentationId: string): SegmentationImport | undefined {
    return this._imports.get(segmentationId);
  }

  /**
   * Whether `owner` imported the segmentation under this id, and it is still
   * loaded. Another object under the same display set UID gets false.
   */
  public isImportedBy(segmentationId: string, owner: object): boolean {
    const imported = this._imports.get(segmentationId);
    return (
      !!imported &&
      !!owner &&
      this._importOwners.get(imported) === owner &&
      !!this.getSegmentation(segmentationId)
    );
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
    // Cornerstone's labelmap convenience loader forces 8-bit values. An editable
    // layer must hold new labels beyond 255 without rebinding earlier segments.
    const frames = imageLoader.createAndCacheDerivedImages(referencedImageIds, {
      targetBuffer: { type: 'Uint16Array' },
      voxelRepresentation: each
        ? csEnums.VoxelManagerEnum.RLE
        : imageLoader.getDefaultLabelmapVoxelRepresentation(),
    });
    const imageIds = frames.map(frame => frame.imageId);
    try {
      this._add(
        this._createInput(displaySet, segmentationId, options, {
          type: LABELMAP,
          data: { imageIds, referencedImageIds },
        })
      );
    } catch (error) {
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
    this._add(this._createInput(displaySet, segmentationId, options, { type: CONTOUR }));
    return segmentationId;
  }

  /**
   * Register a loaded SEG. It is read-only by default and belongs to a
   * collection named after the SEG display set; its source is the referenced
   * display set. An overlapping SEG keeps one labelmap layer per conflict-free
   * group. Make a working copy to edit it.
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
   * is the referenced display set. Make a working copy to edit it.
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

  // ---------------------------------------------------------------------------
  // Removal

  /**
   * Remove a segmentation at the user's request. A user segmentation is
   * deleted, unless a lock refuses it (false). A loaded SEG or RTSTRUCT is
   * closed, and a working copy is discarded; neither is an edit of the data.
   */
  public remove(segmentationId: string, viewportId?: string): boolean {
    if (this._workingCopies.get(segmentationId)?.kind === 'segmentation') {
      return this.discardWorkingCopy(segmentationId);
    }
    if (this._imports.has(segmentationId)) {
      return this._unload({ segmentationId });
    }
    return (
      this.checkAccess('delete', { segmentationId }, viewportId).allowed &&
      cstSegmentation.removeSegmentation(segmentationId)
    );
  }

  /**
   * Release an import when its owner ends, for example the display set row
   * that loaded it: the segmentation goes with its frames or contours, and its
   * collection once nothing else is in it. Working copies made from it stay,
   * with their unsaved changes. It also works after `destroy`.
   *
   * Returns false, and changes nothing, when the id holds no import of `owner`:
   * the import of another owner, a segmentation that is not an import, or
   * nothing.
   */
  public releaseImport(segmentationId: string, owner: object): boolean {
    const imported = this._imports.get(segmentationId);
    if (!imported || !owner || this._importOwners.get(imported) !== owner) {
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

  /** Discard frames an interrupted or superseded SEG read allocated but never attached. */
  public releaseUnclaimedLabelmapImages(imageIds: Iterable<string>): void {
    const unclaimed = new Set(imageIds);
    for (const owned of this._ownedImageIds.values()) {
      for (const id of owned) {
        unclaimed.delete(id);
      }
    }
    releaseImages(unclaimed);
  }

  /** End of a session: release every segmentation, working copy and owned frame. */
  public removeAllSegmentations(): void {
    this._stopHighlights();
    this._discardAllWorkingCopies();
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
  }

  // ---------------------------------------------------------------------------
  // Viewports

  /** Choose the viewport's edit target. Undefined clears it. */
  public setActiveSegmentation(viewportId: string, segmentationId: string | undefined): boolean {
    const pane = this._pane(viewportId);
    return !!pane && pane.view.configure({ activeSegmentationId: segmentationId });
  }

  /**
   * Show a segmentation in a viewport again after it was left out, and choose
   * the representation when it differs from what the viewport draws. A 3D
   * viewport shows surfaces only. Compatible segmentations show without this.
   *
   * A read-only import lives in its own collection; when the viewport's
   * collection map has neither that collection nor a `'*'` fallback, it is
   * added for viewing. A viewport assignment that names the collection, or a
   * working copy's display, is the place to choose editing.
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
    if (
      collectionId &&
      !(collectionId in shown) &&
      !('*' in shown) &&
      cstSegmentation.get(segmentationId)?.isReadOnly
    ) {
      view.configure({ collections: { ...shown, [collectionId]: 'view' } });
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

  /** The segmentation's own eye in one viewport. */
  public setSegmentationVisibility(
    viewportId: string,
    segmentationId: string,
    isVisible: boolean
  ): boolean {
    const viewport = this._getViewport(viewportId);
    const local = viewport
      ? cstSegmentation.get(segmentationId)?.display.forViewport(viewport)
      : undefined;
    return !!local && local.setVisible(isVisible);
  }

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
  // Working copies

  /**
   * Make an editable copy of a segmentation next to it. The copy has its own
   * id, its own collection and its own frames; the original, a read-only
   * import included, is untouched and stays listed. Returns the copy's id.
   */
  public async createWorkingCopy(
    segmentationId: string,
    options: { segmentationId?: string; collectionId?: string; label?: string } = {}
  ): Promise<string> {
    const source = this._require(segmentationId);
    const copyId = options.segmentationId ?? csUtils.uuidv4();
    if (this.getSegmentation(copyId)) {
      throw new Error(`Segmentation ${copyId} already exists`);
    }
    const collectionId = options.collectionId ?? copyId;
    const ownsCollection = !options.collectionId;
    const sourceType =
      source.sourceRepresentation ??
      (source.representationData.Labelmap
        ? LABELMAP
        : source.representationData.Contour
          ? CONTOUR
          : SURFACE);
    if (sourceType !== LABELMAP && sourceType !== CONTOUR) {
      throw new Error(`A ${sourceType} segmentation cannot be copied for editing`);
    }

    let imageIds: string[] = [];
    let representation: cstTypes.SegmentationPublicInput['representation'] = { type: CONTOUR };
    if (sourceType === LABELMAP) {
      const copied = copyLabelmapData(source, copyId);
      imageIds = copied.imageIds;
      representation = { type: LABELMAP, data: copied.data };
    }

    try {
      this._add({
        segmentationId: copyId,
        collectionId,
        readOnly: false,
        source: source.source ? { ...source.source } : undefined,
        label: options.label ?? source.label ?? undefined,
        labelIsGenerated: options.label ? false : source.labelIsGenerated,
        fallbackLabel: source.fallbackLabel ?? undefined,
        predecessorImageId: source.predecessorImageId,
        segments: copySegmentRows(source),
        activeSegmentIndex: source.activeSegmentIndex,
        segmentOrder: source.segmentOrder ? [...source.segmentOrder] : undefined,
        cachedStats: csUtils.deepClone(source.cachedStats ?? {}),
        representation,
      });
      if (sourceType === CONTOUR) {
        this._copyContours(source, copyId);
      }
    } catch (error) {
      if (this.getSegmentation(copyId)) {
        this._unload(ownsCollection ? { collectionId } : { segmentationId: copyId });
      }
      releaseImages(imageIds);
      throw error;
    }

    if (imageIds.length) {
      this._ownedImageIds.set(copyId, imageIds);
    }
    if (ownsCollection) {
      this._ownedCollections.add(collectionId);
    }
    this._workingCopies.add(
      {
        id: copyId,
        kind: 'segmentation',
        collectionId,
        provenance: this._provenanceOf(source),
      },
      this._fingerprint(copyId)
    );
    return copyId;
  }

  /**
   * Copy measurements into a new collection for editing, under new UIDs. Give
   * the UIDs, or the collection of a loaded report to copy all of its
   * measurements. The originals stay in their collection, untouched.
   */
  public createAnnotationWorkingCopy(options: {
    annotationUIDs?: string[];
    sourceCollectionId?: string;
    /** The copy's collection. Defaults to a new one. */
    collectionId?: string;
    provenance?: Omit<WorkingCopyProvenance, 'sourceId' | 'annotationUIDs'> & {
      sourceId?: string;
    };
  }): WorkingCopy {
    const { sourceCollectionId } = options;
    const uids =
      options.annotationUIDs ??
      (sourceCollectionId
        ? cstAnnotation.state
            .getAnnotations({ collectionId: sourceCollectionId })
            .filter(
              record =>
                !record.parentAnnotationUID &&
                !record.data?.segmentation &&
                !record.metadata?.segmentationId
            )
            .map(record => record.annotationUID)
        : []);
    if (!uids.length) {
      throw new Error('A working copy of annotations needs annotations to copy');
    }
    const collectionId = options.collectionId ?? csUtils.uuidv4();
    if (this._workingCopies.get(collectionId)) {
      throw new Error(`Working copy ${collectionId} already exists`);
    }
    const ownsCollection = !options.collectionId;
    const { records, uidMap } = cloneAnnotationFamilies(uids, collectionId);
    const added = cstAnnotation.state.addAnnotations(records, { collectionId });
    if (added.length !== records.length) {
      if (added.length) {
        this._unload(ownsCollection ? { collectionId } : undefined, added);
      }
      throw new Error('The annotation working copy was refused');
    }
    if (ownsCollection) {
      this._ownedCollections.add(collectionId);
    }
    const firstSource = cstAnnotation.state.getAnnotation(uids[0]);
    const origin = sourceCollectionId ?? firstSource?.collectionId;
    return this._workingCopies.add({
      id: collectionId,
      kind: 'annotation',
      collectionId,
      provenance: {
        ...options.provenance,
        sourceId: options.provenance?.sourceId ?? origin ?? uids[0],
        sourceCollectionId: options.provenance?.sourceCollectionId ?? origin,
        annotationUIDs: Object.fromEntries(uidMap),
      },
    });
  }

  public getWorkingCopy(id: string): WorkingCopy | undefined {
    return this._workingCopies.get(id);
  }

  public hasUnsavedChanges(): boolean {
    return this._workingCopies.list().some(copy => copy.dirty);
  }

  public getWorkingCopies(
    filter: { kind?: WorkingCopyKind; sourceId?: string } = {}
  ): WorkingCopy[] {
    return this._workingCopies
      .list(filter.kind)
      .filter(copy => !filter.sourceId || copy.provenance.sourceId === filter.sourceId);
  }

  /**
   * Whether a working copy was made from a stored object, or saved as it: the
   * exact DICOM instance in its archive. A pane shows one of the two.
   */
  public isWorkingCopyOf(id: string, stored: StoredInstance | undefined): boolean {
    return this._workingCopies.isCopyOf(id, stored);
  }

  /** Capture the version being exported. Confirm only after an exact DICOM
   * store receipt. Local downloads and failures never confirm the export.
   */
  public beginWorkingCopySave(id: string) {
    const confirm = this._workingCopies.beginSave(id);
    return (saved: {
      SOPInstanceUID: string;
      SeriesInstanceUID?: string;
      StudyInstanceUID?: string;
      dataSourceName?: string;
      predecessorImageId?: string;
    }) => {
      const { predecessorImageId, ...instance } = saved;
      const copy = confirm(instance);
      if (predecessorImageId && copy?.kind === 'segmentation' && this.getWorkingCopy(id) === copy) {
        cstSegmentation.updateSegmentations([
          { segmentationId: id, payload: { predecessorImageId } },
        ]);
      }
      return copy;
    };
  }

  /**
   * Drop a working copy everywhere and release its frames. The original stays.
   * Not undoable. Returns false for an unknown id.
   */
  public discardWorkingCopy(id: string): boolean {
    const copy = this._workingCopies.remove(id);
    if (!copy) {
      return false;
    }
    if (this._ownedCollections.delete(copy.collectionId)) {
      this._unload({ collectionId: copy.collectionId });
    } else if (copy.kind === 'segmentation') {
      this._unload({ segmentationId: copy.id });
    } else {
      this._unload(undefined, Object.values(copy.provenance.annotationUIDs ?? {}));
    }
    const imageIds = this._ownedImageIds.get(id);
    if (imageIds) {
      this._ownedImageIds.delete(id);
      releaseImages(imageIds);
    }
    return true;
  }

  /**
   * The `display` part of a viewport assignment that edits a working copy and
   * suppresses duplicate findings from its original. Leave the default
   * collection alone because it also contains unrelated drawings.
   */
  public getWorkingCopyDisplay(
    id: string,
    base: Readonly<Record<string, CollectionMode | 'hide'>> = {}
  ): {
    collections: Record<string, CollectionMode | 'hide'>;
    activeSegmentationId?: string;
    drawTo?: string;
  } {
    const copy = this._workingCopies.get(id);
    if (!copy) {
      throw new Error(`Unknown working copy ${id}`);
    }
    const collections: Record<string, CollectionMode | 'hide'> = { ...base };
    const original = copy.provenance.sourceCollectionId;
    if (
      original &&
      original !== 'default' &&
      original !== copy.collectionId &&
      original in collections
    ) {
      collections[original] = 'hide';
    }
    collections[copy.collectionId] = 'edit';
    return copy.kind === 'segmentation'
      ? { collections, activeSegmentationId: copy.id }
      : { collections, drawTo: copy.collectionId };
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
    // A stored segmentation and its working copy occupy the same panel slot.
    const sources = new Set(
      all.map(
        ({ segmentationId }) =>
          this.getWorkingCopy(segmentationId)?.provenance.sourceId ?? segmentationId
      )
    );
    const labels = new Set(all.map(item => item.label));
    let number = sources.size + 1;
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
      this._importOwners.get(imported) === owner
    );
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
   * working copy record.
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
    if (this._workingCopies.get(segmentationId)?.kind === 'segmentation') {
      this._workingCopies.remove(segmentationId);
    }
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

  private _provenanceOf(source: cstTypes.Segmentation): WorkingCopyProvenance {
    const imported = this._imports.get(source.segmentationId);
    const parentCopy = this._workingCopies.get(source.segmentationId);
    return {
      sourceId: source.segmentationId,
      sourceCollectionId: source.collectionId,
      displaySetInstanceUID: imported?.displaySetInstanceUID,
      dataSourceName: imported?.dataSourceName,
      StudyInstanceUID: imported?.StudyInstanceUID ?? parentCopy?.saved?.StudyInstanceUID,
      SeriesInstanceUID: imported?.SeriesInstanceUID ?? parentCopy?.saved?.SeriesInstanceUID,
      SOPInstanceUID: imported?.SOPInstanceUID ?? parentCopy?.saved?.SOPInstanceUID,
    };
  }

  /** Copy every contour family of the source into the same segment of the copy. */
  private _copyContours(source: cstTypes.Segmentation, copyId: string) {
    const uidsBySegment = cstSegmentation.utilities.getAnnotationsUIDMapFromSegmentation(
      source.segmentationId
    ) as Map<number, Set<string>> | undefined;
    for (const [segmentIndex, uids] of uidsBySegment ?? []) {
      if (!uids?.size) {
        continue;
      }
      const stats = this.getSegmentation(copyId)?.segments[segmentIndex]?.cachedStats;
      const copied = cstSegmentation.copySegment({
        from: { segmentationId: source.segmentationId, segmentIndex },
        to: { segmentationId: copyId, segmentIndex },
      });
      if (copied === false) {
        throw new Error(`Segment ${segmentIndex} of ${source.segmentationId} could not be copied`);
      }
      // Copying into an existing segment clears its statistics; the contours are the same.
      if (stats && Object.keys(stats).length) {
        this.setSegmentCachedStats(copyId, segmentIndex, stats);
      }
    }
  }

  /** The descriptive fields that make a copy dirty when they change. Not pixels or points. */
  private _fingerprint(segmentationId: string): string {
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

  /** Unload a target, or a list of annotations, and say whether anything went. */
  private _unload(
    target?: { segmentationId: string } | { collectionId: string },
    annotationUIDs: string[] = []
  ): boolean {
    let done = false;
    try {
      if (target) {
        done = cstUnload(target as never);
      }
      for (const annotationUID of annotationUIDs) {
        if (cstAnnotation.state.getAnnotation(annotationUID)) {
          done = cstUnload({ annotationUID }) || done;
        }
      }
    } catch (error) {
      console.warn('Could not unload', target ?? annotationUIDs, error);
    }
    return done;
  }

  private _discardAllWorkingCopies() {
    for (const copy of this._workingCopies.list()) {
      try {
        this.discardWorkingCopy(copy.id);
      } catch (error) {
        console.warn(`Could not discard working copy ${copy.id}`, error);
      }
    }
    for (const [segmentationId, imageIds] of [...this._ownedImageIds]) {
      if (!this.getSegmentation(segmentationId)) {
        this._ownedImageIds.delete(segmentationId);
        releaseImages(imageIds);
      }
    }
    this._ownedCollections.clear();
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
    const { Events } = csToolsEnums;
    eventTarget.addEventListener(Events.SEGMENTATION_ADDED, this._onSegmentationAdded);
    eventTarget.addEventListener(Events.SEGMENTATION_MODIFIED, this._onSegmentationModified);
    eventTarget.addEventListener(
      Events.SEGMENTATION_DATA_MODIFIED,
      this._onSegmentationDataModified
    );
    eventTarget.addEventListener(Events.SEGMENTATION_REMOVED, this._onSegmentationRemoved);
    eventTarget.addEventListener(Events.DISPLAY_MODIFIED, this._onDisplayModified);
    eventTarget.addEventListener(Events.COLLECTION_REMOVED, this._onCollectionRemoved);
    eventTarget.addEventListener(
      Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
      this._onCutMergeCompleted
    );
    for (const name of ANNOTATION_EDIT_EVENTS) {
      eventTarget.addEventListener(name, this._onAnnotationEdited);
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
    eventTarget.removeEventListener(Events.COLLECTION_REMOVED, this._onCollectionRemoved);
    eventTarget.removeEventListener(
      Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
      this._onCutMergeCompleted
    );
    for (const name of ANNOTATION_EDIT_EVENTS) {
      eventTarget.removeEventListener(name, this._onAnnotationEdited);
    }
  }

  private _onSegmentationAdded = (evt: Event) => {
    const { segmentationId } = (evt as CustomEvent).detail;
    this._broadcastEvent(EVENTS.SEGMENTATION_ADDED, { segmentationId });
  };

  private _onSegmentationModified = (evt: Event) => {
    const { segmentationId } = (evt as CustomEvent).detail;
    if (this._workingCopies.get(segmentationId)?.kind === 'segmentation') {
      this._workingCopies.checkFingerprint(segmentationId, this._fingerprint(segmentationId));
    }
    this._broadcastEvent(EVENTS.SEGMENTATION_MODIFIED, { segmentationId });
  };

  private _onSegmentationDataModified = (evt: Event) => {
    const { segmentationId, segmentIndex, voxelsUnchanged, dimensionGroupNumber } = (
      evt as CustomEvent
    ).detail;
    // Contour edits arrive as annotation events; a labelmap derived from a
    // contour copy for display does not make it dirty.
    if (
      !voxelsUnchanged &&
      this._workingCopies.get(segmentationId)?.kind === 'segmentation' &&
      this.getSegmentation(segmentationId)?.sourceRepresentation === LABELMAP
    ) {
      this._workingCopies.markDirty(segmentationId);
    }
    this._broadcastEvent(EVENTS.SEGMENTATION_DATA_MODIFIED, {
      segmentationId,
      segmentIndex,
      voxelsUnchanged,
      dimensionGroupNumber,
    });
  };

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

  private _onCollectionRemoved = (evt: Event) => {
    const { collectionId } = (evt as CustomEvent).detail;
    this._ownedCollections.delete(collectionId);
    const copy = this._workingCopies.forCollection(collectionId);
    if (copy) {
      this._workingCopies.remove(copy.id);
    }
  };

  private _onCutMergeCompleted = (evt: Event) => {
    const { segmentationId } = (evt as CustomEvent).detail;
    this._broadcastEvent(EVENTS.SEGMENTATION_ANNOTATION_CUT_MERGE_PROCESS_COMPLETED, {
      segmentationId,
    });
  };

  /** Contour and measurement edits make their working copy dirty. */
  private _onAnnotationEdited = (evt: Event) => {
    const { annotation, annotations, changeType } = (evt as CustomEvent).detail ?? {};
    if (changeType === csToolsEnums.ChangeTypes.StatsUpdated) {
      return;
    }
    const records = (annotations ?? [annotation]) as (cstTypes.Annotation | undefined)[];
    for (const record of records) {
      const segmentationId = (record?.data?.segmentation as { segmentationId?: string })
        ?.segmentationId;
      if (segmentationId) {
        if (this._workingCopies.get(segmentationId)?.kind === 'segmentation') {
          this._workingCopies.markDirty(segmentationId);
        }
        continue;
      }
      const copy = record?.collectionId && this._workingCopies.forCollection(record.collectionId);
      if (copy && copy.kind === 'annotation') {
        this._workingCopies.markDirty(copy.id);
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

/** A copy's rows: same labels, colors and statistics, new segment identities. */
function copySegmentRows(source: cstTypes.Segmentation): Record<number, Partial<cstTypes.Segment>> {
  const rows: Record<number, Partial<cstTypes.Segment>> = {};
  for (const [key, segment] of Object.entries(source.segments)) {
    const index = Number(key);
    if (!index || !segment) {
      continue;
    }
    const {
      segmentUID: _segmentUID,
      locked: _locked,
      ...row
    } = csUtils.deepClone(segment) as cstTypes.Segment;
    rows[index] = { ...row, segmentIndex: index, locked: false };
  }
  return rows;
}

export default SegmentationService;
export { EVENTS };
export type { WorkingCopy, WorkingCopyChange, WorkingCopyKind, WorkingCopyProvenance };

function releaseGeometries(ids: string[]) {
  for (const id of ids) {
    if (cache.getGeometry(id)) {
      cache.removeGeometryLoadObject(id);
    }
  }
}

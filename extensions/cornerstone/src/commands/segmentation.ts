import { vec3 } from 'gl-matrix';
import {
  cache,
  Enums as csEnums,
  metaData,
  utilities as csUtils,
  type Types as CoreTypes,
} from '@cornerstonejs/core';
import {
  annotation as cstAnnotation,
  context,
  Enums as csToolsEnums,
  segmentation as cstSegmentation,
  SegmentBidirectionalTool,
  utilities as cstUtils,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import * as labelmapInterpolation from '@cornerstonejs/labelmap-interpolation';
import { Types as OhifTypes } from '@ohif/core';
import { createReportAsync, colorPickerDialog, callInputDialog } from '@ohif/extension-default';
import i18n from '@ohif/i18n';
import { DiscardChanges } from '@ohif/ui-next';

import { getSegmentBidirectionalAnnotations } from '../utils/updateSegmentationStats';
import {
  awaitsDrawing,
  getOutdatedMark,
  markOutdated,
  settleOutdated,
  type OutdatedMark,
} from '../utils/outdatedBidirectionals';
import {
  hasImagesOfEachGroup,
  hasSharedShapes,
  isSharedByGroups,
} from '../utils/maskDimensionGroups';
import { generateSegmentationCSVReport } from '../utils/generateSegmentationCSVReport';
import { createSegmentationForViewport } from '../utils/createSegmentationForViewport';
import { showEditRefusal } from '../utils/editRefusals';
import { getShownDimensionGroup } from '../utils/shownDimensionGroup';
import { getInterpolationConfiguration } from '../utils/interpolationPipelines';
import {
  findEditableInPane,
  forgetInPanes,
  removeFromPane,
  showInPane,
} from '../utils/segmentationPanes';
import { loadOpened, type LoadOpenedOptions, type LoadOpenedResult } from '../utils/loadOpened';

type StyleType =
  | csToolsEnums.SegmentationRepresentations.Labelmap
  | csToolsEnums.SegmentationRepresentations.Contour;
type Annotation = ToolTypes.Annotation;
/** The axes of the largest bidirectional of a segment. */
type Axes = Awaited<
  ReturnType<typeof cstUtils.segmentation.getSegmentLargestBidirectional>
>[number];
type SegmentTarget = { segmentationId?: string; segmentIndex?: number; viewportId?: string };

const STYLE_TYPES: StyleType[] = [
  csToolsEnums.SegmentationRepresentations.Labelmap,
  csToolsEnums.SegmentationRepresentations.Contour,
];

/** Whether the handles of a bidirectional annotation are these points, to a micrometre. */
function hasPoints(
  record: { data?: { handles?: { points?: number[][] } } },
  points: readonly (readonly number[])[]
) {
  const handles = record.data?.handles?.points;
  return (
    handles?.length === points.length &&
    handles.every((handle, i) =>
      handle.every((value, axis) => Math.abs(value - points[i][axis]) < 1e-3)
    )
  );
}

/** The four ends of the axes, as the handles of a line. */
const endsOf = ({ majorAxis, minorAxis }: Axes) => [...majorAxis, ...minorAxis];

/**
 * The axes for one line, with points of its own. Cornerstone keeps the arrays that it gets, and
 * a drag adds to them: lines with the same arrays would move together.
 */
const axesForLine = ({ majorAxis, minorAxis }: Axes) =>
  [majorAxis, minorAxis].map(axis => axis.map(point => [...point])) as [
    Axes['majorAxis'],
    Axes['minorAxis'],
  ];

/** Whether the axes lie along a plane, rather than across it. */
function isAlongPlane({ majorAxis, minorAxis }: Axes, normal: CoreTypes.Point3) {
  const [major, minor] = [majorAxis, minorAxis].map(([from, to]) =>
    vec3.subtract(vec3.create(), to, from)
  );
  const own = vec3.cross(vec3.create(), major, minor);
  return Math.abs(vec3.dot(vec3.normalize(own, own), normal)) > Math.SQRT1_2;
}

/**
 * The image that has the axes, to half a slice, among the slices of one series or dimension
 * group. The half counts too: a slice of another series can lie just between two images. A small
 * segment can lie that near to an image across it, which is none for its axes.
 */
function imageWithAxes(imageIds: string[] | undefined, axes: Axes): string | undefined {
  const planeOf = (imageId: string) => metaData.get('imagePlaneModule', imageId);
  if (!imageIds?.length || !imageIds.every(imageId => planeOf(imageId)?.imagePositionPatient)) {
    return undefined;
  }
  const { rowCosines, columnCosines } = planeOf(imageIds[0]);
  if (!rowCosines || !columnCosines) {
    return undefined;
  }
  // The third column of the direction of a volume is no normal: with a tilted gantry it joins
  // the origins of the slices.
  const normal = vec3.cross(vec3.create(), rowCosines, columnCosines) as CoreTypes.Point3;
  if (!isAlongPlane(axes, normal)) {
    return undefined;
  }
  const spacing = csUtils.calculateSpacingBetweenImageIds(imageIds);
  const slices = {
    direction: [...rowCosines, ...columnCosines, ...normal] as CoreTypes.Mat3,
    spacing: [1, 1, spacing] as CoreTypes.Point3,
    imageIds,
  };
  const ends = endsOf(axes);
  const imageId = csUtils.getClosestImageId(slices, ends[0], normal, { ignoreSpacing: true });
  const { imagePositionPatient } = planeOf(imageId);
  const isOnImage = (point: CoreTypes.Point3) =>
    Math.abs(vec3.dot(vec3.subtract(vec3.create(), point, imagePositionPatient), normal)) <=
    spacing / 2 + 1e-3;
  return ends.every(isOnImage) ? imageId : undefined;
}

/** The segment numbers that DICOM can store. */
const isSegmentIndex = (index: number) => Number.isInteger(index) && index > 0 && index <= 0xffff;

/**
 * The segmentation commands. Every command that acts on a viewport takes an
 * optional `viewportId` and defaults to the active one. What a pane shows is
 * the pane's own: its edit target, what it leaves out and what it edits are
 * kept in its grid content, and never change another pane.
 */
export default function segmentationCommands({
  servicesManager,
  commandsManager,
}: OhifTypes.Extensions.ExtensionParams) {
  const {
    viewportGridService,
    uiDialogService,
    uiNotificationService,
    customizationService,
    segmentationService,
    displaySetService,
    cornerstoneViewportService,
  } = servicesManager.services;

  const loadServices = {
    viewportGridService,
    segmentationService,
    displaySetService,
    customizationService,
  };
  const paneId = (viewportId?: string) => viewportId ?? viewportGridService.getActiveViewportId();

  /**
   * Whether the pane may change this, and if not, tells the reader why. The
   * service refuses before Cornerstone is asked, so there is no event for it.
   */
  function mayChange(...access: Parameters<typeof segmentationService.checkAccess>): boolean {
    const decision = segmentationService.checkAccess(...access);
    if ('reason' in decision) {
      showEditRefusal({ uiNotificationService }, decision.reason);
    }
    return decision.allowed;
  }

  async function confirmDelete(segmentationId: string, viewportId: string): Promise<boolean> {
    const target = segmentationService.getSegmentation(segmentationId);
    const canDelete = () =>
      segmentationService.checkAccess('delete', { segmentationId }, viewportId).allowed;
    if (!target || !mayChange('delete', { segmentationId }, viewportId)) {
      return false;
    }
    if (!segmentationService.getSaveState(segmentationId)?.dirty) {
      return true;
    }
    const confirmed = await new Promise<boolean>(resolve => {
      uiDialogService.show({
        id: 'delete-segmentation',
        modal: true,
        title: i18n.t('SegmentationPanel:Delete segmentation?'),
        content: DiscardChanges,
        contentProps: {
          message: i18n.t('SegmentationPanel:Unsaved changes to this segmentation will be lost.'),
          onDecision: resolve,
        },
        shouldCloseOnEsc: true,
        onClose: dialogId => {
          uiDialogService.hide(dialogId);
          resolve(false);
        },
      });
    });
    return (
      confirmed && segmentationService.getSegmentation(segmentationId) === target && canDelete()
    );
  }

  const liveViewport = (viewportId?: string) => {
    const id = paneId(viewportId);
    const viewport = id ? cornerstoneViewportService.getCornerstoneViewport(id) : undefined;
    return viewport && !viewport.isDestroyed ? viewport : undefined;
  };

  /** The segment a command acts on: the one given, else the pane's selected one. */
  function targetSegment({ segmentationId, segmentIndex, viewportId }: SegmentTarget) {
    const id = paneId(viewportId);
    const resolvedSegmentationId =
      segmentationId ?? segmentationService.getActiveSegmentation(id)?.segmentationId;
    const resolvedSegmentIndex =
      segmentIndex ??
      (resolvedSegmentationId
        ? segmentationService.getSegmentation(resolvedSegmentationId)?.activeSegmentIndex
        : undefined);
    return {
      viewportId: id,
      segmentationId: resolvedSegmentationId,
      segmentIndex: resolvedSegmentIndex,
    };
  }

  const setStyleForTypes = (type: StyleType | undefined, style: Record<string, unknown>) => {
    for (const each of type ? [type] : STYLE_TYPES) {
      segmentationService.setStyle({ type: each }, style);
    }
  };

  const createSetStyleCommand =
    (propertyName: string) =>
    ({ type, value }: { type?: StyleType; value: unknown }) =>
      setStyleForTypes(type, { [propertyName]: value });

  type Viewport = ReturnType<typeof liveViewport>;

  /** Whether a segment has pixels in the group or frame the pane shows. */
  const hasPixelsIn = (viewport: Viewport, segmentationId: string, segmentIndex: number) => {
    const present = cstUtils.segmentation.getUniqueSegmentIndices(segmentationId, viewport);
    return !!present?.includes(segmentIndex);
  };

  /** The display set that a segmentation was drawn on or imported for. */
  function sourceOf(segmentationId: string) {
    const displaySetId =
      segmentationService.getSegmentation(segmentationId)?.source?.displaySetId ??
      segmentationService.getImport(segmentationId)?.referencedDisplaySetInstanceUID;
    return displaySetId ? displaySetService.getDisplaySetByUID(displaySetId) : undefined;
  }

  /** The images that a labelmap is drawn on. */
  const maskedImageIds = (segmentationId: string) =>
    segmentationService.getSegmentation(segmentationId)?.representationData?.Labelmap
      ?.referencedImageIds;

  /**
   * What ties a slow edit to the pane it started in, once that pane may paint.
   *
   * In a 4D series the edit belongs to the dimension group shown now, also when
   * the pane goes to another one meanwhile. It is the group of the mask's own
   * series: a fusion pane refers to the series below, which may have none. One
   * labelmap that all groups share takes neither a group, which Cornerstone
   * refuses for it, nor the pane, which would tie the result to the group on
   * display. Where the headers do not tell the two apart, the pane stays:
   * Cornerstone then refuses a result that is late.
   */
  function editScope(viewport: Viewport, segmentationId: string) {
    const source = sourceOf(segmentationId);
    const dimensionGroupNumber = getShownDimensionGroup(viewport, {
      displaySetId: source?.displaySetInstanceUID,
      volumeId: source?.volumeId,
    });
    const imageIds = maskedImageIds(segmentationId);
    if (!dimensionGroupNumber || !imageIds?.length) {
      return { viewport };
    }
    if (hasImagesOfEachGroup(imageIds)) {
      return { viewport, dimensionGroupNumber };
    }
    if (!isSharedByGroups(imageIds)) {
      return { viewport };
    }
    // Without a pane, Cornerstone cannot tell which segments are visible. The
    // result never covers a voxel that another segment holds.
    return cstSegmentation.getOverwriteMode() === 'visible'
      ? { overwriteMode: 'none' as const }
      : {};
  }

  /**
   * Adds a segment. No room for the layer it needs is the one refusal that
   * Cornerstone throws, for a given index as well as for the next free one.
   */
  function addSegment(
    segmentationId: string,
    config: Parameters<typeof segmentationService.addSegment>[1],
    viewportId?: string
  ) {
    const id = paneId(viewportId);
    if (!mayChange('edit', { segmentationId }, id)) {
      return false;
    }
    try {
      return segmentationService.addSegment(segmentationId, config, id);
    } catch (error) {
      // An index out of range throws a RangeError too: a mistake of the caller.
      if (!(error instanceof RangeError) || !isSegmentIndex(config?.segmentIndex ?? 1)) {
        throw error;
      }
      showEditRefusal({ uiNotificationService }, 'representation');
      return false;
    }
  }

  /**
   * The series and the dimension group that a line on a segment belongs to in a
   * pane: those the pane shows. A fusion pane draws a 4D series as a layer, and
   * its own view reference is that of the series below, which has no group. A
   * mask with a shape for each group of the layer has a line there for each. One
   * mask for all groups keeps the one line of the pane, which every edit of the
   * shape measures again, whatever group shows.
   */
  function seriesOfLine(viewport: Viewport, segmentationId: string) {
    const { displaySetId, dimensionGroupNumber } = viewport.getViewReference?.() ?? {};
    const source = sourceOf(segmentationId);
    if (
      !source?.isDynamicVolume ||
      !displaySetId ||
      displaySetId === source.displaySetInstanceUID ||
      !hasImagesOfEachGroup(maskedImageIds(segmentationId))
    ) {
      return { displaySetId, dimensionGroupNumber };
    }
    const layer = { displaySetId: source.displaySetInstanceUID, volumeId: source.volumeId };
    return { ...layer, dimensionGroupNumber: getShownDimensionGroup(viewport, layer) };
  }

  /** The image of a series, and of one of its dimension groups, that has the axes. */
  function imageInSeries(
    { displaySetId, dimensionGroupNumber }: CoreTypes.ViewReference,
    axes: Axes
  ) {
    const volumeId = displaySetService.getDisplaySetByUID(displaySetId)?.volumeId;
    const volume = volumeId
      ? (cache.getVolume(volumeId) as CoreTypes.IDynamicImageVolume | undefined)
      : undefined;
    // A 4D series has an image for each group at a position: without its group, one would be a
    // guess. Another series has no groups, whatever the line says.
    if (!volume || volume.isDynamicVolume() !== !!dimensionGroupNumber) {
      return undefined;
    }
    return imageWithAxes(
      dimensionGroupNumber
        ? volume.getDimensionGroupImageIds(dimensionGroupNumber)
        : volume.imageIds,
      axes
    );
  }

  /**
   * Whether a line is the one that `SegmentBidirectionalTool.hydrate` replaces in this
   * pane: on the series and dimension group it shows. Without it `hydrate` adds a line.
   */
  function isLineOfPane(viewport: Viewport, { metadata }: Annotation) {
    const { displaySetId, dimensionGroupNumber } = seriesOfLine(viewport, metadata.segmentationId);
    return (
      metadata.displaySetId === displaySetId &&
      metadata.dimensionGroupNumber === dimensionGroupNumber
    );
  }

  /**
   * What `SegmentBidirectionalTool.hydrate` has to know to put axes on a line through a pane, or
   * on the new line of that pane. Nothing where the pane shows them in the plane of its own
   * images. On a layer, on another series or group, and in a pane in another plane, the image
   * that has the axes, and its plane: `hydrate` would store them with the plane of the pane.
   *
   * It is an image of the line's own series. Where the slices of that series lie elsewhere than
   * those of the mask, as those of a sagittal T1 under a mask of an axial T2, it is the image
   * that the mask was drawn on. The line stays on its series.
   *
   * Undefined when no image has the axes. A guess would put the line on another series, group or
   * plane.
   */
  function placeOfAxes(
    viewport: Viewport,
    segmentationId: string,
    axes: Axes,
    line?: Annotation
  ): Parameters<typeof SegmentBidirectionalTool.hydrate>[2] | undefined {
    const ofPane = seriesOfLine(viewport, segmentationId);
    const shown = viewport.getViewReference?.();
    if (
      (!line || isLineOfPane(viewport, line)) &&
      !('volumeId' in ofPane) &&
      csUtils.isInAcquisitionPlane(viewport) &&
      (!shown?.viewPlaneNormal || isAlongPlane(axes, shown.viewPlaneNormal))
    ) {
      return {};
    }
    const { displaySetId, dimensionGroupNumber } = line?.metadata ?? ofPane;
    // A line that other code added can name no series, which Cornerstone allows.
    if (!displaySetId) {
      return undefined;
    }
    const maskedIds = maskedImageIds(segmentationId);
    // For a line without a group, `hydrate` would take the one that the pane shows.
    const staysInGroup = !!dimensionGroupNumber || !shown?.dimensionGroupNumber;
    const referencedImageId =
      imageInSeries({ displaySetId, dimensionGroupNumber }, axes) ??
      (staysInGroup && !hasImagesOfEachGroup(maskedIds)
        ? imageWithAxes(maskedIds, axes)
        : undefined);
    if (!referencedImageId) {
      return undefined;
    }
    const { rowCosines, columnCosines } = metaData.get('imagePlaneModule', referencedImageId);
    const viewUp = vec3.negate(vec3.create(), columnCosines);
    const viewPlaneNormal = vec3.cross(vec3.create(), rowCosines, viewUp);
    return {
      ...(line && { annotationUID: line.annotationUID }),
      displaySetId,
      dimensionGroupNumber,
      referencedImageId,
      viewPlaneNormal: Array.from(viewPlaneNormal) as CoreTypes.Point3,
      viewUp: Array.from(viewUp) as CoreTypes.Point3,
    };
  }

  /** What a pane shows, as far as a search for the axes of a segment depends on it. */
  function viewOf(viewport: Viewport, segmentationId: string) {
    const { displaySetId, dimensionGroupNumber, referencedImageId } =
      viewport.getViewReference?.() ?? {};
    const source = sourceOf(segmentationId);
    const sourceGroup = getShownDimensionGroup(viewport, {
      displaySetId: source?.displaySetInstanceUID,
      volumeId: source?.volumeId,
    });
    const frame = viewport.type === csEnums.ViewportType.VIDEO ? referencedImageId : undefined;
    return JSON.stringify([displaySetId, dimensionGroupNumber, sourceGroup, frame]);
  }

  /**
   * The largest bidirectional of a segment in the group or frame the pane shows.
   * `stale` when the segment changed by the time it is found, or the pane shows
   * another series, dimension group or video frame, as while cine plays: it
   * would be drawn there. A scroll in the same series makes no difference, and
   * with `inAnyView` nothing that the pane shows does.
   */
  async function largestBidirectional(
    viewport: Viewport,
    segmentationId: string,
    segmentIndex: number,
    { inAnyView = false } = {}
  ) {
    const unchanged = cstUtils.captureRevision(
      { segmentationId, segmentIndex },
      inAnyView ? undefined : viewport
    );
    const [measurement] = await cstUtils.segmentation.getSegmentLargestBidirectional({
      segmentationId,
      segmentIndices: [segmentIndex],
      viewport,
    });
    const stale = !unchanged();
    return stale ? { stale } : { measurement, stale };
  }

  /**
   * The place of new axes in a pane (`placeOfAxes`), for its line if it has one.
   *
   * @throws when there is none. The line of the pane cannot follow its segment then. It is
   *   outdated, and its old size does not pass for the new one.
   */
  function placeInPane(viewport: Viewport, segmentationId: string, axes: Axes, line?: Annotation) {
    const place = placeOfAxes(viewport, segmentationId, axes, line);
    if (place) {
      return place;
    }
    if (line && !hasPoints(line, endsOf(axes))) {
      markOutdated([line]);
    }
    const { displaySetId, dimensionGroupNumber } = seriesOfLine(viewport, segmentationId);
    const group = dimensionGroupNumber ? `dimension group ${dimensionGroupNumber} of ` : '';
    throw new Error(`No image of ${group}${displaySetId} has the axes`);
  }

  /** Whether all dimension groups of a 4D series share the shape of each segment of a mask. */
  const isSharedMask = (segmentationId: string) =>
    hasSharedShapes(segmentationService.getSegmentation(segmentationId), sourceOf(segmentationId));

  /**
   * Whether a segment of a mask has the same shape in every pane, and so the same axes on each
   * series and in each dimension group: any mask on a series without groups, and one mask for
   * all groups. A mask on a video has a shape for each frame. Without a known series, the
   * images of the mask have to tell it.
   */
  function hasOneShape(segmentationId: string) {
    const imageIds = maskedImageIds(segmentationId);
    const source = sourceOf(segmentationId);
    if (
      !imageIds?.length ||
      hasImagesOfEachGroup(imageIds) ||
      source?.viewportType === csEnums.ViewportType.VIDEO
    ) {
      return false;
    }
    return (!!source && !source.isDynamicVolume) || isSharedByGroups(imageIds);
  }

  /** The lines of a segment whose shape changed since they were measured. */
  const outdatedLines = (segmentationId: string, segmentIndex: number) =>
    getSegmentBidirectionalAnnotations(segmentationId, segmentIndex).flatMap(line => {
      const mark = getOutdatedMark(line);
      return mark ? [{ line, mark }] : [];
    });

  /** The panes through which Cornerstone lets a line be edited: this one first. */
  function panesToEdit(viewportId: string, { annotationUID, metadata }: Annotation) {
    const { segmentationId, segmentIndex } = metadata;
    return [...new Set([viewportId, ...cornerstoneViewportService.getViewportIds()])].filter(id => {
      const viewport = liveViewport(id);
      const view = viewport && context.forViewport(viewport);
      return (
        view?.check('edit', { annotationUID }).allowed &&
        view.check('edit', { segmentationId, segmentIndex }).allowed
      );
    });
  }

  /** Gives a line new axes, through a pane that may edit it and has a place for them, if any. */
  function moveLine(viewportId: string, line: Annotation, axes: Axes): boolean {
    const { segmentationId, segmentIndex } = line.metadata;
    for (const id of panesToEdit(viewportId, line)) {
      const place = placeOfAxes(liveViewport(id), segmentationId, axes, line);
      if (place) {
        // Another annotation can have its UID by now.
        return (
          getSegmentBidirectionalAnnotations(segmentationId, segmentIndex).includes(line) &&
          !!SegmentBidirectionalTool.hydrate(id, axesForLine(axes), {
            segmentIndex,
            segmentationId,
            ...place,
          })
        );
      }
    }
    return false;
  }

  /** Gives outdated lines the axes just found. One that the reader moved since stays, outdated. */
  function settleLines(
    viewportId: string,
    lines: { line: Annotation; mark: OutdatedMark }[],
    axes: Axes
  ) {
    const hasAxes = (line: Annotation) => hasPoints(line, endsOf(axes));
    for (const { line, mark } of lines) {
      if (hasAxes(line)) {
        settleOutdated(line, mark, true);
      } else if (hasPoints(line, mark.points)) {
        settleOutdated(line, mark, moveLine(viewportId, line, axes) && hasAxes(line));
      }
    }
  }

  /** Tells a reader who asked for the bidirectional of a segment that there is no new one. */
  const showNotMeasured = () =>
    uiNotificationService.show({
      id: 'segment-bidirectional-failed',
      title: i18n.t('SegmentationPanel:Segment Bidirectional'),
      message: i18n.t('SegmentationPanel:Could not measure this segment. Try again.'),
      type: 'error',
      // The default hides a second failure for a while, also after a new attempt.
      allowDuplicates: true,
    });

  /**
   * Tells a reader who asked for the bidirectional of a segment that Cornerstone found no two
   * axes at right angles in it. No measurement can make an outdated line right again then, and it
   * would block the export of the measurements for good. So it goes, as one step of Undo.
   */
  function showNoAxes(
    viewport: Viewport,
    target: { segmentationId: string; segmentIndex: number },
    lines: Annotation[]
  ) {
    const history = csUtils.HistoryMemo.DefaultHistoryMemo;
    let isRemoved = false;
    if (lines.length && context.forViewport(viewport).check('edit', target).allowed) {
      history.startGroupRecording();
      try {
        for (const { annotationUID } of lines) {
          // Cornerstone keeps a locked one, and says why.
          isRemoved =
            cstAnnotation.state.removeAnnotation(annotationUID, { recordHistory: true }) ||
            isRemoved;
        }
      } finally {
        history.endGroupRecording();
      }
    }
    uiNotificationService.show({
      id: 'segment-bidirectional-no-axes',
      title: i18n.t('SegmentationPanel:Segment Bidirectional'),
      message: i18n.t(
        isRemoved
          ? 'SegmentationPanel:No long and short axis at right angles were found in this segment. Its outdated measurement was removed.'
          : 'SegmentationPanel:No long and short axis at right angles were found in this segment.'
      ),
      type: 'warning',
      allowDuplicates: true,
    });
  }

  const actions = {
    /**
     * Measures the largest bidirectional of a segment in the group or frame
     * the pane shows, draws it there and shows it. The segment's statistics
     * give the annotation's own measurement once a pane has drawn it
     * (`setupSegmentBidirectionalHandler`).
     */
    runSegmentBidirectional: async (target: SegmentTarget = {}) => {
      const { viewportId, segmentationId, segmentIndex } = targetSegment(target);
      const viewport = liveViewport(viewportId);
      if (!segmentationId || !segmentIndex) {
        return;
      }
      if (!hasPixelsIn(viewport, segmentationId, segmentIndex)) {
        uiNotificationService.show({
          title: i18n.t('SegmentationPanel:Segment Bidirectional'),
          message: i18n.t(
            'SegmentationPanel:Draw a segment before using bidirectional measurement'
          ),
          type: 'warning',
        });
        return;
      }
      const onFailure = (error: unknown) => {
        // The error names internals of the worker, so it is for the console only.
        console.warn(`Bidirectional of segment ${segmentIndex} of ${segmentationId} failed`, error);
        showNotMeasured();
      };
      let found: Awaited<ReturnType<typeof largestBidirectional>>;
      try {
        found = await largestBidirectional(viewport, segmentationId, segmentIndex);
      } catch (error) {
        onFailure(error);
        return;
      }
      const { measurement, stale } = found;
      if (stale) {
        // A pane that is gone needs no message.
        if (liveViewport(viewportId)) {
          showEditRefusal({ uiNotificationService }, 'changedWhileRunning');
        }
        return;
      }
      const isOneShape = hasOneShape(segmentationId);
      if (!measurement) {
        const measured = outdatedLines(segmentationId, segmentIndex)
          .map(({ line }) => line)
          .filter(line => isOneShape || isLineOfPane(viewport, line));
        showNoAxes(viewport, { segmentationId, segmentIndex }, measured);
        return;
      }
      // A shape that is the same everywhere has one line in a pane: its own, else one of another
      // series or group that belongs there. Where Cornerstone refuses that one, no second line
      // replaces it. Where that other one has no place for the axes, the pane gets its own.
      const view = context.forViewport(viewport);
      const lines = getSegmentBidirectionalAnnotations(segmentationId, segmentIndex);
      const ownLine = lines.find(line => isLineOfPane(viewport, line));
      const otherLine =
        !ownLine && isOneShape
          ? lines.find(({ annotationUID }) => view.inspect({ annotationUID })?.eligible)
          : undefined;
      let place = otherLine && placeOfAxes(viewport, segmentationId, measurement, otherLine);
      try {
        place ??= placeInPane(viewport, segmentationId, measurement, ownLine);
      } catch (error) {
        onFailure(error);
        return;
      }
      const annotation = SegmentBidirectionalTool.hydrate(viewportId, axesForLine(measurement), {
        segmentIndex,
        segmentationId,
        ...place,
      });
      if (!annotation) {
        // Cornerstone refused it and said why (read-only, locked).
        return;
      }
      const measured = outdatedLines(segmentationId, segmentIndex).filter(
        ({ line }) => line === annotation || (isOneShape && lines.includes(line))
      );
      settleLines(viewportId, measured, measurement);
      commandsManager.run('jumpToMeasurement', { uid: annotation.annotationUID });
    },

    /**
     * Measures the largest bidirectional of a segment that has one again,
     * after its pixels changed, in the given pane. The annotation takes the
     * new axes, and is left as it is when they are the same. No pane moves,
     * and nothing is drawn where the segment has no bidirectional, or has lost it
     * by the time the new one is found. Statistics run it without the reader
     * asking, so what cannot be edited here is left alone without a message.
     *
     * Where the shape is the same on each series and in each dimension group, every outdated line
     * takes the axes, from one search and through any pane that may edit it. One that no pane may
     * edit is compared with them once, and stays outdated when it has others. The line of this
     * pane is measured only through this pane, unless all groups of a 4D series share the shape.
     * Where each group has a shape, it is the only one.
     *
     * Where the segment has no two axes at right angles, the lines stay outdated. The reader hears
     * of it from `runSegmentBidirectional`.
     *
     * @returns `false` when the segmentation changed during the search, so that its answer was
     *   dropped, and the same call can still measure the segment. `true` when there is no more to
     *   do here.
     */
    updateSegmentBidirectional: async (target: SegmentTarget = {}): Promise<boolean> => {
      const { viewportId, segmentationId, segmentIndex } = targetSegment(target);
      const viewport = liveViewport(viewportId);
      if (!segmentationId || !segmentIndex || !viewport) {
        return true;
      }
      const view = context.forViewport(viewport);
      const isShared = isSharedMask(segmentationId);
      const isOneShape = hasOneShape(segmentationId);
      const isOwn = (line: Annotation) => !isShared && isLineOfPane(viewport, line);
      const others = outdatedLines(segmentationId, segmentIndex).filter(
        ({ line, mark }) =>
          isOneShape &&
          !isOwn(line) &&
          !awaitsDrawing(line) &&
          hasPoints(line, mark.points) &&
          (!mark.compared || panesToEdit(viewportId, line).length)
      );
      const ownLine = () =>
        getSegmentBidirectionalAnnotations(segmentationId, segmentIndex).find(isOwn);
      const mayEdit = ({ annotationUID }: Annotation) =>
        view.check('edit', { annotationUID }).allowed &&
        view.check('edit', { segmentationId, segmentIndex }).allowed;
      const drawn = ownLine();
      const markBefore = drawn && getOutdatedMark(drawn);
      const isDue =
        drawn && (mayEdit(drawn) || (markBefore && !markBefore.compared && !awaitsDrawing(drawn)));
      if ((!isDue && !others.length) || !hasPixelsIn(viewport, segmentationId, segmentIndex)) {
        return true;
      }
      const viewBefore = viewOf(viewport, segmentationId);
      const { measurement, stale } = await largestBidirectional(
        viewport,
        segmentationId,
        segmentIndex,
        { inAnyView: isOneShape }
      );
      if (stale) {
        // Where each group has a shape, another one is on display: the same call would measure that.
        const isSameView = !viewport.isDestroyed && viewOf(viewport, segmentationId) === viewBefore;
        return !isOneShape && !isSameView;
      }
      if (!measurement) {
        others.forEach(({ line, mark }) => settleOutdated(line, mark, false));
        if (isDue && markBefore) {
          settleOutdated(drawn, markBefore, false);
        }
        return true;
      }
      settleLines(viewportId, others, measurement);
      // The pane can be another one by now, and another record can have the UID of the line.
      if (!isDue || liveViewport(viewportId) !== viewport || ownLine() !== drawn) {
        return true;
      }
      const hasAxes = () => hasPoints(drawn, endsOf(measurement));
      const mark = getOutdatedMark(drawn);
      if (!hasAxes() && mayEdit(drawn)) {
        SegmentBidirectionalTool.hydrate(viewportId, axesForLine(measurement), {
          segmentIndex,
          segmentationId,
          ...placeInPane(viewport, segmentationId, measurement, drawn),
        });
      }
      if (mark) {
        settleOutdated(drawn, mark, hasAxes());
      }
      return true;
    },

    /**
     * Fills the slices between drawn slices of the selected segment, as one undo
     * step. The result goes to the dimension group shown at the start, wherever
     * the pane is by then. False when nothing changed, was refused or cancelled.
     */
    interpolateLabelmap: async (target: SegmentTarget = {}) => {
      const { viewportId, segmentationId, segmentIndex } = targetSegment(target);
      const viewport = liveViewport(viewportId);
      if (!segmentationId || !segmentIndex || !viewport) {
        return false;
      }
      const decision = context
        .forViewport(viewport)
        .check('paint', { segmentationId, segmentIndex });
      if ('reason' in decision) {
        showEditRefusal({ uiNotificationService }, decision.reason);
        return false;
      }
      return labelmapInterpolation.interpolate({
        segmentationId,
        segmentIndex,
        ...editScope(viewport, segmentationId),
        configuration: getInterpolationConfiguration(),
      });
    },

    downloadCSVSegmentationReport: ({ segmentationId }: { segmentationId: string }) => {
      const segmentation = segmentationService.getSegmentation(segmentationId);
      if (!segmentation) {
        return;
      }
      const source = sourceOf(segmentationId);
      generateSegmentationCSVReport(segmentation, {
        reference: {
          SeriesNumber: source?.SeriesNumber,
          SeriesInstanceUID: source?.SeriesInstanceUID,
          StudyInstanceUID: source?.StudyInstanceUID,
          SeriesDate: source?.SeriesDate,
          SeriesTime: source?.SeriesTime,
          SeriesDescription: source?.SeriesDescription,
        },
      });
    },

    /**
     * Creates an empty labelmap over the display set the pane draws, edited
     * in that pane. A 4D series asks whether the labelmap applies to each
     * dimension group or to all of them, unless `options.dimensionGroupScope`
     * says it.
     */
    createLabelmapForViewport: async ({ viewportId, options = {} }) =>
      createSegmentationForViewport(servicesManager, {
        viewportId: paneId(viewportId),
        options,
        segmentationType: csToolsEnums.SegmentationRepresentations.Labelmap,
      }),

    /** Creates an empty contour segmentation over the display set the pane draws. */
    createContourForViewport: async ({ viewportId, options = {} }) =>
      createSegmentationForViewport(servicesManager, {
        viewportId: paneId(viewportId),
        options,
        segmentationType: csToolsEnums.SegmentationRepresentations.Contour,
      }),

    /** The segmentation a pane edits. Kept in the pane's content. */
    setActiveSegmentation: ({
      segmentationId,
      viewportId,
    }: {
      segmentationId: string;
      viewportId?: string;
    }) => {
      const id = paneId(viewportId);
      if (id && segmentationId) {
        segmentationService.setActiveSegmentation(id, segmentationId);
      }
    },

    addSegmentCommand: ({ segmentationId, config, viewportId }) =>
      addSegment(segmentationId, config, viewportId),

    /**
     * Selects a segment, makes its segmentation the pane's edit target, and
     * shows the segment's slice in the panes that show it.
     */
    setActiveSegmentAndCenterCommand: ({
      segmentationId,
      segmentIndex,
      viewportId,
    }: {
      segmentationId: string;
      segmentIndex: number;
      viewportId?: string;
    }) => {
      const id = paneId(viewportId);
      if (id) {
        segmentationService.setActiveSegmentation(id, segmentationId);
      }
      segmentationService.setActiveSegment(segmentationId, segmentIndex);

      const highlight = customizationService.getCustomization('panelSegmentation.segmentHighlight');
      segmentationService.jumpToSegment(segmentationId, segmentIndex, { highlight });
    },

    /** A segment's eye in one pane. */
    toggleSegmentVisibilityCommand: ({ segmentationId, segmentIndex, viewportId }) =>
      segmentationService.toggleSegmentVisibility(paneId(viewportId), segmentationId, segmentIndex),

    toggleSegmentLockCommand: ({ segmentationId, segmentIndex, viewportId }) =>
      segmentationService.toggleSegmentLocked(segmentationId, segmentIndex, paneId(viewportId)),

    /** A segmentation's eye in one pane. */
    toggleSegmentationVisibilityCommand: ({ segmentationId, viewportId }) =>
      segmentationService.toggleSegmentationRepresentationVisibility(paneId(viewportId), {
        segmentationId,
      }),

    /** The store command confirms the saved revision only after a successful store. */
    saveSegmentationCommand: async (args: {
      segmentationId: string;
      modality?: string;
      [key: string]: unknown;
    }) => {
      return createReportAsync({
        servicesManager,
        getReport: () => commandsManager.runCommand('storeSegmentation', args),
        reportType: 'Segmentation',
        // One object in one format. `storeSegmentation` has the same default.
        saveKey: `${args.modality ?? 'SEG'} ${args.segmentationId}`,
      });
    },

    setSegmentationStyleCommand: ({ type, key, value }) => setStyleForTypes(type, { [key]: value }),

    deleteSegmentCommand: ({ segmentationId, segmentIndex, viewportId }) => {
      const id = paneId(viewportId);
      return (
        mayChange('delete', { segmentationId, segmentIndex }, id) &&
        segmentationService.removeSegment(segmentationId, segmentIndex, { viewportId: id })
      );
    },

    /** Delete the live segmentation everywhere. Its archive row can be opened again. */
    deleteSegmentationCommand: async ({
      segmentationId,
      viewportId,
    }: {
      segmentationId: string;
      viewportId?: string;
    }) => {
      const id = paneId(viewportId);
      if (!(await confirmDelete(segmentationId, id))) {
        return false;
      }
      const paneIds = Array.from(viewportGridService.getState().viewports.keys()) as string[];
      const editing = paneIds.filter(
        id => segmentationService.getActiveSegmentation(id)?.segmentationId === segmentationId
      );
      if (!segmentationService.remove(segmentationId, id)) {
        return false;
      }
      forgetInPanes(viewportGridService, segmentationId);
      for (const id of editing) {
        const next = findEditableInPane(segmentationService, id, { except: segmentationId });
        if (next) {
          segmentationService.setActiveSegmentation(id, next);
        }
      }
      return true;
    },

    /**
     * Leaves a segmentation out of one pane, the given or active one. The data
     * and the other panes keep it; Add to Viewport shows it again.
     */
    removeSegmentationFromViewportCommand: ({
      segmentationId,
      viewportId,
    }: {
      segmentationId: string;
      viewportId?: string;
    }) => removeFromPane(loadServices, paneId(viewportId), segmentationId),

    /** Shows a segmentation in one pane again after Remove from Viewport. */
    addSegmentationToViewportCommand: ({
      segmentationId,
      viewportId,
    }: {
      segmentationId: string;
      viewportId?: string;
    }) => showInPane(loadServices, paneId(viewportId), segmentationId),

    /** Load a stored SEG, RTSTRUCT or measurement SR from the viewport or the panel. */
    loadOpenedCommand: async (options: LoadOpenedOptions): Promise<LoadOpenedResult> => {
      let result: LoadOpenedResult;
      try {
        result = await loadOpened(
          loadServices,
          report => commandsManager.runCommand('editStructuredReport', report),
          options
        );
      } catch (error) {
        result = { status: 'rejected', reason: (error as Error)?.message ?? String(error) };
      }
      if (result.status === 'rejected') {
        uiNotificationService.show({
          title: i18n.t('Common:Load'),
          message: result.reason,
          type: 'warning',
        });
      }
      return result;
    },

    toggleRenderInactiveSegmentationsCommand: ({ viewportId }: { viewportId?: string } = {}) => {
      const id = paneId(viewportId);
      segmentationService.setRenderInactiveSegmentations(
        id,
        !segmentationService.getRenderInactiveSegmentations(id)
      );
    },

    editSegmentLabel: async ({ segmentationId, segmentIndex, viewportId }) => {
      const id = paneId(viewportId);
      const segment = segmentationService.getSegmentation(segmentationId)?.segments[segmentIndex];
      if (!segment || !mayChange('edit', { segmentationId, segmentIndex }, id)) {
        return false;
      }
      const { label: previous, segmentUID } = segment;
      const label = await callInputDialog({
        uiDialogService,
        title: i18n.t('Tools:Edit Segment Label'),
        placeholder: i18n.t('Tools:Enter new label'),
        defaultValue: segment.label,
      });
      const current = segmentationService.getSegmentation(segmentationId)?.segments[segmentIndex];
      if (
        typeof label !== 'string' ||
        label === previous ||
        !current ||
        current.label !== previous ||
        current.segmentUID !== segmentUID
      ) {
        return false;
      }
      return segmentationService.setSegmentLabel(segmentationId, segmentIndex, label, id);
    },

    editSegmentationLabel: async ({ segmentationId, viewportId }) => {
      const id = paneId(viewportId);
      const segmentation = segmentationService.getSegmentation(segmentationId);
      if (!segmentation || !mayChange('edit', { segmentationId }, id)) {
        return false;
      }
      const previous = segmentation.label;
      const label = await callInputDialog({
        uiDialogService,
        title: i18n.t('Tools:Edit Segmentation Label'),
        placeholder: i18n.t('Tools:Enter new label'),
        defaultValue: segmentation.label,
      });
      if (
        typeof label !== 'string' ||
        label === previous ||
        segmentationService.getSegmentation(segmentationId)?.label !== previous
      ) {
        return false;
      }
      return segmentationService.setSegmentationLabel(segmentationId, label, id);
    },

    editSegmentColor: ({ segmentationId, segmentIndex, viewportId }) => {
      const id = paneId(viewportId);
      const color = segmentationService.getSegmentColor(id, segmentationId, segmentIndex);
      if (!color) {
        return;
      }
      uiDialogService.show({
        id: 'segment-color-' + segmentationId + '-' + segmentIndex,
        content: colorPickerDialog,
        title: i18n.t('Tools:Segment Color'),
        contentProps: {
          value: { r: color[0], g: color[1], b: color[2], a: color[3] / 255.0 },
          onSave: ({ r, g, b, a }) => {
            segmentationService.setSegmentColor(id, segmentationId, segmentIndex, [
              r,
              g,
              b,
              a * 255.0,
            ]);
          },
        },
      });
    },

    getRenderInactiveSegmentations: ({ viewportId }: { viewportId?: string } = {}) =>
      segmentationService.getRenderInactiveSegmentations(paneId(viewportId)),

    /** Adds a segment to the segmentation the pane edits. */
    addNewSegment: ({ viewportId }: { viewportId?: string } = {}) => {
      const active = segmentationService.getActiveSegmentation(paneId(viewportId));
      if (active) {
        return addSegment(active.segmentationId, {}, viewportId);
      }
    },

    /**
     * Makes the pane edit a segmentation of the representation a tool draws:
     * the edit target when it is of that type, else the first editable one of
     * that type the pane lists. Nothing changes when the pane has none.
     */
    activateSelectedSegmentationOfType: ({
      segmentationRepresentationType,
      viewportId,
    }: {
      segmentationRepresentationType: string;
      viewportId?: string;
    }) => {
      const id = paneId(viewportId);
      if (!id) {
        return;
      }
      const rows = segmentationService.getSegmentationRepresentations(id);
      if (rows.some(row => row.active && row.type === segmentationRepresentationType)) {
        return;
      }
      const next =
        findEditableInPane(segmentationService, id, { type: segmentationRepresentationType }) ??
        rows.find(row => row.type === segmentationRepresentationType)?.segmentationId;
      if (next) {
        segmentationService.setActiveSegmentation(id, next);
      }
    },
  };

  const definitions = {
    createLabelmapForViewport: { commandFn: actions.createLabelmapForViewport },
    createContourForViewport: { commandFn: actions.createContourForViewport },
    setActiveSegmentation: { commandFn: actions.setActiveSegmentation },
    addSegment: { commandFn: actions.addSegmentCommand },
    setActiveSegmentAndCenter: { commandFn: actions.setActiveSegmentAndCenterCommand },
    toggleSegmentVisibility: { commandFn: actions.toggleSegmentVisibilityCommand },
    toggleSegmentLock: { commandFn: actions.toggleSegmentLockCommand },
    toggleSegmentationVisibility: { commandFn: actions.toggleSegmentationVisibilityCommand },
    saveSegmentation: { commandFn: actions.saveSegmentationCommand },
    setSegmentationStyle: { commandFn: actions.setSegmentationStyleCommand },
    deleteSegment: { commandFn: actions.deleteSegmentCommand },
    deleteSegmentation: { commandFn: actions.deleteSegmentationCommand },
    removeSegmentationFromViewport: { commandFn: actions.removeSegmentationFromViewportCommand },
    addSegmentationToViewport: { commandFn: actions.addSegmentationToViewportCommand },
    loadOpened: { commandFn: actions.loadOpenedCommand },
    toggleRenderInactiveSegmentations: {
      commandFn: actions.toggleRenderInactiveSegmentationsCommand,
    },
    setFillAlpha: { commandFn: createSetStyleCommand('fillAlpha') },
    setOutlineWidth: { commandFn: createSetStyleCommand('outlineWidth') },
    setRenderFill: { commandFn: createSetStyleCommand('renderFill') },
    setRenderFillInactive: { commandFn: createSetStyleCommand('renderFillInactive') },
    setRenderOutline: { commandFn: createSetStyleCommand('renderOutline') },
    setRenderOutlineInactive: { commandFn: createSetStyleCommand('renderOutlineInactive') },
    setFillAlphaInactive: { commandFn: createSetStyleCommand('fillAlphaInactive') },
    editSegmentLabel: { commandFn: actions.editSegmentLabel },
    editSegmentationLabel: { commandFn: actions.editSegmentationLabel },
    editSegmentColor: { commandFn: actions.editSegmentColor },
    getRenderInactiveSegmentations: { commandFn: actions.getRenderInactiveSegmentations },
    interpolateLabelmap: actions.interpolateLabelmap,
    runSegmentBidirectional: actions.runSegmentBidirectional,
    updateSegmentBidirectional: actions.updateSegmentBidirectional,
    downloadCSVSegmentationReport: actions.downloadCSVSegmentationReport,
    addNewSegment: actions.addNewSegment,
    activateSelectedSegmentationOfType: actions.activateSelectedSegmentationOfType,
  };
  return { actions, definitions };
}

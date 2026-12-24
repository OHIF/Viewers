import { vec3 } from 'gl-matrix';
import {
  cache,
  metaData,
  utilities as csUtils,
  type Types as CoreTypes,
} from '@cornerstonejs/core';
import {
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

  /** The image of a series, and of one of its dimension groups, that all the points lie on. */
  function imageOfPoints(
    { displaySetId, dimensionGroupNumber }: CoreTypes.ViewReference,
    points: CoreTypes.Point3[]
  ) {
    // A line that other code added can name no series, which Cornerstone allows.
    const volumeId = displaySetId
      ? displaySetService.getDisplaySetByUID(displaySetId)?.volumeId
      : undefined;
    const volume = volumeId
      ? (cache.getVolume(volumeId) as CoreTypes.IDynamicImageVolume | undefined)
      : undefined;
    // A 4D series has an image for each group at a position: without its group, one would be a
    // guess. Another series has no groups, whatever the line says.
    if (!volume || volume.isDynamicVolume() !== !!dimensionGroupNumber) {
      return undefined;
    }
    const imageIds = dimensionGroupNumber
      ? volume.getDimensionGroupImageIds(dimensionGroupNumber)
      : volume.imageIds;
    const { direction, spacing } = volume;
    const slices = Array.from(direction).slice(6, 9) as CoreTypes.Point3;
    const [imageId, ...others] = new Set(
      points.map(point =>
        csUtils.getClosestImageId({ direction, spacing, imageIds }, point, slices)
      )
    );
    return others.length ? undefined : imageId;
  }

  /**
   * What `SegmentBidirectionalTool.hydrate` has to know of the place of a line.
   * Nothing where the pane itself says it. On a layer, and in a pane in another plane than the
   * images, the image on display that the axes lie on, and its plane: the pane can show another
   * slice, and `hydrate` would store the axes with the plane of the pane.
   *
   * @throws when no image of the series and group on display has the axes. A guess
   *   would put the line on another series, group or plane.
   */
  function placeOfLine(viewport: Viewport, segmentationId: string, points: CoreTypes.Point3[]) {
    const line = seriesOfLine(viewport, segmentationId);
    if (!('volumeId' in line) && csUtils.isInAcquisitionPlane(viewport)) {
      return {};
    }
    const { displaySetId, dimensionGroupNumber } = line;
    const referencedImageId = imageOfPoints(line, points);
    const plane = referencedImageId && metaData.get('imagePlaneModule', referencedImageId);
    if (!plane?.rowCosines || !plane.columnCosines) {
      const group = dimensionGroupNumber ? `dimension group ${dimensionGroupNumber} of ` : '';
      throw new Error(`No image of ${group}${displaySetId} has the axes`);
    }
    const viewUp = vec3.negate(vec3.create(), plane.columnCosines);
    const viewPlaneNormal = vec3.cross(vec3.create(), plane.rowCosines, viewUp);
    return {
      displaySetId,
      dimensionGroupNumber,
      referencedImageId,
      viewPlaneNormal: Array.from(viewPlaneNormal) as CoreTypes.Point3,
      viewUp: Array.from(viewUp) as CoreTypes.Point3,
    };
  }

  /**
   * The largest bidirectional of a segment in the group or frame the pane shows.
   * `stale` when the segment changed by the time it is found, or the pane shows
   * another series, dimension group or video frame, as while cine plays: it
   * would be drawn there. A scroll in the same series makes no difference.
   */
  async function largestBidirectional(
    viewport: Viewport,
    segmentationId: string,
    segmentIndex: number
  ) {
    const unchanged = cstUtils.captureRevision({ segmentationId, segmentIndex }, viewport);
    const [measurement] = await cstUtils.segmentation.getSegmentLargestBidirectional({
      segmentationId,
      segmentIndices: [segmentIndex],
      viewport,
    });
    const stale = !unchanged();
    return stale ? { stale } : { measurement, stale };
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
   * The place of new axes in a pane (`placeOfLine`). Where there is none, the line of the pane
   * cannot follow its segment. It is outdated then, and its old size does not pass for the new one.
   */
  function placeOfNewAxes(
    viewport: Viewport,
    { segmentationId, segmentIndex }: SegmentTarget,
    { majorAxis, minorAxis }: Axes
  ) {
    const points = [...majorAxis, ...minorAxis];
    try {
      return placeOfLine(viewport, segmentationId, points);
    } catch (error) {
      markOutdated(
        getSegmentBidirectionalAnnotations(segmentationId, segmentIndex).filter(
          line => isLineOfPane(viewport, line) && !hasPoints(line, points)
        )
      );
      throw error;
    }
  }

  /** The bidirectionals of a shape that all dimension groups share, or none for another shape. */
  function sharedLines(segmentationId: string, segmentIndex: number) {
    const lines = getSegmentBidirectionalAnnotations(segmentationId, segmentIndex);
    const mask = segmentationService.getSegmentation(segmentationId);
    return lines.length && hasSharedShapes(mask, sourceOf(segmentationId)) ? lines : [];
  }

  /** The lines of a segment whose shape changed since they were measured. */
  const outdatedLines = (segmentationId: string, segmentIndex: number) =>
    getSegmentBidirectionalAnnotations(segmentationId, segmentIndex).flatMap(line => {
      const mark = getOutdatedMark(line);
      return mark ? [{ line, mark }] : [];
    });

  /** The pane through which Cornerstone lets a line of a shared shape be edited: this one first. */
  function paneToEdit(viewportId: string, { annotationUID, metadata }: Annotation) {
    const { segmentationId, segmentIndex } = metadata;
    return [viewportId, ...cornerstoneViewportService.getViewportIds()].find(id => {
      const viewport = liveViewport(id);
      const view = viewport && context.forViewport(viewport);
      return (
        view?.check('edit', { annotationUID }).allowed &&
        view.check('edit', { segmentationId, segmentIndex }).allowed
      );
    });
  }

  /**
   * What `hydrate` has to know to give a line of a shared shape new axes in a pane. Nothing
   * for the line that the pane itself places. For another one, or in another plane, the
   * image of its own series and group that has the axes: undefined when there is none.
   */
  function placeOfSharedLine(
    viewport: Viewport,
    line: Annotation,
    { majorAxis, minorAxis }: Axes
  ): Parameters<typeof SegmentBidirectionalTool.hydrate>[2] | undefined {
    if (isLineOfPane(viewport, line) && csUtils.isInAcquisitionPlane(viewport)) {
      return {};
    }
    const { annotationUID, metadata } = line;
    const { displaySetId, dimensionGroupNumber, viewPlaneNormal, viewUp } = metadata;
    const referencedImageId = imageOfPoints(metadata, [...majorAxis, ...minorAxis]);
    return referencedImageId
      ? {
          annotationUID,
          displaySetId,
          dimensionGroupNumber,
          referencedImageId,
          viewPlaneNormal,
          viewUp,
        }
      : undefined;
  }

  /** Gives a line of a shared shape new axes, through a pane that may edit it, if there is one. */
  function moveLine(viewportId: string, line: Annotation, axes: Axes): boolean {
    const { segmentationId, segmentIndex } = line.metadata;
    const paneId = paneToEdit(viewportId, line);
    const place = paneId && placeOfSharedLine(liveViewport(paneId), line, axes);
    // Another annotation can have its UID by now.
    return (
      !!place &&
      getSegmentBidirectionalAnnotations(segmentationId, segmentIndex).includes(line) &&
      !!SegmentBidirectionalTool.hydrate(paneId, [axes.majorAxis, axes.minorAxis], {
        segmentIndex,
        segmentationId,
        ...place,
      })
    );
  }

  /** Gives outdated lines the axes just found. One that the reader moved since stays, outdated. */
  function settleLines(
    viewportId: string,
    lines: { line: Annotation; mark: OutdatedMark }[],
    axes: Axes
  ) {
    const hasAxes = (line: Annotation) => hasPoints(line, [...axes.majorAxis, ...axes.minorAxis]);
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
      if (!measurement) {
        return;
      }
      // A shared shape has one line in a pane: its own, else one of another series or group
      // that belongs there. Where Cornerstone refuses that one, no second line replaces it.
      // Where the series of that other one has no image with the axes, the pane gets its own.
      const view = context.forViewport(viewport);
      const lines = sharedLines(segmentationId, segmentIndex);
      const ownLine = lines.find(line => isLineOfPane(viewport, line));
      const line =
        ownLine ?? lines.find(({ annotationUID }) => view.inspect({ annotationUID })?.eligible);
      let place = line && placeOfSharedLine(viewport, line, measurement);
      if (ownLine && !place) {
        // The pane is in another plane, and `hydrate` would store the axes with that plane.
        showNotMeasured();
        return;
      }
      try {
        place ??= placeOfNewAxes(viewport, { segmentationId, segmentIndex }, measurement);
      } catch (error) {
        onFailure(error);
        return;
      }
      const annotation = SegmentBidirectionalTool.hydrate(
        viewportId,
        [measurement.majorAxis, measurement.minorAxis],
        {
          segmentIndex,
          segmentationId,
          ...place,
        }
      );
      if (!annotation) {
        // Cornerstone refused it and said why (read-only, locked).
        return;
      }
      // Lines of other groups have these axes too only where the groups share one shape.
      const measured = outdatedLines(segmentationId, segmentIndex).filter(
        ({ line }) => lines.includes(line) || line === annotation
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
     * Of a shape that all dimension groups share, every outdated line takes the axes, from
     * one search. A line that no pane may edit is compared with them once, and stays
     * outdated when it has others. Of another shape, only the line of the pane is measured, and
     * only this pane says whether it may be: an outdated one that may not is compared once too.
     */
    updateSegmentBidirectional: async (target: SegmentTarget = {}) => {
      const { viewportId, segmentationId, segmentIndex } = targetSegment(target);
      const viewport = liveViewport(viewportId);
      if (!segmentationId || !segmentIndex || !viewport) {
        return;
      }
      const view = context.forViewport(viewport);
      const isShared = sharedLines(segmentationId, segmentIndex).length > 0;
      const outdated = outdatedLines(segmentationId, segmentIndex).filter(
        ({ line, mark }) =>
          isShared &&
          !awaitsDrawing(line) &&
          hasPoints(line, mark.points) &&
          (!mark.compared || paneToEdit(viewportId, line))
      );
      const ownLine = () =>
        isShared
          ? undefined
          : getSegmentBidirectionalAnnotations(segmentationId, segmentIndex).find(line =>
              isLineOfPane(viewport, line)
            );
      const mayEdit = ({ annotationUID }: Annotation) =>
        view.check('edit', { annotationUID }).allowed &&
        view.check('edit', { segmentationId, segmentIndex }).allowed;
      const drawn = ownLine();
      const markBefore = drawn && getOutdatedMark(drawn);
      const isDue =
        drawn && (mayEdit(drawn) || (markBefore && !markBefore.compared && !awaitsDrawing(drawn)));
      if ((!isDue && !outdated.length) || !hasPixelsIn(viewport, segmentationId, segmentIndex)) {
        return;
      }
      const { measurement } = await largestBidirectional(viewport, segmentationId, segmentIndex);
      if (!measurement) {
        return;
      }
      settleLines(viewportId, outdated, measurement);
      const { majorAxis, minorAxis } = measurement;
      const line = ownLine();
      // Another record can have its UID by now.
      if (!isDue || line !== drawn) {
        return;
      }
      const hasAxes = () => hasPoints(line, [...majorAxis, ...minorAxis]);
      const mark = getOutdatedMark(line);
      if (!hasAxes() && mayEdit(line)) {
        const place = placeOfNewAxes(viewport, { segmentationId, segmentIndex }, measurement);
        SegmentBidirectionalTool.hydrate(viewportId, [majorAxis, minorAxis], {
          segmentIndex,
          segmentationId,
          ...place,
        });
      }
      if (mark) {
        settleOutdated(line, mark, hasAxes());
      }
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

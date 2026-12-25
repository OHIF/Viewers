import { getViewportCanvasStats } from './getViewportCanvasStats';
import { expect } from 'playwright-test-coverage';
import type { Page } from '@playwright/test';

/**
 * Read the native display context and records so tests can compare the
 * exact IDs, permissions and visibility before and after Load.
 * They are not a substitute for a render check: pair them with a viewport
 * screenshot, the SVG of drawn annotations and contours, or
 * {@link getColoredPixelRatio}.
 *
 * Not re-exported from `./utils`; import it from `./utils/findings`.
 */

/** A segmentation as one pane shows it, from Cornerstone's display of the pane. */
export type PaneSegmentation = {
  segmentationId: string;
  collectionId: string;
  label?: string;
  /** Access of its collection in the pane: `view` is read-only, `edit` is editable. */
  mode?: 'view' | 'edit';
  /** Protected data, such as a loaded SEG or RTSTRUCT. */
  readOnly: boolean;
  /** Shown after its eye, its collection and the scope of the pane. */
  visible: boolean;
  /** Cornerstone draws it in the pane. */
  wouldDraw: boolean;
  representation: string | null;
};

/** A measurement as one pane shows it. */
export type PaneAnnotation = {
  annotationUID: string;
  collectionId: string;
  toolName?: string;
  mode?: 'view' | 'edit';
  readOnly: boolean;
  visible: boolean;
  wouldDraw: boolean;
  position?: 'onSlice' | 'otherSlice' | 'otherPlane';
};

export type PaneFindings = {
  viewportId: string;
  /** The Cornerstone viewport type: `planar`, `volume3d`, ... */
  viewportType?: string;
  /** The display set that the pane draws. */
  sourceDisplaySetUID?: string;
  /** The display set that the pane opened over its source (a SEG, RTSTRUCT or SR). */
  openedDisplaySetUID?: string;
  /** False while the pane reviews what it opened: nothing in it can be edited. */
  editing: boolean;
  /** The collections of the pane, by id, with their access. */
  collections: Record<string, 'view' | 'edit'>;
  /** The segmentation that the pane edits, its brush target. */
  activeSegmentationId?: string;
  segmentations: PaneSegmentation[];
  annotations: PaneAnnotation[];
};

/** The view of a pane, to check that an action keeps it. */
export type ViewportView = {
  zoom: number;
  pan: [number, number];
  sliceIndex: number;
  /** The direction the pane looks at, rounded. */
  viewPlaneNormal?: number[];
};

/**
 * What one pane shows of findings, or undefined while the pane has no
 * Cornerstone viewport (a layout change in progress). Poll it with
 * `expect.poll` until the pane shows what a step expects.
 */
export async function getPaneFindings(
  page: Page,
  viewportId: string
): Promise<PaneFindings | undefined> {
  return page.evaluate(viewportId => {
    const w = window as any;
    const { viewportGridService, cornerstoneViewportService } = w.services;
    const pane = viewportGridService.getState().viewports.get(viewportId);
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (!pane || !viewport) {
      return undefined;
    }
    let display;
    try {
      display = w.cornerstoneTools.context.forViewport(viewport);
    } catch {
      return undefined;
    }
    const { state: segmentationState } = w.cornerstoneTools.segmentation;
    const { state: annotationState } = w.cornerstoneTools.annotation;
    const segmentations = display.list('segmentation').map(row => ({
      segmentationId: row.target.segmentationId,
      collectionId: row.collectionId,
      label: segmentationState.getSegmentation(row.target.segmentationId)?.label,
      mode: row.mode,
      readOnly: row.readOnly,
      visible: row.visible,
      wouldDraw: row.wouldDraw,
      representation: row.representation ?? null,
    }));
    const annotations = display.list('annotation').map(row => ({
      annotationUID: row.target.annotationUID,
      collectionId: row.collectionId,
      toolName: annotationState.getAnnotation(row.target.annotationUID)?.metadata?.toolName,
      mode: row.mode,
      readOnly: row.readOnly,
      visible: row.visible,
      wouldDraw: row.wouldDraw,
      position: row.position,
    }));
    return {
      viewportId,
      viewportType: viewport.type,
      sourceDisplaySetUID: pane.content?.source,
      openedDisplaySetUID: pane.content?.opened,
      editing: display.editing,
      collections: { ...display.collections },
      activeSegmentationId: display.activeSegmentationId,
      segmentations,
      annotations,
    };
  }, viewportId);
}

/** The ids of the panes of the grid, in grid order. */
export async function getPaneIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const { viewportGridService } = (window as any).services;
    return Array.from(viewportGridService.getState().viewports.keys()) as string[];
  });
}

/**
 * The UID of the one display set of the active studies with the modality and,
 * when given, the series description. Throws unless exactly one matches.
 */
export async function getDisplaySetUID(
  page: Page,
  { modality, description }: { modality: string; description?: string }
): Promise<string> {
  const matches = await page.evaluate(
    ({ modality, description }) => {
      const { displaySetService } = (window as any).services;
      return displaySetService
        .getActiveDisplaySets()
        .filter(
          displaySet =>
            displaySet.Modality === modality &&
            (description === undefined || displaySet.SeriesDescription === description)
        )
        .map(displaySet => displaySet.displaySetInstanceUID) as string[];
    },
    { modality, description }
  );
  if (matches.length !== 1) {
    throw new Error(
      `getDisplaySetUID: ${matches.length} display sets match ${modality}${
        description === undefined ? '' : ` "${description}"`
      }`
    );
  }
  return matches[0];
}

/**
 * Whether Cornerstone lets the pane change a segment - paint a labelmap
 * (`paint`) or add a contour (`addContour`) - and why not: a pane that reviews
 * what it opened refuses with `editingDisabled`, a read-only import with
 * `readOnly`, a collection with `view` access with `view`.
 */
export async function checkPaint(
  page: Page,
  {
    viewportId,
    segmentationId,
    segmentIndex = 1,
    action = 'paint',
  }: {
    viewportId: string;
    segmentationId: string;
    segmentIndex?: number;
    action?: 'paint' | 'addContour';
  }
): Promise<{ allowed: boolean; reason?: string }> {
  return page.evaluate(
    ({ viewportId, segmentationId, segmentIndex, action }) => {
      const w = window as any;
      const viewport = w.services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
      const decision = w.cornerstoneTools.context
        .forViewport(viewport)
        .check(action, { segmentationId, segmentIndex });
      return decision.allowed
        ? { allowed: true }
        : { allowed: false, reason: decision.reason as string };
    },
    { viewportId, segmentationId, segmentIndex, action }
  );
}

/**
 * The number of labelmap voxels with a segment in them, from the stored
 * labelmap of the segmentation. Undefined for a segmentation with no labelmap.
 */
export async function countLabelmapVoxels(
  page: Page,
  segmentationId: string
): Promise<number | undefined> {
  return page.evaluate(segmentationId => {
    const w = window as any;
    const { cache } = w.cornerstone;
    const { segmentation } = w.cornerstoneTools;
    const stored = segmentation.state.getSegmentation(segmentationId);
    const labelmap = stored?.representationData?.Labelmap;
    if (!labelmap) {
      return undefined;
    }
    const countSet = (data: ArrayLike<number> | undefined) => {
      let count = 0;
      if (!data) {
        return count;
      }
      for (let index = 0; index < data.length; index++) {
        if (data[index]) {
          count++;
        }
      }
      return count;
    };
    if (labelmap.volumeId && !labelmap.imageIds?.length) {
      const volume = cache.getVolume(labelmap.volumeId);
      return countSet(volume?.voxelManager?.getCompleteScalarDataArray?.());
    }
    const imageIds: string[] = segmentation.getLabelmapImageIds(segmentationId) ?? [];
    let total = 0;
    for (const imageId of imageIds) {
      const image = cache.getImage(imageId);
      total += countSet(image?.voxelManager?.getScalarData?.() ?? image?.getPixelData?.());
    }
    return total;
  }, segmentationId);
}

/**
 * The number of contours stored for a segmentation, from its contour
 * representation. Undefined for a segmentation with no contours.
 */
export async function countContours(
  page: Page,
  segmentationId: string
): Promise<number | undefined> {
  return page.evaluate(segmentationId => {
    const { segmentation } = (window as any).cornerstoneTools;
    const contour = segmentation.state.getSegmentation(segmentationId)?.representationData?.Contour;
    const map: Map<number, Set<string>> | undefined = contour?.annotationUIDsMap;
    if (!map) {
      return undefined;
    }
    let count = 0;
    map.forEach(annotationUIDs => {
      count += annotationUIDs.size;
    });
    return count;
  }, segmentationId);
}

/** The ids of the segmentations in Cornerstone's segmentation store. */
export async function getStoredSegmentationIds(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    (window as any).cornerstoneTools.segmentation.state
      .getSegmentations()
      .map(segmentation => segmentation.segmentationId)
  );
}

/** The measurements stored in a collection, from Cornerstone's annotation store. */
export async function getStoredAnnotations(
  page: Page,
  collectionId: string
): Promise<{ annotationUID: string; toolName?: string }[]> {
  return page.evaluate(collectionId => {
    const { annotation } = (window as any).cornerstoneTools;
    return annotation.state
      .getAnnotations({ collectionId })
      .filter(record => !record.parentAnnotationUID && !record.data?.segmentation)
      .map(record => ({
        annotationUID: record.annotationUID,
        toolName: record.metadata?.toolName,
      }));
  }, collectionId);
}

/** The same cancellation the browser observes on reload, without a navigation. */
export function blocksUnload(page: Page): Promise<boolean> {
  return page.evaluate(
    () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  );
}

/** The zoom, pan, slice and direction of a pane. */
export async function getPaneView(page: Page, viewportId: string): Promise<ViewportView> {
  return page.evaluate(viewportId => {
    const viewport = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(
      viewportId
    );
    const round = (value: number) => Math.round(value * 1000) / 1000;
    const normal = viewport.getViewReference?.()?.viewPlaneNormal;
    return {
      zoom: round(viewport.type === 'planar' ? viewport.getScale()[0] : viewport.getZoom()),
      pan: viewport.getPan().map(round) as [number, number],
      sliceIndex: viewport.getSliceIndex(),
      viewPlaneNormal: normal ? Array.from(normal as number[]).map(round) : undefined,
    };
  }, viewportId);
}

/** Zooms a pane about its center, as a user who zooms in before an action. */
export async function setPaneZoom(page: Page, viewportId: string, zoom: number) {
  await page.evaluate(
    ({ viewportId, zoom }) => {
      const viewport = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(
        viewportId
      );
      viewport.setScale(zoom);
      viewport.render();
    },
    { viewportId, zoom }
  );
}

/**
 * The fraction of the pixels painted on the pane's canvas that have a color.
 * The images of these studies are grayscale, so a labelmap drawn over them is
 * the only color on the canvas: 0 when no segmentation is drawn. SVG drawings
 * (contours, measurements) are not part of the canvas.
 */
export async function getColoredPixelRatio(page: Page, viewportId: string): Promise<number> {
  return (await getViewportCanvasStats({ page, viewportId })).coloredRatio;
}

/** Compare rendered colors against the actual imported labelmap, in patient
 * coordinates. These fixtures have one layer over grayscale images. Thin
 * boundaries can be painted in the color of either adjacent segment, so
 * sample the interior of each region, away from the outline. */
async function checkLabelmapProjection(page: Page, viewportId: string, segmentationId: string) {
  return page.evaluate(
    ({ viewportId, segmentationId }) => {
      const w = window as any;
      const { cornerstoneViewportService, segmentationService } = w.services;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
      if (!(viewport instanceof w.cornerstone.PlanarViewport)) {
        throw new Error('Expected a planar viewport');
      }
      const volume = segmentationService.getLabelmapVolume(segmentationId);
      const { segments } = w.cornerstoneTools.segmentation.state.getSegmentation(segmentationId);
      const canvas = viewport.getCanvas();
      const { width, height } = canvas;
      const copy = document.createElement('canvas');
      copy.width = width;
      copy.height = height;
      const context = copy.getContext('2d');
      context.drawImage(canvas, 0, 0);
      const { data } = context.getImageData(0, 0, width, height);

      // Parallel projection is affine. Map the pixel centers through the
      // source viewport's plane into the segmentation's own voxel grid.
      const index = (x: number, y: number) =>
        volume.imageData.worldToIndex(
          viewport.canvasToWorld([
            ((x + 0.5) * canvas.clientWidth) / width,
            ((y + 0.5) * canvas.clientHeight) / height,
          ])
        );
      const origin = index(0, 0);
      const dx = index(1, 0).map((v, i) => v - origin[i]);
      const dy = index(0, 1).map((v, i) => v - origin[i]);
      const labels = new Uint16Array(width * height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const [i, j, k] = origin.map((o, d) => Math.round(o + dx[d] * x + dy[d] * y));
          if (
            i < 0 ||
            j < 0 ||
            k < 0 ||
            i >= volume.dimensions[0] ||
            j >= volume.dimensions[1] ||
            k >= volume.dimensions[2]
          ) {
            continue;
          }
          labels[y * width + x] = Number(volume.voxelManager.getAtIJK(i, j, k));
        }
      }
      function isInterior(labels: Uint16Array, offset: number, stride: number) {
        for (let dy = -3; dy <= 3; dy++) {
          for (let dx = -3; dx <= 3; dx++) {
            if (labels[offset + stride * dy + dx] !== labels[offset]) {
              return false;
            }
          }
        }
        return true;
      }

      let checked = 0,
        matched = 0,
        background = 0,
        stray = 0;
      for (let y = 3; y < height - 3; y += 2) {
        for (let x = 3; x < width - 3; x += 2) {
          const offset = y * width + x;
          const label = labels[offset];
          if (!isInterior(labels, offset, width)) {
            continue;
          }
          const pixel = offset * 4;
          const r = data[pixel],
            g = data[pixel + 1],
            b = data[pixel + 2];
          if (!label) {
            background++;
            if (Math.max(r, g, b) - Math.min(r, g, b) > 48) {
              stray++;
            }
            continue;
          }
          const [red, green, blue] = segments[label].color;
          if (Math.max(red, green, blue) - Math.min(red, green, blue) < 64) {
            continue;
          }
          checked++;
          // The grayscale underlay cancels in the channel differences.
          const matches = (alpha: number) =>
            Math.abs(r - g - (red - green) * alpha) <= 3 &&
            Math.abs(g - b - (green - blue) * alpha) <= 3;
          if (matches(0.5) || matches(1)) {
            matched++;
          }
        }
      }
      return { checked, matched, background, stray };
    },
    { viewportId, segmentationId }
  );
}

/** All three MPR planes, including the ones in a four-up layout. */
export async function expectLabelmapOnThreePlanes(page: Page, segmentationId: string) {
  const panes = await Promise.all((await getPaneIds(page)).map(id => getPaneFindings(page, id)));
  const planes = panes.filter(pane => pane?.viewportType === 'planar');
  expect(planes).toHaveLength(3);
  for (const { viewportId } of planes) {
    const { checked, matched, stray, background } = await checkLabelmapProjection(
      page,
      viewportId,
      segmentationId
    );
    expect(checked, viewportId).toBeGreaterThan(25);
    expect(background, viewportId).toBeGreaterThan(1000);
    expect(matched, viewportId).toBe(checked);
    expect(stray, viewportId).toBe(0);
  }
}

/** Run the viewer's real writer and catalog paths without sending a DICOM file to a server. */
export async function confirmStoreLocally(page: Page, displaySetId: string) {
  const predecessor = await page.evaluate(id => {
    const { extensionManager, services } = window as any;
    const [archive] = extensionManager.getActiveDataSource();
    archive.store.dicom = async ({ SOPInstanceUID }) => ({ SOPInstanceUID });
    const original = services.displaySetService.getDisplaySetByUID(id);
    return original.instance?.SOPInstanceUID ?? original.SOPInstanceUID;
  }, displaySetId);
  expect(predecessor).toBeTruthy();
  return async (modality: 'SEG' | 'RTSTRUCT' | 'SR') => {
    const revision = await page.evaluate(
      ({ displaySetId, modality }) => {
        const row = (window as any).services.displaySetService
          .getActiveDisplaySets()
          .find(item => item.Modality === modality && item.displaySetInstanceUID !== displaySetId);
        const { SOPInstanceUID, PredecessorDocumentsSequence } = row.instance;
        return {
          id: row.displaySetInstanceUID,
          SOPInstanceUID,
          predecessors: JSON.stringify(PredecessorDocumentsSequence),
        };
      },
      { displaySetId, modality }
    );
    expect(revision.SOPInstanceUID).toBeTruthy();
    expect(revision.SOPInstanceUID).not.toBe(predecessor);
    expect(revision.predecessors).toContain(predecessor);
    return revision.id as string;
  };
}

import type { Page } from '@playwright/test';
import {
  expect,
  getSegmentStats,
  getViewportCanvasStats,
  test,
  visitStudy,
  waitForAnnotationCompleted,
} from './utils';
import { recordNotifications } from './utils/recordNotifications';
import { waitForPetVolume } from './utils/tmtv';

const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
/** The panel's default, a fraction of the highest PET value in the rectangle. */
const WEIGHT = 0.41;

/**
 * The only mask next to the PET that it is drawn on. `expected` counts the voxels of the rectangle,
 * from its start to its stop slice, that reach the fraction of the highest value there.
 */
const readThreshold = (page: Page, weight: number) =>
  page.evaluate(weight => {
    const { services, cornerstone, cornerstoneTools } = window as any;
    const { segmentationService, displaySetService } = services;
    const [{ segmentationId, source }] = segmentationService.getSegmentations();
    const mask = segmentationService.getLabelmapVolume(segmentationId);
    const pet = cornerstone.cache.getVolume(
      displaySetService.getDisplaySetByUID(source.displaySetId).volumeId
    );
    const [rectangle] = cornerstoneTools.annotation.state
      .getAnnotations()
      .filter(({ metadata }) => metadata.toolName === 'RectangleROIStartEndThreshold');
    const corners = rectangle.data.cachedStats.projectionPoints
      .flat()
      .map(point => cornerstone.utilities.transformWorldToIndex(pet.imageData, point));
    const bounds = [0, 1, 2].map(axis => {
      const indices = corners.map(corner => corner[axis]);
      return [
        Math.max(0, Math.min(...indices)),
        Math.min(pet.dimensions[axis] - 1, Math.max(...indices)),
      ];
    });
    const [[i0, i1], [j0, j1], [k0, k1]] = bounds;

    let highest = -Infinity;
    const values: number[] = [];
    for (let k = k0; k <= k1; k++) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const value = pet.voxelManager.getAtIJK(i, j, k);
          values.push(value);
          highest = Math.max(highest, value);
        }
      }
    }
    const expected = values.filter(value => value >= Math.fround(weight * highest)).length;

    const labels: ArrayLike<number> = mask.voxelManager.getCompleteScalarDataArray();
    const [columns, rows] = mask.dimensions;
    let painted = 0;
    let outside = 0;
    for (let index = 0; index < labels.length; index++) {
      if (!labels[index]) {
        continue;
      }
      painted++;
      const voxel = [
        index % columns,
        Math.floor(index / columns) % rows,
        Math.floor(index / (columns * rows)),
      ];
      if (voxel.some((value, axis) => value < bounds[axis][0] || value > bounds[axis][1])) {
        outside++;
      }
    }
    return {
      sameGrid: [0, 1, 2].every(axis => mask.dimensions[axis] === pet.dimensions[axis]),
      slices: rectangle.data.cachedStats.projectionPoints.length,
      highest,
      expected,
      painted,
      outside,
    };
  }, weight);

// The steps of https://github.com/OHIF/Viewers/issues/6376, in each PET viewport.
for (const viewportId of ['ptAXIAL', 'ptSAGITTAL', 'ptCORONAL']) {
  test(`Run fills a new segment from a rectangle drawn in ${viewportId}`, async ({
    page,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    await visitStudy(page, studyInstanceUID, 'tmtv', 2000);
    await waitForPetVolume(page);

    const viewport = await viewportPageObject.getById(viewportId);
    await viewport.normalizedClickAt([{ x: 0.5, y: 0.5 }]);
    await expect(viewport.pane).toHaveAttribute('data-is-active', 'true');
    // The rectangle reaches ten slices on from the one on display, and the axial viewport opens on
    // the first slice. The overlay ends with the position: `97/192`, or `1 (1/192)` with a number.
    const position = await viewport.overlayText.bottomRight.instanceNumber.textContent();
    await viewport.sliceNavigation.toSlice(Math.floor(Number(/\/(\d+)/.exec(position)[1]) / 2));

    const { tmtvPanel } = rightPanelPageObject;
    const { rectangleROIThreshold } = tmtvPanel.tools;
    await tmtvPanel.addSegmentationButton.click();
    await rectangleROIThreshold.click();
    await expect(rectangleROIThreshold.run.button).toBeVisible();
    expect(await rectangleROIThreshold.getPercentageOfMaxSUV()).toBe(String(WEIGHT));

    const rectangle = await waitForAnnotationCompleted(page);
    await viewport.normalizedDragAt({ start: { x: 0.42, y: 0.42 }, end: { x: 0.58, y: 0.58 } });
    await rectangle.wait();

    const notifications = await recordNotifications(page);
    const coloredRatio = async () =>
      (await getViewportCanvasStats({ page, viewportId })).coloredRatio;
    // An SUV PET is gray, so every colored pixel is the segment.
    expect(await coloredRatio()).toBe(0);
    await rectangleROIThreshold.run.click();

    // The reader sees the segment on the slice of the rectangle.
    await expect.poll(coloredRatio, { timeout: 20_000 }).toBeGreaterThan(0);
    const { sameGrid, slices, highest, expected, painted, outside } = await readThreshold(
      page,
      WEIGHT
    );
    expect(sameGrid).toBe(true);
    expect(slices).toBeGreaterThan(1);
    expect(highest).toBeGreaterThan(0);
    expect(outside).toBe(0);
    expect(painted).toBeGreaterThan(0);
    expect(painted).toBe(expected);

    // The panel measures the same voxels, and nothing was refused.
    const stats = await getSegmentStats({ page, segmentIndex: 1 });
    expect(stats.find(({ name }) => name === 'count').value).toBe(painted);
    expect((await notifications.read()).filter(({ type }) => type === 'error')).toEqual([]);
  });
}

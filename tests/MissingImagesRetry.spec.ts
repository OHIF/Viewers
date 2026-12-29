import type { Page } from '@playwright/test';
import {
  expect,
  getSegmentStats,
  getViewportCanvasStats,
  test,
  visitStudyOptions,
  waitForViewportsRendered,
} from './utils';
import { expectUndoRedoState } from './utils/assertions';

const study = '1.3.6.1.4.1.25403.345050719074.3824.20170125113417.1';
const series = '1.3.6.1.4.1.25403.345050719074.3824.20170125113545.4';
const SLICES = 174;
const PANES = ['mpr-axial', 'mpr-sagittal', 'mpr-coronal'];

/** A server that refuses the images a test names, and remembers which ones the viewer asks for. */
async function serveFrames(page: Page) {
  const server = { refuses: (_sop: string) => true, asked: new Set<string>() };
  await page.route(`**/series/${series}/instances/*/frames/**`, route => {
    const sop = /instances\/([^/]+)\/frames/.exec(route.request().url())[1];
    server.asked.add(sop);
    return server.refuses(sop) ? route.fulfill({ status: 500 }) : route.fallback();
  });
  return server;
}

/** The SOP Instance UID of a slice of the volume on display. */
const sopOfSlice = (page: Page, slice: number) =>
  page.evaluate(
    ({ series, slice }) => {
      const { displaySetService } = (window as any).services;
      const { imageIds } = displaySetService
        .getActiveDisplaySets()
        .find(displaySet => displaySet.SeriesInstanceUID === series);
      return /instances\/([^/]+)\/frames/.exec(imageIds[slice])[1];
    },
    { series, slice }
  );

/** The statistics of segment 1 of the only mask, as the panel reads them. */
const readNamedStats = (page: Page) =>
  page.evaluate(
    () =>
      (window as any).services.segmentationService.getSegmentations()[0].segments[1].cachedStats
        ?.namedStats
  );

/**
 * What the statistics of the masks do from now on, in order. After an `edit` they wait a moment, and
 * then a `round` starts: it reads the setting that turns them off, and in the same task it either
 * asks for the statistics of the first segment (`measure`) or leaves them out.
 */
async function recordStatistics(page: Page) {
  const steps = await page.evaluateHandle(() => {
    const { segmentationService, customizationService } = (window as any).services;
    const steps: ('edit' | 'round' | 'measure')[] = [];
    segmentationService.subscribe(segmentationService.EVENTS.SEGMENTATION_DATA_MODIFIED, () =>
      steps.push('edit')
    );
    const getCustomization = customizationService.getCustomization.bind(customizationService);
    customizationService.getCustomization = (id: string) => {
      if (id === 'panelSegmentation.disableUpdateSegmentationStats') {
        steps.push('round');
      }
      return getCustomization(id);
    };
    const compute = segmentationService.computeSegmentStatistics.bind(segmentationService);
    segmentationService.computeSegmentStatistics = (...args: unknown[]) => {
      steps.push('measure');
      return compute(...args);
    };
    return steps;
  });
  return { read: () => steps.jsonValue() };
}

/** The only mask, its voxels and their mean in the images, without Cornerstone's statistics. */
const measureMask = (page: Page) =>
  page.evaluate(() => {
    const { services, cornerstone } = window as any;
    const { segmentationService, displaySetService } = services;
    const [{ segmentationId, source }] = segmentationService.getSegmentations();
    const mask = segmentationService.getLabelmapVolume(segmentationId);
    // In the order of the slices of the volume, which the display set can reverse.
    const { volumeId } = displaySetService.getDisplaySetByUID(source.displaySetId);
    const { imageIds } = cornerstone.cache.getVolume(volumeId);
    const labels: ArrayLike<number> = mask.voxelManager.getCompleteScalarDataArray();
    const size = mask.dimensions[0] * mask.dimensions[1];
    let count = 0;
    let sum = 0;
    let slice = -1;
    let pixels: ArrayLike<number>;
    for (let i = 0; i < labels.length; i++) {
      if (!labels[i]) {
        continue;
      }
      if (slice !== Math.floor(i / size)) {
        slice = Math.floor(i / size);
        pixels = cornerstone.cache.getImage(imageIds[slice]).voxelManager.getScalarData();
      }
      sum += pixels[i % size];
      count++;
    }
    return { segmentationId, count, mean: sum / count };
  });

test('Retry in one pane loads what the server refused, for every pane and the mask on it', async ({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const server = await serveFrames(page);
  await visitStudyOptions(page, `${study}&hangingprotocolId=mpr`, {
    mode: 'segmentation',
    waitForNetworkIdle: false,
  });
  const panes = await Promise.all(PANES.map(id => viewportPageObject.getById(id)));
  const [axial, sagittal, coronal] = panes;
  const expectMessages = async (text: string) => {
    for (const { missingImages } of panes) {
      await expect(missingImages.message).toContainText(text, { timeout: 30_000 });
      await expect(missingImages.retry.button).toBeVisible();
    }
  };
  const expectNoMessages = async () => {
    for (const { missingImages } of panes) {
      await expect(missingImages.message).toHaveCount(0);
    }
  };
  const nonBlack = async (viewportId: string) =>
    (await getViewportCanvasStats({ page, viewportId })).nonBlackRatio;

  // No image comes, also not with a retry while the server still refuses.
  await expectMessages('The images are not loaded.');
  server.asked.clear();
  await sagittal.missingImages.retry.click();
  await expect.poll(() => server.asked.size).toBe(SLICES);
  await expectMessages('The images are not loaded.');
  expect(await nonBlack('mpr-axial')).toBe(0);

  // All but one, far from the slices on display. The click makes the axial pane the active one,
  // which is the pane that can edit a new mask.
  const lost = await sopOfSlice(page, 10);
  server.refuses = sop => sop === lost;
  await axial.missingImages.retry.click();
  await expectMessages('Some images are not loaded.');
  for (const id of PANES) {
    await expect.poll(() => nonBlack(id)).toBeGreaterThan(0);
  }

  // The images that are there can be painted on. The mask has no numbers until the last one is in.
  const slice = await axial.overlayText.bottomRight.instanceNumber.textContent();
  const { addSegmentationButton, panel, tools } = rightPanelPageObject.labelMapSegmentationPanel;
  const statistics = await recordStatistics(page);
  await addSegmentationButton.click();
  await expect(panel.rows).toHaveCount(1);
  await waitForViewportsRendered(page);
  await tools.brush.click();
  await axial.normalizedDragAt({ start: { x: 0.45, y: 0.5 }, end: { x: 0.55, y: 0.5 } });
  await expectUndoRedoState({ mainToolbarPageObject, undo: true, redo: false });
  const painted = await measureMask(page);
  expect(painted.count).toBeGreaterThan(0);
  // The statistics have looked at the stroke. They measured nothing, and not the empty mask either.
  await expect
    .poll(async () => (await statistics.read()).join(' '), { timeout: 10_000 })
    .toMatch(/edit( round)+$/);
  expect(await statistics.read()).not.toContain('measure');
  expect(await readNamedStats(page)).toBeUndefined();

  server.refuses = () => false;
  server.asked.clear();
  await coronal.missingImages.retry.click();
  const stats = await getSegmentStats({ page, segmentIndex: 1 });
  expect(await statistics.read()).toContain('measure');
  await expectNoMessages();
  expect([...server.asked]).toEqual([lost]);
  const value = (name: string) => stats.find(stat => stat.name === name).value;
  expect(value('count')).toBe(painted.count);
  expect(value('mean')).toBeCloseTo(painted.mean, 6);

  // The slice, the mask and its history are those of before: Undo takes the stroke back.
  await expect(axial.overlayText.bottomRight.instanceNumber).toHaveText(slice);
  expect(await measureMask(page)).toEqual(painted);
  await mainToolbarPageObject.undo.click();
  await expectUndoRedoState({ mainToolbarPageObject, undo: false, redo: true });
  expect(await measureMask(page)).toMatchObject({
    segmentationId: painted.segmentationId,
    count: 0,
  });
});

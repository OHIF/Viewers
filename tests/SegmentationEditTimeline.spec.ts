import type { Page } from '@playwright/test';

import {
  expect,
  getViewportCanvasStats,
  scrollViewport,
  test,
  visitRenderedStudy,
  waitForViewportNotBlank,
  waitForViewportsRendered,
} from './utils';
import { expectUndoRedoState } from './utils/assertions';
import { holdWorkerTask } from './utils/heldWorker';
import { startMarkerModel } from './utils/markerModel';
import { recordRefusals } from './utils/recordRefusals';
import type { RightPanelPageObject } from './pages';

const STUDY_UID = '1.3.12.2.1107.5.2.32.35162.30000015050317233592200000046';
/** Has a diffusion series of several dimension groups. */
const STUDY_4D_UID = '1.3.6.1.4.1.14519.5.2.1.3671.4754.298665348758363466150039312520';

const LEFT_STROKE = { start: { x: 0.3, y: 0.35 }, end: { x: 0.4, y: 0.35 } };
const RIGHT_STROKE = { start: { x: 0.6, y: 0.35 }, end: { x: 0.7, y: 0.35 } };
const MARKER = { x: 0.6, y: 0.6 };
/** Cornerstone holds a click this long, because a second one makes it a double click. */
const DOUBLE_CLICK_MS = 400;

/** The stored voxels of each segmentation, as `segment@source image` with their number. */
const readMasks = (page: Page) =>
  page.evaluate(() => {
    const { cornerstone, cornerstoneTools } = window as any;
    return cornerstoneTools.segmentation.state.getSegmentations().map((segmentation: any) => {
      const { labelmaps, segmentBindings } = segmentation.representationData.Labelmap;
      const voxels: Record<string, number> = {};
      for (const [segment, binding] of Object.entries<any>(segmentBindings ?? {})) {
        for (const imageId of labelmaps[binding.labelmapId].imageIds) {
          const image = cornerstone.cache.getImage(imageId);
          const data: ArrayLike<number> = image?.voxelManager.getScalarData() ?? [];
          let count = 0;
          for (let i = 0; i < data.length; i++) {
            count += data[i] === binding.labelValue ? 1 : 0;
          }
          if (count) {
            voxels[`${segment}@${image.referencedImageId}`] = count;
          }
        }
      }
      return voxels;
    });
  }) as Promise<Record<string, number>[]>;

/**
 * Runs an action that stores voxels, and ends when Cornerstone says that they are stored. It
 * does so once for each stroke, Accept, Undo or Redo, so the masks need only one read after it.
 */
async function storing(page: Page, action: () => Promise<unknown>) {
  // The listener is there before the action starts: a key press is faster than a second call.
  await page.evaluate(timeout => {
    const win = window as any;
    const { cornerstone, cornerstoneTools } = win;
    win.__stored = new Promise<boolean>(resolve => {
      cornerstone.eventTarget.addEventListenerOnce(
        cornerstoneTools.Enums.Events.SEGMENTATION_DATA_MODIFIED,
        () => resolve(true)
      );
      setTimeout(() => resolve(false), timeout);
    });
  }, 10_000);
  await action();
  const stored = await page.evaluate(() => (window as any).__stored as Promise<boolean>);
  expect(stored, 'Expected the action to store voxels').toBe(true);
}

/** How many images of the first segmentation have voxels. */
const paintedImages = async (page: Page) => Object.keys((await readMasks(page))[0]).length;

async function addMask(page: Page, rightPanelPageObject: RightPanelPageObject) {
  await visitRenderedStudy(page, STUDY_UID, 'segmentation');
  await waitForViewportNotBlank({ page });
  const { labelMapSegmentationPanel } = rightPanelPageObject;
  await labelMapSegmentationPanel.addSegmentationButton.click();
  await expect(labelMapSegmentationPanel.panel.rows).toHaveCount(1);
  await waitForViewportsRendered(page);
  return labelMapSegmentationPanel;
}

/** Opens the 4D series with a mask over each of its dimension groups, or one that all share. */
async function addMaskOf4DSeries(
  page: Page,
  { labelMapSegmentationPanel }: RightPanelPageObject,
  dimensionGroupScope: 'each' | 'all'
) {
  await visitRenderedStudy(page, STUDY_4D_UID, 'segmentation');
  /** Shows a dimension group, if one is given, and tells which one the pane shows. */
  const group = (next?: number) =>
    page.evaluate(next => {
      const { cornerstoneViewportService, viewportGridService } = (window as any).services;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(
        viewportGridService.getActiveViewportId()
      );
      if (next) {
        viewport.setViewState({ dimensionGroupNumber: next });
      }
      return viewport?.getViewReference?.()?.dimensionGroupNumber as number | undefined;
    }, next);
  const viewportId = await page.evaluate(() => {
    const { displaySetService, viewportGridService } = (window as any).services;
    const series = displaySetService
      .getActiveDisplaySets()
      .find((item: any) => item.Modality === 'MR' && /DWI/.test(item.SeriesDescription));
    const id = viewportGridService.getActiveViewportId();
    viewportGridService.open(id, series.displaySetInstanceUID);
    return id as string;
  });
  await expect.poll(group, { timeout: 30_000 }).toBe(1);
  await page.evaluate(
    dimensionGroupScope =>
      (window as any).commandsManager.run('createLabelmapForViewport', {
        options: { dimensionGroupScope },
      }),
    dimensionGroupScope
  );
  await expect(labelMapSegmentationPanel.panel.rows).toHaveCount(1);
  await waitForViewportsRendered(page);
  return { group, viewportId };
}

test.describe('strokes and AI masks', () => {
  test('are one timeline: stroke, prediction, Accept and another stroke, there and back', async ({
    page,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const { tools } = await addMask(page, rightPanelPageObject);
    const refusals = await recordRefusals(page);
    const viewport = await viewportPageObject.active;
    const model = await startMarkerModel(page, tools.markers);

    /** What the reader sees and what is stored. */
    const read = async () => {
      const { markers, preview } = await model.state();
      const { digest } = await getViewportCanvasStats({ page });
      return { voxels: await readMasks(page), markers, preview, digest };
    };
    const steps = [await read()];
    /** Waits for the cheap signals of a step. The masks and the canvas are read once after them. */
    const arrive = async (
      at: number,
      last: number,
      open: { markers: number; preview: boolean }
    ) => {
      await expect.poll(model.state, { message: `step ${at}` }).toMatchObject(open);
      await expectUndoRedoState({ mainToolbarPageObject, undo: at > 0, redo: at < last });
      await waitForViewportsRendered(page);
    };
    const next = async (open: { markers: number; preview: boolean }) => {
      await arrive(steps.length, steps.length, open);
      steps.push(await read());
      expect(steps.at(-1)).not.toEqual(steps.at(-2));
    };
    await expectUndoRedoState({ mainToolbarPageObject, undo: false, redo: false });

    await tools.brush.click();
    await storing(page, () => viewport.normalizedDragAt(LEFT_STROKE));
    await next({ markers: 0, preview: false });

    await tools.markers.click();
    await viewport.normalizedClickAt([MARKER]);
    await next({ markers: 1, preview: true });
    expect(steps[2].voxels, 'A prediction is not stored yet').toEqual(steps[1].voxels);

    await storing(page, () => page.keyboard.press('Enter'));
    await next({ markers: 0, preview: false });
    expect(steps[3].voxels).not.toEqual(steps[2].voxels);

    await tools.brush.click();
    await storing(page, () => viewport.normalizedDragAt(RIGHT_STROKE));
    await next({ markers: 0, preview: false });

    const last = steps.length - 1;
    const back = Array.from({ length: last }, (_, i) => last - 1 - i);
    const there = Array.from({ length: last }, (_, i) => i + 1);
    for (const [button, path] of [
      [mainToolbarPageObject.undo, back],
      [mainToolbarPageObject.redo, there],
    ] as const) {
      for (const at of path) {
        await button.click();
        const { markers, preview } = steps[at];
        await arrive(at, last, { markers, preview });
        // One read as a rule. The canvas can be one frame behind.
        await expect
          .poll(read, { message: `Expected step ${at}`, intervals: [500], timeout: 5_000 })
          .toEqual(steps[at]);
      }
    }
    expect((await model.state()).requests, 'Undo and Redo never ask the model').toBe(1);
    expect(await refusals.take()).toEqual([]);
  });

  test('of two masks stay apart when a result comes late, and share one timeline', async ({
    page,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const { tools } = await addMask(page, rightPanelPageObject);
    const refusals = await recordRefusals(page);
    const viewport = await viewportPageObject.active;
    const model = await startMarkerModel(page, tools.markers);

    await model.hold();
    await viewport.normalizedClickAt([MARKER]);
    await expect.poll(model.state).toEqual({ markers: 1, preview: true, requests: 1 });
    // Undo takes a waiting marker back, although nothing is stored yet.
    await expectUndoRedoState({ mainToolbarPageObject, undo: true, redo: false });

    const [first] = await page.evaluate(() =>
      (window as any).cornerstoneTools.segmentation.state
        .getSegmentations()
        .map((segmentation: any) => segmentation.segmentationId as string)
    );
    await page.evaluate(() => (window as any).commandsManager.run('createLabelmapForViewport', {}));
    await expect.poll(model.state).toEqual({ markers: 0, preview: false, requests: 1 });

    await tools.brush.click();
    await storing(page, () => viewport.normalizedDragAt(LEFT_STROKE));
    const [untouched, stroke] = await readMasks(page);
    expect(untouched).toEqual({});
    expect(Object.keys(stroke)).toHaveLength(1);

    await model.release();
    // Enter is for the selected mask, which has nothing open.
    await page.keyboard.press('Enter');
    expect(await model.state()).toEqual({ markers: 0, preview: false, requests: 1 });
    expect(await readMasks(page)).toEqual([{}, stroke]);

    await page.evaluate(id => {
      const { segmentationService, viewportGridService } = (window as any).services;
      segmentationService.setActiveSegmentation(viewportGridService.getActiveViewportId(), id);
    }, first);
    await expect.poll(model.state).toEqual({ markers: 1, preview: true, requests: 1 });
    await storing(page, () => page.keyboard.press('Enter'));
    const both = await readMasks(page);
    expect(Object.keys(both[0])).toHaveLength(1);
    expect(both[1]).toEqual(stroke);

    // The Accept, the result and the stroke, whichever mask they belong to.
    await mainToolbarPageObject.undo.click();
    await expect.poll(model.state).toEqual({ markers: 1, preview: true, requests: 1 });
    expect(await readMasks(page)).toEqual([{}, stroke]);
    await mainToolbarPageObject.undo.click();
    await expect.poll(model.state).toMatchObject({ markers: 0, preview: false });
    expect(await readMasks(page)).toEqual([{}, stroke]);
    await storing(page, () => mainToolbarPageObject.undo.click());
    expect(await readMasks(page)).toEqual([{}, {}]);
    await expectUndoRedoState({ mainToolbarPageObject, undo: false, redo: true });

    for (let step = 0; step < 3; step++) {
      await mainToolbarPageObject.redo.click();
    }
    await expectUndoRedoState({ mainToolbarPageObject, undo: true, redo: false });
    expect(await readMasks(page)).toEqual(both);
    expect((await model.state()).requests).toBe(1);
    expect(await refusals.take()).toEqual([]);
  });

  test('say why Enter is too early, and drop an answer that comes after Escape', async ({
    page,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const { tools } = await addMask(page, rightPanelPageObject);
    const refusals = await recordRefusals(page);
    const model = await startMarkerModel(page, tools.markers);

    await model.hold();
    await (await viewportPageObject.active).normalizedClickAt([MARKER]);
    await expect.poll(model.state).toEqual({ markers: 1, preview: true, requests: 1 });

    await page.keyboard.press('Enter');
    await expect.poll(refusals.take).toEqual(['maskPending']);
    expect(await model.state()).toEqual({ markers: 1, preview: true, requests: 1 });

    await page.keyboard.press('Escape');
    await expect.poll(model.state).toEqual({ markers: 0, preview: false, requests: 1 });
    await model.release();
    expect(await model.state()).toEqual({ markers: 0, preview: false, requests: 1 });
    expect(await readMasks(page)).toEqual([{}]);
    await expectUndoRedoState({ mainToolbarPageObject, undo: false, redo: false });
    expect(await refusals.take()).toEqual([]);
  });

  test('stay as they are after a right click and a double click on a marker', async ({
    page,
    DOMOverlayPageObject,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const { tools } = await addMask(page, rightPanelPageObject);
    const refusals = await recordRefusals(page);
    // With a second pane, a double click that reaches the viewport would enlarge the first.
    await mainToolbarPageObject.layoutSelection.grid(2, 1).click();
    await expect(viewportPageObject.getNthLocator(1)).toBeVisible();
    await waitForViewportsRendered(page);
    const viewport = await viewportPageObject.getById('default');
    const model = await startMarkerModel(page, tools.markers);
    await viewport.normalizedClickAt([MARKER]);
    const open = { markers: 1, preview: true, requests: 1 };
    await expect.poll(model.state).toEqual(open);

    await viewport.normalizedClickAt([MARKER], 'right');
    await page.waitForTimeout(DOUBLE_CLICK_MS);
    await expect(DOMOverlayPageObject.viewport.annotationContextMenu.delete.locator).toHaveCount(0);
    expect(await model.state()).toEqual(open);

    await viewport.normalizedDoubleClickAt(MARKER);
    await page.waitForTimeout(DOUBLE_CLICK_MS);
    await expect(viewportPageObject.getNthLocator(1)).toBeVisible();
    expect(await model.state()).toMatchObject({ markers: 1, preview: true });

    await mainToolbarPageObject.undo.click();
    await expect.poll(model.state).toMatchObject({ markers: 0, preview: false });
    await expectUndoRedoState({ mainToolbarPageObject, undo: false, redo: true });
    expect(await readMasks(page)).toEqual([{}]);
    expect(await refusals.take()).toEqual([]);
  });

  test('a hidden segment takes no stroke and a locked one stays, and the reader is told once', async ({
    page,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const { panel, tools } = await addMask(page, rightPanelPageObject);
    const refusals = await recordRefusals(page);
    const viewport = await viewportPageObject.active;
    await tools.brush.click();
    await panel.nthSegment(0).toggleVisibility();

    await viewport.normalizedDragAt(LEFT_STROKE);
    await expect.poll(refusals.take).toEqual(['hidden']);
    expect(await readMasks(page)).toEqual([{}]);
    await expectUndoRedoState({ mainToolbarPageObject, undo: false, redo: false });

    await panel.nthSegment(0).toggleVisibility();
    await storing(page, () => viewport.normalizedDragAt(LEFT_STROKE));
    expect(await paintedImages(page)).toBe(1);
    expect(await refusals.take()).toEqual([]);

    await panel.nthSegment(0).actions.toggleLock();
    await panel.nthSegment(0).actions.delete();
    await expect.poll(refusals.take).toEqual(['locked']);
    await expect(panel.rows).toHaveCount(1);
    expect(await paintedImages(page)).toBe(1);
  });
});

test.describe('interpolation', () => {
  test('is one step, is refused after another edit, and stops on Escape', async ({
    page,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const { interpolate, tools } = await addMask(page, rightPanelPageObject);
    const refusals = await recordRefusals(page);
    const viewport = await viewportPageObject.active;

    await tools.brush.click();
    await storing(page, () => viewport.normalizedDragAt(LEFT_STROKE));
    await scrollViewport(page, 'default', 2);
    await waitForViewportsRendered(page);
    await storing(page, () => viewport.normalizedDragAt(LEFT_STROKE));
    const drawn = await readMasks(page);
    expect(Object.keys(drawn[0])).toHaveLength(2);

    // The real worker, with the ITK pipeline that the viewer ships and no other server.
    const { origin } = new URL(page.url());
    const requested: string[] = [];
    await page.context().route(/morphological-contour-interpolation/, route => {
      const url = route.request().url();
      requested.push(url);
      return url.startsWith(`${origin}/`) ? route.continue() : route.abort();
    });
    await storing(page, () => interpolate.click());
    expect(requested.map(url => new URL(url).origin)).toEqual([origin, origin]);
    expect(await paintedImages(page)).toBe(3);
    await storing(page, () => mainToolbarPageObject.undo.click());
    expect(await readMasks(page)).toEqual(drawn);

    // An edit while it runs: the result no longer fits, and the edit stays.
    const interpolation = await holdWorkerTask(page, 'interpolateLabelmap');
    await interpolate.click();
    await expect.poll(interpolation.started).toBe(1);
    await storing(page, () => viewport.normalizedDragAt(RIGHT_STROKE));
    const edited = await readMasks(page);
    expect(edited).not.toEqual(drawn);
    expect(await refusals.take()).toEqual([]);
    await interpolation.release();
    await expect.poll(refusals.take).toEqual(['changedWhileRunning']);
    expect(await readMasks(page)).toEqual(edited);

    // Escape: no result, no step and nothing to tell.
    await interpolate.click();
    await expect.poll(interpolation.started).toBe(2);
    await page.keyboard.press('Escape');
    await interpolation.release();
    expect(await readMasks(page)).toEqual(edited);
    expect(await refusals.take()).toEqual([]);
    await storing(page, () => mainToolbarPageObject.undo.click());
    expect(await readMasks(page), 'Undo reaches the last stroke').toEqual(drawn);
  });
});

test.describe('a dimension group that changes while a worker runs', () => {
  for (const [scope, name] of [
    ['each', 'a mask over each group'],
    ['all', 'one mask that all groups share'],
  ] as const) {
    test(`leaves an interpolation of ${name} where it started`, async ({
      page,
      rightPanelPageObject,
      viewportPageObject,
    }) => {
      const { group, viewportId } = await addMaskOf4DSeries(page, rightPanelPageObject, scope);
      const { interpolate, tools } = rightPanelPageObject.labelMapSegmentationPanel;
      const refusals = await recordRefusals(page);
      const interpolation = await holdWorkerTask(page, 'interpolateLabelmap');
      const viewport = await viewportPageObject.active;

      await tools.brush.click();
      await storing(page, () => viewport.normalizedDragAt(LEFT_STROKE));
      await scrollViewport(page, viewportId, 2);
      await waitForViewportsRendered(page);
      await storing(page, () => viewport.normalizedDragAt(LEFT_STROKE));
      expect(await paintedImages(page)).toBe(2);

      await interpolate.click();
      await expect.poll(interpolation.started).toBe(1);
      expect(await group(2)).toBe(2);
      await waitForViewportsRendered(page);
      await interpolation.release();

      const groups = await page.evaluate(viewportId => {
        const { cornerstone, cornerstoneTools, services } = window as any;
        const { displaySetService, viewportGridService } = services;
        const series = displaySetService.getDisplaySetByUID(
          viewportGridService.get(viewportId).source
        );
        const [segmentation] = cornerstoneTools.segmentation.state.getSegmentations();
        return Object.values<any>(segmentation.representationData.Labelmap.labelmaps)
          .flatMap(layer => layer.imageIds)
          .map((id: string) => cornerstone.cache.getImage(id))
          .filter((image: any) => image?.voxelManager.getScalarData().some((v: number) => v > 0))
          .map((image: any) =>
            cornerstone.utilities.getImageDimensionGroup(series.imageIds, image.referencedImageId)
          );
      }, viewportId);
      expect(groups).toEqual([1, 1, 1]);
      expect(await group()).toBe(2);
      expect(await refusals.take()).toEqual([]);
    });
  }

  test('draws no bidirectional in the wrong group, and a scroll does not stop it', async ({
    page,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const { group, viewportId } = await addMaskOf4DSeries(page, rightPanelPageObject, 'each');
    const { segmentBidirectional, tools } = rightPanelPageObject.labelMapSegmentationPanel;
    const refusals = await recordRefusals(page);
    const search = await holdWorkerTask(page, 'getSegmentLargestBidirectionalInternal');
    const measured = () =>
      page.evaluate(() =>
        (window as any).cornerstoneTools.annotation.state
          .getAllAnnotations()
          .filter(({ metadata }: any) => metadata.toolName === 'SegmentBidirectional')
          .map(({ metadata }: any) => metadata.dimensionGroupNumber as number)
      );

    await tools.brush.click();
    const viewport = await viewportPageObject.active;
    await storing(page, () => viewport.normalizedDragAt(LEFT_STROKE));

    await segmentBidirectional.click();
    await expect.poll(search.started).toBe(1);
    expect(await group(2)).toBe(2);
    await search.release();
    await expect.poll(refusals.take).toEqual(['changedWhileRunning']);
    expect(await measured()).toEqual([]);

    expect(await group(1)).toBe(1);
    await waitForViewportsRendered(page);
    await segmentBidirectional.click();
    await expect.poll(search.started).toBe(2);
    await scrollViewport(page, viewportId, 1);
    await search.release();
    await expect.poll(measured).toEqual([1]);
    expect(await refusals.take()).toEqual([]);
  });
});

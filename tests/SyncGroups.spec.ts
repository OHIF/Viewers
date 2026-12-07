import type { Page } from '@playwright/test';

import {
  expect,
  getSettledViewportCanvasStats,
  readWhenSettled,
  test,
  visitStudy,
  waitForRenderCycleForAction,
  waitForViewportNotBlank,
} from './utils';
import { expectViewportChanged } from './utils/assertions';

// The slice position link (Image Slice Sync) has its own spec, ImageSliceSync.spec.ts.

async function switchLayout(page: Page, selectLayout: () => Promise<void>) {
  await waitForRenderCycleForAction(page, selectLayout, {
    needsRenderTimeout: 20000,
    renderedTimeout: 60000,
  });
}

// The first image of a series can take long to arrive while other tests load volumes.
const SERIES_LOAD = { timeout: 30_000 };

test.beforeEach(async ({ page, leftPanelPageObject, viewportPageObject }) => {
  const studyInstanceUID = '1.3.6.1.4.1.25403.345050719074.3824.20170125095438.5';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);

  // Load a fixed series, so the tests do not depend on which series opens first.
  await leftPanelPageObject.loadSeriesByDescription('Body 3.0 CE');
  const { overlayText } = await viewportPageObject.active;
  await expect(overlayText.bottomRight.instanceNumber).toContainText('(1/120)', SERIES_LOAD);
  await waitForViewportNotBlank({ page, ...SERIES_LOAD });
});

test('zooms and pans every Frame View pane together', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.frameView.click());
  await expect(viewportPageObject.panes).toHaveCount(16);

  // The dragged pane, and two panes on other rows and columns of the 4x4 grid.
  const draggedId = 'custom_R0_C0';
  const viewportIds = [draggedId, 'custom_R1_C1', 'custom_R3_C3'];
  const draggedPane = await viewportPageObject.getById(draggedId);
  const readImages = async () => {
    const images = [];
    for (const viewportId of viewportIds) {
      images.push(await getSettledViewportCanvasStats({ page, viewportId }));
    }
    return images;
  };
  const expectEveryImageChanged = async (before: Awaited<ReturnType<typeof readImages>>) => {
    for (const [i, viewportId] of viewportIds.entries()) {
      await expectViewportChanged({ page, viewportId, before: before[i] });
    }
  };

  const initialImages = await readImages();
  await mainToolbarPageObject.zoomTool.click();
  await draggedPane.normalizedDragAt({ start: { x: 0.5, y: 0.4 }, end: { x: 0.5, y: 0.5 } });

  const zoomText = draggedPane.overlayText.bottomLeft.zoom;
  await expect(zoomText).toBeVisible();
  const zoom = await readWhenSettled({
    read: () => zoomText.textContent(),
    message: 'Expected the zoom text to settle after the drag',
  });
  expect(zoom).not.toBe('Zoom:1.00x');
  for (const pane of await viewportPageObject.getAll()) {
    await expect(pane.overlayText.bottomLeft.zoom).toHaveText(zoom);
  }
  await expectEveryImageChanged(initialImages);

  const zoomedImages = await readImages();
  await mainToolbarPageObject.panTool.click();
  await draggedPane.normalizedDragAt({ start: { x: 0.5, y: 0.5 }, end: { x: 0.8, y: 0.5 } });
  await expectEveryImageChanged(zoomedImages);
});

test('changes the window level of the three MPR panes together', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
  await expect(viewportPageObject.panes).toHaveCount(3);

  const axial = await viewportPageObject.getById('mpr-axial');
  const sagittal = await viewportPageObject.getById('mpr-sagittal');
  const coronal = await viewportPageObject.getById('mpr-coronal');
  const axialWindowLevel = axial.overlayText.bottomLeft.windowLevel;
  for (const pane of [axial, sagittal, coronal]) {
    await expect(pane.overlayText.bottomLeft.windowLevel).toHaveText('W:400L:40');
  }
  const initialSagittal = await getSettledViewportCanvasStats({ page, viewportId: 'mpr-sagittal' });
  const initialCoronal = await getSettledViewportCanvasStats({ page, viewportId: 'mpr-coronal' });

  // Window Level is the default tool, so a drag changes the window.
  await axial.normalizedDragAt({ start: { x: 0.5, y: 0.5 }, end: { x: 0.7, y: 0.3 } });
  await expect(axialWindowLevel).not.toHaveText('W:400L:40');
  const draggedWindowLevel = await readWhenSettled({
    read: () => axialWindowLevel.textContent(),
    message: 'Expected the window level text to settle after the drag',
  });

  await expect(sagittal.overlayText.bottomLeft.windowLevel).toHaveText(draggedWindowLevel);
  await expect(coronal.overlayText.bottomLeft.windowLevel).toHaveText(draggedWindowLevel);
  await expectViewportChanged({ page, viewportId: 'mpr-sagittal', before: initialSagittal });
  await expectViewportChanged({ page, viewportId: 'mpr-coronal', before: initialCoronal });
});

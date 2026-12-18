import {
  expect,
  getSettledViewportCanvasStats,
  loadSeriesAndWaitForFirstImage,
  readWhenSettled,
  switchLayout,
  test,
  visitStudy,
} from './utils';
import { expectViewportChanged } from './utils/assertions';

const INITIAL_WINDOW_LEVEL = { windowWidth: 400, windowCenter: 40 };

// The pane the test drags in, and two panes on other rows and columns of the 4x4 Frame View.
const DRAGGED_PANE = 'custom_R0_C0';
const SAMPLED_PANES = [DRAGGED_PANE, 'custom_R1_C1', 'custom_R3_C3'];

test.beforeEach(async ({ page, leftPanelPageObject, viewportPageObject }) => {
  const studyInstanceUID = '1.3.6.1.4.1.25403.345050719074.3824.20170125095438.5';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);

  // Load a fixed series, so the tests do not depend on which series opens first.
  await loadSeriesAndWaitForFirstImage({
    page,
    leftPanelPageObject,
    viewportPageObject,
    description: 'Body 3.0 CE',
    sliceCount: 120,
  });
});

test('zooms and pans every Frame View pane together', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await switchLayout(page, () => mainToolbarPageObject.layoutSelection.frameView.click());
  await expect(viewportPageObject.panes).toHaveCount(16);
  const panes = await viewportPageObject.getAll();
  const draggedPane = await viewportPageObject.getById(DRAGGED_PANE);

  // The zoom text shows once a pane is zoomed.
  for (const pane of panes) {
    await expect(pane.overlayText.bottomLeft.zoom).toBeHidden();
  }
  const initialImages = [];
  for (const viewportId of SAMPLED_PANES) {
    initialImages.push(await getSettledViewportCanvasStats({ page, viewportId }));
  }

  await mainToolbarPageObject.zoomTool.click();
  await draggedPane.normalizedDragAt({ start: { x: 0.5, y: 0.4 }, end: { x: 0.5, y: 0.5 } });

  const zoom = await readWhenSettled({
    read: () => draggedPane.getCornerstoneZoom(),
    message: 'Expected the zoom of the dragged pane to settle after the drag',
  });
  expect(zoom, 'Expected the drag to zoom in').toBeGreaterThan(1.1);
  // Every pane holds the zoom of the dragged pane, and shows it.
  for (const pane of panes) {
    await expect.poll(() => pane.getCornerstoneZoom()).toBeCloseTo(zoom, 3);
    await expect(pane.overlayText.bottomLeft.zoom).toHaveText(`Zoom:${zoom.toFixed(2)}x`);
  }
  for (const [i, viewportId] of SAMPLED_PANES.entries()) {
    await expectViewportChanged({ page, viewportId, before: initialImages[i] });
  }

  const zoomedImages = [];
  for (const viewportId of SAMPLED_PANES) {
    zoomedImages.push(await getSettledViewportCanvasStats({ page, viewportId }));
  }
  const [panXBeforeDrag] = await draggedPane.getCornerstonePan();
  await mainToolbarPageObject.panTool.click();
  await draggedPane.normalizedDragAt({ start: { x: 0.5, y: 0.5 }, end: { x: 0.8, y: 0.5 } });

  const [panX, panY] = await readWhenSettled({
    read: () => draggedPane.getCornerstonePan(),
    message: 'Expected the pan of the dragged pane to settle after the drag',
  });
  expect(panX - panXBeforeDrag, 'Expected the drag to pan right').toBeGreaterThan(20);
  // Every pane holds the pan of the dragged pane. Cornerstone skips pan changes under a pixel.
  for (const pane of panes) {
    const panDistance = async () => {
      const [x, y] = await pane.getCornerstonePan();
      return Math.hypot(x - panX, y - panY);
    };
    await expect.poll(panDistance).toBeLessThan(2);
  }
  // The pan moved the image of each sampled pane, and left the zoom alone.
  for (const [i, viewportId] of SAMPLED_PANES.entries()) {
    await expectViewportChanged({ page, viewportId, before: zoomedImages[i] });
  }
  for (const pane of panes) {
    await expect.poll(() => pane.getCornerstoneZoom()).toBeCloseTo(zoom, 3);
  }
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
  const panes = [axial, sagittal, coronal];
  for (const pane of panes) {
    await expect.poll(() => pane.getCornerstoneWindowLevel()).toEqual(INITIAL_WINDOW_LEVEL);
    await expect(pane.overlayText.bottomLeft.windowLevel).toHaveText('W:400L:40');
  }
  const initialSagittal = await getSettledViewportCanvasStats({ page, viewportId: 'mpr-sagittal' });
  const initialCoronal = await getSettledViewportCanvasStats({ page, viewportId: 'mpr-coronal' });

  // Window Level is the default tool, so a drag changes the window.
  await axial.normalizedDragAt({ start: { x: 0.5, y: 0.5 }, end: { x: 0.7, y: 0.3 } });
  await expect.poll(() => axial.getCornerstoneWindowLevel()).not.toEqual(INITIAL_WINDOW_LEVEL);
  const draggedWindowLevel = await readWhenSettled({
    read: () => axial.getCornerstoneWindowLevel(),
    message: 'Expected the window level of the axial pane to settle after the drag',
  });

  // Every pane holds the window level of the dragged pane, and shows it.
  const { windowWidth, windowCenter } = draggedWindowLevel;
  const windowLevelText = `W:${windowWidth.toFixed(0)}L:${windowCenter.toFixed(0)}`;
  for (const pane of panes) {
    await expect.poll(() => pane.getCornerstoneWindowLevel()).toEqual(draggedWindowLevel);
    await expect(pane.overlayText.bottomLeft.windowLevel).toHaveText(windowLevelText);
  }
  await expectViewportChanged({ page, viewportId: 'mpr-sagittal', before: initialSagittal });
  await expectViewportChanged({ page, viewportId: 'mpr-coronal', before: initialCoronal });
});

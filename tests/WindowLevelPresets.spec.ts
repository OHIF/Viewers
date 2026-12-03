import {
  expect,
  getViewportCanvasStats,
  readWhenSettled,
  test,
  visitStudy,
  waitForViewportNotBlank,
} from './utils';
import { expectViewportChanged, expectViewportUnchanged } from './utils/assertions';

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
  await expect(overlayText.bottomLeft.windowLevel).toHaveText('W:400L:40');
  await waitForViewportNotBlank({ page, ...SERIES_LOAD });
});

test('applies a window level preset, and one click opens the menu again', async ({
  page,
  viewportPageObject,
}) => {
  const viewport = await viewportPageObject.active;
  const windowLevelText = viewport.overlayText.bottomLeft.windowLevel;
  const windowLevelMenu = viewport.overlayMenu.windowLevel;
  const softTissueImage = await getViewportCanvasStats({ page });

  await windowLevelMenu.click();
  await windowLevelMenu.selectPreset('Lung');

  await expect(windowLevelText).toHaveText('W:1500L:-600');
  await expect(windowLevelMenu.menu).toBeHidden();
  await expectViewportChanged({ page, before: softTissueImage });
  const lungImage = await getViewportCanvasStats({ page });

  await windowLevelMenu.click();
  await expect(windowLevelMenu.menu).toBeVisible();
  await windowLevelMenu.selectPreset('Bone');

  await expect(windowLevelText).toHaveText('W:2500L:480');
  await expectViewportChanged({ page, before: lungImage });
});

test('keeps a dragged window level while scrolling through the series', async ({
  page,
  viewportPageObject,
}) => {
  const viewport = await viewportPageObject.active;
  const windowLevelText = viewport.overlayText.bottomLeft.windowLevel;
  const instanceNumberText = viewport.overlayText.bottomRight.instanceNumber;

  // Window Level is the default tool, so a drag changes the window.
  await viewport.normalizedDragAt({ start: { x: 0.5, y: 0.5 }, end: { x: 0.65, y: 0.35 } });
  await expect(windowLevelText).not.toHaveText('W:400L:40');
  const draggedWindowLevel = await readWhenSettled({
    read: () => windowLevelText.textContent(),
    message: 'Expected the window level text to settle after the drag',
  });
  const draggedImage = await getViewportCanvasStats({ page });

  await viewport.sliceNavigation.scrollBy(10);
  await expect(instanceNumberText).toContainText('(11/120)');
  await expect(windowLevelText).toHaveText(draggedWindowLevel);

  await viewport.sliceNavigation.scrollBy(-10);
  await expect(instanceNumberText).toContainText('(1/120)');
  await expect(windowLevelText).toHaveText(draggedWindowLevel);
  await expectViewportUnchanged({ page, before: draggedImage });
});

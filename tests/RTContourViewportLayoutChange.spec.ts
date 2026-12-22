import { expect, test, visitStudy, getSvgAttribute, waitForRenderCycleForAction } from './utils';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.12201.1091.126683095609223531686845324113579088978';
  const mode = 'segmentation';
  await visitStudy(page, studyInstanceUID, mode, 2000);
});
test('should keep RT contours correctly positioned after maximizing and restoring the viewport', async ({
  page,
  viewportPageObject,
  leftPanelPageObject,
  DOMOverlayPageObject,
}) => {
  await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');

  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  await expect(badge.locator).toContainText('RTSTRUCT · Read only', { timeout: 30000 });
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);

  const initialSvgPath = await getSvgAttribute({
    viewportPageObject,
    svgInnerElement: 'path',
    attributeName: 'd',
  });

  expect(initialSvgPath).not.toBeNull();
  const activeViewport = await viewportPageObject.active;
  // A layout change rebuilds the viewports before they render, which takes
  // longer than an action in place, most of all on a loaded machine.
  const layoutChangeRender = { needsRenderTimeout: 20_000, renderedTimeout: 30_000 };

  // First double-click: maximize viewport to one-up layout
  await waitForRenderCycleForAction(page, () => activeViewport.pane.dblclick(), layoutChangeRender);

  // Second double-click: restore to the original multi-viewport layout
  await waitForRenderCycleForAction(page, () => activeViewport.pane.dblclick(), layoutChangeRender);

  const restoredSvgPath = await getSvgAttribute({
    viewportPageObject,
    svgInnerElement: 'path',
    attributeName: 'd',
  });
  expect(restoredSvgPath).not.toBeNull();
  expect(restoredSvgPath).toBe(initialSvgPath);
});

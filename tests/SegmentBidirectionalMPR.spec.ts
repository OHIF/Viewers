import type { Page } from '@playwright/test';

import {
  expect,
  test,
  visitStudy,
  waitForRenderCycleForAction,
  waitForViewportsRendered,
} from './utils';
import type { IViewportPageObject } from './pages/ViewportPageObject';
import { recordNotifications } from './utils/recordNotifications';

// An axial CT with a SEG of 13 segments (OHIF issue #6375).
const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';

const switchLayout = (page: Page, selectLayout: () => Promise<void>) =>
  waitForRenderCycleForAction(page, selectLayout, {
    needsRenderTimeout: 20_000,
    renderedTimeout: 60_000,
  });

/** The planes that the orientation menu of a viewport has a check mark at. It opens and closes it. */
async function checkedPlanes(page: Page, viewport: IViewportPageObject) {
  await viewport.pane.hover();
  await viewport.overlayMenu.orientation.click();
  const option = (plane: string) => page.getByTestId(`orientationMenu-${plane}`);
  await expect(option('axial')).toBeVisible();
  const checked: string[] = [];
  for (const plane of ['axial', 'sagittal', 'coronal', 'acquisition', 'reformat']) {
    if (await option(plane).locator('svg').count()) {
      checked.push(plane);
    }
  }
  await page.keyboard.press('Escape');
  await expect(option('axial')).toBeHidden();
  return checked;
}

/** The viewport draws both axes, on an axial image that is not turned, and its menu says so. */
async function expectShownOnAxialImage(page: Page, viewport: IViewportPageObject) {
  await expect(viewport.bidirectionalAxes).toHaveCount(2);
  await expect(viewport.orientationMarkers.topMid).toHaveText('A');
  await expect(viewport.orientationMarkers.leftMid).toHaveText('R');
  const planes = await checkedPlanes(page, viewport);
  expect(planes).toHaveLength(1);
  // The images of this CT are axial.
  expect(['axial', 'acquisition']).toContain(planes[0]);
}

test.beforeEach(
  async ({ page, DOMOverlayPageObject, leftPanelPageObject, rightPanelPageObject }) => {
    await visitStudy(page, STUDY_UID, 'segmentation', 2000);
    await leftPanelPageObject.loadSeriesByModality('SEG');
    const badge = DOMOverlayPageObject.viewport.openedBadge('default');
    await expect(badge.locator).toContainText('SEG · Read only', { timeout: 30_000 });
    await badge.load.click();
    await expect(badge.locator).toHaveCount(0);
    await expect(rightPanelPageObject.labelMapSegmentationPanel.panel.rows).toHaveCount(13);
    await waitForViewportsRendered(page);
  }
);

for (const plane of ['sagittal', 'coronal']) {
  test(`shows the largest bidirectional that was computed from the ${plane} viewport of an MPR`, async ({
    page,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const { stats } = rightPanelPageObject.labelMapSegmentationPanel.panel.segmentByText('Liver');
    const notifications = await recordNotifications(page);
    await switchLayout(page, () => mainToolbarPageObject.layoutSelection.MPR.click());
    await expect(viewportPageObject.panes).toHaveCount(3);
    await waitForViewportsRendered(page);
    const axial = await viewportPageObject.getById('mpr-axial');
    const asked = await viewportPageObject.getById(`mpr-${plane}`);
    const planeBefore = await checkedPlanes(page, asked);

    // A plain click makes the viewport the active one.
    await asked.normalizedClickAt([{ x: 0.5, y: 0.3 }]);
    await expect(asked.pane).toHaveAttribute('data-is-active', 'true');
    await stats.bidirectional.compute();

    // The axial viewport goes to the measurement and draws it. The others keep their plane.
    await expect(axial.bidirectionalAxes).toHaveCount(2, { timeout: 60_000 });
    await stats.close();
    await expectShownOnAxialImage(page, axial);
    await expect(asked.bidirectionalAxes).toHaveCount(0);
    expect(await checkedPlanes(page, asked)).toEqual(planeBefore);
    expect((await notifications.read()).filter(({ type }) => type === 'error')).toEqual([]);

    // One viewport. The jump of the card shows the measurement there, in its own plane.
    await switchLayout(page, () => mainToolbarPageObject.layoutSelection.grid(1, 1).click());
    await expect(viewportPageObject.panes).toHaveCount(1);
    await waitForViewportsRendered(page);
    await stats.bidirectional.jumpTo();
    await stats.close();
    await expectShownOnAxialImage(page, await viewportPageObject.active);
  });
}

test('turns a single sagittal viewport to the measurement, and its orientation menu with it', async ({
  page,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const { stats } = rightPanelPageObject.labelMapSegmentationPanel.panel.segmentByText('Liver');
  const viewport = await viewportPageObject.active;
  await viewport.pane.hover();
  await viewport.overlayMenu.orientation.click();
  await switchLayout(page, () => page.getByTestId('orientationMenu-sagittal').click());
  expect(await checkedPlanes(page, viewport)).toEqual(['sagittal']);

  await stats.bidirectional.compute();
  await expect(viewport.bidirectionalAxes).toHaveCount(2, { timeout: 60_000 });
  await stats.close();
  await expectShownOnAxialImage(page, viewport);
});

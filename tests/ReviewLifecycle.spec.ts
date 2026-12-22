import type { Page } from '@playwright/test';

import {
  addLengthMeasurement,
  expect,
  getViewportCanvasStats,
  scrollViewport,
  simulateNormalizedDragOnElement,
  test,
  visitRenderedStudy,
  waitForViewportsRendered,
} from './utils';
import {
  blocksUnload,
  checkPaint,
  getColoredPixelRatio,
  getPaneFindings,
  getPaneIds,
  getPaneView,
  getStoredSegmentationIds,
  setPaneZoom,
  type PaneAnnotation,
} from './utils/findings';
import type { IViewportPageObject } from './pages/ViewportPageObject';

/** A phantom with two CTs, a PET, a SEG and an RTSTRUCT in each of two frames of reference. */
const PHANTOM_STUDY_UID = '1.3.6.1.4.1.12201.1091.126683095609223531686845324113579088978';
const SR_STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.7695.4007.324475281161490036195179843543';

const FINDINGS = {
  SEG: 'Segmentation FOR2',
  RTSTRUCT: 'FoR 2 RTstruct',
};

/** Each mode with the tab of its measurement panel. The Basic Viewer tracks measurements. */
const MEASUREMENT_TABS = {
  viewer: 'trackedMeasurements-btn',
  segmentation: 'panelMeasurement-btn',
};

type W = { services: AppTypes.Services };

const seriesUID = (page: Page, description: string) =>
  page.evaluate(
    text =>
      (window as unknown as W).services.displaySetService
        .getActiveDisplaySets()
        .find(row => row.SeriesDescription === text)?.displaySetInstanceUID,
    description
  );

/** Shows a series in each pane of a 1x2 grid, and activates the first. */
async function showSideBySide(page: Page, left: string, right: string) {
  const ids = await getPaneIds(page);
  expect(ids).toHaveLength(2);
  await page.evaluate(
    async ({ ids, series }) => {
      const { viewportGridService: grid } = (window as unknown as W).services;
      for (const [index, viewportId] of ids.entries()) {
        await grid.open(viewportId, series[index]);
      }
      grid.setActiveViewportId(ids[0]);
    },
    { ids, series: [left, right] }
  );
  await waitForViewportsRendered(page);
  return ids;
}

/** What the reader sees of findings in a pane. */
async function drawn(page: Page, viewportId: string) {
  const pane = await getPaneFindings(page, viewportId);
  return [...pane.segmentations, ...pane.annotations]
    .filter(row => row.wouldDraw)
    .map(row => ({
      collectionId: row.collectionId,
      mode: row.mode,
      readOnly: row.readOnly,
      ...('toolName' in row && { toolName: row.toolName }),
    }));
}

/** The outline of a measurement in the SVG of a pane. It is there only while its tool draws it. */
const outlineOf = (pane: IViewportPageObject, { annotationUID }: PaneAnnotation) =>
  pane.svg().locator(`[data-id^="${annotationUID}"]`);

for (const [modality, description] of Object.entries(FINDINGS)) {
  for (const mode of ['viewer', 'segmentation']) {
    test(`a ${modality} is reviewed in its own pane, closed and loaded in ${mode} mode`, async ({
      page,
      DOMOverlayPageObject,
      leftPanelPageObject,
      mainToolbarPageObject,
      rightPanelPageObject,
    }) => {
      await visitRenderedStudy(page, PHANTOM_STUDY_UID, mode);
      await mainToolbarPageObject.layoutSelection.grid(2, 1).click();
      await expect.poll(() => getPaneIds(page)).toHaveLength(2);
      const other = await seriesUID(page, 'CT Std (FoR 1)');
      const images = await seriesUID(page, 'CT Std (FoR 2)');
      const pet = await seriesUID(page, 'AC256 (FoR 2)');
      const findings = await seriesUID(page, description);
      const [left, right] = await showSideBySide(page, other, pet);
      // The reader is somewhere in the series of the pane.
      await scrollViewport(page, left, 9);
      await setPaneZoom(page, left, 2);
      await waitForViewportsRendered(page);
      const before = await getPaneView(page, left);
      const beside = await getPaneView(page, right);

      await leftPanelPageObject.loadSeriesByDescription(description);
      const badge = DOMOverlayPageObject.viewport.openedBadge(left);
      await expect(badge.locator).toContainText(`${modality} · Read only`, { timeout: 30_000 });
      await expect(badge.load.button).toBeVisible();
      await expect(badge.close.button).toBeVisible();
      await waitForViewportsRendered(page);
      const stored = [{ collectionId: findings, mode: 'view', readOnly: true }];
      await expect.poll(() => drawn(page, left)).toEqual(stored);
      expect((await getPaneFindings(page, left)).sourceDisplaySetUID).toBe(images);
      // The PET is in the frame of reference of the findings. It did not open them.
      expect(await drawn(page, right)).toEqual([]);
      await expect(DOMOverlayPageObject.viewport.openedBadge(right).locator).toHaveCount(0);

      // Close, from the keyboard, returns the series and the view that the pane had.
      await badge.close.button.focus();
      await page.keyboard.press('Enter');
      await expect(badge.locator).toHaveCount(0);
      await expect
        .poll(async () => (await getPaneFindings(page, left)).sourceDisplaySetUID)
        .toBe(other);
      await waitForViewportsRendered(page);
      await expect.poll(() => getPaneView(page, left)).toEqual(before);
      expect(await drawn(page, left)).toEqual([]);
      expect(await getPaneView(page, right)).toEqual(beside);

      // Opened again and loaded, the findings are ordinary findings of both panes.
      await leftPanelPageObject.loadSeriesByDescription(description);
      await expect(badge.locator).toBeVisible();
      await badge.load.click();
      await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(0);
      const editable = mode === 'segmentation';
      expect(await getStoredSegmentationIds(page)).toEqual([findings]);
      const loaded = editable
        ? [{ collectionId: findings, mode: 'edit', readOnly: false }]
        : stored;
      await expect.poll(() => drawn(page, left)).toEqual(loaded);
      await expect.poll(() => drawn(page, right)).toEqual(loaded);
      expect((await getPaneFindings(page, left)).sourceDisplaySetUID).toBe(images);
      const action = modality === 'SEG' ? 'paint' : 'addContour';
      const permissions = await Promise.all(
        [left, right].map(viewportId =>
          checkPaint(page, { viewportId, segmentationId: findings, action })
        )
      );
      expect(
        permissions.map(result => result.allowed),
        `${findings} on CT and PET in ${mode}`
      ).toEqual([editable, editable]);
      const status = rightPanelPageObject.segmentationPanelStatus;
      if (editable) {
        await expect(status.readOnly).toHaveCount(0);
        await expect(status.saveState).toHaveCount(0);
      }
      await expect(status.load.button).toHaveCount(0);
    });
  }
}

test('Load draws the liver SEG on both reconstructions at slice 41', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await visitRenderedStudy(
    page,
    '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785'
  );
  await mainToolbarPageObject.layoutSelection.grid(2, 1).click();
  await expect.poll(() => getPaneIds(page)).toHaveLength(2);
  const source = await seriesUID(page, 'Recon 3: LIVER 3 PHASE (AP)');
  const peer = await seriesUID(page, 'Recon 2: LIVER 3 PHASE (AP)');
  const [left, right] = await showSideBySide(page, source, peer);
  await leftPanelPageObject.loadSeriesByDescription('Segmentation');
  const badge = DOMOverlayPageObject.viewport.openedBadge(left);
  await expect(badge.load.button).toBeVisible({ timeout: 30_000 });
  for (const id of [left, right]) {
    await (await viewportPageObject.getById(id)).sliceNavigation.toSlice(40);
  }
  await expect.poll(() => getColoredPixelRatio(page, left)).toBeGreaterThan(0.01);
  expect(await drawn(page, right)).toEqual([]);
  expect(await getColoredPixelRatio(page, right)).toBe(0);

  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  // Membership alone used to pass even while the second canvas was grayscale.
  for (const id of [left, right]) {
    await expect.poll(() => getColoredPixelRatio(page, id)).toBeGreaterThan(0.01);
    expect((await getPaneView(page, id)).sliceIndex).toBe(40);
  }
  expect((await getPaneFindings(page, right)).sourceDisplaySetUID).toBe(peer);

  // The slices of PRE LIVER are four times as far apart: image 41 of the reconstructions is at
  // its image 11. The mask shows there, by position, and not on its image 1.
  const coarse = await seriesUID(page, 'PRE LIVER');
  await page.evaluate(
    async ({ id, series }) => {
      const { viewportGridService: grid } = (window as unknown as W).services;
      await grid.open(id, series);
      grid.setActiveViewportId(id);
    },
    { id: right, series: coarse }
  );
  await viewportPageObject.waitForActiveDisplaySet();
  expect((await getPaneFindings(page, right)).sourceDisplaySetUID).toBe(coarse);
  const { sliceNavigation } = await viewportPageObject.getById(right);
  await sliceNavigation.toSlice(10);
  await expect.poll(() => getColoredPixelRatio(page, right)).toBeGreaterThan(0.01);
  await sliceNavigation.toSlice(0);
  await expect.poll(() => getColoredPixelRatio(page, right)).toBe(0);
  const { nonBlackRatio } = await getViewportCanvasStats({ page, viewportId: right });
  expect(nonBlackRatio).toBeGreaterThan(0.05);
  expect((await getPaneView(page, left)).sliceIndex).toBe(40);
  expect(await getColoredPixelRatio(page, left)).toBeGreaterThan(0.01);
});

test('Load tracks the same SR finding on CT and PET immediately and across focus changes', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await visitRenderedStudy(
    page,
    '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463'
  );
  await mainToolbarPageObject.layoutSelection.grid(2, 1).click();
  await expect.poll(() => getPaneIds(page)).toHaveLength(2);
  const ct = await seriesUID(page, 'CT IMAGES');
  const pet = await seriesUID(page, 'PET AC');
  const [left, right] = await showSideBySide(page, ct, pet);
  const ctPane = await viewportPageObject.getById(left);
  const petPane = await viewportPageObject.getById(right);
  await petPane.sliceNavigation.toSlice(66);
  await rightPanelPageObject.toggle();
  await rightPanelPageObject.measurementsPanel.select();
  await leftPanelPageObject.loadSeriesByDescription('CT SR');
  const badge = DOMOverlayPageObject.viewport.openedBadge(left);
  await expect(badge.load.button).toBeVisible({ timeout: 30_000 });
  await expect(ctPane.bidirectionalAxes).toHaveCount(2);
  await expect(petPane.bidirectionalAxes).toHaveCount(0);
  expect(await drawn(page, right)).toEqual([]);
  const [before] = (await getPaneFindings(page, left)).annotations;
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  const rows = rightPanelPageObject.measurementsPanel.panel.rows;
  const tracked = async () => {
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Label');
    for (const pane of [ctPane, petPane]) {
      await expect(pane.bidirectionalAxes).toHaveCount(2);
      await expect(pane.bidirectionalAxes.first()).not.toHaveAttribute('stroke-dasharray', '4,4');
    }
  };
  await tracked();
  await expect(page.getByTestId('save-measurements')).toBeVisible();
  const [finding] = (await getPaneFindings(page, left)).annotations;
  expect(finding).toMatchObject({
    collectionId: before.collectionId,
    annotationUID: before.annotationUID,
    wouldDraw: true,
    readOnly: false,
  });
  const inPet = await getPaneFindings(page, right);
  expect(inPet.sourceDisplaySetUID).toBe(pet);
  expect(inPet.annotations).toEqual([
    expect.objectContaining({
      annotationUID: finding.annotationUID,
      wouldDraw: true,
    }),
  ]);
  await page.evaluate(
    id => (window as unknown as W).services.viewportGridService.setActiveViewportId(id),
    right
  );
  await expect(page.getByTestId('save-measurements')).toHaveCount(0);
  await expect(petPane.navigationArrows.next.button).toBeVisible();
  await tracked();
  await petPane.sliceNavigation.scrollBy(1);
  await expect(petPane.bidirectionalAxes).toHaveCount(0);
  await expect(ctPane.bidirectionalAxes).toHaveCount(2);
  await expect(rows).toHaveCount(1);
  // Clicking a shared finding should navigate the active series by position.
  // The stored image ID belongs to CT and cannot select a PET slice.
  await rightPanelPageObject.measurementsPanel.panel.nthMeasurement(0).click();
  await tracked();
  expect((await getPaneFindings(page, right)).sourceDisplaySetUID).toBe(pet);
  expect((await getPaneView(page, right)).sliceIndex).toBe(66);
});

test('RTSTRUCT review controls leave the top orientation marker clear in narrow panes', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await visitRenderedStudy(page, PHANTOM_STUDY_UID);
  await mainToolbarPageObject.layoutSelection.grid(2, 1).click();
  await expect.poll(() => getPaneIds(page)).toHaveLength(2);
  const [left] = await getPaneIds(page);
  await leftPanelPageObject.loadSeriesByDescription(FINDINGS.RTSTRUCT);
  const badge = DOMOverlayPageObject.viewport.openedBadge(left);
  await expect(badge.locator).toBeVisible({ timeout: 30_000 });
  const marker = (await viewportPageObject.getById(left)).orientationMarkers.topMid;

  for (const width of [1500, 1290, 900]) {
    await page.setViewportSize({ width, height: 820 });
    await waitForViewportsRendered(page);
    await expect(marker).toBeVisible();
    await expect(badge.locator).toHaveAccessibleName('RTSTRUCT · Read only');
    await expect(badge.locator).toBeInViewport({ ratio: 1 });
    await expect(badge.load.button).toBeVisible();
    await expect(badge.close.button).toBeVisible();
    const label = (await marker.boundingBox())!;
    const controls = (await badge.locator.boundingBox())!;
    const leftGap = label.x - (controls.x + controls.width);
    const rightGap = controls.x - (label.x + label.width);
    expect(Math.max(leftGap, rightGap)).toBeGreaterThan(0);
  }
  await badge.close.click();
  await expect(badge.locator).toHaveCount(0);
});

for (const [mode, measurementTab] of Object.entries(MEASUREMENT_TABS)) {
  test(`a report opens in one viewport, closes to its previous slice and loads in ${mode}`, async ({
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    await visitRenderedStudy(page, SR_STUDY_UID, mode);
    if (mode === 'viewer') {
      await rightPanelPageObject.toggle();
    } else {
      // The mode starts on its segmentation tools. The measurements are one tab away.
      const { addSegmentationButton } = rightPanelPageObject.labelMapSegmentationPanel;
      await expect(addSegmentationButton.button).toBeVisible();
    }
    await page.getByTestId(measurementTab).click();
    const rows = page.locator('[data-cy^="measurement-table-row-"]');
    const save = page.getByTestId('save-measurements');
    await mainToolbarPageObject.layoutSelection.grid(2, 1).click();
    await expect.poll(() => getPaneIds(page)).toHaveLength(2);
    const images = await seriesUID(page, '5MM HELICAL');
    const [left, right] = await showSideBySide(page, images, images);
    const leftPane = await viewportPageObject.getById(left);
    const rightPane = await viewportPageObject.getById(right);
    await scrollViewport(page, left, 3);
    await waitForViewportsRendered(page);
    const before = await getPaneView(page, left);
    const beside = await getPaneView(page, right);

    await leftPanelPageObject.loadSeriesByModality('SR');
    const badge = DOMOverlayPageObject.viewport.openedBadge(left);
    await expect(badge.locator).toContainText('SR · Read only', { timeout: 30_000 });
    await waitForViewportsRendered(page);
    const { annotations: stored } = await getPaneFindings(page, left);
    expect(stored).toHaveLength(2);
    // The pane went to the first finding, and only this pane has the report.
    expect((await getPaneView(page, left)).sliceIndex).not.toBe(before.sliceIndex);
    expect((await getPaneFindings(page, right)).annotations).toEqual([]);
    expect(await getPaneView(page, right)).toEqual(beside);
    // It draws the length, dashed while it is read-only. The arrows go to the ellipse, which
    // is on another image. A mode without the tool of a finding draws nothing for it.
    const length = stored.find(row => row.toolName === 'Length');
    const ellipse = stored.find(row => row.toolName === 'EllipticalROI');
    const { collectionId } = length;
    const reviewed = { collectionId, mode: 'view', readOnly: true };
    await expect.poll(() => drawn(page, left)).toEqual([{ ...reviewed, toolName: 'Length' }]);
    await expect(outlineOf(leftPane, length)).toHaveAttribute('stroke-dasharray', '4,4');
    await expect(rightPane.annotationShapes).toHaveCount(0);
    await leftPane.navigationArrows.next.click();
    await expect
      .poll(() => drawn(page, left))
      .toEqual([{ ...reviewed, toolName: 'EllipticalROI' }]);
    await expect(outlineOf(leftPane, ellipse)).toHaveCount(1);
    await expect(outlineOf(leftPane, length)).toHaveCount(0);
    // The panel lists both, and has nothing to save.
    await expect(rows).toHaveCount(2);
    await expect(save).toHaveCount(0);

    await badge.close.click();
    await expect(badge.locator).toHaveCount(0);
    await expect.poll(() => getPaneView(page, left)).toEqual(before);
    expect((await getPaneFindings(page, left)).annotations).toEqual([]);
    await expect(leftPane.annotationShapes).toHaveCount(0);

    await leftPanelPageObject.loadSeriesByModality('SR');
    await badge.load.click();
    await expect(DOMOverlayPageObject.viewport.openedBadges).toHaveCount(0);
    await expect(rows).toHaveCount(2);
    await expect(save).toBeVisible();
    for (const viewportId of [left, right]) {
      await expect
        .poll(async () =>
          (await getPaneFindings(page, viewportId)).annotations.map(row => [
            row.collectionId,
            row.annotationUID,
            row.mode,
            row.readOnly,
          ])
        )
        .toEqual(stored.map(row => [row.collectionId, row.annotationUID, 'edit', false]));
    }

    // On the image of the length, both viewports draw it as an ordinary measurement.
    const { sliceIndex } = await getPaneView(page, left);
    await rightPane.sliceNavigation.toSlice(sliceIndex);
    const loaded = { collectionId, mode: 'edit', readOnly: false, toolName: 'Length' };
    for (const [viewportId, pane] of [
      [left, leftPane],
      [right, rightPane],
    ] as const) {
      await expect.poll(() => drawn(page, viewportId)).toEqual([loaded]);
      await expect(outlineOf(pane, length)).toHaveCount(1);
      await expect(outlineOf(pane, length)).not.toHaveAttribute('stroke-dasharray', '4,4');
    }

    // The reader drags one end of it. The other viewport follows, and there is an edit to save.
    expect(await blocksUnload(page)).toBe(false);
    const line = outlineOf(leftPane, length);
    const [x, y] = [await line.getAttribute('x1'), await line.getAttribute('y1')].map(Number);
    const beforeDrag = await outlineOf(rightPane, length).getAttribute('x1');
    const { width, height } = await leftPane.svg().boundingBox();
    const start = { x: x / width, y: y / height };
    await simulateNormalizedDragOnElement({
      locator: leftPane.svg(),
      start,
      end: { x: start.x - 0.08, y: start.y - 0.08 },
    });
    await expect(outlineOf(rightPane, length)).not.toHaveAttribute('x1', beforeDrag);
    await expect.poll(() => blocksUnload(page)).toBe(true);
  });
}

test('Load leaves a view-only pane view-only, and lists the findings of its report', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
}) => {
  await visitRenderedStudy(page, SR_STUDY_UID);
  await rightPanelPageObject.toggle();
  await rightPanelPageObject.measurementsPanel.select();
  await page.evaluate(() => {
    const { viewportGridService: grid } = (window as unknown as W).services;
    return grid.update('default', { display: { editing: false } });
  });
  await leftPanelPageObject.loadSeriesByModality('SR');
  const badge = DOMOverlayPageObject.viewport.openedBadge('default');
  await expect(badge.locator).toContainText('SR · Read only', { timeout: 30_000 });
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);

  expect(await blocksUnload(page)).toBe(false);
  const pane = await getPaneFindings(page, 'default');
  expect(pane.editing).toBe(false);
  expect(pane.annotations).toHaveLength(2);
  for (const row of pane.annotations) {
    expect(row).toMatchObject({ mode: 'view', readOnly: true });
  }
  await expect(rightPanelPageObject.measurementsPanel.panel.rows).toHaveCount(2);

  // A drawing in this pane is refused, as before the report was opened.
  await addLengthMeasurement(page, { firstClick: [450, 180], secondClick: [550, 180] });
  expect((await getPaneFindings(page, 'default')).annotations).toHaveLength(2);
});

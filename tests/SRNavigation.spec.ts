import { openReport } from './utils/structuredReport';
import { expect, navigateWithViewportArrow, test, visitStudy } from './utils';
import { expectRowSelected } from './utils/assertions';
import { press } from './utils/keyboardUtils';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.7310.5101.860473186348887719777907797922';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);
});

test('should navigate SR measurements with next/prev arrows in a working copy of a 3D SR', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const report = await openReport(
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    rightPanelPageObject,
    2
  );

  await report.editCopy();
  const activeViewport = await viewportPageObject.active;

  // Navigate to first image
  await activeViewport.pane.click();
  await press({ page, key: 'Home' });
  await expect(activeViewport.svg('circle')).toHaveCount(0);

  // first arrow click should navigate to second measurement
  await navigateWithViewportArrow(viewportPageObject, 'next');

  await expectRowSelected(rightPanelPageObject.measurementsPanel.panel.nthMeasurement(1));

  await expect(activeViewport.svg('circle')).toBeVisible();

  const secondAnnotation = activeViewport.nthAnnotation(0);
  await expect(secondAnnotation.locator).toBeVisible();
  await expect(secondAnnotation.text.locator).toBeVisible();

  // navigate back to first measurement
  await navigateWithViewportArrow(viewportPageObject, 'prev');

  await expectRowSelected(rightPanelPageObject.measurementsPanel.panel.nthMeasurement(0));

  await expect(activeViewport.svg('circle')).toBeVisible();

  const firstAnnotation = activeViewport.nthAnnotation(0);
  await expect(firstAnnotation.locator).toBeVisible();
  await expect(firstAnnotation.text.locator).toBeVisible();
});

test('keeps review arrows functional after clicking a measurement in the panel', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await openReport(page, DOMOverlayPageObject, leftPanelPageObject, rightPanelPageObject, 2);

  const activeViewport = await viewportPageObject.active;

  // click on first measurement
  await rightPanelPageObject.measurementsPanel.panel.nthMeasurement(0).click();

  await expect(activeViewport.nthAnnotation(0).locator).toBeVisible();

  await expect(activeViewport.navigationArrows.next.button).toBeVisible();
  await expect(activeViewport.navigationArrows.prev.button).toBeVisible();

  // navigate to second measurement
  await navigateWithViewportArrow(viewportPageObject, 'next');

  await expectRowSelected(rightPanelPageObject.measurementsPanel.panel.nthMeasurement(1));
  await expect(activeViewport.nthAnnotation(0).locator).toBeVisible();

  // navigate back to first measurement
  await navigateWithViewportArrow(viewportPageObject, 'prev');

  await expectRowSelected(rightPanelPageObject.measurementsPanel.panel.nthMeasurement(0));
  await expect(activeViewport.nthAnnotation(0).locator).toBeVisible();
});

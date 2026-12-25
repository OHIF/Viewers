import { expect, test, visitStudy } from './utils';
import { openReport } from './utils/structuredReport';
import { blocksUnload, getStoredAnnotations } from './utils/findings';

test('history navigation leaves an edited SR in place until discard is confirmed', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
}) => {
  await visitStudy(
    page,
    '1.3.6.1.4.1.14519.5.2.1.7695.4007.324475281161490036195179843543',
    'viewer',
    2000
  );
  const viewer = page.url();

  // Create a real in-app history entry. A clean session leaves immediately.
  await page.getByTestId('return-to-work-list').click();
  // The worklist replaces the initial entry with its selected data source.
  await page.waitForURL(
    url => url.pathname === '/' && url.searchParams.get('dataSources') === 'ohif'
  );
  const list = page.url();
  await page.goBack();
  await page.waitForURL(viewer);

  const report = await openReport(
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    rightPanelPageObject,
    2
  );
  await report.load();
  expect(await blocksUnload(page)).toBe(false);
  const row = rightPanelPageObject.measurementsPanel.panel.nthMeasurement(0);
  await row.actions.rename('Unsaved length');
  await expect(row.title).toHaveText('Unsaved length');
  await expect.poll(() => blocksUnload(page)).toBe(true);

  await page.evaluate(() => history.forward());
  await page.getByTestId('keep-editing').click();
  await expect(page).toHaveURL(viewer);
  await expect(row.title).toHaveText('Unsaved length');
  expect(await getStoredAnnotations(page, report.reportId)).toEqual(report.originals);
  expect(await blocksUnload(page)).toBe(true);

  await page.evaluate(() => history.forward());
  await page.getByTestId('discard-changes').click();
  await expect(page).toHaveURL(list);
  await expect.poll(() => getStoredAnnotations(page, report.reportId)).toEqual([]);
  expect(await blocksUnload(page)).toBe(false);
});

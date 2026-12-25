import {
  addLengthMeasurement,
  expect,
  test,
  visitStudyOptions,
  waitForViewportsRendered,
} from './utils';

const studyInstanceUID = '1.3.12.2.1107.5.2.32.35162.30000015050317233592200000046';

test('segmentationAnnotationTools adds the measurement buttons to the segmentation mode and no second panel', async ({
  page,
}) => {
  await visitStudyOptions(page, studyInstanceUID, {
    mode: 'segmentation',
    customization: 'segmentation/segmentationAnnotationTools',
    waitForNetworkIdle: false,
  });
  await waitForViewportsRendered(page, { settle: false, timeout: 30_000 });

  // The mode has the panel already, so the customization must not add another tab.
  const measurementTab = page.getByTestId('panelMeasurement-btn');
  await expect(measurementTab).toHaveCount(1);
  await measurementTab.click();

  await addLengthMeasurement(page);
  await expect(page.locator('[data-cy^="measurement-table-row-"]')).toHaveCount(1);
  await expect(page.getByTestId('save-measurements')).toBeVisible();
});

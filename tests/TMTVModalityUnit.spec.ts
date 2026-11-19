import { expect, getAnnotationStats, test, visitStudy, waitForViewportsRendered } from './utils';

/** A stat line of an ROI drawn on a PET whose values are raw pixel values rather than SUV. */
const rawStatLine = (label: string) => new RegExp(`^${label}: \\d+(\\.\\d+)? raw$`);

test('should show the raw unit for a PET where SUV cannot be calculated', async ({
  page,
  leftPanelPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
  const mode = 'tmtv';
  await visitStudy(page, studyInstanceUID, mode, 10000);

  // Show sidebar
  await leftPanelPageObject.toggle();

  // Change the PT to the non attenuation corrected series, where SUV cannot be calculated
  const ptViewport = await viewportPageObject.getById('ptAXIAL');
  await ptViewport.normalizedClickAt([{ x: 0.5, y: 0.5 }]);
  await expect(ptViewport.pane).toHaveAttribute('data-is-active', 'true');
  await leftPanelPageObject.loadSeriesByDescription('NAC');

  // The PT viewports are created anew for the series; wait for them, then for its volume to load
  await expect(ptViewport.overlayText.topLeft.seriesDescription).toHaveText('NAC');
  await waitForViewportsRendered(page);

  // Add ROI annotation
  await mainToolbarPageObject.measurementTools.ellipticalROI.click();
  await ptViewport.normalizedClickAt([
    { x: 0.5, y: 0.5 },
    { x: 0.55, y: 0.55 },
  ]);

  // TMTV shows the series as a volume, and a volume of such a PET has the raw unit, not PROPCNT
  const [roi] = await getAnnotationStats(page, { toolName: 'EllipticalROI' });
  const statLines = ptViewport.getSvgAnnotationStatTextLines(roi.annotationUID);
  const rawStatLines = ['Mean', 'Max', 'Min', 'Std Dev'].map(rawStatLine);
  await expect(statLines).toHaveText([/^Area: \d+ mm²$/, ...rawStatLines]);
});

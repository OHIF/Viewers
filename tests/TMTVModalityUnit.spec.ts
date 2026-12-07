import {
  expect,
  getAnnotationStats,
  measurementTextFormatters,
  roundNumbers,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';

const { areaSvgLine, maxLine, meanSvgLine, minSvgLine, stdDevSvgLine } = measurementTextFormatters;

type RoiStats = Record<'area' | 'mean' | 'max' | 'min' | 'stdDev', number>;

test('should show the raw unit for a PET where SUV cannot be calculated', async ({
  page,
  leftPanelPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
  const mode = 'tmtv';
  await visitStudy(page, studyInstanceUID, mode);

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
  const [{ annotationUID }] = await getAnnotationStats(page, { toolName: 'EllipticalROI' });
  const statLines = ptViewport.getSvgAnnotationStatTextLines(annotationUID);
  await expect(statLines).toHaveCount(5);

  // The viewport shows the stats Cornerstone computed for the PT, with that unit
  const [{ cachedStats }] = await getAnnotationStats(page, { toolName: 'EllipticalROI' });
  const rawStats = Object.values(cachedStats).find(({ modalityUnit }) => modalityUnit === 'raw');
  expect(rawStats, 'Expected the ROI to have stats in the raw unit').toBeDefined();
  const { area, mean, max, min, stdDev } = rawStats as RoiStats;
  const texts = await roundNumbers(page, [area, mean, max, min, stdDev]);
  const [areaText, meanText, maxText, minText, stdDevText] = texts;
  await expect(statLines).toHaveText([
    areaSvgLine(areaText),
    meanSvgLine(meanText, 'raw'),
    maxLine(maxText, 'raw'),
    minSvgLine(minText, 'raw'),
    stdDevSvgLine(stdDevText, 'raw'),
  ]);
});

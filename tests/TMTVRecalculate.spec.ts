import type { Page } from '@playwright/test';
import type { MainToolbarPageObject, RightPanelPageObject, ViewportPageObject } from './pages';
import {
  expect,
  getAnnotationStats,
  measurementTextFormatters,
  roundNumbers,
  test,
  visitStudy,
} from './utils';

const { areaSvgLine, maxLine, meanSvgLine, minSvgLine, stdDevSvgLine } = measurementTextFormatters;

type SuvStats = Record<'area' | 'mean' | 'max' | 'min' | 'stdDev', number>;

type Fixtures = {
  page: Page;
  mainToolbarPageObject: MainToolbarPageObject;
  rightPanelPageObject: RightPanelPageObject;
  viewportPageObject: ViewportPageObject;
};

const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';

// The half life of the study's radionuclide, in seconds, as the PET SUV panel shows it.
const halfLife = 6586.2001953125;

/**
 * Opens the study in TMTV mode with the PET SUV panel showing, and draws an ROI whose SUV values
 * the PT axial view shows.
 */
async function openWithRoi({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}: Fixtures) {
  await visitStudy(page, studyInstanceUID, 'tmtv');

  const { petSUVPanel } = rightPanelPageObject;
  await petSUVPanel.select();
  await expect(petSUVPanel.patientSexInput).toHaveValue('');
  await expect(petSUVPanel.weightInput).toHaveValue('6');
  await expect(petSUVPanel.totalDoseInput).toHaveValue('222083936');
  await expect(petSUVPanel.injectionTimeInput).toHaveValue('105400.00');

  // Create ROI. An ellipse drawn on a view that is not the active one gets no area.
  const ctViewport = await viewportPageObject.getById('ctAXIAL');
  await expect(ctViewport.pane).toHaveAttribute('data-is-active', 'true');
  await mainToolbarPageObject.measurementTools.ellipticalROI.click();
  await ctViewport.normalizedClickAt([
    { x: 0.5, y: 0.5 },
    { x: 0.55, y: 0.55 },
  ]);

  // The PT viewport shows the ROI with the stats of the PT, which are in SUV
  const ptViewport = await viewportPageObject.getById('ptAXIAL');
  const [{ annotationUID }] = await getAnnotationStats(page, { toolName: 'EllipticalROI' });
  const suvLines = ptViewport.getSvgAnnotationStatTextLines(annotationUID);
  await expect(suvLines).toHaveCount(5);

  /** The SUV stats of the ROI as Cornerstone holds them now. */
  const getSuv = async () => {
    const [{ cachedStats }] = await getAnnotationStats(page, { toolName: 'EllipticalROI' });
    const stats = Object.values(cachedStats).find(({ modalityUnit }) => modalityUnit === 'SUV');
    expect(stats, 'Expected the ROI to have stats in SUV').toBeDefined();
    return stats as SuvStats;
  };
  const original = await getSuv();

  /**
   * Expects the SUV values of the ROI to be `factor` times the first ones in Cornerstone, and the
   * PT viewport to show the values Cornerstone holds.
   */
  const expectSuvScaledBy = async (factor: number) => {
    // After Reload Data the stats read NaN for a while, longer than the default 5 s on a busy machine
    await expect
      .poll(async () => (await getSuv()).mean / original.mean, { timeout: 30_000 })
      .toBeCloseTo(factor, 3);
    const { area, mean, max, min, stdDev } = await getSuv();
    expect(max / original.max).toBeCloseTo(factor, 3);
    expect(min / original.min).toBeCloseTo(factor, 3);
    expect(stdDev / original.stdDev).toBeCloseTo(factor, 3);

    const texts = await roundNumbers(page, [area, mean, max, min, stdDev]);
    const [areaText, meanText, maxText, minText, stdDevText] = texts;
    await expect(suvLines).toHaveText([
      areaSvgLine(areaText),
      meanSvgLine(meanText, 'SUV'),
      maxLine(maxText, 'SUV'),
      minSvgLine(minText, 'SUV'),
      stdDevSvgLine(stdDevText, 'SUV'),
    ]);
  };
  await expectSuvScaledBy(1);

  return { petSUVPanel, expectSuvScaledBy };
}

test('should rescale the SUV values when Weight and Total Dose change', async ({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const fixtures = { page, mainToolbarPageObject, rightPanelPageObject, viewportPageObject };
  const { petSUVPanel, expectSuvScaledBy } = await openWithRoi(fixtures);

  // Reload Data recalculates nothing while Patient Sex is empty; the test below covers that
  await petSUVPanel.patientSexInput.fill('M');

  // Change PT Weight; SUV is proportional to it
  await petSUVPanel.weightInput.fill('31');
  await petSUVPanel.reloadData();
  let factor = 31 / 6;
  await expectSuvScaledBy(factor);

  // Change total dose; SUV is inversely proportional to it
  await petSUVPanel.totalDoseInput.fill('1888020304');
  await petSUVPanel.reloadData();
  factor *= 222083936 / 1888020304;
  await expectSuvScaledBy(factor);
});

// Reload Data keeps the old SUV for a PT without Patient Sex.
test('should rescale the SUV values when Weight changes and Patient Sex is empty', async ({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const fixtures = { page, mainToolbarPageObject, rightPanelPageObject, viewportPageObject };
  const { petSUVPanel, expectSuvScaledBy } = await openWithRoi(fixtures);

  await petSUVPanel.weightInput.fill('31');
  await petSUVPanel.reloadData();

  // Expected to fail until https://github.com/OHIF/Viewers/issues/6529 is fixed
  test.fail();
  await expectSuvScaledBy(31 / 6);
});

// Reload Data ignores a changed Injection Time.
test('should rescale the SUV values when Injection Time changes', async ({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const fixtures = { page, mainToolbarPageObject, rightPanelPageObject, viewportPageObject };
  const { petSUVPanel, expectSuvScaledBy } = await openWithRoi(fixtures);

  await petSUVPanel.patientSexInput.fill('M');

  // Change injection time to 4 h 54 min earlier; the dose decays for that much longer
  await petSUVPanel.injectionTimeInput.fill('060000');
  await petSUVPanel.reloadData();

  // Expected to fail until https://github.com/OHIF/Viewers/issues/6530 is fixed
  test.fail();
  await expectSuvScaledBy(2 ** ((4 * 3600 + 54 * 60) / halfLife));
});

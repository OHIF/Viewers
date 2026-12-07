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

// The half life of the study's radionuclide, in seconds, as the PET SUV panel shows it.
const halfLife = 6586.2001953125;

// Expected to fail until https://github.com/OHIF/Viewers/issues/6529 and
// https://github.com/OHIF/Viewers/issues/6530 are fixed: Reload Data keeps the old SUV for a PT
// without PatientSex, and ignores Injection Time.
test.fail(
  'should update SUV values correctly.',
  async ({ page, mainToolbarPageObject, rightPanelPageObject, viewportPageObject }) => {
    const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
    const mode = 'tmtv';
    await visitStudy(page, studyInstanceUID, mode, 10000);

    const { petSUVPanel } = rightPanelPageObject;
    await petSUVPanel.select();

    // Create ROI
    await mainToolbarPageObject.measurementTools.ellipticalROI.click();
    const activeViewport = await viewportPageObject.active;
    await activeViewport.normalizedClickAt([
      { x: 0.5, y: 0.5 },
      { x: 0.55, y: 0.55 },
    ]);

    // The PT viewport shows the ROI with the stats of the PT, which are in SUV
    const ptViewport = await viewportPageObject.getById('ptAXIAL');
    const getRoi = async () => (await getAnnotationStats(page, { toolName: 'EllipticalROI' }))[0];
    const suvLines = ptViewport.getSvgAnnotationStatTextLines((await getRoi()).annotationUID);
    await expect(suvLines).toHaveCount(5);

    // Get current SUV from Cornerstone
    const ptStats = Object.values((await getRoi()).cachedStats);
    const suv = ptStats.find(({ modalityUnit }) => modalityUnit === 'SUV') as SuvStats;

    /** The stat lines of the ROI once its SUV values are `factor` times what they were at first. */
    const suvLinesScaledBy = async (factor: number) => {
      const { area, mean, max, min, stdDev } = suv;
      const suvValues = [mean, max, min, stdDev].map(value => value * factor);
      const [areaText, ...suvTexts] = await roundNumbers(page, [area, ...suvValues]);
      const [meanText, maxText, minText, stdDevText] = suvTexts;
      return [
        areaSvgLine(areaText),
        meanSvgLine(meanText, 'SUV'),
        maxLine(maxText, 'SUV'),
        minSvgLine(minText, 'SUV'),
        stdDevSvgLine(stdDevText, 'SUV'),
      ];
    };
    await expect(suvLines).toHaveText(await suvLinesScaledBy(1));

    // Change PT Weight; SUV is proportional to it
    await expect(petSUVPanel.weightInput).toHaveValue('6');
    await petSUVPanel.weightInput.fill('31');
    await petSUVPanel.reloadData();
    let factor = 31 / 6;
    await expect(suvLines).toHaveText(await suvLinesScaledBy(factor));

    // Change total dose; SUV is inversely proportional to it
    await expect(petSUVPanel.totalDoseInput).toHaveValue('222083936');
    await petSUVPanel.totalDoseInput.fill('1888020304');
    await petSUVPanel.reloadData();
    factor *= 222083936 / 1888020304;
    await expect(suvLines).toHaveText(await suvLinesScaledBy(factor));

    // Change injection time to 4 h 54 min earlier; the dose decays for that much longer
    await expect(petSUVPanel.injectionTimeInput).toHaveValue('105400.00');
    await petSUVPanel.injectionTimeInput.fill('060000');
    await petSUVPanel.reloadData();
    factor *= 2 ** ((4 * 3600 + 54 * 60) / halfLife);
    await expect(suvLines).toHaveText(await suvLinesScaledBy(factor));
  }
);

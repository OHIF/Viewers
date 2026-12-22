import { waitForPetVolume } from './utils/tmtv';
import type { Page } from '@playwright/test';
import type { MainToolbarPageObject, RightPanelPageObject, ViewportPageObject } from './pages';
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

type SuvStats = Record<'area' | 'mean' | 'max' | 'min' | 'stdDev', number>;

type PetStats = SuvStats & { modalityUnit: string; targetId: string };

type VoiRange = { lower: number; upper: number };

/** The panes of the TMTV protocol that draw the PT series: alone, fused over the CT, and as a MIP. */
const petViewportIds = [
  'ptAXIAL',
  'ptSAGITTAL',
  'ptCORONAL',
  'fusionAXIAL',
  'fusionSAGITTAL',
  'fusionCoronal',
  'mipSagittal',
];

type PetState = {
  volumeId: string;
  /** The distinct SUV body weight factors of the PT images; null stands for images without one. */
  suvbw: (number | null)[];
  /** The SUV factors (suvbw, suvlbm, suvbsa) that any PT image still has. */
  suvFactorNames: string[];
  /** The PT volume once all its frames are decoded at full resolution; null while it loads. */
  volume: {
    /** The PT scaling the volume was decoded with, which makes the tools report SUV. */
    ptScaling: { suvbw?: number } | null;
    /** The lowest and the highest decoded value. */
    range: [number, number];
  } | null;
  /** The window that each pane draws the PT series with; null when the pane does not draw it. */
  windows: Record<string, VoiRange | null>;
};

/**
 * What the viewer holds for the PT series on the grid: the SUV factors of its images, the volume
 * the images are decoded into, and the window of every pane that draws it.
 */
function readPet(page: Page): Promise<PetState> {
  return page.evaluate(viewportIds => {
    const { services, cornerstone } = window as any;
    const { viewportGridService, displaySetService, cornerstoneViewportService } = services;
    const ptId = viewportGridService.getAssignment('ptAXIAL')?.source;
    const { imageIds, volumeId } = displaySetService.getDisplaySetByUID(ptId);
    // The scalingModule that the image loader decodes with, from the whole metadata chain
    const scaling: (Record<'suvbw' | 'suvlbm' | 'suvbsa', number | undefined> | undefined)[] =
      imageIds.map(imageId => cornerstone.metaData.get('scalingModule', imageId));
    const volume = cornerstone.cache.getVolume(volumeId);
    const { FULL_RESOLUTION } = cornerstone.Enums.ImageQualityStatus;
    const decoded =
      volume?.loadStatus?.loaded &&
      volume.imageIds.every((_, index) => volume.getImageQuality(index) === FULL_RESOLUTION);

    return {
      volumeId,
      suvbw: [...new Set(scaling.map(module => module?.suvbw ?? null))],
      suvFactorNames: ['suvbw', 'suvlbm', 'suvbsa'].filter(name =>
        scaling.some(module => module?.[name] !== undefined)
      ),
      volume: decoded
        ? { ptScaling: volume.scaling?.PT ?? null, range: volume.voxelManager.getRange() }
        : null,
      windows: Object.fromEntries(
        viewportIds.map(viewportId => {
          const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
          return [viewportId, viewport?.getEffectiveDisplaySetAppearance(ptId)?.voiRange ?? null];
        })
      ),
    };
  }, petViewportIds);
}

type DecodedPetState = PetState & { volume: NonNullable<PetState['volume']> };

/**
 * Waits until the PT volume is decoded at full resolution and `check` passes on what the viewer
 * holds, then returns it. A Reload Data loads the volume again, so this waits for that too.
 */
async function readDecodedPet(page: Page, check: (state: DecodedPetState) => void = () => {}) {
  let decoded: DecodedPetState | undefined;
  await expect(async () => {
    const state = await readPet(page);
    expect(state.volume, 'the PT volume decoded at full resolution').not.toBeNull();
    check(state as DecodedPetState);
    decoded = state as DecodedPetState;
  }).toPass({ timeout: 30_000 });
  return decoded as DecodedPetState;
}

/**
 * Waits until the stats of the ROI on the PT volume pass `check`, in SUV or in the units of the
 * images, then returns them. After Reload Data they read NaN for a while.
 */
async function readPetStats(page: Page, check: (stats: PetStats) => void) {
  let checked: PetStats | undefined;
  await expect(async () => {
    const { volumeId } = await readPet(page);
    const [{ measurements }] = await getAnnotationStats(page, { toolName: 'EllipticalROI' });
    const stats = measurements.find(({ targetId }) => String(targetId).includes(volumeId));
    expect(stats, 'Expected the ROI to have stats of the PT volume').toBeDefined();
    check(stats as PetStats);
    checked = stats as PetStats;
  }).toPass({ timeout: 30_000 });
  return checked as PetStats;
}

/**
 * Expects a window to suit values in the given range: it overlaps the range and is between a tenth
 * and ten times as wide. An SUV window on values in Bq/mL is about 10,000 times too narrow, and a
 * Bq/mL window on SUV values about 10,000 times too wide.
 */
function expectWindowToSuit(voiRange: VoiRange | null, [min, max]: number[], name: string) {
  expect(voiRange, `${name}: the window of the PT series`).not.toBeNull();
  const { lower, upper } = voiRange as VoiRange;
  expect(lower, `${name}: the window starts below the highest value`).toBeLessThan(max);
  expect(upper, `${name}: the window ends above the lowest value`).toBeGreaterThan(min);
  const relativeWidth = (upper - lower) / (max - min);
  expect(relativeWidth, `${name}: the window width relative to the value range`).toBeGreaterThan(
    0.1
  );
  expect(relativeWidth, `${name}: the window width relative to the value range`).toBeLessThan(10);
}

/**
 * Reads the pixels that the PT axial pane draws inside the ROI (its inner 60%, away from the edge)
 * and returns their number and the share drawn at the darkest or the lightest gray. A window that
 * does not suit the values draws the uniform phantom as one flat color: black when the values lie
 * far above the window (the pane is inverted), white when they lie far below it.
 */
function readFlatShareInRoi(page: Page, points: number[][]) {
  return page.evaluate(points => {
    const { services } = window as any;
    const viewport = services.cornerstoneViewportService.getCornerstoneViewport('ptAXIAL');
    const canvas: HTMLCanvasElement = viewport.getCanvas();
    const ratio = canvas.width / canvas.clientWidth;
    const toCanvas = (point: number[]) =>
      viewport.worldToCanvas(point).map((value: number) => value * ratio);
    const center = [0, 1, 2].map(
      axis => points.reduce((sum, point) => sum + point[axis], 0) / points.length
    );
    const [cx, cy] = toCanvas(center);
    const radius =
      0.6 *
      Math.min(
        ...points.map(point => {
          const [x, y] = toCanvas(point);
          return Math.hypot(x - cx, y - cy);
        })
      );

    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    const context = copy.getContext('2d') as CanvasRenderingContext2D;
    context.drawImage(canvas, 0, 0);
    const { data, width } = context.getImageData(0, 0, copy.width, copy.height);

    let pixels = 0;
    let flat = 0;
    for (let y = Math.ceil(cy - radius); y <= cy + radius; y++) {
      for (let x = Math.ceil(cx - radius); x <= cx + radius; x++) {
        if (Math.hypot(x - cx, y - cy) <= radius) {
          // The PT pane is grayscale: red is the gray level
          const gray = data[4 * (y * width + x)];
          pixels++;
          if (gray <= 2 || gray >= 253) {
            flat++;
          }
        }
      }
    }
    return { pixels, flatShare: flat / pixels };
  }, points);
}

/** Expects the PT axial pane to draw the inside of the ROI in grays, not as one flat color. */
async function expectRoiDrawnInGrays(page: Page, points: number[][]) {
  await waitForViewportsRendered(page);
  await expect
    .poll(async () => {
      const { pixels, flatShare } = await readFlatShareInRoi(page, points);
      expect(pixels, 'pixels inside the ROI on the PT axial pane').toBeGreaterThan(50);
      return flatShare;
    })
    .toBeLessThan(0.9);
}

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
    const [{ measurements }] = await getAnnotationStats(page, { toolName: 'EllipticalROI' });
    const stats = measurements.find(({ modalityUnit }) => modalityUnit === 'SUV');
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

  return { petSUVPanel, expectSuvScaledBy, original, ptStatLines: suvLines };
}

test('should rescale the SUV values when Weight and Total Dose change', async ({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const fixtures = { page, mainToolbarPageObject, rightPanelPageObject, viewportPageObject };
  const { petSUVPanel, expectSuvScaledBy } = await openWithRoi(fixtures);

  // The test below covers an empty Patient Sex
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

// Regression test for https://github.com/OHIF/Viewers/issues/6529.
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

  await expectSuvScaledBy(31 / 6);
});

// Regression test for https://github.com/OHIF/Viewers/issues/6530.
test('should rescale the SUV values when Injection Time changes', async ({
  page,
  mainToolbarPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const fixtures = { page, mainToolbarPageObject, rightPanelPageObject, viewportPageObject };
  const { petSUVPanel, expectSuvScaledBy } = await openWithRoi(fixtures);

  // Change injection time to 4 h 54 min earlier; the dose decays for that much longer
  await petSUVPanel.injectionTimeInput.fill('060000');
  await petSUVPanel.reloadData();

  await expectSuvScaledBy(2 ** ((4 * 3600 + 54 * 60) / halfLife));
});

test('reloads PET intensities before computing new statistics for an existing mask', async ({
  page,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, studyInstanceUID, 'tmtv');
  const { tmtvPanel, petSUVPanel } = rightPanelPageObject;
  await waitForPetVolume(page);
  await tmtvPanel.addSegmentationButton.click();
  await tmtvPanel.tools.brush.click();
  const ct = await viewportPageObject.getById('ctAXIAL');
  await ct.normalizedClickAt([{ x: 0.5, y: 0.5 }]);
  const readSegment = () =>
    page.evaluate(() => {
      const service = (window as any).services.segmentationService;
      const segment = service.getSegmentations()[0]?.segments[1];
      const stats = segment?.cachedStats?.namedStats;
      return {
        mean: stats?.mean?.value,
        count: stats?.count?.value,
        volume: stats?.volume?.value,
        volumeUnit: stats?.volume?.unit,
        tlg: stats?.lesionGlycolysis?.value,
        tlgUnit: stats?.lesionGlycolysis?.unit,
      };
    });
  await expect.poll(async () => (await readSegment()).mean, { timeout: 20000 }).toBeGreaterThan(0);
  const before = await readSegment();
  expect(before.volumeUnit).toBe('mm³');
  expect(before.tlgUnit).toBe('mm³·SUV');
  await petSUVPanel.select();
  await petSUVPanel.weightInput.fill('31');
  await petSUVPanel.reloadData();
  await waitForPetVolume(page);
  await expect
    .poll(async () => (await readSegment()).mean / before.mean, { timeout: 15000 })
    .toBeCloseTo(31 / 6, 3);
  const after = await readSegment();
  expect(after.tlg / before.tlg).toBeCloseTo(31 / 6, 3);
  expect(after.count).toBe(before.count);
  expect(after.volume).toBeCloseTo(before.volume, 6);
});

// A recalculation whose patient data cannot give an SUV must not keep the SUV of the data before:
// the images are decoded, measured and windowed in their own units until valid data is reloaded.
const fieldsSuvNeeds = [
  { field: 'Total Dose', input: 'totalDoseInput', validValue: '222083936' },
  { field: 'Weight', input: 'weightInput', validValue: '6' },
] as const;

for (const { field, input, validValue } of fieldsSuvNeeds) {
  test(`should show the PT without SUV while ${field} is empty, and in SUV again when it is restored`, async ({
    page,
    mainToolbarPageObject,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const fixtures = { page, mainToolbarPageObject, rightPanelPageObject, viewportPageObject };
    const { petSUVPanel, expectSuvScaledBy, original, ptStatLines } = await openWithRoi(fixtures);
    const [{ points }] = await getAnnotationStats(page, { toolName: 'EllipticalROI' });
    expect(points, 'the handles of the ROI').toHaveLength(4);
    const roiPoints = points as number[][];

    // The first load is in SUV: one factor for the series, the volume decoded with it, and the
    // same SUV window in every pane that draws the PT
    const suv = await readDecodedPet(page, ({ windows }) => {
      expect(windows.ptAXIAL, 'the default window for SUV-scaled PET').toEqual({
        lower: 0,
        upper: 5,
      });
      expect(windows).toEqual(Object.fromEntries(petViewportIds.map(id => [id, windows.ptAXIAL])));
    });
    expect(suv.suvbw).toHaveLength(1);
    const [suvbw] = suv.suvbw as number[];
    expect(suvbw).toBeGreaterThan(0);
    expect(suv.volume.ptScaling?.suvbw).toBe(suvbw);
    const suvWindow = suv.windows.ptAXIAL;
    expectWindowToSuit(suvWindow, suv.volume.range, 'ptAXIAL in SUV');
    await expectRoiDrawnInGrays(page, roiPoints);

    // Without the field no SUV can be computed
    await expect(petSUVPanel.nativeUnits).toBeHidden();
    await petSUVPanel[input].fill('');
    await petSUVPanel.reloadData();
    await expect(petSUVPanel.nativeUnits).toBeVisible();

    // No SUV factor is left, the volume is decoded again without one, so its values are the SUV
    // values divided by the factor, and every pane draws the PT with a window for those values
    await readDecodedPet(page, unscaled => {
      expect(unscaled.suvFactorNames, 'the SUV factors of the PT images').toEqual([]);
      expect(unscaled.volume.ptScaling, 'the PT scaling of the volume').toBeNull();
      expect(
        (unscaled.volume.range[1] * suvbw) / suv.volume.range[1],
        'the highest PT value times the SUV factor, over the highest SUV'
      ).toBeCloseTo(1, 5);
      for (const viewportId of petViewportIds) {
        const voiRange = unscaled.windows[viewportId];
        expect(voiRange, `${viewportId}: the window of the PT series`).not.toEqual(suvWindow);
        expectWindowToSuit(voiRange, unscaled.volume.range, viewportId);
      }
    });

    // The ROI measures the same voxels in the units of the images. Cornerstone reports PET values
    // without SUV as 'raw'; the series' DICOM Units are BQML.
    const unscaledStats = await readPetStats(page, stats => {
      expect(['raw', 'BQML'], 'the unit of the ROI stats on the PT').toContain(stats.modalityUnit);
      for (const stat of ['mean', 'max', 'min', 'stdDev'] as const) {
        expect(
          (stats[stat] * suvbw) / original[stat],
          `the ROI ${stat} times the SUV factor, over the ${stat} in SUV`
        ).toBeCloseTo(1, 5);
      }
    });
    const { area, mean, max, min, stdDev, modalityUnit } = unscaledStats;
    const [areaText, meanText, maxText, minText, stdDevText] = await roundNumbers(page, [
      area,
      mean,
      max,
      min,
      stdDev,
    ]);
    await expect(ptStatLines).toHaveText([
      areaSvgLine(areaText),
      meanSvgLine(meanText, modalityUnit),
      maxLine(maxText, modalityUnit),
      minSvgLine(minText, modalityUnit),
      stdDevSvgLine(stdDevText, modalityUnit),
    ]);
    await expectRoiDrawnInGrays(page, roiPoints);

    // Valid data gives back the SUV factor, the SUV volume, the SUV stats and the SUV window
    await petSUVPanel[input].fill(validValue);
    await petSUVPanel.reloadData();
    await expect(petSUVPanel.nativeUnits).toBeHidden();
    await readDecodedPet(page, restored => {
      expect(restored.suvbw, 'the SUV factors of the PT images').toHaveLength(1);
      const [restoredSuvbw] = restored.suvbw;
      expect((restoredSuvbw ?? NaN) / suvbw, 'the SUV factor over the first one').toBeCloseTo(1, 9);
      expect(
        (restored.volume.ptScaling?.suvbw ?? NaN) / suvbw,
        'the SUV factor of the volume over the first one'
      ).toBeCloseTo(1, 9);
      expect(restored.volume.range[1] / suv.volume.range[1], 'the highest SUV').toBeCloseTo(1, 5);
      expect(restored.windows, 'the windows of the PT series').toEqual(suv.windows);
    });
    await expectSuvScaledBy(1);
    await expectRoiDrawnInGrays(page, roiPoints);
  });
}

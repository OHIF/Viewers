import type { Page } from '@playwright/test';
import { getPaneView } from './utils/findings';
import {
  getViewportCanvasStats,
  expect,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils/index.js';

/** Slower than default actionTimeout (10s); MPR crosshair SVG can lag on busy CI workers. */
const CROSSHAIRS_DOM_TIMEOUT_MS = 30_000;

const planes = ['axial', 'sagittal', 'coronal'];

// Take a single snapshot of the lines. Hovering can change handles without moving a plane.
function readLines(page: Page) {
  return page.evaluate(
    planes =>
      planes.map(plane =>
        Array.from(
          document.querySelectorAll<SVGLineElement>(`#svg-layer-mpr-${plane} line`),
          line => [
            line.x1.baseVal.value,
            line.y1.baseVal.value,
            line.x2.baseVal.value,
            line.y2.baseVal.value,
          ]
        )
      ),
    planes
  );
}

async function expectAligned(page: Page) {
  await expect
    .poll(
      async () => {
        const layers = await readLines(page);
        return layers.every(
          lines => lines.length === 4 && lines.every(([x1, y1, x2, y2]) => x1 === x2 || y1 === y2)
        );
      },
      { timeout: CROSSHAIRS_DOM_TIMEOUT_MS }
    )
    .toBe(true);
}

async function expectCrosshairsReady(page: Page) {
  for (const plane of planes) {
    const locator = page.locator(`#svg-layer-mpr-${plane}`);
    await locator.waitFor({ state: 'visible' });
    await expect(locator.locator('line')).toHaveCount(4);
  }
}

/** Draws the slab of a pane with a named blend mode: a reference for what the crosshairs drew. */
async function drawSlabAs(page, viewportId: string, blendMode: string) {
  await page.evaluate(
    ({ viewportId, blendMode }) => {
      const { cornerstone, services } = window as any;
      const viewport = services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
      viewport.setDisplaySetAppearance(viewport.getSourceDisplaySetId(), {
        blendMode: cornerstone.Enums.BlendModes[blendMode],
      });
      viewport.render();
    },
    { viewportId, blendMode }
  );
}

test.beforeEach(
  async ({ page, leftPanelPageObject, mainToolbarPageObject, viewportPageObject }) => {
    const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';
    await visitStudy(page, studyInstanceUID);
    // Always exercise the same volume, regardless of thumbnail order.
    await leftPanelPageObject.loadSeriesByDescription('PRE LIVER');
    await viewportPageObject.waitForActiveDisplaySet();
    await mainToolbarPageObject.layoutSelection.MPR.click();
    await mainToolbarPageObject.crosshairs.click();
    await expectCrosshairsReady(page);
  }
);

test.describe('Crosshairs', () => {
  test('rotating in the axial pane redraws the other two planes and Reset restores their orientations', async ({
    page,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await waitForViewportsRendered(page);
    const digest = async (plane: string) =>
      (await getViewportCanvasStats({ page, viewportId: `mpr-${plane}` })).digest;
    const directions = () =>
      Promise.all(
        planes.map(async plane => (await getPaneView(page, `mpr-${plane}`)).viewPlaneNormal)
      );
    const before = await directions();
    const [axial, sagittal, coronal] = await Promise.all(planes.map(digest));
    const initialLines = await readLines(page);

    await viewportPageObject.crosshairs.axial.rotate();
    await expect.poll(() => digest('sagittal')).not.toBe(sagittal);
    await expect.poll(() => digest('coronal')).not.toBe(coronal);
    expect(await digest('axial')).toBe(axial);
    expect((await readLines(page))[0]).not.toEqual(initialLines[0]);

    await viewportPageObject.crosshairs.sagittal.rotate();
    await viewportPageObject.crosshairs.coronal.rotate();
    await expect.poll(() => digest('axial')).not.toBe(axial);

    // Reset restores orientation at the current slice of each plane.
    await mainToolbarPageObject.moreTools.reset.click();
    await expectAligned(page);
    await expect.poll(directions).toEqual(before);
  });

  test('should allow the user to adjust the slab thickness', async ({
    page,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    const beforeIncrease = await readLines(page);
    const sagittal = () => getViewportCanvasStats({ page, viewportId: 'mpr-sagittal' });
    await waitForViewportsRendered(page);
    const slice = await sagittal();

    // The handles in the axial pane set the slab of the sagittal pane. It draws the maximum of the
    // slab: brighter than the slice, brighter than the average of the same slab, and the same
    // pixels as an explicit maximum.
    await viewportPageObject.crosshairs.axial.increase();
    await waitForViewportsRendered(page);
    const slab = await sagittal();
    expect(slab.nonBlackRatio).toBeGreaterThan(slice.nonBlackRatio);
    await drawSlabAs(page, 'mpr-sagittal', 'AVERAGE_INTENSITY_BLEND');
    await expect
      .poll(async () => (await sagittal()).nonBlackRatio)
      .toBeLessThan(slab.nonBlackRatio);
    await drawSlabAs(page, 'mpr-sagittal', 'MAXIMUM_INTENSITY_BLEND');
    await expect.poll(sagittal).toEqual(slab);

    await viewportPageObject.crosshairs.sagittal.increase();
    await viewportPageObject.crosshairs.coronal.increase();
    await expect
      .poll(() => readLines(page), {
        timeout: CROSSHAIRS_DOM_TIMEOUT_MS,
      })
      .not.toEqual(beforeIncrease);

    // Reset takes the slab back.
    await mainToolbarPageObject.moreTools.reset.click();
    await expect.poll(sagittal).toEqual(slice);
  });

  test('should reset the crosshairs when a new displayset is loaded', async ({
    page,
    leftPanelPageObject,
    viewportPageObject,
  }) => {
    const initialPosition = await readLines(page);

    await viewportPageObject.crosshairs.axial.rotate();
    await viewportPageObject.crosshairs.sagittal.rotate();
    await viewportPageObject.crosshairs.coronal.rotate();
    await expect
      .poll(() => readLines(page), { timeout: CROSSHAIRS_DOM_TIMEOUT_MS })
      .not.toEqual(initialPosition);

    await leftPanelPageObject.loadSeriesByDescription('Recon 3: LIVER 3 PHASE (AP)');
    await expectCrosshairsReady(page);
    await expectAligned(page);
  });
});

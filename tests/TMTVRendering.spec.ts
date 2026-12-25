import type { Page } from '@playwright/test';
import type { ViewportPageObject } from './pages';

import {
  checkForGridScreenshot,
  expect,
  getViewportCanvasStats,
  screenShotPaths,
  test,
  visitStudyOptions,
  waitForViewportsRendered,
} from './utils';
import { getPaneView, setPaneZoom } from './utils/findings';

const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
const mipId = 'mipSagittal';
// Rounding and interpolation can differ by just over one gray level on the
// CPU renderer. A single slice misses this phantom's maximum by more than four.
const mipTolerance = 2;

/**
 * The largest difference, in gray levels, between what the MIP pane draws in the middle of the PET
 * and the highest value on the ray through each of those pixels.
 */
function readMipError(page: Page) {
  return page.evaluate(viewportId => {
    const { cornerstone, services } = window as any;
    const { sampleAtWorld } = cornerstone.utilities.VoxelManager;
    const viewport = services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
    const pet = viewport.getImageData();
    const { lower, upper } = viewport.getEffectiveDisplaySetAppearance().voiRange;
    const { viewPlaneNormal } = viewport.getViewReference();
    const canvas: HTMLCanvasElement = viewport.getCanvas();
    const ratio = canvas.width / canvas.clientWidth;
    const center = pet.imageData.indexToWorld(pet.dimensions.map((size: number) => size / 2));
    const [left, top] = viewport
      .worldToCanvas(center)
      .map((value: number) => Math.round(value * ratio) - 30);
    // A 4 x 4 sample in the phantom's center distinguishes a MIP from a
    // single slice or an average. Read back just this small patch.
    const copy = document.createElement('canvas');
    copy.width = copy.height = 61;
    const context = copy.getContext('2d') as CanvasRenderingContext2D;
    context.drawImage(canvas, -left, -top);
    const { data, width, height } = context.getImageData(0, 0, copy.width, copy.height);
    let error = 0;
    for (let y = 0; y < height; y += 20) {
      for (let x = 0; x < width; x += 20) {
        const pixel: number[] = viewport.canvasToWorld([
          (left + x + 0.5) / ratio,
          (top + y + 0.5) / ratio,
        ]);
        let highest = 0;
        // A 1 mm step over 800 mm covers this PET's 723 mm diagonal at either angle.
        for (let depth = -400; depth <= 400; depth++) {
          const point = pixel.map((value, axis) => value + depth * viewPlaneNormal[axis]);
          highest = Math.max(highest, sampleAtWorld(pet, point) || 0);
        }
        // The pane is inverted: the top of the window is black
        const gray = 255 * (1 - (highest - lower) / (upper - lower));
        error = Math.max(error, Math.abs(data[4 * (y * width + x)] - gray));
      }
    }
    return error;
  }, mipId);
}

async function checkMipRotation(page: Page, viewportPageObject: ViewportPageObject) {
  await expect.poll(() => readMipError(page)).toBeLessThan(mipTolerance);

  // A notch of the wheel turns the MIP by 5 degrees around the patient, and draws it from there.
  const digest = async () => (await getViewportCanvasStats({ page, viewportId: mipId })).digest;
  const front = await digest();
  await (await viewportPageObject.getById(mipId)).pane.hover();
  await page.mouse.wheel(0, 100);
  await expect
    .poll(async () => {
      const [x, y] = (await getPaneView(page, mipId)).viewPlaneNormal ?? [];
      return Math.round((Math.atan2(y, x) * 180) / Math.PI);
    })
    .toBe(5);
  await expect.poll(digest).not.toBe(front);
  // The CPU preview can already look right while the viewport still reports a pending slab.
  await waitForViewportsRendered(page, { settle: false });
  await expect.poll(() => readMipError(page)).toBeLessThan(mipTolerance);
}

test('renders the TMTV grid and rotates the PET maximum intensity projection', async ({
  page,
  viewportPageObject,
}) => {
  await visitStudyOptions(page, studyInstanceUID, { mode: 'tmtv', waitForNetworkIdle: false });

  // CT, PT and fusion, each as axial, sagittal and coronal, plus the MIP
  await expect(viewportPageObject.panes).toHaveCount(10);
  await checkForGridScreenshot({
    page,
    viewportPageObject,
    screenshotPath: screenShotPaths.tmtvRendering.tmtvDisplayedCorrectly,
  });

  // The MIP occupies less of the grid than the screenshot's tolerance.
  await checkMipRotation(page, viewportPageObject);
});

test('finishes the rotated PET projection on CPU even in a tall pane', async ({
  page,
  viewportPageObject,
}) => {
  await page.route('**/app-config.js*', async route => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text()) + '\nwindow.config.renderBackend = "cpu";',
    });
  });
  await visitStudyOptions(page, studyInstanceUID, { mode: 'tmtv', waitForNetworkIdle: false });
  await expect(viewportPageObject.panes).toHaveCount(10);
  await waitForViewportsRendered(page, { settle: false });
  expect(await page.evaluate(() => (window as any).cornerstone.getRenderBackend())).toBe('cpu');
  await checkMipRotation(page, viewportPageObject);

  // With the PET filling the tall pane, the full slab really does exceed the CPU budget.
  // The warning must explain a standing limit, and clear when the projection fits again.
  const indicator = (await viewportPageObject.getById(mipId)).pane.getByTestId(
    'fidelity-indicator'
  );
  const { zoom } = await getPaneView(page, mipId);
  await setPaneZoom(page, mipId, 20);
  await expect(indicator).toHaveAccessibleName('Image fidelity: reduced');
  await indicator.hover();
  await expect(page.getByRole('tooltip')).toContainText(
    'Detail is reduced to keep rendering responsive'
  );
  await setPaneZoom(page, mipId, zoom);
  await expect(indicator).toHaveAccessibleName('Image fidelity: full resolution');
  await expect.poll(() => readMipError(page)).toBeLessThan(mipTolerance);
});

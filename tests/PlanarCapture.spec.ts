import type { Download, Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { expect, test, visitStudy } from './utils';

const CAPTURE_ID = 'cornerstone-viewport-download-form';

async function savedPixels(page: Page, download: Download) {
  const file = await readFile(await download.path());
  return page.evaluate(async base64 => {
    const image = new Image();
    image.src = 'data:image/jpeg;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    // Ignore the optional warning banner. In a grayscale CT, chromatic pixels
    // in this area belong to the overlaid annotation.
    const pixels = ctx.getImageData(0, 0, image.width, image.height - 90).data;
    let grayscale = 0;
    let colored = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) > 40) {
        colored++;
      } else if (r > 30 && r < 245) {
        grayscale++;
      }
    }
    return { width: image.width, height: image.height, grayscale, colored };
  }, file.toString('base64'));
}

test('the saved CT shows the measurement only when requested and the preview leaves no group', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
  DOMOverlayPageObject,
}) => {
  await visitStudy(page, '1.3.6.1.4.1.25403.345050719074.3824.20170125095438.5', 'viewer', 2000);
  await mainToolbarPageObject.measurementTools.length.click();
  const active = await viewportPageObject.active;
  await active.clickAt([
    { x: 364, y: 234 },
    { x: 544, y: 232 },
  ]);
  await DOMOverlayPageObject.viewport.measurementTracking.confirm.click();

  const modal = DOMOverlayPageObject.dialog.captureViewport;
  async function capture(include: boolean, dimensions?: [number, number]) {
    await mainToolbarPageObject.capture.click();
    await expect(modal.includeAnnotations).toBeChecked();
    if (!include) {
      await modal.toggleAnnotations();
      await expect(modal.includeAnnotations).not.toBeChecked();
    }
    if (dimensions) {
      await modal.width.fill(String(dimensions[0]));
      await modal.height.fill(String(dimensions[1]));
    }
    const downloading = page.waitForEvent('download', { timeout: 20000 });
    await modal.saveButton.click();
    const download = await downloading;
    await expect(modal.saveButton).toBeHidden();
    await expect
      .poll(() =>
        page.evaluate(id => {
          const { cornerstone, cornerstoneTools } = window as any;
          return (
            !!cornerstone.getEnabledElementByViewportId(id)?.viewport ||
            !!cornerstoneTools.ToolGroupManager.getToolGroup(id)
          );
        }, CAPTURE_ID)
      )
      .toBe(false);
    return savedPixels(page, download);
  }

  const withMark = await capture(true);
  const withoutMark = await capture(false);
  const rectangle = await capture(false, [640, 380]);
  expect(rectangle).toMatchObject({ width: 640, height: 380, colored: 0 });
  expect(rectangle.grayscale).toBeGreaterThan(10000);
  for (const image of [withMark, withoutMark]) {
    expect(image).toMatchObject({ width: 512, height: 512 });
    expect(image.grayscale).toBeGreaterThan(10000);
  }
  expect(withoutMark.colored).toBe(0);
  expect(withMark.colored).toBeGreaterThan(100);
});

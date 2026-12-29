import type { Locator, Page } from '@playwright/test';
import { addOHIFConfiguration, expect, test, visitStudy, waitForViewportsRendered } from './utils';

/**
 * The fusion panes of the TMTV layout are narrow: about 240 pixels wide in the
 * 1280 x 720 window of the suite. With the colorbar on, a row of controls runs
 * along the bottom of such a pane, between the button in the bottom-left corner
 * that closes the colorbar and the slice scrollbar along the right edge. The
 * row stays clear of both, so each takes its own clicks: Threshold, the last
 * control of the row, opens its menu and leaves the slice alone, the scrollbar
 * beside it moves the slice, and the button in the corner closes the colorbar.
 * In narrower panes the gaps between the controls close, and then the colorbar
 * gives up more width, so it never covers its neighbours. In a column along the
 * left or right edge, the colorbars give up height instead, so the column stays
 * in the pane. A wide pane keeps its colorbar at two fifths of its width.
 */

const tmtvStudy = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
/** A PET/CT of a patient, LUNG DELAYS. */
const petCtStudy = '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';
const fusionIds = ['fusionAXIAL', 'fusionSAGITTAL', 'fusionCoronal'];

/** Opens a menu of a viewport action button and returns its popover. */
async function openMenu(page: Page, pane: Locator, buttonId: string) {
  const trigger = pane.locator('[aria-controls]', { has: page.getByTestId(buttonId) });
  await pane.getByTestId(buttonId).click();
  const menu = page.locator(`[id="${await trigger.getAttribute('aria-controls')}"]`);
  await expect(menu).toBeVisible();
  return menu;
}

/** Turns the colorbar of a pane on and returns it. */
async function showColorbar(page: Page, pane: Locator, viewportId: string) {
  await pane.hover();
  const menu = await openMenu(page, pane, 'windowLevelMenu-btn');
  await menu.getByRole('switch').click();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  const colorbar = page.locator(`[id^="colorbar-container-${viewportId}-"]`);
  await expect(colorbar.first()).toBeVisible();
  return colorbar;
}

function readSlice(page: Page, viewportId: string): Promise<number> {
  return page.evaluate(
    id =>
      (window as any).services.cornerstoneViewportService
        .getCornerstoneViewport(id)
        .getSliceIndex(),
    viewportId
  );
}

test.describe('the controls along the colorbar of a narrow fusion pane', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, tmtvStudy, 'tmtv', 2000);
    await waitForViewportsRendered(page);
  });

  for (const viewportId of fusionIds) {
    test(`${viewportId}: Threshold, the scrollbar and the close button each take their own clicks`, async ({
      page,
      viewportPageObject,
    }) => {
      const { pane } = await viewportPageObject.getById(viewportId);
      const box = await pane.boundingBox();
      const colorbar = await showColorbar(page, pane, viewportId);

      // The other controls along the colorbar show while the pointer is in the
      // band at the bottom of the pane.
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.95);
      const slice = await readSlice(page, viewportId);
      const threshold = pane.getByTestId('thresholdMenu-btn');
      const menu = await openMenu(page, pane, 'thresholdMenu-btn');
      await expect(menu.getByRole('slider')).toBeVisible();
      expect(await readSlice(page, viewportId)).toBe(slice);
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();

      // The row ends before the scrollbar begins. The colorbar gives up the
      // width for that: it stays between its neighbours, readable, and drawn
      // across its whole width.
      const scrollbar = pane.getByRole('slider', { name: 'Image navigation scrollbar' });
      const track = await scrollbar.boundingBox();
      const control = await threshold.boundingBox();
      expect(control.x + control.width).toBeLessThanOrEqual(track.x);
      const bar = await colorbar.boundingBox();
      const before = await pane.getByTestId('voiManualControlMenu-btn').boundingBox();
      const after = await pane.getByTestId('opacityMenu-btn').boundingBox();
      expect(bar.x).toBeGreaterThanOrEqual(before.x + before.width);
      expect(bar.x + bar.width).toBeLessThanOrEqual(after.x);
      expect(bar.width).toBeGreaterThanOrEqual(40);
      expect((await colorbar.locator('canvas').first().boundingBox()).width).toBeCloseTo(
        bar.width,
        0
      );

      // At the height of the row, the scrollbar moves the slice.
      await scrollbar.click({
        position: { x: track.width / 2, y: control.y + control.height / 2 - track.y },
      });
      await expect.poll(() => readSlice(page, viewportId)).not.toBe(slice);
      await expect(scrollbar).toHaveAttribute(
        'aria-valuenow',
        String(await readSlice(page, viewportId))
      );

      // While the colorbar is on, the button in the bottom-left corner closes it.
      await pane.getByTestId('windowLevelMenu-btn').click();
      await expect(colorbar).toHaveCount(0);
    });
  }
});

// At 1100 the gaps close and the colorbar keeps 40 pixels. At 1024 four buttons
// and 40 pixels do not fit either, and the colorbar gives up width too. At 960
// the pane is narrower than four buttons and a colorbar as wide as it is tall:
// the colorbar keeps that width over the edges of its neighbours.
for (const windowWidth of [1100, 1024, 960]) {
  test.describe(`a fusion pane too narrow for the whole row, in a window ${windowWidth} wide`, () => {
    test.use({ viewport: { width: windowWidth, height: 720 } });

    test('keeps a colorbar that draws without errors, and its neighbours open', async ({
      page,
      viewportPageObject,
    }) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await visitStudy(page, tmtvStudy, 'tmtv', 2000);
      await waitForViewportsRendered(page);
      const { pane } = await viewportPageObject.getById('fusionSAGITTAL');
      const box = await pane.boundingBox();
      // Narrower than the row with its colorbar at 40 pixels, less the room it
      // keeps on both sides.
      expect(box.width).toBeLessThan(224);
      const colorbar = await showColorbar(page, pane, 'fusionSAGITTAL');

      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.95);
      const bar = await colorbar.boundingBox();
      if (windowWidth === 1100) {
        expect(bar.width).toBeCloseTo(40, 0);
      }
      // At least as wide as tall, Cornerstone draws it across, all along its width.
      expect(bar.width).toBeGreaterThanOrEqual(bar.height);
      expect((await colorbar.locator('canvas').first().boundingBox()).width).toBeCloseTo(
        bar.width,
        0
      );
      if (windowWidth > 960) {
        const before = await pane.getByTestId('voiManualControlMenu-btn').boundingBox();
        const after = await pane.getByTestId('opacityMenu-btn').boundingBox();
        expect(bar.x).toBeGreaterThanOrEqual(before.x + before.width);
        expect(bar.x + bar.width).toBeLessThanOrEqual(after.x);
      }
      for (const buttonId of ['voiManualControlMenu-btn', 'opacityMenu-btn', 'thresholdMenu-btn']) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.95);
        const menu = await openMenu(page, pane, buttonId);
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
      }
      expect(errors).toEqual([]);
    });
  });
}

// A supported customization of the TMTV toolbar puts the controls in a column in
// the middle of the left or right edge. A fusion pane shows the bars of both
// the CT and the PET there.
for (const section of ['leftMiddle', 'rightMiddle']) {
  test(`a column of controls in ${section} stays in a fusion pane, and each control opens`, async ({
    page,
    viewportPageObject,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await addOHIFConfiguration(page, {
      customizationService: {
        mode: {
          tmtv: {
            'tmtv.toolbarSections': {
              $merge: {
                'viewportActionMenu.bottomMiddle': [],
                [`viewportActionMenu.${section}`]: ['AdvancedRenderingControls'],
              },
            },
          },
        },
      },
    });
    await visitStudy(page, petCtStudy, 'tmtv', 2000);
    await waitForViewportsRendered(page);
    const { pane } = await viewportPageObject.getById('fusionSAGITTAL');
    const box = await pane.boundingBox();
    const colorbars = await showColorbar(page, pane, 'fusionSAGITTAL');
    await expect(colorbars).toHaveCount(2);

    // The other controls show while the pointer is in the band along the edge.
    const band = section === 'leftMiddle' ? 0.05 : 0.95;
    for (const buttonId of [
      'windowLevelMenuEmbedded-btn',
      'voiManualControlMenu-btn',
      'opacityMenu-btn',
      'thresholdMenu-btn',
    ]) {
      await page.mouse.move(box.x + box.width * band, box.y + box.height / 2);
      const control = await pane.getByTestId(buttonId).boundingBox();
      expect(control.y).toBeGreaterThanOrEqual(box.y);
      expect(control.y + control.height).toBeLessThanOrEqual(box.y + box.height);
      const menu = await openMenu(page, pane, buttonId);
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }

    // The bars stay between their neighbours, taller than wide, drawn all along.
    const above = await pane.getByTestId('voiManualControlMenu-btn').boundingBox();
    const below = await pane.getByTestId('opacityMenu-btn').boundingBox();
    for (const colorbar of await colorbars.all()) {
      const bar = await colorbar.boundingBox();
      expect(bar.y).toBeGreaterThanOrEqual(above.y + above.height);
      expect(bar.y + bar.height).toBeLessThanOrEqual(below.y);
      expect(bar.height).toBeGreaterThan(bar.width);
      expect((await colorbar.locator('canvas').first().boundingBox()).height).toBeCloseTo(
        bar.height,
        0
      );
    }
    expect(errors).toEqual([]);
  });
}

test('a wide pane keeps its colorbar at two fifths of its width', async ({
  page,
  viewportPageObject,
}) => {
  await visitStudy(page, tmtvStudy, 'viewer', 1000);
  await waitForViewportsRendered(page);
  const { pane } = await viewportPageObject.getById('default');
  const box = await pane.boundingBox();
  const colorbar = await showColorbar(page, pane, 'default');

  await expect
    .poll(async () => (await colorbar.boundingBox()).width)
    .toBeCloseTo(box.width / 2.5, 0);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.95);
  const menu = await openMenu(page, pane, 'thresholdMenu-btn');
  await expect(menu.getByRole('slider')).toBeVisible();
});

import type { Locator, Page } from '@playwright/test';
import { expect, test, visitStudy, waitForViewportsRendered } from './utils';

/**
 * The window level, Color LUT and advanced window menus act on one image layer
 * of a Cornerstone 6 planar pane: the source, or a layer fused over it. They
 * open on the top layer, change only the layer they name, follow the layers
 * that the pane shows, and a preview gives back the appearance it changed.
 */

type Range = { lower: number; upper: number };
type Layer = {
  displaySetId: string;
  modality: string;
  seriesDescription: string;
  colormap?: string;
  opacityMapping?: unknown;
  opacity?: number;
  voiRange?: Range;
};

const tmtvStudy = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
const fusionId = 'fusionAXIAL';

/** The image layers of a pane, source first, with the appearance Cornerstone draws them with. */
function readLayers(page: Page, viewportId = fusionId): Promise<Layer[]> {
  return page.evaluate(id => {
    const { services } = window as any;
    const viewport = services.cornerstoneViewportService.getCornerstoneViewport(id);
    return viewport.getDisplaySets({ includeSegmentations: false }).map(({ displaySetId }) => {
      const { colormap, opacity, voiRange } =
        viewport.getEffectiveDisplaySetAppearance(displaySetId);
      const displaySet = services.displaySetService.getDisplaySetByUID(displaySetId);
      return {
        displaySetId,
        modality: displaySet.Modality,
        seriesDescription: displaySet.SeriesDescription,
        colormap: colormap?.name,
        opacityMapping: colormap?.opacityMapping,
        opacity,
        voiRange,
      };
    });
  }, viewportId);
}

/** The VOI range that a window gives on a layer, with the VOI LUT function of that layer. */
function rangeOf(page: Page, displaySetId: string, windowWidth: number, windowCenter: number) {
  return page.evaluate(
    ({ id, displaySetId, windowWidth, windowCenter }) => {
      const { services, cornerstone } = window as any;
      const viewport = services.cornerstoneViewportService.getCornerstoneViewport(id);
      return cornerstone.utilities.windowLevel.toLowHighRange(
        windowWidth,
        windowCenter,
        viewport.getVOILUTState(displaySetId)?.VOILUTFunction
      );
    },
    { id: fusionId, displaySetId, windowWidth, windowCenter }
  );
}

/** Opens a menu of a viewport action button and returns its popover. */
async function openMenu(page: Page, pane: Locator, buttonId: string) {
  const trigger = pane.locator('[aria-controls]', { has: page.getByTestId(buttonId) });
  await pane.getByTestId(buttonId).click();
  const menu = page.locator(`[id="${await trigger.getAttribute('aria-controls')}"]`);
  await expect(menu).toBeVisible();
  return menu;
}

async function openWindowLevelMenu(page: Page, pane: Locator) {
  await pane.hover();
  return openMenu(page, pane, 'windowLevelMenu-btn');
}

/** The pane shows the colorbar and, along it, the advanced rendering controls. */
async function showColorbar(page: Page, pane: Locator) {
  const menu = await openWindowLevelMenu(page, pane);
  await menu.getByRole('switch').click();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}

test.describe('the layer menus of a PET/CT fusion pane', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, tmtvStudy, 'tmtv', 2000);
    await waitForViewportsRendered(page);
  });

  test('the Color LUT opens on the PET and colors only the PET', async ({
    page,
    viewportPageObject,
  }) => {
    const fusion = await viewportPageObject.getById(fusionId);
    const [ct, pt] = await readLayers(page);
    expect([ct.modality, pt.modality]).toEqual(['CT', 'PT']);

    const menu = await openWindowLevelMenu(page, fusion.pane);
    await menu.getByText('Color LUT', { exact: true }).click();
    await expect(menu.getByRole('tab', { name: 'PT' })).toHaveAttribute('aria-selected', 'true');
    await menu.getByText('Hot Iron', { exact: true }).click();

    // The PET keeps the opacity mapping of the protocol and is blended at half opacity.
    await expect
      .poll(() => readLayers(page))
      .toEqual([ct, { ...pt, colormap: 'hot_iron', opacity: 0.5 }]);
  });

  test('SUV menu presets and hotkeys window the PET in absolute units, leaving the CT alone', async ({
    page,
    viewportPageObject,
  }) => {
    const fusion = await viewportPageObject.getById(fusionId);
    const [ct, pt] = await readLayers(page);
    const readWindows = async () => (await readLayers(page)).map(layer => layer.voiRange);
    const menu = await openWindowLevelMenu(page, fusion.pane);
    await menu.getByText('Modality Window Presets', { exact: true }).click();
    await menu.getByText('0 – 7', { exact: true }).click();
    await expect.poll(readWindows).toEqual([ct.voiRange, { lower: 0, upper: 7 }]);

    await page.evaluate(
      ({ viewportId, displaySetInstanceUID }) => {
        const { services, commandsManager } = window as any;
        services.viewportGridService.setActiveViewportId(viewportId);
        commandsManager.runCommand('setWindowLevelPreset', {
          presetName: 'pt-suv-3',
          displaySetInstanceUID,
        });
      },
      { viewportId: fusionId, displaySetInstanceUID: pt.displaySetId }
    );
    await expect.poll(readWindows).toEqual([ct.voiRange, { lower: 0, upper: 3 }]);
  });

  test('the presets open on the PET, and the CT tab windows only the CT; a preview gives the window back', async ({
    page,
    viewportPageObject,
  }) => {
    const fusion = await viewportPageObject.getById(fusionId);
    const [ct, pt] = await readLayers(page);
    const readWindows = async () => (await readLayers(page)).map(layer => layer.voiRange);

    let menu = await openWindowLevelMenu(page, fusion.pane);
    await menu.getByText('Modality Window Presets', { exact: true }).click();
    await expect(menu.getByRole('tab', { name: 'PT' })).toHaveAttribute('aria-selected', 'true');
    await menu.getByRole('tab', { name: 'CT' }).click();
    await menu.getByText('Lung', { exact: true }).click();
    const lung = await rangeOf(page, ct.displaySetId, 1500, -600);
    await expect.poll(readWindows).toEqual([lung, pt.voiRange]);

    menu = await openWindowLevelMenu(page, fusion.pane);
    await menu.getByText('Modality Window Presets', { exact: true }).click();
    await menu.getByRole('tab', { name: 'CT' }).click();
    await menu.getByRole('switch').click();
    await menu.getByText('Bone', { exact: true }).hover();
    await expect
      .poll(readWindows)
      .toEqual([await rangeOf(page, ct.displaySetId, 2500, 480), pt.voiRange]);
    await menu.getByText('Brain', { exact: true }).hover();
    await expect
      .poll(readWindows)
      .toEqual([await rangeOf(page, ct.displaySetId, 80, 40), pt.voiRange]);

    // The pointer leaves the presets: the window that the reader chose is back.
    await page.mouse.move(1, 1);
    await expect.poll(readWindows).toEqual([lung, pt.voiRange]);

    // Escape closes the menu over a preset: the window is back too.
    await menu.getByText('Bone', { exact: true }).hover();
    await expect.poll(readWindows).not.toEqual([lung, pt.voiRange]);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect.poll(readWindows).toEqual([lung, pt.voiRange]);
  });

  test('the advanced window menu names the layer it windows, and windows only that layer', async ({
    page,
    viewportPageObject,
  }) => {
    const fusion = await viewportPageObject.getById(fusionId);
    const [ct, pt] = await readLayers(page);
    await showColorbar(page, fusion.pane);

    const box = await fusion.pane.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.95);
    const menu = await openMenu(page, fusion.pane, 'voiManualControlMenu-btn');
    const picker = menu.getByRole('combobox');
    const [lower, upper] = [menu.locator('input').first(), menu.locator('input').last()];

    await expect(picker).toHaveText(pt.seriesDescription);
    await expect(lower).toHaveValue(String(pt.voiRange.lower));
    await expect(upper).toHaveValue(String(pt.voiRange.upper));

    await picker.click();
    await page.getByRole('option', { name: ct.seriesDescription }).click();
    await expect(picker).toHaveText(ct.seriesDescription);
    await expect(upper).toHaveValue(String(ct.voiRange.upper));

    await lower.fill('-500');
    await lower.press('Enter');
    await expect
      .poll(async () => (await readLayers(page)).map(layer => layer.voiRange))
      .toEqual([{ lower: -500, upper: ct.voiRange.upper }, pt.voiRange]);
  });

  test('along the colorbar, the other controls show while the pointer is near them', async ({
    page,
    viewportPageObject,
  }) => {
    const fusion = await viewportPageObject.getById(fusionId);
    await showColorbar(page, fusion.pane);
    const box = await fusion.pane.boundingBox();
    const control = fusion.pane
      .getByTestId('voiManualControlMenu-btn')
      .locator('xpath=ancestor::div[contains(@class, "opacity-")][1]');

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(control).toHaveClass(/opacity-0/);

    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.95);
    await expect(control).toHaveClass(/opacity-100/);
    await fusion.pane.getByTestId('voiManualControlMenu-btn').hover();
    await expect(control).toHaveClass(/opacity-100/);

    // Out of the pane, at the height of the band, the controls hide.
    await page.mouse.move(box.x - 15, box.y + box.height * 0.95);
    await expect(control).toHaveClass(/opacity-0/);
  });

  test('the Color LUT follows the layers that the pane shows', async ({
    page,
    viewportPageObject,
  }) => {
    const fusion = await viewportPageObject.getById(fusionId);
    const [ct, pt] = await readLayers(page);
    const setLayers = (layers: object[]) =>
      page.evaluate(
        ({ id, layers }) => {
          const { viewportGridService } = (window as any).services;
          const pane = viewportGridService.getAssignment(id);
          return viewportGridService.setAssignments([{ ...pane, layers }]);
        },
        { id: fusionId, layers }
      );

    const menu = await openWindowLevelMenu(page, fusion.pane);
    await menu.getByText('Color LUT', { exact: true }).click();
    await expect(menu.getByRole('tab', { name: 'PT' })).toHaveAttribute('aria-selected', 'true');

    // The pane drops the PET: the menu acts on the CT, and leaves its opacity alone.
    await setLayers([]);
    await expect.poll(async () => (await readLayers(page)).length).toBe(1);
    await expect(menu.getByRole('tab')).toHaveCount(0);
    await menu.getByText('Hot Iron', { exact: true }).click();
    await expect.poll(() => readLayers(page)).toEqual([{ ...ct, colormap: 'hot_iron' }]);

    // The PET comes back over the CT: the menu opens on it again.
    await setLayers([{ displaySetId: pt.displaySetId }]);
    await expect.poll(async () => (await readLayers(page)).length).toBe(2);
    const reopened = await openWindowLevelMenu(page, fusion.pane);
    await reopened.getByText('Color LUT', { exact: true }).click();
    await expect(reopened.getByRole('tab', { name: 'PT' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
  });
});

test.describe('the rendering menu of a volume3d pane', () => {
  test('offers the rendering options, which light the preset of the volume', async ({
    page,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await visitStudy(
      page,
      '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785',
      'viewer',
      2000
    );
    await mainToolbarPageObject.layoutSelection.threeDOnly.click();
    await waitForViewportsRendered(page);
    const pane = await viewportPageObject.active;
    await expect.poll(() => pane.getViewportType()).toBe('volume3d');
    const viewportId = await pane.pane
      .locator('[data-viewportid]')
      .first()
      .getAttribute('data-viewportid');
    const readShade = () =>
      page.evaluate(id => {
        const { services, cornerstone } = window as any;
        const { preset } = services.cornerstoneViewportService
          .getCornerstoneViewport(id)
          .getEffectiveDisplaySetAppearance();
        const named =
          typeof preset === 'string'
            ? cornerstone.CONSTANTS.VIEWPORT_PRESETS.find(item => item.name === preset)
            : preset;
        return named?.shade;
      }, viewportId);

    const menu = await openWindowLevelMenu(page, pane.pane);
    await expect(menu.getByText('Color LUT', { exact: true })).toHaveCount(0);
    await expect(menu.getByText('Modality Window Presets', { exact: true })).toHaveCount(0);
    await expect(menu.getByText('Rendering Presets', { exact: true })).toBeVisible();
    await menu.getByText('Rendering Options', { exact: true }).click();

    const shade = menu.getByRole('switch');
    const before = await readShade();
    await expect(shade).toHaveAttribute('aria-checked', String(before === '1'));
    await shade.click();
    await expect.poll(readShade).toBe(before === '1' ? '0' : '1');
    await expect(shade).toHaveAttribute('aria-checked', String(before !== '1'));
  });
});

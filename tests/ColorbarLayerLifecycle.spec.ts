import type { Locator, Page } from '@playwright/test';
import { holdFrames } from './utils/holdFrames';
import { expect, test, visitStudy, waitForViewportsRendered } from './utils';

/**
 * The colorbar of a Cornerstone 6 pane follows the image layers that the pane
 * commits: the bar of a layer that leaves goes, the bars that still apply stay
 * with the colormap and the window of the reader, and a pane that leaves the
 * layout takes its colorbar with it. The threshold bounds of a layer span the
 * data of the layer that has arrived, not the image on display: an open menu
 * follows the images or the frames of a volume as they arrive, and keeps its
 * bounds as the pane scrolls.
 */

type Range = { lower: number; upper: number };
type Layer = { displaySetId: string; modality: string; colormap?: string; voiRange?: Range };

const tmtvStudy = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
const nacSeries = '2.16.840.1.114362.1.12114306.25269253871.642214903.266.509';
const ac192Series = '2.16.840.1.114362.1.12114306.25269253871.642214905.509.634';
const fusionId = 'fusionAXIAL';

/** The image layers of a pane, source first, with what Cornerstone draws them with. */
function readLayers(page: Page, viewportId = fusionId): Promise<Layer[]> {
  return page.evaluate(id => {
    const { services } = window as any;
    const viewport = services.cornerstoneViewportService.getCornerstoneViewport(id);
    return viewport.getDisplaySets({ includeSegmentations: false }).map(({ displaySetId }) => {
      const { colormap, voiRange } = viewport.getEffectiveDisplaySetAppearance(displaySetId);
      return {
        displaySetId,
        modality: services.displaySetService.getDisplaySetByUID(displaySetId).Modality,
        colormap: colormap?.name,
        voiRange,
      };
    });
  }, viewportId);
}

/** The bars that the colorbar service keeps for a pane, and the bars that the pane shows. */
function readColorbar(page: Page, viewportId = fusionId) {
  return page.evaluate(id => {
    const { colorbarService } = (window as any).services;
    const prefix = `colorbar-container-${id}-`;
    return {
      bars: (colorbarService.getViewportColorbar(id) ?? []).map(
        ({ displaySetInstanceUID, colorbar }) => [
          displaySetInstanceUID,
          colorbar.activeColormapName,
        ]
      ),
      shown: [...document.querySelectorAll(`[id^="${prefix}"]`)].map(element =>
        element.id.slice(prefix.length)
      ),
    };
  }, viewportId);
}

function setLayers(page: Page, layers: object[], viewportId = fusionId) {
  return page.evaluate(
    ({ id, layers }) => {
      const { viewportGridService } = (window as any).services;
      return viewportGridService.setAssignments([
        { ...viewportGridService.getAssignment(id), layers },
      ]);
    },
    { id: viewportId, layers }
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

/** Turns the colorbar of a pane on, which shows the advanced rendering controls along it. */
async function showColorbar(page: Page, pane: Locator) {
  await pane.hover();
  const menu = await openMenu(page, pane, 'windowLevelMenu-btn');
  await menu.getByRole('switch').click();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}

/** Opens the threshold menu along the colorbar; the bounds of its slider, while it stays open. */
async function openThreshold(page: Page, pane: Locator) {
  const box = await pane.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.95);
  const slider = (await openMenu(page, pane, 'thresholdMenu-btn')).getByRole('slider');
  return async () => ({
    min: Number(await slider.getAttribute('aria-valuemin')),
    max: Number(await slider.getAttribute('aria-valuemax')),
  });
}

/** The range of the values of the images of a series that are in the cache, and how many are. */
function readCachedRange(page: Page, seriesInstanceUID: string) {
  return page.evaluate(series => {
    const { services, cornerstone } = window as any;
    const { imageIds } = services.displaySetService
      .getActiveDisplaySets()
      .find(displaySet => displaySet.SeriesInstanceUID === series);
    const images = imageIds.map(imageId => cornerstone.cache.getImage(imageId)).filter(Boolean);
    return {
      min: Math.min(...images.map(image => image.minPixelValue)),
      max: Math.max(...images.map(image => image.maxPixelValue)),
      cached: images.length,
      total: imageIds.length,
    };
  }, seriesInstanceUID);
}

function displaySetOf(page: Page, seriesInstanceUID: string): Promise<string> {
  return page.evaluate(
    series =>
      (window as any).services.displaySetService
        .getActiveDisplaySets()
        .find(displaySet => displaySet.SeriesInstanceUID === series).displaySetInstanceUID,
    seriesInstanceUID
  );
}

/** Waits until a pane draws a display set, without waiting for the network to settle. */
function waitForPane(page: Page, viewportId: string, displaySetId: string) {
  return page.waitForFunction(
    ({ viewportId, displaySetId }) => {
      const state = (window as any).services?.cornerstoneViewportService?.getViewportState(
        viewportId
      );
      return state?.status === 'rendered' && state.committed?.displaySetIds.includes(displaySetId);
    },
    { viewportId, displaySetId }
  );
}

test.describe('the colorbar of a PET/CT fusion pane', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, tmtvStudy, 'tmtv', 2000);
    await waitForViewportsRendered(page);
  });

  test('drops the PET bar with the PET, keeps the CT bar with the choices of the reader, and gives the PET a bar again', async ({
    page,
    viewportPageObject,
  }) => {
    const fusion = await viewportPageObject.getById(fusionId);
    const [ct, pt] = await readLayers(page);
    expect([ct.modality, pt.modality]).toEqual(['CT', 'PT']);

    await showColorbar(page, fusion.pane);
    // A bar at the bottom of a fusion shows the PET, the top layer.
    await expect
      .poll(() => readColorbar(page))
      .toEqual({
        bars: [
          [ct.displaySetId, 'Grayscale'],
          [pt.displaySetId, pt.colormap],
        ],
        shown: [pt.displaySetId],
      });

    // The reader colors and windows the CT.
    await page.evaluate(
      ({ id, displaySetInstanceUID }) => {
        const { commandsManager } = window as any;
        commandsManager.runCommand('setViewportColormap', {
          viewportId: id,
          displaySetInstanceUID,
          colormap: { name: 'hot_iron' },
        });
        commandsManager.runCommand('setViewportWindowLevel', {
          viewportId: id,
          displaySetInstanceUID,
          windowWidth: 1500,
          windowCenter: -600,
        });
      },
      { id: fusionId, displaySetInstanceUID: ct.displaySetId }
    );
    const [chosen] = await readLayers(page);
    expect(chosen.colormap).toBe('hot_iron');

    // The pane drops the PET: its bar goes, the CT bar shows what the CT is drawn with.
    await setLayers(page, []);
    await expect
      .poll(() => readColorbar(page))
      .toEqual({
        bars: [[ct.displaySetId, 'hot_iron']],
        shown: [ct.displaySetId],
      });
    expect(await readLayers(page)).toEqual([chosen]);

    // The PET comes back: it gets its bar again, and the CT keeps the choices of the reader.
    await setLayers(page, [{ displaySetId: pt.displaySetId }]);
    await expect.poll(async () => (await readLayers(page)).length).toBe(2);
    const [ctBack, ptBack] = await readLayers(page);
    expect(ctBack).toEqual(chosen);
    await expect
      .poll(() => readColorbar(page))
      .toEqual({
        bars: [
          [ct.displaySetId, 'hot_iron'],
          [pt.displaySetId, ptBack.colormap ?? 'Grayscale'],
        ],
        shown: [pt.displaySetId],
      });
  });

  test('a pane that leaves the layout takes its colorbar with it', async ({
    page,
    viewportPageObject,
  }) => {
    const fusion = await viewportPageObject.getById(fusionId);
    await showColorbar(page, fusion.pane);
    await expect.poll(async () => (await readColorbar(page)).bars.length).toBe(2);

    await page.evaluate(() =>
      (window as any).services.viewportGridService.setLayout({ numRows: 1, numCols: 1 })
    );

    await expect
      .poll(() =>
        page.evaluate(() => Object.keys((window as any).services.colorbarService.getState()))
      )
      .toEqual([]);
    await expect(page.locator('[id^="colorbar-container-"]')).toHaveCount(0);
  });
});

test.describe('the threshold bounds of a layer', () => {
  test('span the images of a stack that arrived, grow as the others arrive, and stay as the pane scrolls', async ({
    page,
    viewportPageObject,
  }) => {
    await visitStudy(page, tmtvStudy, 'viewer', 1000);
    await waitForViewportsRendered(page);
    const nac = await displaySetOf(page, nacSeries);
    const openingSop = await page.evaluate(
      id =>
        /instances\/([^/]+)\/frames/.exec(
          (window as any).services.displaySetService.getDisplaySetByUID(id).imageIds[24]
        )?.[1],
      nac
    );
    // Only the image that the pane opens on arrives; the others wait.
    const frames = await holdFrames(page, nacSeries, sop => sop !== openingSop);

    await page.evaluate(
      source =>
        (window as any).services.viewportGridService.setAssignments([
          { viewportId: 'default', source, view: { initialImageIdIndex: 24 } },
        ]),
      nac
    );
    await waitForPane(page, 'default', nac);
    const pane = (await viewportPageObject.getById('default')).pane;
    await showColorbar(page, pane);
    const bounds = await openThreshold(page, pane);

    const loading = await readCachedRange(page, nacSeries);
    expect(loading.cached).toBeLessThan(loading.total);
    expect(await bounds()).toEqual({ min: loading.min, max: loading.max });

    // The menu stays open while the other images arrive.
    await frames.release();
    await expect
      .poll(async () => (await readCachedRange(page, nacSeries)).cached, { timeout: 30_000 })
      .toBe(loading.total);
    const series = await readCachedRange(page, nacSeries);
    expect(series.max).toBeGreaterThan(loading.max);
    await expect.poll(bounds).toEqual({ min: series.min, max: series.max });

    // Cornerstone gives the range of the image on display; the bounds do not follow it.
    const onDisplay = () =>
      page.evaluate(
        id =>
          (window as any).services.cornerstoneViewportService
            .getCornerstoneViewport('default')
            .getScalarRange(id),
        nac
      );
    const before = await onDisplay();
    for (const index of [0, 10, 40]) {
      await page.evaluate(
        index =>
          (window as any).services.cornerstoneViewportService
            .getCornerstoneViewport('default')
            .setImageIdIndex(index),
        index
      );
      expect(await bounds()).toEqual({ min: series.min, max: series.max });
    }
    expect(await onDisplay()).not.toEqual(before);
  });

  test('follow the frames of a volume as they arrive', async ({ page, viewportPageObject }) => {
    /** Shows the PET in the pane of the viewer, in a plane that Cornerstone cuts from its volume. */
    const openPet = (orientation?: string) =>
      page.evaluate(
        async ({ series, orientation }) => {
          const { viewportGridService, displaySetService } = (window as any).services;
          const source = displaySetService
            .getActiveDisplaySets()
            .find(displaySet => displaySet.SeriesInstanceUID === series).displaySetInstanceUID;
          await viewportGridService.setAssignments([
            { viewportId: 'default', source, view: orientation ? { orientation } : {} },
          ]);
          return source;
        },
        { series: ac192Series, orientation }
      );

    // A first visit finds the frames of the PET that hold its highest value.
    await visitStudy(page, tmtvStudy, 'viewer', 1000);
    await waitForViewportsRendered(page);
    await openPet();
    await expect
      .poll(async () => (await readCachedRange(page, ac192Series)).cached, { timeout: 30_000 })
      .toBe((await readCachedRange(page, ac192Series)).total);
    const top = await page.evaluate(series => {
      const { services, cornerstone } = window as any;
      const maxima = services.displaySetService
        .getActiveDisplaySets()
        .find(displaySet => displaySet.SeriesInstanceUID === series)
        .imageIds.map(imageId => ({
          sop: /instances\/([^/]+)\/frames/.exec(imageId)?.[1],
          max: cornerstone.cache.getImage(imageId).maxPixelValue,
        }));
      const highest = Math.max(...maxima.map(entry => entry.max));
      return maxima.filter(entry => entry.max === highest).map(entry => entry.sop);
    }, ac192Series);

    // A second visit holds those frames back.
    const frames = await holdFrames(page, ac192Series, sop => top.includes(sop));
    await page.reload();
    await page.waitForFunction(() =>
      (window as any).services?.displaySetService
        ?.getActiveDisplaySets()
        .some(displaySet => displaySet.Modality === 'PT')
    );
    const pt = await openPet('sagittal');
    await waitForPane(page, 'default', pt);
    // Cornerstone draws the PET from its volume, not from its images.
    const reslice = await page.evaluate(
      id =>
        (window as any).services.cornerstoneViewportService
          .getCornerstoneViewport('default')
          .getRenderPlan()
          .find(layer => layer.displaySetId === id)?.reslice,
      pt
    );
    expect(reslice).not.toBe('none');
    // The other frames arrived; a held slice shows a copy of a neighbour meanwhile.
    await expect.poll(frames.held, { timeout: 30_000 }).toBeGreaterThanOrEqual(top.length);
    await expect
      .poll(async () => (await readCachedRange(page, ac192Series)).cached, { timeout: 30_000 })
      .toBe((await readCachedRange(page, ac192Series)).total);

    const pane = (await viewportPageObject.getById('default')).pane;
    const volumeRange = () =>
      page.evaluate(id => {
        const [min, max] =
          (window as any).services.cornerstoneViewportService
            .getCornerstoneViewport('default')
            .getScalarRange(id) ?? [];
        return { min, max };
      }, pt);
    await showColorbar(page, pane);
    const bounds = await openThreshold(page, pane);
    const partial = await volumeRange();
    expect(await bounds()).toEqual(partial);

    // The menu stays open: the arrival of the frames alone moves its bounds.
    await frames.release();
    await expect.poll(async () => (await volumeRange()).max).toBeGreaterThan(partial.max);
    await expect.poll(bounds).toEqual(await volumeRange());
  });
});

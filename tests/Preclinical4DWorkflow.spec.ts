import type { Page } from '@playwright/test';
import { expect, getViewportCanvasStats, test, waitForPaintToSettle } from './utils';
import { downloadAsString } from './utils/download';
import { countLabelmapVoxels, getDisplaySetUID, getPaneFindings } from './utils/findings';
import {
  holdDimensionGroup,
  PRECLINICAL_4D_STUDY_UID,
  visitPreclinical4D,
} from './utils/preclinical4D';
import { Preclinical4DPageObject } from './pages/Preclinical4DPageObject';

const MIDDLE_GROUPS = [19, 20, 21];
// The groups load in their order, so this one is the last.
const LAST_GROUP = 40;
const PT_PANES = ['ptAxial', 'ptSagittal', 'ptCoronal'];
const FUSION_PANES = ['fusionAxial', 'fusionSagittal', 'fusionCoronal'];

async function computedFor(page: Page, source: string) {
  return page.evaluate(id => {
    const { services } = window as unknown as { services: AppTypes.ServicesManager['services'] };
    return services.displaySetService
      .getActiveDisplaySets()
      .find(row => row.referencedDisplaySetInstanceUID === id)?.displaySetInstanceUID;
  }, source);
}

async function evictComputedImage(page: Page, displaySetId: string) {
  const evicted = await page.evaluate(id => {
    const { services, cornerstone } = window as unknown as {
      services: AppTypes.ServicesManager['services'];
      cornerstone: typeof import('@cornerstonejs/core');
    };
    const row = services.displaySetService.getDisplaySetByUID(id);
    cornerstone.cache.removeVolumeLoadObject(row.volumeId);
    return !cornerstone.cache.getVolume(row.volumeId);
  }, displaySetId);
  expect(evicted).toBe(true);
}

/** What each pane draws: its source, and its layers. */
async function getPaneSources(page: Page) {
  return page.evaluate(() => {
    const { viewportGridService } = (window as any).services;
    const panes = [...viewportGridService.getState().viewports.values()];
    return Object.fromEntries(
      panes.map(pane => [
        pane.viewportId,
        {
          source: pane.content?.source,
          layers: (pane.content?.layers ?? []).map(layer => layer.displaySetId),
        },
      ])
    ) as Record<string, { source?: string; layers: string[] }>;
  });
}

/** The 4D volume: the dimension group that it shows, whether that has loaded, the groups that have not. */
async function getDynamicVolumeState(page: Page) {
  return page.evaluate(() => {
    const volume = (window as any).cornerstone.cache
      .getVolumes()
      .find(candidate => candidate.isDynamicVolume?.());
    if (!volume) {
      return undefined;
    }
    const groups = Array.from({ length: volume.numDimensionGroups }, (_, i) => i + 1);
    return {
      shown: volume.dimensionGroupNumber as number,
      shownLoaded: volume.isDimensionGroupLoaded(volume.dimensionGroupNumber) as boolean,
      unloaded: groups.filter(group => !volume.isDimensionGroupLoaded(group)) as number[],
    };
  });
}

/** Waits for dimension groups of the 4D volume to load, or for every group. */
async function waitForDimensionGroups(page: Page, groups?: number[], timeout = 300_000) {
  await page.waitForFunction(
    groups => {
      const volume = (window as any).cornerstone.cache
        .getVolumes()
        .find(candidate => candidate.isDynamicVolume?.());
      if (!volume) {
        return false;
      }
      const all = groups ?? Array.from({ length: volume.numDimensionGroups }, (_, i) => i + 1);
      return all.every(group => volume.isDimensionGroupLoaded(group));
    },
    groups,
    { timeout, polling: 1000 }
  );
}

/** Whether a pane plays. */
async function isPlaying(page: Page) {
  return page.evaluate(() =>
    Object.values((window as any).services.cineService.getState().cines ?? {}).some(
      (cine: { isPlaying?: boolean }) => cine.isPlaying
    )
  );
}

/**
 * The voxels of the computed image against the same operation done in the
 * page over the images of the dimension groups in the cache, in single
 * precision and in the order of the groups: the largest difference, and the
 * voxels that are not zero.
 */
async function compareComputedImage(
  page: Page,
  computedUID: string,
  operation: 'SUM' | 'AVERAGE',
  groups: number[]
) {
  return page.evaluate(
    ({ computedUID, operation, groups }) => {
      const { cornerstone, services } = window as any;
      const volume = cornerstone.cache
        .getVolumes()
        .find(candidate => candidate.isDynamicVolume?.());
      const frameLength = volume.dimensions[0] * volume.dimensions[1];
      const expected = new Float32Array(frameLength * volume.dimensions[2]);
      for (const group of groups) {
        volume.getDimensionGroupImageIds(group).forEach((imageId, frame) => {
          const values = cornerstone.cache.getImage(imageId).voxelManager.getScalarData();
          for (let i = 0; i < frameLength; i++) {
            expected[frame * frameLength + i] += values[i];
          }
        });
      }
      if (operation === 'AVERAGE') {
        for (let i = 0; i < expected.length; i++) {
          expected[i] /= groups.length;
        }
      }
      const { volumeId } = services.displaySetService.getDisplaySetByUID(computedUID);
      const actual = cornerstone.cache
        .getVolume(volumeId)
        .voxelManager.getCompleteScalarDataArray();
      let maxDifference = 0;
      let nonZero = 0;
      for (let i = 0; i < expected.length; i++) {
        maxDifference = Math.max(maxDifference, Math.abs(actual[i] - expected[i]));
        if (actual[i]) {
          nonZero++;
        }
      }
      return { length: actual.length, expectedLength: expected.length, maxDifference, nonZero };
    },
    { computedUID, operation, groups }
  );
}

/**
 * The mean of the 4D series in the voxels of a segmentation, in each
 * dimension group, read in the page from the labelmap and the images of the
 * cache. The labelmap must be on the grid of the series.
 */
async function getSegmentationMeans(page: Page, segmentationId: string) {
  return page.evaluate(segmentationId => {
    const { cornerstone, services } = window as any;
    const volume = cornerstone.cache.getVolumes().find(candidate => candidate.isDynamicVolume?.());
    const mask = services.segmentationService.getLabelmapVolume(segmentationId);
    const sameGrid =
      JSON.stringify(mask.dimensions) === JSON.stringify(volume.dimensions) &&
      JSON.stringify(mask.spacing) === JSON.stringify(volume.spacing) &&
      JSON.stringify(mask.origin) === JSON.stringify(volume.origin);
    const labels = mask.voxelManager.getCompleteScalarDataArray();
    const indices = [];
    for (let i = 0; i < labels.length; i++) {
      if (labels[i]) {
        indices.push(i);
      }
    }
    const frameLength = volume.dimensions[0] * volume.dimensions[1];
    const means = Array.from({ length: volume.numDimensionGroups }, (_, index) => {
      const frames = volume
        .getDimensionGroupImageIds(index + 1)
        .map(imageId => cornerstone.cache.getImage(imageId).voxelManager.getScalarData());
      let sum = 0;
      for (const i of indices) {
        sum += frames[Math.floor(i / frameLength)][i % frameLength];
      }
      return sum / indices.length;
    });
    return { sameGrid, voxels: indices.length, means };
  }, segmentationId);
}

/**
 * The source images that a labelmap names: how many, and the dimension group of its own series
 * that each belongs to. An image of another series belongs to none.
 */
async function getReferencedGroups(page: Page, segmentationId: string) {
  return page.evaluate(segmentationId => {
    const { displaySetService, segmentationService } = (window as any).services;
    const { source, representationData } = segmentationService.getSegmentation(segmentationId);
    const { labelmaps, referencedImageIds } = representationData.Labelmap;
    const { dimensionGroups } = displaySetService.getDisplaySetByUID(
      source.displaySetId
    ).dynamicVolumeInfo;
    const layers = Object.values(labelmaps ?? {}) as { referencedImageIds?: string[] }[];
    const named: string[] = [
      ...new Set([
        ...layers.flatMap(layer => layer.referencedImageIds ?? []),
        ...(referencedImageIds ?? []),
      ]),
    ];
    const groupOf = (imageId: string) =>
      dimensionGroups.findIndex((group: string[]) => group.includes(imageId)) + 1 || undefined;
    return { images: named.length, groups: [...new Set(named.map(groupOf))] };
  }, segmentationId);
}

/** The dimension group that the statistics of the first segment describe, once it has some. */
async function getMeasuredGroup(page: Page, segmentationId: string) {
  return page.evaluate(segmentationId => {
    const { segmentationService } = (window as any).services;
    const stats = segmentationService.getSegmentation(segmentationId).segments[1]?.cachedStats;
    return stats?.namedStats?.count?.value ? (stats.dimensionGroupNumber as number) : undefined;
  }, segmentationId);
}

test.describe('the preclinical 4D workflow on a 4D PET of 40 dimension groups', () => {
  test.setTimeout(15 * 60_000);

  test.beforeEach(async ({ page }) => {
    // The dimension groups that load, and those that the volume shows, recorded
    // from the first page script on.
    await page.addInitScript(() => {
      const w = window as any;
      w.__loadedDimensionGroups = [];
      w.__shownDimensionGroups = [];
      const listen = () => {
        const { cornerstone } = w;
        if (!cornerstone?.eventTarget) {
          setTimeout(listen, 20);
          return;
        }
        cornerstone.eventTarget.addEventListener(
          cornerstone.Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED,
          event => w.__loadedDimensionGroups.push(event.detail.dimensionGroupNumber)
        );
        cornerstone.eventTarget.addEventListener(
          cornerstone.Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED,
          event => w.__shownDimensionGroups.push(event.detail.dimensionGroupNumber)
        );
      };
      listen();
    });
    await visitPreclinical4D(page);
    // The panel shell mounts before the study metadata. Wait for the PET
    // source, without waiting for the 9,400 frames to finish loading.
    await expect(new Preclinical4DPageObject(page).panel.loading).toBeVisible({ timeout: 60_000 });
  });

  test('shows a dimension group that has loaded while the series loads, and plays the series once every group has', async ({
    page,
  }) => {
    // Group 1 of this study is entirely zero. A black image alone cannot
    // distinguish missing slices from these real, delivered pixels.
    const fourD = new Preclinical4DPageObject(page);
    await expect(fourD.panel.loading).toBeVisible();
    await expect
      .poll(() => getDynamicVolumeState(page), { timeout: 120_000 })
      .toMatchObject({ shown: 1, shownLoaded: true });
    const last = await holdDimensionGroup(page, LAST_GROUP);
    const { shown, unloaded } = await getDynamicVolumeState(page);
    expect(unloaded.length).toBeGreaterThan(0);
    const first = await page.evaluate(() => {
      const { cornerstone, __loadedDimensionGroups } = window as any;
      const volume = cornerstone.cache.getVolumes().find(candidate => candidate.isDynamicVolume());
      const images = volume.getDimensionGroupImageIds(1);
      return {
        firstLoaded: __loadedDimensionGroups[0],
        slices: images.length,
        missing: volume.getVoxelQuality().missing,
        zero: images.every(id =>
          cornerstone.cache
            .getImage(id)
            .voxelManager.getScalarData()
            .every(value => value === 0)
        ),
      };
    });
    expect(first).toEqual({ firstLoaded: 1, slices: 235, missing: 0, zero: true });
    // While one dimension group is missing, the series does not play: not while
    // the others load, and not once they have. Each group that the volume
    // showed in that time is on record.
    expect(await isPlaying(page)).toBe(false);
    const shownBefore = await page.evaluate(() => (window as any).__shownDimensionGroups.length);
    await waitForDimensionGroups(
      page,
      Array.from({ length: LAST_GROUP - 1 }, (_, index) => index + 1)
    );
    await expect.poll(last.held).toBe(1);
    await waitForPaintToSettle(page);
    expect(await isPlaying(page)).toBe(false);
    expect(await getDynamicVolumeState(page)).toEqual({
      shown,
      shownLoaded: true,
      unloaded: [LAST_GROUP],
    });
    expect(await page.evaluate(() => (window as any).__shownDimensionGroups.length)).toBe(
      shownBefore
    );
    await expect(fourD.panel.loading).toBeVisible();

    // Once every dimension group has loaded, the series plays.
    await last.release();
    await waitForDimensionGroups(page, undefined, 600_000);
    await expect(fourD.panel.loading).toBeHidden();
    await expect.poll(() => isPlaying(page), { timeout: 30_000 }).toBe(true);
    await expect
      .poll(
        async () => (await getViewportCanvasStats({ page, viewportId: 'ptAxial' })).coloredRatio,
        { timeout: 15_000 }
      )
      .toBeGreaterThan(0.005);
    await expect
      .poll(async () => (await getDynamicVolumeState(page)).shown, { timeout: 10_000 })
      .not.toBe(shown);
  });

  test('a chart resizes with its pane and zooms independently of the adjacent chart', async ({
    page,
  }) => {
    // Use a known curve in both panes so this layout check requires no pixel downloads.
    await page.evaluate(study => {
      const { viewportGridService: grid, displaySetService } = (window as any).services;
      const source = 'test-chart';
      const instance = {
        Modality: 'CHT',
        StudyInstanceUID: study,
        SeriesInstanceUID: '1.2.3.4',
        SOPInstanceUID: '1.2.3.4.5',
        SOPClassUID: '1.9.451.13215.7.3.2.7.6.1',
        chartData: {
          series: [
            {
              label: 'Sample',
              points: [
                [0, 1],
                [1, 3],
                [2, 2],
              ],
            },
          ],
          axis: { x: { label: 'Time (s)' }, y: { label: 'SUV' } },
        },
      };
      displaySetService.addDisplaySets({
        ...instance,
        displaySetInstanceUID: source,
        instance,
        instances: [instance],
        SOPClassHandlerId: '@ohif/extension-default.sopClassHandlerModule.chart',
        isDerivedDisplaySet: true,
        isLoaded: true,
        madeInClient: true,
        excludeFromThumbnailBrowser: true,
      });
      grid.setLayout({
        numRows: 1,
        numCols: 2,
        findOrCreateViewport: index => {
          const viewportId = index ? 'chart-right' : 'chart-left';
          return {
            viewportId,
            viewportOptions: { viewportId },
            content: { viewportId, source },
          };
        },
      });
    }, PRECLINICAL_4D_STUDY_UID);
    const charts = page.getByTestId('line-chart');
    await expect(charts).toHaveCount(2);
    await expect
      .poll(() =>
        page.evaluate(() => (window as any).services.viewportGridService.getGridViewportsReady())
      )
      .toBe(true);

    const graphics = () =>
      charts.evaluateAll(elements =>
        elements.map(svg => ({
          path: svg.querySelector('path.line')?.getAttribute('d'),
          clip: svg.querySelector('.series')?.getAttribute('clip-path'),
          width: Number(svg.getAttribute('width')),
        }))
      );
    const [left, right] = await graphics();
    expect(left.path).toBeTruthy();
    expect(left.clip).toBeTruthy();
    expect(left.clip).not.toBe(right.clip);
    await charts.first().hover();
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await graphics())[0].path).not.toBe(left.path);
    expect((await graphics())[1]).toEqual(right);

    const size = page.viewportSize();
    await page.setViewportSize({ ...size, width: size.width + 180 });
    await expect.poll(async () => (await graphics())[0].width).toBeGreaterThan(left.width);
    await expect(charts).toHaveCount(2);
  });

  test('regenerates an evicted image in every pane that was displaying it', async ({ page }) => {
    // A stale prefetch can throw after eviction even if every pane recovers.
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const fourD = new Preclinical4DPageObject(page);
    const pt = await getDisplaySetUID(page, { modality: 'PT' });
    const ct = await getDisplaySetUID(page, { modality: 'CT' });
    await waitForDimensionGroups(page, MIDDLE_GROUPS);
    await fourD.panel.computedTab.click();
    await fourD.panel.setRange(19, 21);
    await fourD.panel.generate.click();

    const expectedPanes = (id: string, registration = false) => ({
      ...Object.fromEntries(PT_PANES.map(pane => [pane, { source: id, layers: [] }])),
      ...(registration &&
        Object.fromEntries(FUSION_PANES.map(pane => [pane, { source: ct, layers: [id] }]))),
    });
    for (const operation of ['AVERAGE', 'SUM'] as const) {
      const registration = operation === 'SUM';
      if (registration) {
        // A new stage must recover a lost image without another Generate action.
        const average = await computedFor(page, pt);
        await evictComputedImage(page, average);
        await fourD.selectStep('Registration');
        await expect.poll(() => getPaneSources(page)).toMatchObject(expectedPanes(average, true));
        await expect
          .poll(() =>
            page.evaluate(id => {
              const { services } = window as unknown as {
                services: AppTypes.ServicesManager['services'];
              };
              return services.displaySetService.getDisplaySetByUID(id)?.isLoaded;
            }, average)
          )
          .toBe(true);
        expect(
          (await compareComputedImage(page, average, 'AVERAGE', MIDDLE_GROUPS)).maxDifference
        ).toBe(0);
        await expect
          .poll(
            async () =>
              (await getViewportCanvasStats({ page, viewportId: 'fusionAxial' })).coloredRatio
          )
          .toBeGreaterThan(0.005);
        // Registration mounts its own controls with the full study range.
        await fourD.panel.setRange(19, 21);
      }
      const before = await computedFor(page, pt);
      expect(before).toBeTruthy();
      await expect
        .poll(() => getPaneSources(page))
        .toMatchObject(expectedPanes(before, registration));
      await expect
        .poll(
          async () => (await getViewportCanvasStats({ page, viewportId: 'ptAxial' })).nonBlackRatio
        )
        .toBeGreaterThan(0.01);
      await evictComputedImage(page, before);
      await fourD.panel.operation(operation).click();
      await fourD.panel.generate.click();
      const generated = await computedFor(page, pt);
      expect(generated).toBe(before);
      await expect
        .poll(() => getPaneSources(page))
        .toMatchObject(expectedPanes(generated, registration));
      const voxels = await compareComputedImage(page, generated, operation, MIDDLE_GROUPS);
      expect(voxels.maxDifference).toBe(0);
      expect(voxels.nonZero).toBeGreaterThan(voxels.length / 2);
      await expect
        .poll(
          async () =>
            (
              await getViewportCanvasStats({
                page,
                viewportId: registration ? 'fusionAxial' : 'ptAxial',
              })
            ).nonBlackRatio
        )
        .toBeGreaterThan(0.01);
    }
    await fourD.panel.dynamicTab.click();
    await expect.poll(() => getPaneSources(page)).toMatchObject(expectedPanes(pt, true));
    expect(pageErrors).toEqual([]);
  });

  test('computes an image, carries it through the steps, and charts a segmentation over every dimension group', async ({
    page,
    viewportPageObject,
  }) => {
    const fourD = new Preclinical4DPageObject(page);
    const pt4d = await getDisplaySetUID(page, { modality: 'PT' });
    const ct = await getDisplaySetUID(page, { modality: 'CT' });

    // Data Preparation: the three PET panes draw the 4D series, which does not
    // play while it loads.
    await expect
      .poll(() => getPaneSources(page))
      .toEqual(Object.fromEntries(PT_PANES.map(id => [id, { source: pt4d, layers: [] }])));
    const last = await holdDimensionGroup(page, LAST_GROUP);
    await waitForDimensionGroups(page, MIDDLE_GROUPS);
    expect(await isPlaying(page)).toBe(false);

    // The user shows a dimension group that has not loaded: it draws nothing.
    const notLoaded = (await getDynamicVolumeState(page)).unloaded.at(-1);
    expect(notLoaded).toBe(LAST_GROUP);
    await fourD.panel.setDimensionGroup(notLoaded);
    await expect
      .poll(() => getDynamicVolumeState(page))
      .toMatchObject({ shown: notLoaded, shownLoaded: false });

    // An operation computes once the dimension groups that it reads have loaded.
    await fourD.panel.computedTab.click();
    await fourD.panel.setRange(Math.min(notLoaded, 21), Math.max(notLoaded, 21));
    await expect(fourD.panel.generate).toBeDisabled();
    await expect(fourD.panel.generateWaiting).toContainText('dimension groups to compute');
    await fourD.panel.setRange(19, 21);
    await expect(fourD.panel.generate).toBeEnabled();
    await expect(fourD.panel.generateWaiting).toBeHidden();

    // The sum of the middle groups, computed while the series shows a group
    // that has not loaded, holds the values of those groups and shows in the
    // PET panes, from the grid.
    const dynamicFrame = await getViewportCanvasStats({ page, viewportId: 'ptAxial' });
    await fourD.panel.generate.click();
    const computed = await computedFor(page, pt4d);
    expect(computed).toBeTruthy();
    expect(await getDynamicVolumeState(page)).toMatchObject({
      shown: notLoaded,
      shownLoaded: false,
    });
    const sum = await compareComputedImage(page, computed, 'SUM', MIDDLE_GROUPS);
    expect(sum.length).toBe(sum.expectedLength);
    expect(sum.maxDifference).toBe(0);
    expect(sum.nonZero).toBeGreaterThan(sum.length / 2);
    await expect
      .poll(() => getPaneSources(page))
      .toEqual(Object.fromEntries(PT_PANES.map(id => [id, { source: computed, layers: [] }])));
    await expect(fourD.panel.computedTab).toHaveAttribute('aria-selected', 'true');
    const { pane: ptAxial } = await viewportPageObject.getById('ptAxial');
    await expect(ptAxial.getByText('SUM 19-21')).toBeVisible();
    await expect
      .poll(async () => (await getViewportCanvasStats({ page, viewportId: 'ptAxial' })).digest)
      .not.toBe(dynamicFrame.digest);
    expect(
      (await getViewportCanvasStats({ page, viewportId: 'ptAxial' })).nonBlackRatio
    ).toBeGreaterThan(0.01);

    // Computing again writes the same image: the panes keep it, and draw the
    // new values.
    const sumFrame = await getViewportCanvasStats({ page, viewportId: 'ptAxial' });
    await fourD.panel.operation('AVERAGE').click();
    await fourD.panel.generate.click();
    await expect
      .poll(
        async () =>
          (await compareComputedImage(page, computed, 'AVERAGE', MIDDLE_GROUPS)).maxDifference
      )
      .toBe(0);
    await expect
      .poll(async () => (await getViewportCanvasStats({ page, viewportId: 'ptAxial' })).digest)
      .not.toBe(sumFrame.digest);
    expect(await getPaneSources(page)).toEqual(
      Object.fromEntries(PT_PANES.map(id => [id, { source: computed, layers: [] }]))
    );

    // Registration: the computed image stays the PET of the protocol, in the
    // PET panes and as the layer of the fusions, and draws over the CT.
    await fourD.selectStep('Registration');
    await expect
      .poll(() => getPaneSources(page))
      .toMatchObject({
        ...Object.fromEntries(PT_PANES.map(id => [id, { source: computed, layers: [] }])),
        ...Object.fromEntries(FUSION_PANES.map(id => [id, { source: ct, layers: [computed] }])),
      });
    await expect(fourD.panel.computedTab).toHaveAttribute('aria-selected', 'true');
    await expect
      .poll(
        async () =>
          (await getViewportCanvasStats({ page, viewportId: 'fusionAxial' })).coloredRatio,
        {
          timeout: 30_000,
        }
      )
      .toBeGreaterThan(0.005);

    // The 4D view shows the 4D series again everywhere the computed image showed.
    await fourD.panel.dynamicTab.click();
    await expect
      .poll(() => getPaneSources(page))
      .toMatchObject({
        ...Object.fromEntries(PT_PANES.map(id => [id, { source: pt4d, layers: [] }])),
        ...Object.fromEntries(FUSION_PANES.map(id => [id, { source: ct, layers: [pt4d] }])),
      });
    await expect(fourD.panel.dynamicTab).toHaveAttribute('aria-selected', 'true');

    // ROI Quantification: a labelmap over the 4D series, painted on the fusion.
    await fourD.selectStep('ROI Quantification');
    await expect
      .poll(() => getPaneSources(page))
      .toEqual(Object.fromEntries(FUSION_PANES.map(id => [id, { source: ct, layers: [pt4d] }])));
    const fusionAxial = await viewportPageObject.getById('fusionAxial');
    await fusionAxial.normalizedClickAt([{ x: 0.95, y: 0.95 }]);
    // A loaded group that is not the middle one (21), which a mask falls back to.
    const drawnGroup = MIDDLE_GROUPS[0];
    await fourD.panel.setDimensionGroup(drawnGroup);
    await expect
      .poll(() => getDynamicVolumeState(page))
      .toMatchObject({ shown: drawnGroup, shownLoaded: true });
    await fourD.roiTools.addSegmentation.click();
    const segmentationId = await page.evaluate(async () => {
      const { segmentationService } = (window as any).services;
      for (let i = 0; i < 50 && !segmentationService.getSegmentations().length; i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return segmentationService.getSegmentations()[0]?.segmentationId as string;
    });
    expect(segmentationId).toBeTruthy();
    expect(
      await page.evaluate(
        id => (window as any).services.segmentationService.getSegmentation(id).source?.displaySetId,
        segmentationId
      )
    ).toBe(pt4d);
    // The pane draws the PET over the CT. The mask names the images of the PET group on display.
    expect(await getReferencedGroups(page, segmentationId)).toEqual({
      images: 235,
      groups: [drawnGroup],
    });
    await fourD.roiTools.brush.click();
    await fusionAxial.normalizedDragAt({ start: { x: 0.45, y: 0.5 }, end: { x: 0.55, y: 0.5 } });
    await expect.poll(() => countLabelmapVoxels(page, segmentationId)).toBeGreaterThan(0);
    // The statistics are those of that group, though other groups still load, and say so.
    await expect
      .poll(() => getMeasuredGroup(page, segmentationId), { timeout: 15_000 })
      .toBe(drawnGroup);

    // The labelmap applies to every dimension group: it shows on another one.
    const shownSegmentation = async () =>
      (await getPaneFindings(page, 'fusionAxial'))?.segmentations.find(
        row => row.segmentationId === segmentationId
      )?.wouldDraw;
    await expect.poll(shownSegmentation).toBe(true);
    await fourD.panel.setDimensionGroup(30);
    await expect.poll(async () => (await getDynamicVolumeState(page)).shown).toBe(30);
    await expect.poll(shownSegmentation).toBe(true);

    // Kinetic Analysis: once every dimension group has loaded, the chart pane
    // shows the mean of the PET in the segmentation over the 40 groups.
    await fourD.selectStep('Kinetic Analysis');
    await last.release();
    await waitForDimensionGroups(page, undefined, 600_000);
    await expect(fourD.chartPane).toBeVisible({ timeout: 60_000 });
    await expect(fourD.chartPane.getByText('Time (m)')).toBeVisible();
    await expect(fourD.chartPane.getByText('SUV', { exact: true })).toBeVisible();
    await expect(fourD.chartPane.getByText('Segmentation 1')).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => (window as any).services.viewportGridService.getGridViewportsReady())
      )
      .toBe(true);
    const chart = await page.evaluate(() => {
      const { viewportGridService, displaySetService, hangingProtocolService } = (window as any)
        .services;
      const chartUID = viewportGridService.get('seriesChart')?.source;
      const { series } = displaySetService.getDisplaySetByUID(chartUID).instance.chartData;
      return {
        curves: series.map(curve => ({ label: curve.label, points: curve.points.length })),
        means: series[0].points.map(([, mean]) => mean) as number[],
        protocolCharts: hangingProtocolService.displaySets.filter(row => row.Modality === 'CHT')
          .length,
      };
    });
    expect(chart.curves).toEqual([{ label: 'Segmentation 1', points: 40 }]);
    // The curve is the mean of the voxels of the labelmap in each group.
    const reference = await getSegmentationMeans(page, segmentationId);
    expect(reference.sameGrid).toBe(true);
    expect(reference.voxels).toBeGreaterThan(0);
    expect(Math.max(...reference.means)).toBeGreaterThan(0);
    reference.means.forEach((mean, index) => expect(chart.means[index]).toBeCloseTo(mean, 9));
    // The chart is the grid's, not a display set pushed into the protocol.
    expect(chart.protocolCharts).toBe(0);

    // The ROI statistics of the segmentation panel hold the same means.
    await fourD.selectStep('ROI Quantification');
    const download = page.waitForEvent('download');
    await fourD.roiTools.roiStatsExport.click();
    const rows = (await downloadAsString(await download)).split('\n');
    const meanRow = rows.find(row => row.startsWith('Mean,Segmentation 1,'));
    expect(meanRow).toBeDefined();
    const csvMeans = meanRow.split(',').slice(2).map(Number);
    expect(csvMeans).toHaveLength(40);
    reference.means.forEach((mean, index) => expect(csvMeans[index]).toBeCloseTo(mean, 9));

    // Leaving the mode for the study list ends the session: the computed
    // image's registration and volume go with it.
    const computedVolumeId = await page.evaluate(
      computed =>
        (window as any).services.displaySetService.getDisplaySetByUID(computed).volumeId as string,
      computed
    );
    // Exporting the statistics did not store the segmentation.
    await page.getByTestId('return-to-work-list').click();
    await page.getByTestId('discard-changes').click();
    await page.waitForURL(url => url.pathname === '/');
    await expect
      .poll(() =>
        page.evaluate(
          ({ computed, computedVolumeId }) => {
            const { cornerstone } = window as any;
            return {
              registered: !!cornerstone.displaySetRegistry.get(computed),
              cached: !!cornerstone.cache.getVolume(computedVolumeId),
            };
          },
          { computed, computedVolumeId }
        )
      )
      .toEqual({ registered: false, cached: false });
  });
});

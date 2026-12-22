import type { Page } from '@playwright/test';

import { expect, test, visitRenderedStudy, visitStudy, waitForViewportsRendered } from './utils';
import { getPaneIds, getPaneView, setPaneZoom } from './utils/findings';
import {
  buildParametricMapStudy,
  holdFileRead,
  loadLocalStudy,
  paneStatus,
  trackFileReads,
  waitForPaneDisplaySets,
} from './utils/parametricMap';

/**
 * What one pane keeps through a change of what it shows: a layer that comes
 * or goes keeps the slice (Cornerstone's own slice index), the zoom and the
 * window the reader has, also when the layer loads late; a measurement jump
 * that turns the plane of a pane leaves the grid and the orientation menu in
 * that plane, so the menu turns it back; a mount that failed waits for its
 * Retry instead of mounting again on every render of the grid.
 */

/** A uniformity phantom with a CT and a PT of one frame of reference. */
const PET_CT = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';

type W = { services: any; commandsManager: any };

function runCommand(page: Page, command: string, options: Record<string, unknown>) {
  return page.evaluate(
    ({ command, options }) => (window as unknown as W).commandsManager.runCommand(command, options),
    { command, options }
  );
}

// The phantom also has a 47-slice CTAC and a second PET. Use the 76-slice CT
// for the jump to slice 60, independent of the order the series arrive in.
const CT_DESCRIPTION = 'CT Std';
function getPetCt(page: Page) {
  return page.evaluate(ctDescription => {
    const { services } = window as unknown as W;
    const displaySets = services.displaySetService.getActiveDisplaySets();
    const uidOf = (description: string) =>
      displaySets.find(
        displaySet => displaySet.SeriesDescription === description && displaySet.isReconstructable
      )?.displaySetInstanceUID as string;
    return {
      viewportId: services.viewportGridService.getActiveViewportId() as string,
      ctId: uidOf(ctDescription),
      ptId: uidOf('AC192'),
    };
  }, CT_DESCRIPTION);
}

/** What the viewport of a pane mounted, the state of its last request, and its readiness. */
function getPaneState(page: Page, viewportId: string) {
  return page.evaluate(viewportId => {
    const { cornerstoneViewportService, viewportGridService } = (window as unknown as W).services;
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    return {
      status: cornerstoneViewportService.getRenderState(viewportId)?.status as string,
      shown: (viewport?.getDisplaySets?.() ?? []).map(entry => entry.displaySetId) as string[],
      isReady: viewportGridService.getViewportState(viewportId)?.isReady as boolean,
      positionPresentationId: viewportGridService.getViewportState(viewportId)?.viewportOptions
        ?.presentationIds?.positionPresentationId as string,
    };
  }, viewportId);
}

async function waitForPaneToShow(page: Page, viewportId: string, displaySetIds: string[]) {
  await expect
    .poll(
      async () => {
        const { status, shown } = await getPaneState(page, viewportId);
        return ['committed', 'rendered'].includes(status) ? shown : undefined;
      },
      { timeout: 60_000, message: `${viewportId} shows ${displaySetIds.join(', ')}` }
    )
    .toEqual(displaySetIds);
  await waitForViewportsRendered(page);
}

/** The window a pane draws a display set with. */
function getWindow(page: Page, viewportId: string, displaySetId: string) {
  return page.evaluate(
    ({ viewportId, displaySetId }) => {
      const viewport = (
        window as unknown as W
      ).services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
      return viewport.getDisplaySetAppearance(displaySetId)?.voiRange;
    },
    { viewportId, displaySetId }
  );
}

/** The plane a pane shows, Cornerstone's and the grid's. */
function getPlane(page: Page, viewportId: string) {
  return page.evaluate(viewportId => {
    const { cornerstoneViewportService, viewportGridService } = (window as unknown as W).services;
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    // `+ 0` makes -0 a 0.
    const round = (vector?: number[]) =>
      vector && Array.from(vector, value => Math.round(value * 1000) / 1000 + 0);
    const reference = viewport.getViewReference();
    return {
      live: viewport.getViewState().orientation,
      grid: viewportGridService.get(viewportId)?.view?.orientation,
      normal: round(reference.viewPlaneNormal),
      focalPoint: round(reference.cameraFocalPoint),
    };
  }, viewportId);
}

/**
 * The orientation menu of a pane. The page object opens it; its planes
 * (`orientationMenu-<plane>`, in a popover outside the pane) have no page
 * object yet.
 */
function orientationMenu(
  page: Page,
  pane: { overlayMenu: { orientation: { click: () => Promise<void> } } }
) {
  const option = (plane: string) => page.getByTestId(`orientationMenu-${plane}`);
  return {
    open: () => pane.overlayMenu.orientation.click(),
    option,
    async choose(plane: string) {
      await pane.overlayMenu.orientation.click();
      await option(plane).click();
    },
  };
}

test('changing orientation preserves the source chooser and a pending SEG load', async ({
  page,
  viewportPageObject,
  DOMOverlayPageObject,
}) => {
  await visitRenderedStudy(
    page,
    '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785'
  );
  const viewportId = 'default';
  // This SEG references Recon 3. Include the matching Recon 2 as a second candidate
  // and hold the real decoder so both parts of the open can be exercised deterministically.
  const { id, selected } = await page.evaluate(async viewportId => {
    const { displaySetService: catalog, viewportGridService: grid } = (window as unknown as W)
      .services;
    const series = (name: string) =>
      catalog.getActiveDisplaySets().find(row => row.SeriesDescription === name)
        .displaySetInstanceUID;
    const id = series('Segmentation');
    const choices = [series('Recon 2: LIVER 3 PHASE (AP)'), series('Recon 3: LIVER 3 PHASE (AP)')];
    await grid.open(viewportId, series('PRE LIVER'));
    const resolve = catalog.resolveReferences.bind(catalog);
    catalog.resolveReferences = (uid: string, ...options) =>
      uid === id ? Promise.resolve(choices) : resolve(uid, ...options);
    const record = catalog.getDisplaySetByUID(id);
    const decode = record.load.bind(record);
    const pending = new Promise<void>(release => {
      window.addEventListener('resume-seg', () => release(), { once: true });
    });
    record.load = async (...args) => {
      await pending;
      return decode(...args);
    };
    return { id, selected: choices[1] };
  }, viewportId);
  await viewportPageObject.waitForActiveDisplaySet();
  const result = await page.evaluate(
    ({ viewportId, id }) =>
      (window as unknown as W).services.viewportGridService
        .open(viewportId, id)
        .then(result => result.status),
    { viewportId, id }
  );
  expect(result).toBe('ambiguous');
  const options = page.getByTestId('viewport-pane-source');
  await expect(options).toHaveCount(2);
  const menu = orientationMenu(page, await viewportPageObject.getById(viewportId));
  await menu.choose('sagittal');
  await expect.poll(async () => (await getPlane(page, viewportId)).grid).toBe('sagittal');
  await expect(options).toHaveCount(2);

  await options.filter({ hasText: 'Recon 3' }).click();
  const status = page.getByTestId('viewport-pane-status');
  await expect(status).toHaveAttribute('data-status', 'loading');
  await viewportPageObject.waitForActiveDisplaySet();
  await menu.choose('coronal');
  await expect.poll(async () => (await getPlane(page, viewportId)).grid).toBe('coronal');
  await expect(status).toHaveAttribute('data-status', 'loading');
  await page.evaluate(() => window.dispatchEvent(new Event('resume-seg')));
  await expect(DOMOverlayPageObject.viewport.openedBadge(viewportId).load.button).toBeVisible({
    timeout: 30000,
  });
  await expect(status).toHaveCount(0);
  expect(
    await page.evaluate(viewportId => {
      const { source, opened, view } = (window as unknown as W).services.viewportGridService.get(
        viewportId
      );
      return { source, opened, orientation: view.orientation };
    }, viewportId)
  ).toEqual({ source: selected, opened: id, orientation: 'coronal' });
  await expect.poll(async () => Math.abs((await getPlane(page, viewportId)).normal[1])).toBe(1);
});

test('a layer added and taken off through the overlay menu keeps the slice, the zoom and the window the reader has', async ({
  page,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, PET_CT, 'viewer', 2000);
  const { viewportId, ctId, ptId } = await getPetCt(page);
  expect(ctId && ptId).toBeTruthy();
  await leftPanelPageObject.loadSeriesByDescription(CT_DESCRIPTION);
  await waitForPaneToShow(page, viewportId, [ctId]);

  const pane = await viewportPageObject.getById(viewportId);
  await pane.sliceNavigation.toSlice(60);
  await setPaneZoom(page, viewportId, 2);
  await runCommand(page, 'setViewportWindowLevel', {
    viewportId,
    displaySetInstanceUID: ctId,
    windowWidth: 300,
    windowCenter: 50,
  });
  const read = async () => ({
    view: await getPaneView(page, viewportId),
    window: await getWindow(page, viewportId, ctId),
  });
  const reading = await read();
  expect(reading.view).toMatchObject({ sliceIndex: 60, zoom: 2 });
  const { positionPresentationId } = await getPaneState(page, viewportId);

  // What the overlay menu runs to add a PT over the CT.
  await runCommand(page, 'addDisplaySetAsLayer', { viewportId, displaySetInstanceUID: ptId });
  await waitForPaneToShow(page, viewportId, [ctId, ptId]);
  expect(await read()).toEqual(reading);
  expect((await getPaneState(page, viewportId)).positionPresentationId).toBe(
    positionPresentationId
  );

  // Fused, the reader moves on; the menu then takes the PT off.
  await pane.sliceNavigation.toSlice(35);
  await setPaneZoom(page, viewportId, 1.5);
  const fused = await read();
  expect(fused.view).toMatchObject({ sliceIndex: 35, zoom: 1.5 });

  await runCommand(page, 'removeDisplaySetLayer', { viewportId, displaySetInstanceUID: ptId });
  await waitForPaneToShow(page, viewportId, [ctId]);
  expect(await read()).toEqual(fused);
});

test('a parametric map that loads late joins at the slice and the zoom the reader moved to meanwhile', async ({
  page,
  viewportPageObject,
}) => {
  await trackFileReads(page);
  const study = buildParametricMapStudy({ id: 51 });
  await loadLocalStudy(page, study);
  const { mrId, mapId } = await page.evaluate(() => {
    const sets = (window as unknown as W).services.displaySetService.getActiveDisplaySets();
    const uidOf = (modality: string) =>
      sets.find(displaySet => displaySet.Modality === modality)?.displaySetInstanceUID as string;
    return { mrId: uidOf('MR'), mapId: uidOf('PMAP') };
  });
  const pane = await viewportPageObject.getById('default');
  const start = (await getPaneView(page, 'default')).sliceIndex;
  const target = (start + 2) % 4;

  // The map file is read again for its load: hold that read.
  const release = await holdFileRead(page, study.mapFileName);
  const opened = runCommand(page, 'addDisplaySetAsLayer', {
    viewportId: 'default',
    displaySetInstanceUID: mapId,
  });
  await expect(paneStatus(pane.pane).locator).toHaveAttribute('data-status', 'loading', {
    timeout: 30_000,
  });

  // While the map loads, the reader goes to another slice and zooms in.
  await pane.sliceNavigation.toSlice(target);
  await setPaneZoom(page, 'default', 2);
  const reading = await getPaneView(page, 'default');
  expect(reading).toMatchObject({ sliceIndex: target, zoom: 2 });

  await release();
  await opened;
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);
  expect(await getPaneView(page, 'default')).toEqual(reading);
});

test('a measurement jump that turns a pane leaves the grid and the menu in that plane, and the menu turns it back', async ({
  page,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, PET_CT, 'viewer', 2000);
  const { viewportId, ctId } = await getPetCt(page);
  await leftPanelPageObject.loadSeriesByDescription(CT_DESCRIPTION);
  await waitForPaneToShow(page, viewportId, [ctId]);
  const menu = orientationMenu(page, await viewportPageObject.getById(viewportId));

  // A sagittal view reference, as a measurement drawn in a sagittal pane keeps.
  await menu.choose('sagittal');
  await expect.poll(async () => (await getPlane(page, viewportId)).normal).toEqual([1, 0, 0]);
  await waitForViewportsRendered(page);
  const sagittal = await page.evaluate(
    viewportId =>
      JSON.parse(
        JSON.stringify(
          (window as unknown as W).services.cornerstoneViewportService
            .getCornerstoneViewport(viewportId)
            .getViewReference()
        )
      ),
    viewportId
  );
  await menu.choose('axial');
  await expect.poll(async () => Math.abs((await getPlane(page, viewportId)).normal[2])).toBe(1);
  await waitForViewportsRendered(page);

  // The jump of the measurement panel, for a measurement of the sagittal view.
  await expect(
    runCommand(page, 'jumpToMeasurementViewport', {
      viewportId,
      measurement: { uid: 'transitions-probe', metadata: sagittal, displaySetInstanceUID: ctId },
    })
  ).resolves.toEqual({ status: 'navigated', viewportId });
  const jumped = await getPlane(page, viewportId);
  expect(jumped.normal).toEqual([1, 0, 0]);

  // The grid takes the plane the pane shows; the host turns nothing again.
  await expect
    .poll(async () => {
      const { live, grid } = await getPlane(page, viewportId);
      return JSON.stringify(grid) === JSON.stringify(live);
    })
    .toBe(true);
  await waitForViewportsRendered(page);
  expect(await getPlane(page, viewportId)).toMatchObject({
    normal: jumped.normal,
    focalPoint: jumped.focalPoint,
  });

  // The menu shows the sagittal plane, and its axial plane turns the pane back.
  await menu.open();
  await expect(menu.option('sagittal').locator('svg')).toHaveCount(1);
  await expect(menu.option('axial').locator('svg')).toHaveCount(0);
  await menu.option('axial').click();
  await expect.poll(async () => Math.abs((await getPlane(page, viewportId)).normal[2])).toBe(1);
  expect((await getPlane(page, viewportId)).grid).toBe('axial');
});

test('a mount that failed waits for its Retry, and the pane is ready once the Retry mounts it', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, PET_CT, 'viewer', 2000);
  await mainToolbarPageObject.layoutSelection.grid(2, 1).click();
  await expect.poll(async () => (await getPaneIds(page)).length).toBe(2);
  const [left, right] = await getPaneIds(page);
  await expect
    .poll(async () => (await getPaneState(page, right)).status, { timeout: 60_000 })
    .toMatch(/committed|rendered/);
  const other = await page.evaluate(right => {
    const { services } = window as unknown as W;
    const shown = services.viewportGridService.get(right).source;
    return services.displaySetService
      .getActiveDisplaySets()
      .find(
        displaySet =>
          displaySet.displaySetInstanceUID !== shown &&
          !displaySet.unsupported &&
          displaySet.Modality !== 'SR' &&
          displaySet.images?.length
      )?.displaySetInstanceUID as string;
  }, right);
  expect(other).toBeTruthy();

  // Every mount of the right pane fails while the switch is on, as a mount
  // that runs out of GPU memory does.
  await page.evaluate(right => {
    const w = window as unknown as W & Record<string, unknown>;
    const viewport = w.services.cornerstoneViewportService.getCornerstoneViewport(right);
    const setDisplaySets = viewport.setDisplaySets.bind(viewport);
    w.__transitionMounts = 0;
    w.__transitionMountsFail = true;
    viewport.setDisplaySets = (...entries: unknown[]) => {
      (w.__transitionMounts as number)++;
      return w.__transitionMountsFail
        ? Promise.reject(new Error('transitions probe: the mount failed'))
        : setDisplaySets(...entries);
    };
  }, right);
  const mounts = () =>
    page.evaluate(() => (window as unknown as Record<string, number>).__transitionMounts);

  await page.evaluate(
    ({ right, other }) => (window as unknown as W).services.viewportGridService.open(right, other),
    { right, other }
  );
  const rightPane = await viewportPageObject.getById(right);
  const mountError = rightPane.pane.getByTestId('viewport-mount-error');
  await expect(mountError).toBeVisible({ timeout: 30_000 });
  expect(await mounts()).toBe(1);

  // Renders of the grid that show the pane nothing new.
  await page.evaluate(
    ({ left, right }) => {
      const grid = (window as unknown as W).services.viewportGridService;
      grid.setActiveViewportId(left);
      grid.setActiveViewportId(right);
      grid.update(right, {
        syncGroups: [{ type: 'zoompan', id: 'transitions', source: true, target: true }],
      });
      grid.update(right, { display: { editing: false } });
    },
    { left, right }
  );
  await page.waitForTimeout(1000);
  expect(await mounts()).toBe(1);
  await expect(mountError).toBeVisible();
  expect((await getPaneState(page, right)).isReady).toBe(false);

  // The Retry mounts the request again, and the grid takes the pane as ready.
  await page.evaluate(() => {
    (window as unknown as Record<string, boolean>).__transitionMountsFail = false;
  });
  await mountError.getByRole('button', { name: 'Retry' }).click();
  await waitForPaneToShow(page, right, [other]);
  await expect(mountError).toHaveCount(0);
  expect(await mounts()).toBe(2);
  await expect.poll(async () => (await getPaneState(page, right)).isReady).toBe(true);
});

test('a metadata change updates the overlay while retaining the current slice and zoom', async ({
  page,
}) => {
  await visitStudy(page, PET_CT, 'viewer', 2000);
  await waitForViewportsRendered(page);
  const { viewportId } = await getPetCt(page);
  await setPaneZoom(page, viewportId, 2);
  await waitForViewportsRendered(page);
  const before = await getPaneView(page, viewportId);
  await page.evaluate(id => {
    const { displaySetService, cornerstoneViewportService } = (window as unknown as W).services;
    const { sourceDisplaySetId } = cornerstoneViewportService.getRenderState(id).committed;
    const row = displaySetService.getDisplaySetByUID(sourceDisplaySetId);
    row.SeriesDescription = 'Recomputed series';
    displaySetService.notifyDisplaySetUpdated(sourceDisplaySetId, 'metadata');
  }, viewportId);
  await expect(page.getByTitle('Series description', { exact: true })).toHaveText(
    'Recomputed series'
  );
  expect(await getPaneView(page, viewportId)).toEqual(before);
});

test('one-up restores a scrolled pane at the last read slice, not its initial finding', async ({
  page,
}) => {
  await visitStudy(page, PET_CT, 'viewer', 2000);
  const { ctId, ptId } = await getPetCt(page);
  await page.evaluate(
    ({ ctId, ptId }) => {
      const { viewportGridService: grid, displaySetService } = (window as unknown as W).services;
      const referencedImageId = displaySetService.getDisplaySetByUID(ctId).imageIds[4];
      grid.setLayout({
        numRows: 1,
        numCols: 2,
        activeViewportId: 'reading',
        findOrCreateViewport: index => {
          const viewportId = index ? 'finding' : 'reading';
          return {
            viewportId,
            viewportOptions: { viewportId, viewportType: 'planar' },
            assignment: {
              viewportId,
              source: index ? ctId : ptId,
              view: index ? { initialViewReference: { referencedImageId } } : undefined,
            },
          };
        },
      });
    },
    { ctId, ptId }
  );
  await waitForPaneToShow(page, 'finding', [ctId]);
  await waitForViewportsRendered(page);
  const initial = await getPaneView(page, 'finding');
  await page.evaluate(() => {
    const { cornerstoneViewportService } = (window as unknown as W).services;
    const viewport = cornerstoneViewportService.getCornerstoneViewport('finding');
    viewport.scroll(6);
  });
  await expect
    .poll(async () => (await getPaneView(page, 'finding')).sliceIndex)
    .not.toBe(initial.sliceIndex);
  await waitForViewportsRendered(page);
  const scrolled = await getPaneView(page, 'finding');
  const toggleOneUp = () =>
    page.evaluate(() => (window as unknown as W).services.viewportGridService.toggleOneUp());
  await toggleOneUp();
  await expect.poll(() => getPaneIds(page)).toEqual(['reading']);
  await waitForViewportsRendered(page);
  await toggleOneUp();
  await waitForPaneToShow(page, 'finding', [ctId]);
  await waitForViewportsRendered(page);
  expect((await getPaneView(page, 'finding')).sliceIndex).toBe(scrolled.sliceIndex);
});

test('refuses a foreign descriptor and restores a missing registration on retry', async ({
  page,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, PET_CT, 'viewer', 2000);
  const { viewportId, ctId, ptId } = await getPetCt(page);
  await leftPanelPageObject.loadSeriesByDescription(CT_DESCRIPTION);
  await waitForPaneToShow(page, viewportId, [ctId]);
  const pane = await viewportPageObject.getById(viewportId);
  const error = pane.pane.getByTestId('viewport-mount-error');

  await page.evaluate(
    async ({ viewportId, ptId }) => {
      const { services, cornerstone } = window as unknown as W & {
        cornerstone: typeof import('@cornerstonejs/core');
      };
      const row = services.displaySetService.getDisplaySetByUID(ptId);
      // Even the same list of images does not make this descriptor the catalog row.
      cornerstone.displaySetRegistry.add(ptId, { imageIds: row.imageIds });
      await services.viewportGridService.open(viewportId, ptId);
    },
    { viewportId, ptId }
  );
  await expect(error).toBeVisible({ timeout: 20000 });
  expect(await getPaneState(page, viewportId)).toMatchObject({
    shown: [ctId],
    isReady: false,
    status: 'failed',
  });

  await page.evaluate(ptId => {
    const { cornerstone } = window as unknown as {
      cornerstone: typeof import('@cornerstonejs/core');
    };
    cornerstone.displaySetRegistry.remove(ptId);
  }, ptId);
  await error.getByRole('button', { name: 'Retry' }).click();
  await waitForPaneToShow(page, viewportId, [ptId]);
  await expect(error).toHaveCount(0);
  const same = await page.evaluate(ptId => {
    const { services, cornerstone } = window as unknown as W & {
      cornerstone: typeof import('@cornerstonejs/core');
    };
    return (
      cornerstone.displaySetRegistry.get(ptId) ===
      services.displaySetService.getDisplaySetByUID(ptId)
    );
  }, ptId);
  expect(same).toBe(true);
});

test('a new series with a reused ID cannot inherit the old pane or its cached volume', async ({
  page,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, PET_CT, 'viewer', 2000);
  const { viewportId, ctId, ptId } = await getPetCt(page);
  await leftPanelPageObject.loadSeriesByDescription(CT_DESCRIPTION);
  await waitForPaneToShow(page, viewportId, [ctId]);
  const menu = orientationMenu(page, await viewportPageObject.getById(viewportId));
  await menu.choose('sagittal');
  await expect.poll(async () => (await getPlane(page, viewportId)).normal).toEqual([1, 0, 0]);
  await waitForViewportsRendered(page);

  const result = await page.evaluate(
    ({ viewportId, ctId, ptId }) => {
      const { services, cornerstone } = window as unknown as W & {
        cornerstone: typeof import('@cornerstonejs/core');
      };
      const { displaySetService, viewportGridService } = services;
      const ct = displaySetService.getDisplaySetByUID(ctId);
      const pt = displaySetService.getDisplaySetByUID(ptId);
      const previous = cornerstone.cache.getVolume(ct.volumeId);
      const replacement = {
        ...pt,
        displaySetInstanceUID: ctId,
        displaySetId: ctId,
        volumeId: undefined,
      };
      displaySetService.addDisplaySets(replacement);
      return {
        hadComputedVolume: !!previous,
        stillAssigned: !!viewportGridService.get(viewportId),
        stillUsesOldVolume:
          !!previous && cornerstone.cache.getVolume(replacement.volumeId) === previous,
        registered: cornerstone.displaySetRegistry.get(ctId) === replacement,
      };
    },
    { viewportId, ctId, ptId }
  );
  expect(result).toEqual({
    hadComputedVolume: true,
    stillAssigned: false,
    stillUsesOldVolume: false,
    registered: true,
  });
  await expect.poll(async () => (await getPaneState(page, viewportId)).shown).toEqual([]);
  await page.evaluate(
    ({ viewportId, ctId }) =>
      (window as unknown as W).services.viewportGridService.open(viewportId, ctId),
    { viewportId, ctId }
  );
  await waitForPaneToShow(page, viewportId, [ctId]);
  await orientationMenu(page, await viewportPageObject.getById(viewportId)).choose('coronal');
  await expect
    .poll(async () => (await getPlane(page, viewportId)).normal.map(Math.abs))
    .toEqual([0, 1, 0]);
  await waitForViewportsRendered(page);
  const matchesPet = await page.evaluate(
    ({ ctId, ptId }) => {
      const { services, cornerstone } = window as unknown as W & {
        cornerstone: typeof import('@cornerstonejs/core');
      };
      const catalog = services.displaySetService;
      const imageIds = new Set(catalog.getDisplaySetByUID(ptId).imageIds);
      const volume = cornerstone.cache.getVolume(catalog.getDisplaySetByUID(ctId).volumeId);
      return (
        volume?.imageIds.length === imageIds.size &&
        volume?.imageIds.every(imageId => imageIds.has(imageId))
      );
    },
    { ctId, ptId }
  );
  expect(matchesPet).toBe(true);
});

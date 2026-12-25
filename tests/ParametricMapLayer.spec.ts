import type { Locator, Page } from '@playwright/test';

import { expect, test, waitForViewportsRendered } from './utils';
import { getDisplaySetUID, getPaneIds } from './utils/findings';
import {
  ADC_UNITS,
  NOTHING_LEFT,
  QUADRANTS,
  RWV_INTERCEPT,
  RWV_SLOPE,
  SLICE_COUNT,
  SLICE_SPACING,
  buildParametricMapStudy,
  expectedValue,
  getDisplaySetWindow,
  getFileReads,
  getMapLeftovers,
  getPaneLayers,
  getParametricMapState,
  isColored,
  loadLocalStudy,
  parseWindowLevel,
  quadrantCenter,
  readMapSlices,
  readPixelsOnView,
  readQuadrantPixels,
  trackFileReads,
  waitForPaneDisplaySets,
  type Quadrant,
} from './utils/parametricMap';

/**
 * A DICOM Parametric Map opens as a layer of real-world values over the MR it
 * was made from (`viewportGridService.open`), in the pane that opens it. The
 * study is local (see `./utils/parametricMap`): a four-slice MR and an ADC map
 * whose value at each place names its quadrant and its slice.
 */

/** The MR under the map, mid gray: its window centers on its one value. */
const MR_GRAY = [128, 128, 128];

/** The W/L readout of the window of the MR files, W 1200 and L 600. */
const MR_READOUT = 'W:1200L:600';

/** The value of a grayscale pixel drawn with the window [0, upper]. */
const valueOf = ([red]: number[], upper: number) => Math.round((red / 255) * upper * 10) / 10;

/**
 * Waits until a W/L readout shows the window that a pane draws a display set
 * with, to the precision of the readout, at a level that a drag up lowered
 * below the L 600 of the MR files.
 */
async function expectLoweredReadoutOf(
  page: Page,
  readout: Locator,
  viewportId: string,
  displaySetId: string
) {
  await expect
    .poll(
      async () => {
        const shown = parseWindowLevel(await readout.textContent());
        if (!shown) {
          return 'no W/L readout';
        }
        const drawn = await getDisplaySetWindow(page, viewportId, displaySetId);
        return {
          lowered: shown.center < 600,
          widthOff: Math.abs(shown.width - drawn.windowWidth) > 0.5,
          levelOff: Math.abs(shown.center - drawn.windowCenter) > 0.5,
        };
      },
      { message: `the readout of ${viewportId} against the window of ${displaySetId}` }
    )
    .toEqual({ lowered: true, widthOff: false, levelOff: false });
}

async function openStudy(page, id: number) {
  const study = buildParametricMapStudy({ id });
  await loadLocalStudy(page, study);
  const mrId = await getDisplaySetUID(page, { modality: 'MR' });
  const mapId = await getDisplaySetUID(page, { modality: 'PMAP' });
  return { study, mrId, mapId };
}

test('opens a parametric map from its thumbnail as a layer of its real-world values over the MR it references', async ({
  page,
  leftPanelPageObject,
}) => {
  const { study, mrId, mapId } = await openStudy(page, 11);
  const before = await readQuadrantPixels(page);
  expect(Object.values(before.pixels)).toEqual(QUADRANTS.map(() => MR_GRAY));

  await leftPanelPageObject.loadSeriesByModality('PMAP');
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);

  expect(await getPaneLayers(page, 'default')).toEqual({
    source: mrId,
    opened: undefined,
    layers: [{ displaySetId: mapId }],
    shown: [
      { displaySetId: mrId, role: 'source' },
      { displaySetId: mapId, role: 'overlay' },
    ],
    segmentations: [],
  });
  const state = await getParametricMapState(page, mapId);
  expect(state).toMatchObject({
    Modality: 'PMAP',
    isLoaded: true,
    registered: true,
    referencedDisplaySetInstanceUID: mrId,
    units: ADC_UNITS,
    segmentationCount: 0,
    mappings: [
      {
        label: 'ADC',
        quantity: 'Apparent Diffusion Coefficient',
        slope: RWV_SLOPE,
        intercept: RWV_INTERCEPT,
      },
    ],
  });
  expect(state.valueRange[0]).toBeCloseTo(expectedValue(0, 'topLeft'), 5);
  expect(state.valueRange[1]).toBeCloseTo(expectedValue(SLICE_COUNT - 1, 'bottomRight'), 5);

  // Each slice of the map is on the MR image it was made from, by SOP
  // instance or by position, with the stored values through the mapping.
  const slices = await readMapSlices(page, mapId);
  expect(slices).toHaveLength(SLICE_COUNT);
  for (const { sopInstanceUID, z, values } of slices) {
    const slice = z / SLICE_SPACING;
    expect(sopInstanceUID).toBe(study.source.sopInstanceUIDs[slice]);
    for (const quadrant of QUADRANTS) {
      expect(values[quadrant], `slice ${slice} ${quadrant}`).toBeCloseTo(
        expectedValue(slice, quadrant),
        5
      );
    }
  }
  expect(await getMapLeftovers(page, mapId)).toEqual({
    registered: true,
    volumes: [state.volumeId],
    images: SLICE_COUNT,
    metadata: SLICE_COUNT,
  });

  // The pane draws the map: each quadrant shows its own value over the MR.
  await expect
    .poll(async () => {
      const drawn = Object.values((await readQuadrantPixels(page)).pixels).map(pixel =>
        pixel.join()
      );
      return {
        quadrantsShowingTheMR: drawn.filter(pixel => pixel === MR_GRAY.join()).length,
        distinctQuadrants: new Set(drawn).size,
      };
    })
    .toEqual({ quadrantsShowingTheMR: 0, distinctQuadrants: QUADRANTS.length });
});

test('draws the real-world value of each slice at its place, in the appearance it is opened with', async ({
  page,
  viewportPageObject,
}) => {
  const { mrId, mapId } = await openStudy(page, 12);
  const upper = 5;
  const open = (opacity: number) =>
    page.evaluate(
      ({ mapId, opacity, upper }) =>
        (window as any).services.viewportGridService
          .open('default', mapId, {
            appearance: { colormap: { name: 'Grayscale' }, opacity, voiRange: { lower: 0, upper } },
          })
          .then(result => result.status),
      { mapId, opacity, upper }
    );

  expect(await open(1)).toBe('opened');
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);

  // An opaque grayscale map with the window [0, 5]: every pixel gives back
  // the value of the map, to the tenth that tells the slices apart.
  const viewport = await viewportPageObject.active;
  const seen = new Set<number>();
  for (let index = 0; index < SLICE_COUNT; index++) {
    await viewport.sliceNavigation.toSlice(index);
    await expect
      .poll(
        async () => {
          const { slice, pixels } = await readQuadrantPixels(page);
          seen.add(slice);
          const mismatches = QUADRANTS.map(quadrant => ({
            quadrant,
            drawn: valueOf(pixels[quadrant], upper),
            expected: Math.round(expectedValue(slice, quadrant) * 10) / 10,
          })).filter(({ drawn, expected }) => drawn !== expected);
          return { slice, mismatches };
        },
        { message: `the values drawn after a jump to image ${index}` }
      )
      .toEqual({ slice: expect.any(Number), mismatches: [] });
  }
  expect([...seen].sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);

  // At half opacity the MR shows through the map, half and half.
  expect(await open(0.5)).toBe('opened');
  await waitForViewportsRendered(page);
  await expect
    .poll(
      async () => {
        const { slice, pixels } = await readQuadrantPixels(page);
        return Math.max(
          ...QUADRANTS.map((quadrant: Quadrant) => {
            const map = (expectedValue(slice, quadrant) / upper) * 255;
            return Math.abs(pixels[quadrant][0] - (map + MR_GRAY[0]) / 2);
          })
        );
      },
      { message: 'the largest distance from a half and half blend of the map and the MR' }
    )
    .toBeLessThanOrEqual(3);
});

test('keeps the layer through a layout change, shares the loaded map with a second pane, removes it and adds it back with no new read, and releases it at mode exit', async ({
  page,
  leftPanelPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await trackFileReads(page);
  const { study, mrId, mapId } = await openStudy(page, 13);
  const reads = () => getFileReads(page, study.mapFileName);
  // The local data source read every file once when the user picked them.
  expect(await reads()).toEqual({ started: 1, finished: 1 });

  await leftPanelPageObject.loadSeriesByModality('PMAP');
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);
  expect(await reads()).toEqual({ started: 2, finished: 2 });
  const drawn = (await readQuadrantPixels(page)).pixels;

  await mainToolbarPageObject.layoutSelection.grid(2, 1).click();
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);
  const [, secondId] = await getPaneIds(page);
  expect(secondId).toBeTruthy();
  // The second pane is empty: it has no viewport id to find it by yet.
  await viewportPageObject.panes.nth(1).click();
  await leftPanelPageObject.loadSeriesByModality('PMAP');
  // An empty pane shows the map over its MR.
  await waitForPaneDisplaySets(page, secondId, [mrId, mapId]);
  expect(await getPaneLayers(page, secondId)).toMatchObject({
    source: mrId,
    opened: undefined,
    layers: [{ displaySetId: mapId }],
  });
  await expect.poll(async () => (await readQuadrantPixels(page, secondId)).pixels).toEqual(drawn);
  expect(await reads()).toEqual({ started: 2, finished: 2 });

  await mainToolbarPageObject.layoutSelection.grid(1, 1).click();
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);
  await expect.poll(async () => (await readQuadrantPixels(page)).pixels).toEqual(drawn);

  // Remove, as the data overlay menu does: the MR shows alone, the map stays loaded.
  await page.evaluate(
    mapId =>
      (window as any).commandsManager.runCommand('removeDisplaySetLayer', {
        viewportId: 'default',
        displaySetInstanceUID: mapId,
      }),
    mapId
  );
  await waitForPaneDisplaySets(page, 'default', [mrId]);
  expect((await getPaneLayers(page, 'default')).layers).toEqual([]);
  await expect
    .poll(async () => Object.values((await readQuadrantPixels(page)).pixels))
    .toEqual(QUADRANTS.map(() => MR_GRAY));
  expect(await getParametricMapState(page, mapId)).toMatchObject({
    isLoaded: true,
    registered: true,
  });

  // Add it back from the menu: the loaded map mounts with no new read.
  await page.evaluate(
    mapId =>
      (window as any).commandsManager.runCommand('addDisplaySetAsLayer', {
        viewportId: 'default',
        displaySetInstanceUID: mapId,
      }),
    mapId
  );
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);
  await expect.poll(async () => (await readQuadrantPixels(page)).pixels).toEqual(drawn);
  expect(await reads()).toEqual({ started: 2, finished: 2 });
  const { volumeId } = await getParametricMapState(page, mapId);
  expect(await getMapLeftovers(page, mapId)).toEqual({
    registered: true,
    volumes: [volumeId],
    images: SLICE_COUNT,
    metadata: SLICE_COUNT,
  });

  // Leaving the viewer ends the session: nothing of the map stays.
  await page.goBack();
  await page.waitForURL(url => url.pathname === '/localbasic');
  await expect.poll(() => getMapLeftovers(page, mapId)).toEqual(NOTHING_LEFT);
});

test('draws a map opened with no appearance in color, over an MR that stays visible', async ({
  page,
  leftPanelPageObject,
}) => {
  // The thumbnail, the drop and the data overlay menu open a layer with no
  // appearance (`ViewportLayer.appearance`): the pane then takes the look of its
  // modality from the `cornerstone.modalityOverlayDefaultColorMaps`
  // customization, rainbow_2 at half opacity for a parametric map.
  const { mrId, mapId } = await openStudy(page, 14);
  await leftPanelPageObject.loadSeriesByModality('PMAP');
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);
  // The look is the pane's choice: the content of the grid names none.
  expect((await getPaneLayers(page, 'default')).layers).toEqual([{ displaySetId: mapId }]);

  const { pixels } = await readQuadrantPixels(page);
  // rainbow_2 colors every quadrant of this map but the one of value 0, black.
  expect(
    Object.values(pixels).filter(isColored).length,
    'quadrants drawn in color'
  ).toBeGreaterThanOrEqual(3);

  // The MR shows through at half: its window [0, 600] draws it white instead
  // of mid gray, 127 brighter, and every quadrant gets half of that.
  await page.evaluate(mrId => {
    const viewport = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(
      'default'
    );
    viewport.setDisplaySetAppearance(mrId, { voiRange: { lower: 0, upper: 600 } });
    viewport.render();
  }, mrId);
  await waitForViewportsRendered(page);
  await expect
    .poll(
      async () => {
        const brighter = (await readQuadrantPixels(page)).pixels;
        const changes = QUADRANTS.flatMap(quadrant =>
          brighter[quadrant].map((value, channel) => value - pixels[quadrant][channel])
        );
        return Math.max(...changes.map(change => Math.abs(change - 127 / 2)));
      },
      { message: 'the largest distance from half of the change of the MR' }
    )
    .toBeLessThanOrEqual(4);
});

test('reads out the window of the MR under the map, which a window drag changes, and not the window of the map', async ({
  page,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  const { mrId, mapId } = await openStudy(page, 15);
  const readout = (await viewportPageObject.getById('default')).overlayText.bottomLeft.windowLevel;
  await expect(readout).toHaveText(MR_READOUT);

  await leftPanelPageObject.loadSeriesByModality('PMAP');
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);
  // The map keeps its own window, the range of its values (W 4.3, L 2.15),
  // which the W/L tool does not change: the readout stays on the MR.
  const mapWindow = await getDisplaySetWindow(page, 'default', mapId);
  expect(mapWindow.windowWidth).toBeCloseTo(expectedValue(SLICE_COUNT - 1, 'bottomRight'), 5);
  await expect(readout).toHaveText(MR_READOUT);

  // A drag up with the W/L tool lowers the level of the MR: the readout
  // follows the window of the MR, which the pane draws brighter under the map.
  const before = (await readQuadrantPixels(page)).pixels;
  const pane = await viewportPageObject.getById('default');
  await pane.normalizedDragAt({ start: { x: 0.5, y: 0.6 }, end: { x: 0.5, y: 0.3 } });
  await waitForViewportsRendered(page);
  await expectLoweredReadoutOf(page, readout, 'default', mrId);
  expect(await getDisplaySetWindow(page, 'default', mapId)).toEqual(mapWindow);
  await expect
    .poll(async () => {
      const after = (await readQuadrantPixels(page)).pixels;
      return Math.min(
        ...QUADRANTS.flatMap(quadrant =>
          after[quadrant].map((value, channel) => value - before[quadrant][channel])
        )
      );
    })
    .toBeGreaterThan(15);
});

test('adds the map to a reformat of the MPR layout in color, and reads out the window of the MR there', async ({
  page,
  viewportPageObject,
}) => {
  const { mrId, mapId } = await openStudy(page, 16);
  await page.evaluate(() =>
    (window as any).commandsManager.runCommand('toggleHangingProtocol', { protocolId: 'mpr' })
  );
  await expect(viewportPageObject.panes).toHaveCount(3);
  const sagittal = 'mpr-sagittal';
  await waitForPaneDisplaySets(page, sagittal, [mrId]);

  // The sagittal plane through the middle of the MR crosses the top and the
  // bottom quadrants at every slice; a reformat shows no MR image to read at.
  const points = [1, 2].flatMap(slice => [
    quadrantCenter(slice, 'topRight'),
    quadrantCenter(slice, 'bottomRight'),
  ]);
  expect(await readPixelsOnView(page, sagittal, points)).toEqual(points.map(() => MR_GRAY));

  // Add, as the data overlay menu does: a layer is local to its pane.
  await page.evaluate(
    ({ sagittal, mapId }) =>
      (window as any).commandsManager.runCommand('addDisplaySetAsLayer', {
        viewportId: sagittal,
        displaySetInstanceUID: mapId,
      }),
    { sagittal, mapId }
  );
  await waitForPaneDisplaySets(page, sagittal, [mrId, mapId]);
  await expect
    .poll(async () => (await readPixelsOnView(page, sagittal, points)).filter(isColored).length)
    .toBe(points.length);
  expect((await getPaneLayers(page, 'mpr-axial')).shown).toEqual([
    { displaySetId: mrId, role: 'source' },
  ]);

  // The readout of the reformat is the window of the MR, which a W/L drag
  // there lowers, and the reformat draws the MR brighter under the map.
  const pane = await viewportPageObject.getById(sagittal);
  const readout = pane.overlayText.bottomLeft.windowLevel;
  await expect(readout).toHaveText(MR_READOUT);
  const mapWindow = await getDisplaySetWindow(page, sagittal, mapId);
  const before = await readPixelsOnView(page, sagittal, points);
  // A press on a pane that is not the active one makes it active; a click
  // does not change the window.
  await pane.normalizedClickAt([{ x: 0.5, y: 0.5 }]);
  await pane.normalizedDragAt({ start: { x: 0.5, y: 0.6 }, end: { x: 0.5, y: 0.3 } });
  await waitForViewportsRendered(page);
  await expectLoweredReadoutOf(page, readout, sagittal, mrId);
  expect(await getDisplaySetWindow(page, sagittal, mapId)).toEqual(mapWindow);
  await expect
    .poll(async () => {
      const after = await readPixelsOnView(page, sagittal, points);
      return Math.min(
        ...after.flatMap((pixel, index) =>
          pixel.map((value, channel) => value - before[index][channel])
        )
      );
    })
    .toBeGreaterThan(15);
});

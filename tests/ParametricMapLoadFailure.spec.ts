import { expect, test } from './utils';
import { getDisplaySetUID } from './utils/findings';
import {
  NOTHING_LEFT,
  QUADRANTS,
  buildParametricMapStudy,
  getFileReads,
  getMapLeftovers,
  getPaneLayers,
  getParametricMapState,
  holdFileRead,
  loadLocalStudy,
  paneStatus,
  readQuadrantPixels,
  trackFileReads,
  waitForPaneDisplaySets,
} from './utils/parametricMap';

/**
 * A parametric map that cannot load, or whose load the pane gives up, leaves
 * the MR as it was and keeps nothing: no registration, volume, image or
 * metadata of the map. The study is local (see `./utils/parametricMap`).
 */

const MR_GRAY = [128, 128, 128];

test('shows a map that cannot be placed on its MR as failed, with Retry and Dismiss, and keeps nothing of it', async ({
  page,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  await trackFileReads(page);
  // A 16 x 16 map over 32 x 32 MR images: it would need resampling.
  const study = buildParametricMapStudy({ id: 21, mapSize: 16 });
  await loadLocalStudy(page, study);
  const mrId = await getDisplaySetUID(page, { modality: 'MR' });
  const mapId = await getDisplaySetUID(page, { modality: 'PMAP' });
  const status = paneStatus((await viewportPageObject.getById('default')).pane);

  await leftPanelPageObject.loadSeriesByModality('PMAP');
  await expect(status.locator).toHaveAttribute('data-status', 'failed', { timeout: 30_000 });
  await expect(status.locator).toContainText(
    'Frame 1 of the parametric map is 16 x 16 on an image of 32 x 32; resampling is not supported'
  );
  await expect(status.retry.button).toBeVisible();
  await expect(status.dismiss.button).toBeVisible();

  // The pane keeps the open for a retry, and draws the MR alone.
  expect(await getPaneLayers(page, 'default')).toMatchObject({
    source: mrId,
    opened: undefined,
    layers: [{ displaySetId: mapId }],
    shown: [{ displaySetId: mrId, role: 'source' }],
  });
  await expect
    .poll(async () => Object.values((await readQuadrantPixels(page)).pixels))
    .toEqual(QUADRANTS.map(() => MR_GRAY));
  expect(await getParametricMapState(page, mapId)).toMatchObject({
    isLoaded: false,
    registered: false,
  });
  expect(await getMapLeftovers(page, mapId)).toEqual(NOTHING_LEFT);

  // Retry reads the map again, and it fails the same way.
  const { started } = await getFileReads(page, study.mapFileName);
  await status.retry.click();
  await expect
    .poll(async () => (await getFileReads(page, study.mapFileName)).finished)
    .toBe(started + 1);
  await expect(status.locator).toHaveAttribute('data-status', 'failed');
  await expect(status.locator).toContainText('resampling is not supported');
  expect(await getMapLeftovers(page, mapId)).toEqual(NOTHING_LEFT);

  // Dismiss takes the map out of the pane.
  await status.dismiss.click();
  await expect(status.locator).toHaveCount(0);
  const pane = await getPaneLayers(page, 'default');
  expect(pane).toMatchObject({ source: mrId, layers: [], shown: [{ displaySetId: mrId }] });
  expect(pane.opened).toBeUndefined();
  expect(await getMapLeftovers(page, mapId)).toEqual(NOTHING_LEFT);
});

test('stops the load of a map that its pane no longer shows, keeps nothing of it, and loads it on the next open', async ({
  page,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  await trackFileReads(page);
  const study = buildParametricMapStudy({ id: 22 });
  await loadLocalStudy(page, study);
  const mrId = await getDisplaySetUID(page, { modality: 'MR' });
  const mapId = await getDisplaySetUID(page, { modality: 'PMAP' });
  const status = paneStatus((await viewportPageObject.getById('default')).pane);
  const reads = () => getFileReads(page, study.mapFileName);

  // The read of the map waits: the load is in flight.
  const release = await holdFileRead(page, study.mapFileName);
  await leftPanelPageObject.loadSeriesByModality('PMAP');
  await expect(status.locator).toHaveAttribute('data-status', 'loading', { timeout: 30_000 });
  await expect(status.locator).toContainText('Loading PMAP #100 ADC map');
  expect(await reads()).toEqual({ started: 2, finished: 1 });

  // Remove, as the data overlay menu does, while the load waits.
  await page.evaluate(
    mapId =>
      (window as any).commandsManager.runCommand('removeDisplaySetLayer', {
        viewportId: 'default',
        displaySetInstanceUID: mapId,
      }),
    mapId
  );
  await expect(status.locator).toHaveCount(0);
  expect(await getPaneLayers(page, 'default')).toMatchObject({
    source: mrId,
    layers: [],
    shown: [{ displaySetId: mrId }],
  });

  // The read ends after the load stopped: its data goes nowhere.
  await release();
  await expect.poll(reads).toEqual({ started: 2, finished: 2 });
  expect(await getParametricMapState(page, mapId)).toMatchObject({
    isLoaded: false,
    registered: false,
  });
  expect(await getMapLeftovers(page, mapId)).toEqual(NOTHING_LEFT);
  await expect
    .poll(async () => Object.values((await readQuadrantPixels(page)).pixels))
    .toEqual(QUADRANTS.map(() => MR_GRAY));

  // The next open loads the map from the start.
  await leftPanelPageObject.loadSeriesByModality('PMAP');
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);
  expect(await reads()).toEqual({ started: 3, finished: 3 });
  expect(await getParametricMapState(page, mapId)).toMatchObject({
    isLoaded: true,
    registered: true,
  });
});

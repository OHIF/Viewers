import type { Page } from '@playwright/test';
import type { ViewportPageObject } from './pages/ViewportPageObject';
import {
  expect,
  getViewportCanvasStats,
  scrollViewport,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import { downloadAsString } from './utils/download';
import { getDisplaySetUID, getPaneFindings, getPaneIds, getPaneView } from './utils/findings';
import { recordNotifications } from './utils/recordNotifications';

async function openDiffusion(page: Page, viewportPageObject: ViewportPageObject) {
  const study = '1.3.6.1.4.1.14519.5.2.1.3671.4754.298665348758363466150039312520';
  await visitStudy(page, study, 'segmentation');
  await waitForViewportsRendered(page);
  const dwi = await getDisplaySetUID(page, { modality: 'MR', description: 'DWI' });
  const panes = await Promise.all((await getPaneIds(page)).map(id => getPaneFindings(page, id)));
  const { viewportId } = panes.find(p => p?.sourceDisplaySetUID === dwi);
  const { pane, cine } = await viewportPageObject.getById(viewportId);
  await pane.click();
  await expect(pane.getByText('GEPrivateBValue')).toBeVisible();
  const slider = cine.groupSlider;
  await expect(slider).toHaveAttribute('aria-valuemax', '2');
  return { viewportId, slider, cine, dwi };
}

async function openSource(
  page: Page,
  viewportPageObject: ViewportPageObject,
  viewportId: string,
  source: string
) {
  await page.evaluate(
    ({ viewportId, source }) =>
      (window as any).services.viewportGridService.open(viewportId, source),
    { viewportId, source }
  );
  await expect
    .poll(async () => (await getPaneFindings(page, viewportId))?.sourceDisplaySetUID)
    .toBe(source);
  await viewportPageObject.waitForActiveDisplaySet();
}

test('the cine slider changes the diffusion dimension while keeping the same slice', async ({
  page,
  viewportPageObject,
}) => {
  const { viewportId, slider } = await openDiffusion(page, viewportPageObject);
  await expect(slider).toHaveAttribute('aria-valuenow', '1');
  const view = await getPaneView(page, viewportId);
  const frame = () => getViewportCanvasStats({ page, viewportId });
  const first = await frame();
  expect(first.nonBlackRatio).toBeGreaterThan(0.01);
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  await expect.poll(async () => (await frame()).digest).not.toBe(first.digest);
  expect((await frame()).nonBlackRatio).toBeGreaterThan(0.01);
  expect(await getPaneView(page, viewportId)).toEqual(view);
  await slider.press('Home');
  await expect(slider).toHaveAttribute('aria-valuenow', '1');
  await expect.poll(frame).toEqual(first);
});

test('replacing the source in a playing pane releases playback before showing the next series', async ({
  page,
  viewportPageObject,
}) => {
  const { viewportId, slider, cine } = await openDiffusion(page, viewportPageObject);
  const source = await getDisplaySetUID(page, { modality: 'MR', description: 'T2 Weighted Axial' });
  const playing = () =>
    page.evaluate(id => {
      const { cineService } = (window as any).services;
      return cineService.getState().cines[id]?.isPlaying ?? false;
    }, viewportId);
  await cine.playPause.click();
  await expect.poll(playing).toBe(true);
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  await openSource(page, viewportPageObject, viewportId, source);
  await expect(slider).toBeHidden();
  await expect.poll(playing).toBe(false);
  const view = await getPaneView(page, viewportId);
  expect((await getViewportCanvasStats({ page, viewportId })).nonBlackRatio).toBeGreaterThan(0.01);
  expect(await getPaneView(page, viewportId)).toEqual(view);
});

test('returning to diffusion keeps a following pane linked and a pinned pane independent', async ({
  page,
  viewportPageObject,
}) => {
  const { viewportId, slider, dwi } = await openDiffusion(page, viewportPageObject);
  const other = await getDisplaySetUID(page, { modality: 'MR', description: 'T2 Weighted Axial' });
  const pin = () =>
    page.evaluate(id => {
      const viewport = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(
        id
      );
      return viewport.getViewState().dimensionGroupNumber ?? null;
    }, viewportId);
  const setPin = (group: number | null) =>
    page.evaluate(
      ({ id, group }) => {
        const viewport = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(
          id
        );
        viewport.setViewState({ dimensionGroupNumber: group ?? undefined });
        viewport.render();
      },
      { id: viewportId, group }
    );
  const seriesGroup = () =>
    page.evaluate(id => {
      const { cornerstone, services } = window as any;
      const { volumeId } = services.displaySetService.getDisplaySetByUID(id);
      return cornerstone.cache.getVolume(volumeId).dimensionGroupNumber;
    }, dwi);
  const frame = async () => (await getViewportCanvasStats({ page, viewportId })).digest;
  const first = await frame();
  expect(await pin()).toBeNull();
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  await expect.poll(frame).not.toBe(first);
  await openSource(page, viewportPageObject, viewportId, other);
  await openSource(page, viewportPageObject, viewportId, dwi);
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  expect(await pin()).toBeNull();

  await slider.press('Home');
  await expect(slider).toHaveAttribute('aria-valuenow', '1');
  await expect.poll(frame).toBe(first);

  // A pin to the group on display changes nothing to see. The slider then moves
  // the pane, not the series.
  await setPin(1);
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  expect(await pin()).toBe(2);
  expect(await seriesGroup()).toBe(1);
  await expect.poll(frame).not.toBe(first);
  await setPin(null);
  await expect(slider).toHaveAttribute('aria-valuenow', '1');
  await expect.poll(frame).toBe(first);

  await setPin(2);
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  await expect.poll(frame).not.toBe(first);
  await openSource(page, viewportPageObject, viewportId, other);
  expect(await pin()).toBeNull();
  await openSource(page, viewportPageObject, viewportId, dwi);
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  expect(await pin()).toBe(2);
  await expect.poll(frame).not.toBe(first);
});

test('a segment edited in another dimension has no size in the list or its file until its line is drawn again', async ({
  page,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const { viewportId, slider } = await openDiffusion(page, viewportPageObject);
  const { normalizedDragAt } = await viewportPageObject.getById(viewportId);
  const mask = rightPanelPageObject.labelMapSegmentationPanel;
  const files: string[] = [];
  page.on('download', async download => files.push(await downloadAsString(download)));
  const notifications = await recordNotifications(page);
  const refusals = async () =>
    (await notifications.read()).filter(({ id }) => id === 'measurements-export-outdated').length;
  /** Where the one line of the segment is. */
  const line = () =>
    page.evaluate(() => {
      const [{ data, metadata }] = (window as any).cornerstoneTools.annotation.state
        .getAllAnnotations()
        .filter(({ metadata }: any) => metadata.toolName === 'SegmentBidirectional');
      const points: number[][] = data.handles.points;
      return {
        image: metadata.referencedImageId as string,
        points: points.map(point => point.join(' ')).join(';'),
      };
    });

  // One mask for both dimensions, measured in the first.
  await mask.addSegmentationButton.click();
  await page.getByTestId('dimension-group-scope-all').click();
  await expect(mask.panel.rows).toHaveCount(1);
  await mask.tools.brush.click();
  await normalizedDragAt({ start: { x: 0.45, y: 0.5 }, end: { x: 0.5, y: 0.5 } });
  await mask.segmentBidirectional.click();
  await page.getByTestId('panelMeasurement-btn').click();
  const row = page.getByTestId('measurement-table-row-0');
  const title = row.getByTestId('data-row-title');
  const csv = page.getByRole('button', { name: 'CSV' });
  const length = async () => Number(/L: ([\d.]+) mm/.exec(await row.innerText())?.[1]);
  await expect.poll(length).toBeGreaterThan(0);
  const measured = { length: await length(), ...(await line()) };

  // Wider on the next slice, in the dimension where nothing can change the line of the first.
  await slider.press('End');
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  await scrollViewport(page, viewportId, 1);
  await waitForViewportsRendered(page);
  await normalizedDragAt({ start: { x: 0.3, y: 0.5 }, end: { x: 0.65, y: 0.5 } });
  await expect(row).toContainText('Segment changed');
  await expect(row).not.toContainText(/\d mm/);
  await csv.click();
  await expect.poll(refusals).toBe(1);

  // Back at the old place. The line goes to the slice of the new shape, where no pane draws it.
  await title.click();
  await expect(slider).toHaveAttribute('aria-valuenow', '1');
  await expect.poll(async () => (await line()).image).not.toBe(measured.image);
  expect((await line()).points).not.toBe(measured.points);
  await expect(row).toContainText('Segment changed');
  await expect(row).not.toContainText(/\d mm/);
  await csv.click();
  await expect.poll(refusals).toBe(2);

  await title.click();
  await expect.poll(length).toBeGreaterThan(measured.length * 1.5);
  await csv.click();
  await expect.poll(() => files.length, 'Only the last click gave a file').toBe(1);
  const [header, values] = files[0].split('\n').map(cells => cells.split(','));
  const report = Object.fromEntries(header.map((name, i) => [name, values[i]]));
  expect(Number(report.Length)).toBeCloseTo(await length(), 0);
  expect(Number(report.Width)).toBeGreaterThan(0);
  expect(report.Unit).toBe('mm');
  // The report quotes a cell that starts with a minus sign.
  expect(report.points).toContain((await line()).points);
  expect(await refusals()).toBe(2);
});

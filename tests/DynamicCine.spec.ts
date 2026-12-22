import type { Page } from '@playwright/test';
import type { ViewportPageObject } from './pages/ViewportPageObject';
import {
  expect,
  getViewportCanvasStats,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import { getDisplaySetUID, getPaneFindings, getPaneIds, getPaneView } from './utils/findings';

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
  await page.evaluate(id => {
    const viewport = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(id);
    viewport.setViewState({ dimensionGroupNumber: 2 });
    viewport.render();
  }, viewportId);
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  await expect.poll(frame).not.toBe(first);
  await openSource(page, viewportPageObject, viewportId, other);
  expect(await pin()).toBeNull();
  await openSource(page, viewportPageObject, viewportId, dwi);
  await expect(slider).toHaveAttribute('aria-valuenow', '2');
  expect(await pin()).toBe(2);
  await expect.poll(frame).not.toBe(first);
});

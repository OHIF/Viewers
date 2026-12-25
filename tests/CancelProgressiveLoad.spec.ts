import { expect, test } from './utils';
import { holdFrames } from './utils/holdFrames';

const study = '1.3.6.1.4.1.25403.345050719074.3824.20170125113417.1';
const series = '1.3.6.1.4.1.25403.345050719074.3824.20170125113545.4';

type Viewer = {
  cornerstone: typeof import('@cornerstonejs/core');
  services: AppTypes.Services;
};

test('leaving an MPR study cannot repopulate the cache with late CT images', async ({ page }) => {
  await page.addLocatorHandler(page.getByRole('button', { name: 'Skip all' }), button =>
    button.click()
  );
  const frames = await holdFrames(page, series, () => true);
  await page.goto('/viewer/ohif?StudyInstanceUIDs=' + study + '&hangingprotocolId=mpr');
  await expect.poll(frames.held, { timeout: 30000 }).toBeGreaterThan(0);

  // Retain promises for actual in-flight decodes across SPA navigation. A full
  // page reload would discard the whole cache and hide the problem.
  const pending = await page.evaluateHandle(series => {
    const { cornerstone, services } = window as unknown as Viewer;
    const imageIds = services.displaySetService
      .getActiveDisplaySets()
      .find(displaySet => displaySet.SeriesInstanceUID === series).imageIds;
    const loads = imageIds
      .map(id => cornerstone.cache.getImageLoadObject(id)?.promise)
      .filter(Boolean);
    return { imageIds, finished: Promise.allSettled(loads), started: loads.length };
  }, series);
  expect(await pending.evaluate(result => result.started)).toBeGreaterThan(0);

  await page.getByTestId('return-to-work-list').click();
  await page.waitForURL(url => url.pathname === '/');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const { cornerstone } = window as unknown as Viewer;
        return cornerstone.cache.getVolumes().length;
      })
    )
    .toBe(0);

  await frames.release();
  const remaining = await pending.evaluate(async ({ imageIds, finished }) => {
    await finished;
    // Let the progressive iterator deliver its last frame and any adjacent copies.
    await new Promise(requestAnimationFrame);
    const { cache } = (window as unknown as Viewer).cornerstone;
    return imageIds.filter(id => cache.getImage(id));
  });
  await pending.dispose();
  expect(remaining).toHaveLength(0);
});

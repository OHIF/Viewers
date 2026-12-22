import { expect, test, visitStudy, getViewportCanvasStats } from './utils';

test('a deployment with old options shows the complete migration error before opening a study', async ({
  page,
}) => {
  await page.route('**/app-config.js*', route =>
    route.fulfill({
      contentType: 'application/javascript',
      body: 'window.config = { useCPURendering: true, strictZSpacingForVolumeViewport: false, genericViewports: { enabled: false } };',
    })
  );
  await page.goto('/');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('strictSliceSpacing');
  await expect(alert).toContainText('renderBackend');
  await expect(alert).toContainText('genericViewports');
  await expect(page.getByTestId('viewport-pane')).toHaveCount(0);
});

test('current deployment settings reach Cornerstone and the CT draws on CPU', async ({ page }) => {
  await page.route('**/app-config.js*', async route => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body:
        (await response.text()) +
        '\nObject.assign(window.config, {renderBackend: "cpu", strictSliceSpacing: false});',
    });
  });
  await visitStudy(page, '1.3.6.1.4.1.25403.345050719074.3824.20170125095438.5', 'viewer', 2000);
  const settings = await page.evaluate(() => {
    const { cornerstone } = window as any;
    const { rendering } = cornerstone.getConfiguration();
    return { backend: cornerstone.getRenderBackend(), strict: rendering.strictSliceSpacing };
  });
  expect(settings).toEqual({ backend: 'cpu', strict: false });
  await expect
    .poll(async () => (await getViewportCanvasStats({ page })).nonBlackRatio)
    .toBeGreaterThan(0.1);
});

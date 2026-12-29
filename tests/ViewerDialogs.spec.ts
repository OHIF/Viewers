import { expect, test, visitStudy, waitForViewportsRendered } from './utils';

const study = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';

test('a positioned dialog stays on screen and a drag ends when its pointer is released', async ({
  page,
}) => {
  await visitStudy(page, study, 'viewer', 2000);
  await waitForViewportsRendered(page);
  await page.evaluate(() => {
    (window as any).services.uiDialogService.show({
      id: 'review-tools',
      title: 'Review tools',
      content: () => 'Finding details',
      defaultPosition: { x: window.innerWidth - 1, y: window.innerHeight - 1 },
      shouldCloseOnEsc: true,
      isDraggable: true,
    });
  });
  const dialog = page.getByRole('dialog', { name: 'Review tools' });
  await expect(dialog).toBeVisible();
  const bounds = await dialog.boundingBox();
  const { width, height } = page.viewportSize();
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
  await page.evaluate(() =>
    (window as any).services.uiDialogService.updatePosition('review-tools', { x: 40, y: 60 })
  );
  await expect.poll(() => dialog.boundingBox()).toMatchObject({ x: 40, y: 60 });
  const title = dialog.getByText('Review tools');
  await title.hover();
  const rect = await title.boundingBox();
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  await page.mouse.down();
  await page.mouse.move(x + 70, y + 150, { steps: 5 });
  await page.mouse.up();
  await page.mouse.move(x + 40, y + 60);
  await expect.poll(() => dialog.boundingBox()).toMatchObject({ x: 110, y: 210 });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

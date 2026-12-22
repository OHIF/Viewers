import {
  expect,
  getViewportCanvasStats,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);
});

/** Turns the MPR protocol on, or back off to the previous protocol, as an MPR toggle button does */
async function toggleMPR(page) {
  await page.evaluate(() =>
    (window as any).commandsManager.runCommand('toggleHangingProtocol', { protocolId: 'mpr' })
  );
  await waitForViewportsRendered(page);
}

test('a planar pane keeps its invert and window level after 1x1 -> MPR -> 1x1', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const pane = await viewportPageObject.active;
  const initialWindowLevel = await pane.overlayText.bottomLeft.windowLevel.textContent();

  await pane.normalizedDragAt({ start: { x: 0.5, y: 0.5 }, end: { x: 0.7, y: 0.6 } });
  await expect(pane.overlayText.bottomLeft.windowLevel).not.toHaveText(initialWindowLevel);
  const userWindowLevel = await pane.overlayText.bottomLeft.windowLevel.textContent();

  await mainToolbarPageObject.moreTools.invert.click();
  await waitForViewportsRendered(page);
  await pane.hideAllText();
  const invertedPane = await pane.pane.screenshot();
  await pane.showAllText();

  await toggleMPR(page);
  await expect(page.getByTestId('viewport-pane')).toHaveCount(3);
  await expect
    .poll(async () => (await viewportPageObject.getNth(1)).getViewportType())
    .toBe('planar');

  // The handles in the sagittal pane thicken the coronal plane, whose pane leaves last. Its slab
  // stays with that plane.
  const { sagittal } = viewportPageObject.crosshairs;
  const coronal = async () =>
    (await getViewportCanvasStats({ page, viewportId: 'mpr-coronal' })).digest;
  await mainToolbarPageObject.crosshairs.click();
  await expect(sagittal.locator.locator('line')).toHaveCount(4);
  const coronalSlice = await coronal();
  await sagittal.increase();
  await expect.poll(coronal).not.toBe(coronalSlice);
  await toggleMPR(page);

  await expect(page.getByTestId('viewport-pane')).toHaveCount(1);
  const returnedPane = await viewportPageObject.active;
  await expect.poll(() => returnedPane.getViewportType()).toBe('planar');
  await expect(returnedPane.overlayText.bottomLeft.windowLevel).toHaveText(userWindowLevel);
  await returnedPane.hideAllText();
  await expect
    .poll(async () => (await returnedPane.pane.screenshot()).equals(invertedPane))
    .toBe(true);
});

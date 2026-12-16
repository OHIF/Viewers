import { expect, test, visitStudy, waitForViewportsRendered } from './utils';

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

test('a stack keeps its invert and window level after 1x1 -> MPR -> 1x1', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const stack = await viewportPageObject.active;
  const initialWindowLevel = await stack.overlayText.bottomLeft.windowLevel.textContent();

  await stack.normalizedDragAt({ start: { x: 0.5, y: 0.5 }, end: { x: 0.7, y: 0.6 } });
  await expect(stack.overlayText.bottomLeft.windowLevel).not.toHaveText(initialWindowLevel);
  const userWindowLevel = await stack.overlayText.bottomLeft.windowLevel.textContent();

  await mainToolbarPageObject.moreTools.invert.click();
  await waitForViewportsRendered(page);
  await stack.hideAllText();
  const invertedStack = await stack.pane.screenshot();
  await stack.showAllText();

  await toggleMPR(page);
  await expect
    .poll(async () => (await viewportPageObject.getNth(1)).getCornerstoneViewportType())
    .toBe('orthographic');
  await toggleMPR(page);

  const returnedStack = await viewportPageObject.active;
  await expect.poll(() => returnedStack.getCornerstoneViewportType()).toBe('stack');
  await expect(returnedStack.overlayText.bottomLeft.windowLevel).toHaveText(userWindowLevel);
  await returnedStack.hideAllText();
  await expect
    .poll(async () => (await returnedStack.pane.screenshot()).equals(invertedStack))
    .toBe(true);
});

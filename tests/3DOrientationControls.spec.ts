import {
  attemptAction,
  expect,
  getOrientationCubeViewportIds,
  reduce3DViewportSize,
  test,
  visitStudyOptions,
  waitForViewportsRendered,
} from './utils';

const PET_CT_STUDY_UID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.1706.8374.643249677828306008300337414785';

// Longer than the 500 ms delay of the cube.
const CUBE_DELAY_MS = 1000;

async function waitFor3DLayout(page) {
  await attemptAction(() => reduce3DViewportSize(page), 10, 100);
  await waitForViewportsRendered(page);
}

async function getViewportsByType(viewportPageObject) {
  const viewports = await viewportPageObject.getAll();
  const types = await Promise.all(viewports.map(viewport => viewport.getViewportType()));
  return {
    volume3d: viewports[types.indexOf('volume3d')],
    mpr: viewports[types.indexOf('orthographic')],
  };
}

test('shows the cube and no compass in 3D, and keeps the 2D orientation menu', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await visitStudyOptions(page, STUDY_UID, { mode: 'viewer', delay: 2000 });
  await mainToolbarPageObject.layoutSelection.threeDFourUp.click();
  await waitFor3DLayout(page);
  const { volume3d, mpr } = await getViewportsByType(viewportPageObject);

  await expect.poll(() => getOrientationCubeViewportIds(page)).toHaveLength(1);

  // The menus show on the active viewport and on the viewport under the mouse.
  await volume3d.normalizedClickAt([{ x: 0.95, y: 0.05 }]);
  await mpr.pane.hover();
  await expect(volume3d.overlayMenu.windowLevel.button).toBeVisible();
  await expect(volume3d.overlayMenu.orientation.button).toBeHidden();
  await expect(mpr.overlayMenu.orientation.button).toBeVisible();

  await mpr.normalizedClickAt([{ x: 0.95, y: 0.05 }]);
  await volume3d.pane.hover();
  await expect(volume3d.overlayMenu.windowLevel.button).toBeVisible();
  await expect(volume3d.overlayMenu.orientation.button).toBeHidden();
  await expect(mpr.overlayMenu.orientation.button).toBeVisible();
});

test('shows the compass and no cube with the two customization parameters', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  await visitStudyOptions(page, STUDY_UID, {
    mode: 'viewer',
    delay: 2000,
    customization: 'tools/volume3dCompass,tools/hideOrientationCube',
  });
  await mainToolbarPageObject.layoutSelection.threeDOnly.click();
  await waitFor3DLayout(page);

  const { orientation } = (await viewportPageObject.active).overlayMenu;
  await orientation.click();
  await expect(orientation.compass).toBeVisible();

  // The cube appears after a delay, so a check without a wait always passes.
  await page.waitForTimeout(CUBE_DELAY_MS);
  expect(await getOrientationCubeViewportIds(page)).toHaveLength(0);
});

for (const mode of ['segmentation', 'usAnnotation']) {
  test(`shows the cube and no compass in the ${mode} mode`, async ({
    page,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await visitStudyOptions(page, STUDY_UID, { mode, delay: 2000 });
    await mainToolbarPageObject.layoutSelection.threeDOnly.click();
    await waitFor3DLayout(page);

    await expect.poll(() => getOrientationCubeViewportIds(page)).toHaveLength(1);
    const { overlayMenu } = await viewportPageObject.active;
    await expect(overlayMenu.windowLevel.button).toBeVisible();
    await expect(overlayMenu.orientation.button).toBeHidden();
  });
}

test('shows the cube and no compass in the preclinical 4D mode', async ({
  page,
  viewportPageObject,
}) => {
  await visitStudyOptions(page, PET_CT_STUDY_UID, { mode: 'dynamic-volume', delay: 2000 });
  await waitForViewportsRendered(page);
  // This mode has no layout button.
  await page.evaluate(() =>
    (window as any).commandsManager.run('setHangingProtocol', { protocolId: 'only3D' })
  );
  await waitFor3DLayout(page);

  await expect.poll(() => getOrientationCubeViewportIds(page)).toHaveLength(1);
  const { overlayMenu } = await viewportPageObject.active;
  await expect(overlayMenu.windowLevel.button).toBeVisible();
  await expect(overlayMenu.orientation.button).toBeHidden();
});

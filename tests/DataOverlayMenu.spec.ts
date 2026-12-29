import { expect, test, visitStudy, waitForViewportsRendered } from './utils';
import { getColoredPixelRatio, getPaneFindings } from './utils/findings';

test('adds, replaces and removes the selected segmentation without replacing the image', async ({
  page,
  viewportPageObject,
}) => {
  await visitStudy(
    page,
    '1.3.6.1.4.1.32722.99.99.239341353911714368772597187099978969331',
    'segmentation',
    2000
  );
  const pane = await viewportPageObject.getById('default');
  const menu = pane.overlayMenu.dataOverlay;
  const first = '2d-tta_nnU-Net_Segmentation';
  const second = 'Segmentation';
  const slice = 50;
  // A slice that is asked for before the first image shows is lost.
  await waitForViewportsRendered(page);
  await pane.sliceNavigation.toSlice(slice);
  const source = (await getPaneFindings(page, 'default')).sourceDisplaySetUID;
  await expect.poll(() => getColoredPixelRatio(page, 'default')).toBe(0);
  const before = await pane.pane.screenshot();

  async function checkOverlay(label: string, replacedId?: string) {
    // The replaced segmentation stays in the viewport and in the menu until the
    // new one has loaded.
    await expect
      .poll(
        async () =>
          (await getPaneFindings(page, 'default'))?.segmentations.map(row => ({
            ...row,
            replaced: row.segmentationId === replacedId,
          })),
        { timeout: 30_000 }
      )
      .toEqual([
        expect.objectContaining({
          mode: 'view',
          readOnly: true,
          wouldDraw: true,
          replaced: false,
        }),
      ]);
    await expect(menu.overlaySegmentationRows).toHaveText([label.toUpperCase()]);
    await menu.toggle();
    await waitForViewportsRendered(page);
    const state = await getPaneFindings(page, 'default');
    expect(state.sourceDisplaySetUID).toBe(source);
    await expect.poll(() => getColoredPixelRatio(page, 'default')).toBeGreaterThan(0);
    return state.segmentations[0].segmentationId;
  }

  await menu.toggle();
  await menu.addSegmentation(first);
  const firstId = await checkOverlay(first);
  const firstImage = await pane.pane.screenshot();
  expect(firstImage.equals(before)).toBe(false);

  await menu.toggle();
  await menu.changeSegmentation(first, second);
  expect(await checkOverlay(second, firstId)).not.toBe(firstId);
  expect((await pane.pane.screenshot()).equals(firstImage)).toBe(false);

  await menu.toggle();
  await menu.remove(second.toUpperCase());
  await expect(menu.overlaySegmentationRows).toHaveCount(0);
  await menu.toggle();
  await waitForViewportsRendered(page);
  await expect.poll(() => getColoredPixelRatio(page, 'default')).toBe(0);
  expect((await getPaneFindings(page, 'default')).sourceDisplaySetUID).toBe(source);
  const result = await getPaneFindings(page, 'default');
  expect(result.openedDisplaySetUID).toBeUndefined();
  expect(result.segmentations.filter(row => row.wouldDraw)).toEqual([]);
});

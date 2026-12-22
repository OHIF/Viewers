import {
  test,
  expect,
  getViewportCanvasStats,
  visitStudy,
  checkForGridScreenshot,
  screenShotPaths,
  waitForViewportsRendered,
} from './utils';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID =
    '1.3.12.2.1107.5.2.32.35162.30000015050317233592200000046&hangingprotocolid=mpr';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 10000);
});

test('should properly display MPR for MR', async ({ page, viewportPageObject }) => {
  await page.getByTestId('side-panel-header-right').click();
  await checkForGridScreenshot({
    page,
    viewportPageObject,
    screenshotPath: screenShotPaths.mpr2.mprDisplayedCorrectly,
  });

  const planes = ['mpr-axial', 'mpr-sagittal', 'mpr-coronal'];
  const frames = () =>
    Promise.all(planes.map(viewportId => getViewportCanvasStats({ page, viewportId })));
  const before = await frames();

  // Measure in world coordinates. The MR was acquired in the sagittal plane
  // with oblique rows. Zooming must keep the slice and the center in all
  // three planes, including the two that are resampled.
  const view = (scale: number) =>
    page.evaluate(
      ({ planes, scale }) =>
        planes.map(id => {
          const viewport = window.services.cornerstoneViewportService.getCornerstoneViewport(id);
          if (!(viewport instanceof window.cornerstone.PlanarViewport)) {
            throw new Error('Expected a planar MR viewport');
          }
          viewport.setScale(scale);
          viewport.render();
          const { clientWidth, clientHeight } = viewport.getCanvas();
          const x = clientWidth / 2;
          const y = clientHeight / 2;
          const center = viewport.canvasToWorld([x, y]);
          const distance = (point: number[]) =>
            Math.hypot(...point.map((value, axis) => value - center[axis]));
          return {
            id,
            center,
            slice: viewport.getSliceIndex(),
            horizontal: distance(viewport.canvasToWorld([x + 20, y])),
            vertical: distance(viewport.canvasToWorld([x, y + 20])),
          };
        }),
      { planes, scale }
    );

  const initial = await view(1);
  const zoomed = await view(4);
  await waitForViewportsRendered(page);
  const after = await frames();
  expect(initial.map(plane => plane.slice)).toEqual([128, 64, 128]);
  for (const [i, plane] of zoomed.entries()) {
    expect(plane.slice).toBe(initial[i].slice);
    plane.center.forEach((coord, axis) => expect(coord).toBeCloseTo(initial[i].center[axis], 4));
    expect(plane.horizontal * 4).toBeCloseTo(initial[i].horizontal, 4);
    expect(plane.vertical * 4).toBeCloseTo(initial[i].vertical, 4);
    expect(after[i].nonBlackRatio).toBeGreaterThan(0.1);
    expect(after[i].digest).not.toBe(before[i].digest);
  }

  await view(1);
  await expect.poll(frames).toEqual(before);
});

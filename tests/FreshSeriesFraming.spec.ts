import type { Page } from '@playwright/test';
import { expect, test, visitStudy, waitForViewportsRendered } from './utils';

/** A PET/CT: the reader reads the CT, opens the PET from its thumbnail, then the CT again. */
const PET_CT = '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';
/** The TG18 test patterns: single radiographs of other sizes. */
const TG18 = '2.16.124.113543.6004.101.103.20021117.061159.1';

type ViewportView = {
  series: string;
  sliceIndex: number;
  scale: number[];
  scaleMode: string;
  rotation: number;
  flipHorizontal: boolean;
  flipVertical: boolean;
  anchorWorld?: number[];
  anchorCanvas: number[];
  displayArea?: unknown;
  /** Where the corners and the centre of the image on display land, in canvas pixels. */
  image: { corners: number[][]; centre: number[] };
  canvas: number[];
};

/** The series, slice and view of the active pane, and where its image lands on the canvas. */
function readActivePane(page: Page): Promise<ViewportView> {
  return page.evaluate(() => {
    const { services, cornerstone } = window as any;
    const { cornerstoneViewportService, viewportGridService, displaySetService } = services;
    const viewport = cornerstoneViewportService.getCornerstoneViewport(
      viewportGridService.getActiveViewportId()
    );
    const view = viewport.getViewState();
    const plane = cornerstone.metaData.get('imagePlaneModule', viewport.getCurrentImageId());
    const { rowCosines, columnCosines, columnPixelSpacing, rowPixelSpacing, rows, columns } = plane;
    // The image position is the centre of the first pixel: the edges of the
    // image are half a pixel further out.
    const origin = plane.imagePositionPatient;
    const at = (column: number, row: number) =>
      [0, 1, 2].map(
        k =>
          origin[k] +
          rowCosines[k] * columnPixelSpacing * column +
          columnCosines[k] * rowPixelSpacing * row
      );
    const onCanvas = (point: number[]) =>
      viewport.worldToCanvas(point).map((value: number) => Math.round(value));

    return {
      series: displaySetService.getDisplaySetByUID(viewport.getSourceDisplaySetId())
        ?.SeriesDescription,
      sliceIndex: viewport.getViewReference().sliceIndex,
      scale: viewport.getScale().map((value: number) => +value.toFixed(3)),
      scaleMode: view.scaleMode,
      rotation: view.rotation,
      flipHorizontal: view.flipHorizontal,
      flipVertical: view.flipVertical,
      anchorWorld: view.anchorWorld,
      anchorCanvas: view.anchorCanvas,
      displayArea: view.displayArea,
      image: {
        corners: [
          at(-0.5, -0.5),
          at(columns - 0.5, -0.5),
          at(-0.5, rows - 0.5),
          at(columns - 0.5, rows - 0.5),
        ].map(onCanvas),
        centre: onCanvas(at((columns - 1) / 2, (rows - 1) / 2)),
      },
      canvas: [viewport.element.clientWidth, viewport.element.clientHeight],
    };
  });
}

/** The series of the active pane, also while it has no image on display yet. */
function readActiveSeries(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const { cornerstoneViewportService, viewportGridService, displaySetService } = (window as any)
      .services;
    const sourceId = cornerstoneViewportService
      .getCornerstoneViewport(viewportGridService.getActiveViewportId())
      ?.getSourceDisplaySetId();
    return sourceId && displaySetService.getDisplaySetByUID(sourceId)?.SeriesDescription;
  });
}

/** Opens a series in the active pane from its thumbnail and waits for it to draw. */
async function openFromThumbnail(page: Page, leftPanelPageObject, description: string) {
  await leftPanelPageObject.loadSeriesByDescription(description);
  await expect.poll(() => readActiveSeries(page)).toBe(description);
  await waitForViewportsRendered(page);
}

/**
 * What the reader does to a series with the toolbar and the mouse: turn it to
 * the right, flip it, zoom in with the right button and pan with the middle one.
 */
async function turnFlipZoomAndPan(page: Page, mainToolbarPageObject, viewportPageObject) {
  await mainToolbarPageObject.moreTools.rotateRight.click();
  await mainToolbarPageObject.moreTools.flipHorizontal.click();
  const pane = await viewportPageObject.active;
  await pane.normalizedDragAt({
    start: { x: 0.5, y: 0.3 },
    end: { x: 0.5, y: 0.6 },
    config: { button: 'right' },
  });
  await pane.normalizedDragAt({
    start: { x: 0.5, y: 0.5 },
    end: { x: 0.75, y: 0.65 },
    config: { button: 'middle' },
  });
  await waitForViewportsRendered(page);
}

/** The image is fitted in the pane, centred, neither turned nor flipped, and all of it shows. */
function expectFittedAndUpright(view: ViewportView) {
  expect(view).toMatchObject({
    scale: [1, 1],
    scaleMode: 'fit',
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
    anchorCanvas: [0.5, 0.5],
  });
  expect(view.anchorWorld).toBeUndefined();
  expect(view.displayArea).toBeUndefined();

  const [width, height] = view.canvas;
  for (const [x, y] of view.image.corners) {
    expect(x).toBeGreaterThanOrEqual(-1);
    expect(x).toBeLessThanOrEqual(width + 1);
    expect(y).toBeGreaterThanOrEqual(-1);
    expect(y).toBeLessThanOrEqual(height + 1);
  }
  expect(Math.abs(view.image.centre[0] - width / 2)).toBeLessThanOrEqual(1);
  expect(Math.abs(view.image.centre[1] - height / 2)).toBeLessThanOrEqual(1);
}

/** The reader changed the view: turned, flipped, zoomed and moved the image off the centre. */
function expectChangedByReader(view: ViewportView) {
  expect(view).toMatchObject({ flipHorizontal: true, flipVertical: false });
  expect(view.rotation).not.toBe(0);
  expect(Math.abs(view.scale[1] - 1)).toBeGreaterThan(0.1);
  const [width, height] = view.canvas;
  expect(
    Math.hypot(view.image.centre[0] - width / 2, view.image.centre[1] - height / 2)
  ).toBeGreaterThan(20);
}

test.describe('a PET/CT read in one pane', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, PET_CT, 'viewer', 2000);
  });

  test('the PET opened from its thumbnail starts fitted and upright, and the CT comes back as the reader left it', async ({
    page,
    leftPanelPageObject,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await openFromThumbnail(page, leftPanelPageObject, 'CT IMAGES');
    await (await viewportPageObject.active).sliceNavigation.toSlice(40);
    await turnFlipZoomAndPan(page, mainToolbarPageObject, viewportPageObject);
    const left = await readActivePane(page);
    expect(left.sliceIndex).toBe(40);
    expectChangedByReader(left);

    await openFromThumbnail(page, leftPanelPageObject, 'PET AC');
    expectFittedAndUpright(await readActivePane(page));

    await openFromThumbnail(page, leftPanelPageObject, 'CT IMAGES');
    const back = await readActivePane(page);
    expect(back).toMatchObject({
      sliceIndex: left.sliceIndex,
      scale: left.scale,
      rotation: left.rotation,
      flipHorizontal: left.flipHorizontal,
      flipVertical: left.flipVertical,
    });
    // The image lands where the reader left it.
    for (const [index, [x, y]] of back.image.corners.entries()) {
      expect(Math.abs(x - left.image.corners[index][0])).toBeLessThanOrEqual(1);
      expect(Math.abs(y - left.image.corners[index][1])).toBeLessThanOrEqual(1);
    }
  });
});

test.describe('TG18 radiographs read in one pane', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, TG18, 'viewer', 2000);
  });

  test('a radiograph of another size opens fitted and upright after the reader turned, flipped, zoomed and panned the one before', async ({
    page,
    leftPanelPageObject,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await openFromThumbnail(page, leftPanelPageObject, 'TG18-CX');
    await turnFlipZoomAndPan(page, mainToolbarPageObject, viewportPageObject);
    expectChangedByReader(await readActivePane(page));

    await openFromThumbnail(page, leftPanelPageObject, 'TG18-PX');
    expectFittedAndUpright(await readActivePane(page));
  });
});

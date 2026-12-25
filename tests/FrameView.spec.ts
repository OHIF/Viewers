import type { Page } from '@playwright/test';

import { expect, test, visitRenderedStudy } from './utils';

// One CT of 262 images, numbered from 1 in the order of the series.
const STUDY_UID = '1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.3.0';
const NUMBER_OF_IMAGES = 262;
const PANES = 16;

/** The instance number of the image that each pane has on display, in the order of the grid. */
const getShownInstanceNumbers = (page: Page) =>
  page.evaluate(() => {
    const { cornerstone, services } = window as any;
    const { cornerstoneViewportService, viewportGridService } = services;
    return [...viewportGridService.getState().viewports.keys()].map(viewportId => {
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
      const imageId = viewport?.getCurrentImageId();
      return imageId && Number(cornerstone.metaData.get('instance', imageId)?.InstanceNumber);
    });
  });

/** What each pane has on display: its series, the place of its image in that series from 1 (0 where
 * a slice crosses the images), and its slice. */
const getPanes = (page: Page) =>
  page.evaluate(() => {
    const { displaySetService, cornerstoneViewportService, viewportGridService } = (window as any)
      .services;
    return [...viewportGridService.getState().viewports.keys()].map((viewportId: string) => {
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
      const series: string | undefined = viewport?.getSourceDisplaySetId();
      const { imageIds = [], dynamicVolumeInfo } =
        (series && displaySetService.getDisplaySetByUID(series)) || {};
      const imageId = viewport?.getViewReference()?.referencedImageId;
      // The time points of a 4D series show the same slices.
      const group: string[] =
        dynamicVolumeInfo?.dimensionGroups?.find(ids => ids.includes(imageId)) ?? imageIds;
      return {
        viewportId,
        series,
        image: group.indexOf(imageId) + 1,
        slice: viewport?.getSliceIndex() as number,
        slices: viewport?.getNumberOfSlices() as number,
      };
    });
  });

const getImages = async (page: Page) => (await getPanes(page)).map(({ image }) => image);

/** The images of a strip that starts at `first`. */
const from = (first: number) => Array.from({ length: PANES }, (_, place) => first + place);
const without = (images: number[], place: number) => images.filter((_, index) => index !== place);

test('Frame View continues from the image on display and scrolls as one strip', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const expectImagesFrom = async (first: number) => {
    const numbers = Array.from({ length: PANES }, (_, pane) => first + pane);
    await expect(viewportPageObject.panes.getByTitle('Instance Number')).toHaveText(
      numbers.map(number => `I:${number} (${number}/${NUMBER_OF_IMAGES})`)
    );
    await expect.poll(() => getShownInstanceNumbers(page)).toEqual(numbers);
  };

  await visitRenderedStudy(page, STUDY_UID);
  await (await viewportPageObject.active).sliceNavigation.scrollBy(30);

  await mainToolbarPageObject.layoutSelection.click();
  await page.getByTestId('Frame View').click();
  await expect(viewportPageObject.panes).toHaveCount(PANES);

  // Nobody has touched a pane of the strip yet.
  await expectImagesFrom(31);

  await viewportPageObject.getNthLocator(0).hover();
  await page.mouse.wheel(0, 100);
  await expectImagesFrom(32);
});

for (const { name, place } of [
  { name: 'the first pane', place: 0 },
  { name: 'the sixth pane', place: 5 },
]) {
  test(`Frame View keeps its place when ${name} is turned to another plane and back`, async ({
    page,
    mainToolbarPageObject,
    viewportPageObject,
  }) => {
    await visitRenderedStudy(page, STUDY_UID);
    await (await viewportPageObject.active).sliceNavigation.scrollBy(30);
    await mainToolbarPageObject.layoutSelection.click();
    await page.getByTestId('Frame View').click();
    await expect.poll(() => getImages(page)).toEqual(from(31));

    const turnTo = async (plane: string) => {
      const pane = await viewportPageObject.getNth(place);
      await pane.pane.click();
      await pane.overlayMenu.orientation.click();
      await page.getByTestId(`orientationMenu-${plane}`).click();
    };
    await turnTo('sagittal');
    await expect.poll(async () => (await getPanes(page))[place].image, { timeout: 60_000 }).toBe(0);
    const { slice, slices } = (await getPanes(page))[place];
    expect(Math.abs(slice - slices / 2)).toBeLessThanOrEqual(1);
    expect(without(await getImages(page), place)).toEqual(without(from(31), place));

    // It scrolls alone.
    await viewportPageObject.getNthLocator(place).hover();
    await page.mouse.wheel(0, 100);
    await expect.poll(async () => (await getPanes(page))[place].slice).toBe(slice + 1);
    expect(without(await getImages(page), place)).toEqual(without(from(31), place));

    // The strip scrolls without it.
    await viewportPageObject.getNthLocator(9).hover();
    await page.mouse.wheel(0, 100);
    await expect
      .poll(async () => without(await getImages(page), place))
      .toEqual(without(from(32), place));
    expect((await getPanes(page))[place].slice).toBe(slice + 1);

    // Back in its plane it is a pane of the strip again. The others follow it.
    await turnTo('acquisition');
    await expect
      .poll(async () => {
        const images = await getImages(page);
        return images.every((image, index) => image === images[0] + index);
      })
      .toBe(true);
  });
}

test('Frame View stays at a finding that opens on another series', async ({
  page,
  leftPanelPageObject,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  // The study opens on series 1, a scout of two images. Frame View needs 16.
  await visitRenderedStudy(page, '1.3.6.1.4.1.25403.345050719074.3824.20170125095438.5');
  const [{ series: scout }] = await getPanes(page);
  await leftPanelPageObject.loadSeriesBySeriesNumber(2);
  await expect.poll(async () => (await getPanes(page))[0].series).not.toBe(scout);
  await viewportPageObject.waitForActiveDisplaySet();

  await mainToolbarPageObject.layoutSelection.click();
  await page.getByTestId('Frame View').click();
  await expect(viewportPageObject.panes).toHaveCount(PANES);
  await expect.poll(() => getImages(page)).toEqual(from(1));
  const [{ series }] = await getPanes(page);
  const showsOther = async (place: number) => (await getPanes(page))[place].series !== series;

  // A series starts at its first image, whatever the place of the pane.
  await viewportPageObject.getNthLocator(5).click();
  await leftPanelPageObject.loadSeriesBySeriesNumber(3);
  await expect.poll(() => showsOther(5)).toBe(true);
  await expect.poll(async () => (await getImages(page))[5]).toBe(1);

  // As the next finding of a report opens, when it is on image 50 of that series.
  const status = await page.evaluate(async () => {
    const { displaySetService, viewportGridService } = (window as any).services;
    const viewportIds = [...viewportGridService.getState().viewports.keys()];
    const { source } = viewportGridService.get(viewportIds[5]);
    const referencedImageId = displaySetService.getDisplaySetByUID(source).imageIds[49];
    const opened = await viewportGridService.open(viewportIds[9], source, {
      view: { initialViewReference: { referencedImageId } },
    });
    return opened.status;
  });
  expect(status).toBe('opened');
  await expect.poll(() => showsOther(9)).toBe(true);
  await expect
    .poll(async () => {
      const images = await getImages(page);
      return [images[5], images[9]];
    })
    .toEqual([46, 50]);
  // The other panes keep their series and their images.
  const others = (images: number[]) => images.filter((_, place) => place !== 5 && place !== 9);
  expect(others(await getImages(page))).toEqual(others(from(1)));
});

test('Frame View fails no pane for an unreadable image that is not in its place', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
}) => {
  const openFrameView = async () => {
    await mainToolbarPageObject.layoutSelection.click();
    await page.getByTestId('Frame View').click();
    await expect(viewportPageObject.panes).toHaveCount(PANES);
  };
  const errors = page.getByTestId('viewport-mount-error');

  await visitRenderedStudy(page, STUDY_UID);
  const instances = await page.evaluate(() => {
    // The study also has an RTSTRUCT, which has no images.
    const { displaySetService, viewportGridService } = (window as any).services;
    const { source } = viewportGridService.get(viewportGridService.getActiveViewportId());
    const { imageIds } = displaySetService.getDisplaySetByUID(source);
    return imageIds.map(imageId => /instances\/([^/]+)/.exec(imageId)[1]) as string[];
  });
  expect(new Set(instances).size).toBe(NUMBER_OF_IMAGES);
  const unreadable = new Set(instances.slice(1, PANES));
  await page.route('**/instances/*/frames/**', route => {
    const [, instance] = /instances\/([^/]+)/.exec(route.request().url());
    return unreadable.has(instance) ? route.fulfill({ status: 500 }) : route.fallback();
  });

  // A new page, whose cache has none of them.
  await visitRenderedStudy(page, STUDY_UID);
  await (await viewportPageObject.active).sliceNavigation.scrollBy(30);
  await openFrameView();
  await expect.poll(() => getImages(page)).toEqual(from(31));
  await expect(errors).toHaveCount(0);

  // The pane in whose place an unreadable image is says so, until the strip moves on.
  unreadable.clear();
  unreadable.add(instances[2]);
  await visitRenderedStudy(page, STUDY_UID);
  await openFrameView();
  await expect(errors).toHaveCount(1);
  await expect(
    viewportPageObject.getNthLocator(2).getByTestId('viewport-mount-error')
  ).toBeVisible();
  await viewportPageObject.getNthLocator(0).hover();
  for (let step = 0; step < 3; step++) {
    await page.mouse.wheel(0, 100);
  }
  await expect.poll(() => getImages(page)).toEqual(from(4));
  await expect(errors).toHaveCount(0);
});

test('Frame View shows neighboring images of a 4D series', async ({
  page,
  mainToolbarPageObject,
  leftPanelPageObject,
  viewportPageObject,
}) => {
  // Its frames take minutes to load. The panes have their places before that.
  // This series counts its slices in the order of its images. The other order, which once put the
  // same image into every pane, is in extensions/cornerstone/src/hps/frameViewLayout.test.ts.
  test.setTimeout(180_000);
  await visitRenderedStudy(page, '2.25.232704420736447710317909004159492840763');
  await leftPanelPageObject.loadSeriesByModality('PT');
  await viewportPageObject.waitForActiveDisplaySet();
  const [{ image, slices }] = await getPanes(page);
  expect(image + PANES).toBeLessThanOrEqual(slices);

  await mainToolbarPageObject.layoutSelection.click();
  await page.getByTestId('Frame View').click();
  await expect(viewportPageObject.panes).toHaveCount(PANES);
  await expect.poll(() => getImages(page), { timeout: 60_000 }).toEqual(from(image));
});

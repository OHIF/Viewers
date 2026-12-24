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

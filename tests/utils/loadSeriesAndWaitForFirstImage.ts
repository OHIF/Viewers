import type { Page } from '@playwright/test';
import { expect } from 'playwright-test-coverage';

import type { LeftPanelPageObject, ViewportPageObject } from '../pages';
import { waitForViewportNotBlank } from './waitForViewportNotBlank';

/**
 * Loads a series into the active viewport and waits until its first image shows. Use it in a
 * spec's setup, so the tests do not depend on which series the study opens with.
 *
 * @param description - The series description on the thumbnail.
 * @param sliceCount - Number of images in the series, as in the viewport's '(1/N)' text.
 * @param timeout - Milliseconds to wait for the first image (default 30000). The first image
 *   of a series can take long to arrive.
 */
export async function loadSeriesAndWaitForFirstImage({
  page,
  leftPanelPageObject,
  viewportPageObject,
  description,
  sliceCount,
  timeout = 30_000,
}: {
  page: Page;
  leftPanelPageObject: LeftPanelPageObject;
  viewportPageObject: ViewportPageObject;
  description: string;
  sliceCount: number;
  timeout?: number;
}) {
  await leftPanelPageObject.loadSeriesByDescription(description);
  const viewport = await viewportPageObject.active;
  const firstImageText = `I:1 (1/${sliceCount})`;
  const instanceText = viewport.overlayText.bottomRight.instanceNumber;
  await expect(instanceText).toHaveText(firstImageText, { timeout });
  await waitForViewportNotBlank({ page, viewportId: await viewport.getViewportId(), timeout });
}

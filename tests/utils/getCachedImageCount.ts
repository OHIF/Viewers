import type { Page } from '@playwright/test';

/**
 * Returns how many of a stack viewport's images are in the Cornerstone cache. Use it to tell
 * whether a series is still loading.
 */
export async function getCachedImageCount({
  page,
  viewportId = 'default',
}: {
  page: Page;
  /** Cornerstone viewport id; the single-viewport default layout uses 'default'. */
  viewportId?: string;
}): Promise<number> {
  return page.evaluate(viewportId => {
    const { cornerstone, services } = window as any;
    const viewport = services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (!viewport) {
      throw new Error(`getCachedImageCount: no cornerstone viewport with id "${viewportId}"`);
    }
    return viewport.getImageIds().filter(imageId => cornerstone.cache.getImage(imageId)).length;
  }, viewportId);
}

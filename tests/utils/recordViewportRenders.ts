import type { Page } from '@playwright/test';

export type ViewportRender = {
  /** Index of the image the viewport was on when it rendered. */
  imageIndex: number;
  /** Fraction of sampled pixels above the black cutoff (0-1), as in getViewportCanvasStats. */
  nonBlackRatio: number;
  /** Milliseconds since the recording started. */
  time: number;
};

type RecordViewportRendersParams = {
  page: Page;
  /** Cornerstone viewport id; the single-viewport default layout uses 'default'. */
  viewportId?: string;
};

/**
 * Records every frame a viewport renders until `stop()` is called. A read of the canvas after
 * an action only sees the last frame; this sees the frames in between, such as each frame of a
 * cine clip or of a fast scroll.
 */
export const recordViewportRenders = async ({
  page,
  viewportId = 'default',
}: RecordViewportRendersParams): Promise<{ stop: () => Promise<ViewportRender[]> }> => {
  const recorder = await page.evaluateHandle(viewportId => {
    const { services, cornerstone } = window as any;
    const viewport = services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (!viewport) {
      throw new Error(`recordViewportRenders: no cornerstone viewport with id "${viewportId}"`);
    }

    const renders = [];
    const startTime = performance.now();
    const copy = document.createElement('canvas');
    const ctx = copy.getContext('2d', { willReadFrequently: true });
    const blackCutoff = 16; // same cutoff as getViewportCanvasStats
    const sampleStride = 16;

    const onImageRendered = () => {
      const sourceCanvas = viewport.getCanvas() as HTMLCanvasElement;
      const { width, height } = sourceCanvas;
      copy.width = width;
      copy.height = height;
      ctx.drawImage(sourceCanvas, 0, 0);
      const { data } = ctx.getImageData(0, 0, width, height);

      let sampled = 0;
      let nonBlack = 0;
      for (let i = 0; i < data.length; i += 4 * sampleStride) {
        const luminance = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        sampled += 1;
        if (luminance > blackCutoff) {
          nonBlack += 1;
        }
      }

      renders.push({
        imageIndex: viewport.getCurrentImageIdIndex(),
        nonBlackRatio: sampled ? nonBlack / sampled : 0,
        time: performance.now() - startTime,
      });
    };

    const { IMAGE_RENDERED } = cornerstone.Enums.Events;
    viewport.element.addEventListener(IMAGE_RENDERED, onImageRendered);
    return {
      stop: () => {
        viewport.element.removeEventListener(IMAGE_RENDERED, onImageRendered);
        return renders;
      },
    };
  }, viewportId);

  return {
    stop: async () => {
      const renders = await recorder.evaluate(({ stop }) => stop());
      await recorder.dispose();
      return renders;
    },
  };
};

import { Page } from '@playwright/test';

type Counts = Record<
  string,
  { pixels: number; xMin: number; xMax: number; yMin: number; yMax: number }
>;

export type ViewportCanvasStats = {
  /** Fraction of sampled pixels with a channel spread greater than 48. */
  coloredRatio: number;
  /** Exact counts and bounds of requested RGB colors, in canvas pixels. */
  colors: Counts;
  width: number;
  height: number;
  /** Fraction of sampled pixels whose luminance is above the black cutoff (0-1). */
  nonBlackRatio: number;
  /** Order-sensitive digest of the sampled pixels; differs when the rendered frame differs. */
  digest: number;
};

type GetViewportCanvasStatsParams = {
  page: Page;
  /** Cornerstone viewport id; the single-viewport default layout uses 'default'. */
  viewportId?: string;
  /** Named RGB triples to measure on the rendered frame. */
  palette?: Record<string, [number, number, number]>;
};

/**
 * Reads the pixels currently painted on a viewport's on-screen canvas and
 * returns aggregate stats. This asserts real rendered output (unlike a
 * services-state read) without a screenshot baseline: `nonBlackRatio` catches
 * blank/black viewports and `digest` catches a viewport stuck on a previous
 * frame after navigation.
 */
export const getViewportCanvasStats = async ({
  page,
  viewportId = 'default',
  palette,
}: GetViewportCanvasStatsParams): Promise<ViewportCanvasStats> => {
  return page.evaluate(
    ({ viewportId, palette }) => {
      const { services } = window as Window & AppTypes.Test;
      const { cornerstoneViewportService } = services;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
      if (!viewport) {
        throw new Error(`getViewportCanvasStats: no cornerstone viewport with id "${viewportId}"`);
      }

      if (!('getCanvas' in viewport) || typeof viewport.getCanvas !== 'function') {
        throw new Error('This viewport does not render to a canvas');
      }
      const sourceCanvas: HTMLCanvasElement = viewport.getCanvas();
      const { width, height } = sourceCanvas;
      if (!width || !height) {
        throw new Error('getViewportCanvasStats: viewport canvas has zero size');
      }

      // Copy onto a plain 2d canvas so pixels are readable regardless of the
      // source canvas context type.
      const copy = document.createElement('canvas');
      copy.width = width;
      copy.height = height;
      const ctx = copy.getContext('2d');
      ctx.drawImage(sourceCanvas, 0, 0);
      const { data } = ctx.getImageData(0, 0, width, height);

      const blackCutoff = 16; // 0-255 luminance below this counts as black
      const sampleStride = palette ? 1 : 4;
      let colored = 0;
      const colors: Counts = {};
      const byRGB = new Map<number, Counts[string]>();
      for (const [name, [r, g, b]] of Object.entries(palette ?? {})) {
        colors[name] = { pixels: 0, xMin: width, xMax: -1, yMin: height, yMax: -1 };
        byRGB.set((r << 16) | (g << 8) | b, colors[name]);
      }
      let sampled = 0;
      let nonBlack = 0;
      let digest = 0;

      for (let i = 0; i < data.length; i += 4 * sampleStride) {
        const luminance = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        const r = data[i],
          g = data[i + 1],
          b = data[i + 2];
        if (Math.max(r, g, b) - Math.min(r, g, b) > 48) {
          colored++;
        }
        const match = palette && byRGB.get((r << 16) | (g << 8) | b);
        if (match) {
          const x = (i / 4) % width;
          const y = Math.floor(i / 4 / width);
          match.pixels++;
          match.xMin = Math.min(x, match.xMin);
          match.yMin = Math.min(y, match.yMin);
          match.xMax = Math.max(x, match.xMax);
          match.yMax = Math.max(y, match.yMax);
        }
        sampled += 1;
        if (luminance > blackCutoff) {
          nonBlack += 1;
        }
        // FNV-style rolling hash over the sampled luminance values
        digest = (Math.imul(digest ^ Math.round(luminance), 16777619) >>> 0) as number;
      }

      return {
        width,
        height,
        colors,
        coloredRatio: sampled ? colored / sampled : 0,
        nonBlackRatio: sampled ? nonBlack / sampled : 0,
        digest,
      };
    },
    { viewportId, palette }
  );
};

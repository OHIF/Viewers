import { Page } from '@playwright/test';

import { readWhenSettled } from './readWhenSettled';

export type ViewportCanvasStats = {
  width: number;
  height: number;
  /** Fraction of sampled pixels whose luminance is above the black cutoff (0-1). */
  nonBlackRatio: number;
  /** Order-sensitive digest of the sampled pixels; differs when the rendered frame differs. */
  digest: number;
  /** Cells per side of `grid`. */
  gridSize: number;
  /** Mean luminance (0-255) of each cell of a gridSize x gridSize grid over the canvas, row by row. */
  grid: number[];
};

export type ViewportCanvasDifference = {
  /** Fraction of grid cells whose mean luminance moved more than the cell tolerance (0-1). */
  changedCellRatio: number;
  /** Largest move of one cell's mean luminance (0-255). */
  maxCellDelta: number;
};

type GetViewportCanvasStatsParams = {
  page: Page;
  /** Cornerstone viewport id; the single-viewport default layout uses 'default'. */
  viewportId?: string;
  /** Cells per side of the luminance grid. */
  gridSize?: number;
};

/**
 * Reads the pixels currently painted on a viewport's on-screen canvas and
 * returns aggregate stats. This asserts real rendered output (unlike a
 * services-state read) without a screenshot baseline: `nonBlackRatio` catches
 * blank/black viewports, `digest` catches a viewport stuck on a previous
 * frame after navigation, and `grid` tells how much of the frame changed
 * (see {@link compareViewportCanvasStats}).
 */
export const getViewportCanvasStats = async ({
  page,
  viewportId = 'default',
  gridSize = 16,
}: GetViewportCanvasStatsParams): Promise<ViewportCanvasStats> => {
  return page.evaluate(
    ({
      services,
      viewportId,
      gridSize,
    }: withTestTypes<{ viewportId: string; gridSize: number }>) => {
      const { cornerstoneViewportService } = services;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId) as any;
      if (!viewport) {
        throw new Error(`getViewportCanvasStats: no cornerstone viewport with id "${viewportId}"`);
      }

      const sourceCanvas = viewport.getCanvas() as HTMLCanvasElement;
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
      const sampleStride = 4; // sample every 4th pixel to keep this fast
      let sampled = 0;
      let nonBlack = 0;
      let digest = 0;
      const cellSums = new Array(gridSize * gridSize).fill(0);
      const cellCounts = new Array(gridSize * gridSize).fill(0);

      for (let i = 0; i < data.length; i += 4 * sampleStride) {
        const luminance = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        sampled += 1;
        if (luminance > blackCutoff) {
          nonBlack += 1;
        }
        // FNV-style rolling hash over the sampled luminance values
        digest = (Math.imul(digest ^ Math.round(luminance), 16777619) >>> 0) as number;

        const pixel = i / 4;
        const column = Math.floor(((pixel % width) * gridSize) / width);
        const row = Math.floor((Math.floor(pixel / width) * gridSize) / height);
        cellSums[row * gridSize + column] += luminance;
        cellCounts[row * gridSize + column] += 1;
      }

      return {
        width,
        height,
        nonBlackRatio: sampled ? nonBlack / sampled : 0,
        digest,
        gridSize,
        grid: cellSums.map((sum, cell) => (cellCounts[cell] ? sum / cellCounts[cell] : 0)),
      };
    },
    { viewportId, gridSize, services: await page.evaluateHandle('window.services') }
  );
};

/** Reads a viewport's canvas once it has stopped changing, to keep as a reference. */
export const getSettledViewportCanvasStats = ({
  page,
  viewportId = 'default',
  gridSize,
}: GetViewportCanvasStatsParams): Promise<ViewportCanvasStats> =>
  readWhenSettled({
    read: () => getViewportCanvasStats({ page, viewportId, gridSize }),
    message: `Expected the image in viewport ${viewportId} to settle`,
  });

/**
 * Compares the luminance grids of two canvas reads. A cell counts as changed when its mean
 * luminance moved more than `cellTolerance`, so a frame that is drawn again with small
 * differences is not a change, while a new slice, orientation or window is.
 */
export const compareViewportCanvasStats = ({
  before,
  after,
  cellTolerance = 8,
}: {
  before: ViewportCanvasStats;
  after: ViewportCanvasStats;
  cellTolerance?: number;
}): ViewportCanvasDifference => {
  if (before.gridSize !== after.gridSize) {
    throw new Error('compareViewportCanvasStats: the two reads have different grid sizes');
  }
  // Panes of one layout can differ by a pixel, which does not move the cells.
  if (Math.abs(before.width - after.width) > 1 || Math.abs(before.height - after.height) > 1) {
    throw new Error('compareViewportCanvasStats: the two reads have different canvas sizes');
  }
  const deltas = before.grid.map((luminance, cell) => Math.abs(luminance - after.grid[cell]));
  return {
    changedCellRatio: deltas.filter(delta => delta > cellTolerance).length / deltas.length,
    maxCellDelta: Math.max(...deltas),
  };
};

/** The same canvas read as if the image were mirrored left to right. */
export const mirrorViewportCanvasStats = (stats: ViewportCanvasStats): ViewportCanvasStats => {
  const { grid, gridSize } = stats;
  const mirrored = grid.map((_, cell) => {
    const row = Math.floor(cell / gridSize);
    const column = cell % gridSize;
    return grid[row * gridSize + (gridSize - 1 - column)];
  });
  return { ...stats, grid: mirrored };
};

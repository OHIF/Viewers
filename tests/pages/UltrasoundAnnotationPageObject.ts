import { Page } from '@playwright/test';

import type { IViewportPageObject } from './ViewportPageObject';
import { downloadAsString } from '../utils/download';

/** A point of the fan of the pleura B-line tool: an angle in degrees and a radius in pixels. */
export type FanPoint = { angle: number; radius: number };

/** The JSON that the panel downloads: the lines of each frame, in the pixels of the image. */
export type UltrasoundAnnotationExport = {
  SOPInstanceUID: string;
  angle1: number;
  angle2: number;
  radius1: number;
  radius2: number;
  image_size_rows: number;
  image_size_cols: number;
  AnnotationLabels: string[];
  frame_annotations: Record<string, { pleura_lines: number[][][]; b_lines: number[][][] }>;
};

/** The fan of the pleura B-line tool of a viewport, in the pixels of its image. */
type Fan = {
  center: number[];
  innerRadius: number;
  outerRadius: number;
  startAngle: number;
  endAngle: number;
};

/**
 * The US pleura B-line mode (`/usAnnotation`): its annotation panel, the
 * B-line/pleura percentage of a viewport, and the pleura lines and B-lines
 * that a user draws across the ultrasound fan.
 */
export class UltrasoundAnnotationPageObject {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** The US Annotation side panel: the line type, the settings and the annotated frames. */
  get panel() {
    const page = this.page;
    const panel = page.getByTestId('us-annotation-panel');
    const frameRows = panel.getByTestId('us-annotation-frame-row');
    return {
      locator: panel,
      /** The tab of the side panel that shows this panel. */
      tab: page.getByTestId('USAnnotationPanel-btn'),
      /** Draw pleura lines from now on. */
      pleuraLine: panel.getByTestId('us-annotation-pleura-line'),
      /** Draw B-lines from now on. */
      bLine: panel.getByTestId('us-annotation-b-line'),
      showPercentage: panel.getByTestId('us-annotation-show-percentage'),
      showOverlay: panel.getByTestId('us-annotation-show-overlay'),
      downloadJSON: panel.getByTestId('us-annotation-download-json'),
      /** One row per annotated frame of the active viewport. */
      frameRows,
      /** Each annotated frame as `frame/pleura lines/B-lines`, the frame counted from 1. */
      readFrames: async (): Promise<string[]> =>
        frameRows.evaluateAll(rows =>
          rows.map(row =>
            Array.from(row.querySelectorAll('td'))
              .slice(1, 4)
              .map(cell => cell.textContent?.trim())
              .join('/')
          )
        ),
    };
  }

  /** The tool button that the More Tools split button shows: the active tool of that list. */
  get moreToolsPrimary() {
    return this.page.getByTestId('MoreTools-split-button-primary');
  }

  /** The Cine item of the More Tools menu, which this mode lists; open the menu first. */
  get cineMenuItem() {
    return this.page.locator('[data-cy="Cine"][role="menuitem"]');
  }

  /** Plays or pauses the cine of the active viewport. */
  get cinePlayPause() {
    return this.page.getByTestId('cine-player-play-pause');
  }

  /** The header control that leaves the viewer for the work list. */
  get returnToWorkList() {
    return this.page.getByTestId('return-to-work-list');
  }

  /** The B-line/pleura percentage overlay of a viewport. */
  percentage(viewport: IViewportPageObject) {
    return viewport.overlayText.topLeft.locator.getByTitle('BLinePleuraPercentage');
  }

  /** The percentage that the overlay of a viewport shows, as a number. */
  async readPercentage(viewport: IViewportPageObject): Promise<number> {
    const text = await this.percentage(viewport).innerText();
    const match = text.match(/B-Line\/Pleura : ([\d.]+) %/);
    if (!match) {
      throw new Error(`No percentage in "${text}"`);
    }
    return Number(match[1]);
  }

  /** The pleura lines and B-lines that a viewport draws: one SVG line each (the depth guide has none). */
  drawnLines(viewport: IViewportPageObject) {
    return viewport.pane.locator('svg line[data-id$="-line"]');
  }

  /** The fan sectors that a viewport fills under its pleura lines and B-lines. */
  drawnFans(viewport: IViewportPageObject) {
    return viewport.pane.locator('svg path[data-id*="-fan-"]');
  }

  /**
   * The fan of the pleura B-line tool of the active viewport. The tool finds
   * it in the image when the viewport first draws.
   */
  async getFan(): Promise<Fan> {
    const fan = await this.page.waitForFunction(() => {
      const { services } = window as any;
      const viewportId = services.viewportGridService.getActiveViewportId();
      const configuration = services.toolGroupService
        .getToolGroupForViewport(viewportId)
        ?.getToolConfiguration('UltrasoundPleuraBLineTool');
      const { center, innerRadius, outerRadius, startAngle, endAngle } = configuration ?? {};
      return center && innerRadius > 0 && outerRadius > innerRadius && endAngle > startAngle
        ? { center, innerRadius, outerRadius, startAngle, endAngle }
        : undefined;
    });
    return (await fan.jsonValue()) as Fan;
  }

  /** The pixel [column, row] of the image at a point of the fan. */
  fanPixel(fan: Fan, { angle, radius }: FanPoint): [number, number] {
    const radians = (angle * Math.PI) / 180;
    return [fan.center[0] + radius * Math.cos(radians), fan.center[1] + radius * Math.sin(radians)];
  }

  /** Where a pixel of the image that the active viewport shows is, normalized to its pane. */
  private async toPane(viewport: IViewportPageObject, [column, row]: [number, number]) {
    const box = await viewport.pane.boundingBox();
    if (!box) {
      throw new Error('The viewport pane has no bounding box');
    }
    const point = await this.page.evaluate(
      ({ column, row }) => {
        const { services } = window as any;
        const viewportId = services.viewportGridService.getActiveViewportId();
        const viewport = services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
        const world = viewport.getImageData().imageData.indexToWorld([column, row, 0]);
        const [x, y] = viewport.worldToCanvas(world);
        const rect = viewport.element.getBoundingClientRect();
        return { x: rect.left + x, y: rect.top + y };
      },
      { column, row }
    );
    return { x: (point.x - box.x) / box.width, y: (point.y - box.y) / box.height };
  }

  /**
   * Drags a line of the active line type across the fan of the active
   * viewport, from one point of the fan to another.
   * @returns the pixels of the image where the line starts and ends
   */
  async drawLine(
    viewport: IViewportPageObject,
    from: FanPoint,
    to: FanPoint
  ): Promise<[number, number][]> {
    const fan = await this.getFan();
    const pixels = [this.fanPixel(fan, from), this.fanPixel(fan, to)];
    await viewport.normalizedDragAt({
      start: await this.toPane(viewport, pixels[0]),
      end: await this.toPane(viewport, pixels[1]),
      config: { steps: 12, delay: 25 },
    });
    return pixels;
  }

  /** Downloads the JSON of the panel and reads it. */
  async downloadJSON(): Promise<UltrasoundAnnotationExport> {
    const download = this.page.waitForEvent('download');
    await this.panel.downloadJSON.click();
    return JSON.parse(await downloadAsString(await download));
  }
}

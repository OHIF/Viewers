import { Locator, Page } from '@playwright/test';
import {
  simulateClicksOnElement,
  simulateDoubleClickOnElement,
  simulateNormalizedClickOnElement,
  simulateNormalizedClicksOnElement,
  simulateNormalizedDoubleClickOnElement,
  simulateNormalizedDragOnElement,
  simulateNormalizedPathDragOnElement,
  waitForViewportsRendered,
  type MouseButton,
} from '../utils';
import { DataOverlayPageObject } from './DataOverlayPageObject';
import { DOMOverlayPageObject } from './DOMOverlayPageObject';
import { MagnifyGlassPageObject } from './MagnifyGlassPageObject';

export type SvgInnerElement = 'rect' | 'circle' | 'path' | 'line' | 'polyline' | 'g';

type NormalizedDragParams = {
  start: { x: number; y: number };
  end: { x: number; y: number };
  config?: { button?: MouseButton; delay?: number; steps?: number };
};

type NormalizedPathClickParams = {
  path: { x: number; y: number }[];
  closePath?: boolean;
};

type NormalizedPathDragParams = {
  path: { x: number; y: number }[];
  config?: { button?: MouseButton; delay?: number; steps?: number };
};

export interface IOverlayText {
  locator: Locator;
  get windowLevel(): Locator;
  get instanceNumber(): Locator;
  get seriesDescription(): Locator;
}
function overlayTextFactory(viewport: Locator, id: string): IOverlayText {
  const locator = viewport.getByTestId(id);
  return {
    locator,
    get windowLevel() {
      return locator.getByTitle('Window Level');
    },
    get instanceNumber() {
      return locator.getByTitle('Instance Number');
    },
    get seriesDescription() {
      return locator.getByTitle('Series description');
    },
  };
}

export interface IViewportPageObject {
  nthAnnotation(nth: number): {
    locator: Locator;
    click: () => Promise<void>;
    contextMenu: {
      open: () => Promise<void>;
    };
    text: {
      locator: Locator;
      click: () => Promise<void>;
    };
  };
  clickAt: (points: { x: number; y: number }[], button?: MouseButton) => Promise<void>;
  doubleClickAt: (point: { x: number; y: number }) => Promise<void>;
  normalizedClickAt: (
    normalizedPoints: { x: number; y: number }[],
    button?: MouseButton
  ) => Promise<void>;
  normalizedDoubleClickAt: (normalizedPoint: { x: number; y: number }) => Promise<void>;
  normalizedDragAt: (params: NormalizedDragParams) => Promise<void>;
  normalizedPathClickAt: (params: NormalizedPathClickParams) => Promise<void>;
  normalizedPathDragAt: (params: NormalizedPathDragParams) => Promise<void>;
  orientationMarkers: {
    topMid: Locator;
    leftMid: Locator;
    rightMid: Locator;
    bottomMid: Locator;
  };
  overlayText: {
    topLeft: IOverlayText;
    topRight: IOverlayText;
    bottomLeft: IOverlayText;
    bottomRight: IOverlayText;
  };
  cine: {
    playPause: Locator;
    close: Locator;
    groupSlider: Locator;
  };
  /** What the viewport tells when images of its volumes did not load. */
  missingImages: {
    message: Locator;
    retry: {
      button: Locator;
      click: () => Promise<void>;
    };
  };
  overlayMenu: {
    dataOverlay: DataOverlayPageObject;
    orientation: {
      button: Locator;
      /** The view directions of the 3D compass of this viewport, in the open menu. */
      getCompass: () => Promise<Locator>;
      click: () => Promise<void>;
    };
    windowLevel: {
      button: Locator;
      click: () => Promise<void>;
    };
    volumeCropping: {
      button: Locator;
      click: () => Promise<void>;
    };
  };
  pane: Locator;
  /** The Cornerstone viewport type, e.g. 'planar' or 'volume3d'. */
  getViewportType: () => Promise<string | undefined>;
  /** The tool the primary mouse button uses in this viewport, e.g. 'Length'. */
  getActiveToolName: () => Promise<string | undefined>;
  svg: (innerElement?: SvgInnerElement) => Locator;
  getSvgAnnotationStatTextLines: (uid: string) => Locator;
  /** The text box of each annotation drawn in the viewport. */
  annotationTextBoxes: Locator;
  /** Every shape drawn for annotations in the viewport: outlines, handles, lines and text boxes. */
  annotationShapes: Locator;
  /** The two axes of each bidirectional measurement drawn in the viewport. */
  bidirectionalAxes: Locator;
  navigationArrows: {
    locator: Locator;
    prev: {
      button: Locator;
      click: () => Promise<void>;
    };
    next: {
      button: Locator;
      click: () => Promise<void>;
    };
  };
  sliceNavigation: {
    toSlice: (sliceIndex: number) => Promise<void>;
    toFirstSlice: () => Promise<void>;
    toLastSlice: () => Promise<void>;
    scrollBy: (delta: number) => Promise<void>;
  };
  magnifyGlass: MagnifyGlassPageObject;
  hideViewportOverlayText: () => Promise<void>;
  hideAnnotationText: () => Promise<void>;
  hideOrientationMarkerText: () => Promise<void>;
  hideViewportNotificationText: () => Promise<void>;
  hideOpenedBadgeText: () => Promise<void>;
  hideAllText: () => Promise<void>;
  showViewportOverlayText: () => Promise<void>;
  showAnnotationText: () => Promise<void>;
  showOrientationMarkerText: () => Promise<void>;
  showViewportNotificationText: () => Promise<void>;
  showOpenedBadgeText: () => Promise<void>;
  showAllText: () => Promise<void>;
}

const viewportOverlaySelector = '[data-cy^="viewport-overlay-"]';
const annotationTextSelector = 'g[data-annotation-uid] text';
const orientationMarkerSelector = '.ViewportOrientationMarkers';
// Measurement tracking prompt shown over the viewport.
const viewportNotificationSelector = '[data-cy="viewport-notification"]';
// Access and editing status for the findings in this pane.
const openedBadgeSelector = '[data-cy^="OpenedBadge-"]';
const allViewportTextSelector = [
  viewportOverlaySelector,
  annotationTextSelector,
  orientationMarkerSelector,
  viewportNotificationSelector,
  openedBadgeSelector,
].join(', ');

export class ViewportPageObject {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  private getAnnotation(viewport: Locator, nth: number) {
    const page = this.page;
    const domOverlayPageObject = new DOMOverlayPageObject(page);
    const annotation = viewport.locator('g[data-annotation-uid]').nth(nth);
    const textLocator = annotation.locator('text').first();

    return {
      locator: annotation,
      click: async () => {
        await annotation.click();
      },
      contextMenu: {
        open: async () => {
          await domOverlayPageObject.viewport.annotationContextMenu.open(annotation);
        },
      },
      text: {
        locator: textLocator,
        click: async () => {
          await textLocator.click({ force: true });
        },
      },
    };
  }

  private async getViewportId(viewport: Locator): Promise<string> {
    const id = await viewport.locator('[data-viewportid]').getAttribute('data-viewportid');
    if (id === null) {
      throw new Error('Could not resolve data-viewportid from viewport locator');
    }
    return id;
  }

  private getOrientationMarkers(viewport: Locator) {
    return {
      topMid: viewport.locator('.top-mid.orientation-marker'),
      leftMid: viewport.locator('.left-mid.orientation-marker'),
      rightMid: viewport.locator('.right-mid.orientation-marker'),
      bottomMid: viewport.locator('.bottom-mid.orientation-marker'),
    };
  }

  private getOverlayText(viewport: Locator) {
    return {
      topLeft: overlayTextFactory(viewport, 'viewport-overlay-top-left'),
      topRight: overlayTextFactory(viewport, 'viewport-overlay-top-right'),
      bottomLeft: overlayTextFactory(viewport, 'viewport-overlay-bottom-left'),
      bottomRight: overlayTextFactory(viewport, 'viewport-overlay-bottom-right'),
    };
  }

  /**
   * Hides all viewport text (overlays, annotations, orientation markers, prompts,
   * modality badges) in one sweep.
   */
  async hideAllViewportGridText(): Promise<void> {
    await this.hideLocatorElements(this.grid.locator(allViewportTextSelector));
  }

  /** Re-shows everything {@link hideAllViewportGridText} hid. */
  async showAllViewportGridText(): Promise<void> {
    await this.showLocatorElements(this.grid.locator(allViewportTextSelector));
  }

  /**
   * Hides matching elements by adding Tailwind's `hidden` class.
   * Safe when the locator matches nothing (`evaluateAll` is a no-op on an empty set).
   */
  private async hideLocatorElements(locator: Locator): Promise<void> {
    await locator.evaluateAll(elements => {
      elements.forEach(element => element.classList.add('hidden'));
    });
  }

  /**
   * Shows matching elements by removing Tailwind's `hidden` class.
   * Safe when the locator matches nothing.
   */
  private async showLocatorElements(locator: Locator): Promise<void> {
    await locator.evaluateAll(elements => {
      elements.forEach(element => element.classList.remove('hidden'));
    });
  }

  private getTextVisibilityMethods(viewport: Locator) {
    const textVisibilityMethods = {
      hideViewportOverlayText: async () => {
        await this.hideLocatorElements(viewport.locator(viewportOverlaySelector));
      },
      hideAnnotationText: async () => {
        await this.hideLocatorElements(viewport.locator(annotationTextSelector));
      },
      hideOrientationMarkerText: async () => {
        await this.hideLocatorElements(viewport.locator(orientationMarkerSelector));
      },
      hideViewportNotificationText: async () => {
        await this.hideLocatorElements(viewport.locator(viewportNotificationSelector));
      },
      hideOpenedBadgeText: async () => {
        await this.hideLocatorElements(viewport.locator(openedBadgeSelector));
      },
      hideAllText: async () => {
        await textVisibilityMethods.hideViewportOverlayText();
        await textVisibilityMethods.hideAnnotationText();
        await textVisibilityMethods.hideOrientationMarkerText();
        await textVisibilityMethods.hideViewportNotificationText();
        await textVisibilityMethods.hideOpenedBadgeText();
      },

      showViewportOverlayText: async () => {
        await this.showLocatorElements(viewport.locator(viewportOverlaySelector));
      },
      showAnnotationText: async () => {
        await this.showLocatorElements(viewport.locator(annotationTextSelector));
      },
      showOrientationMarkerText: async () => {
        await this.showLocatorElements(viewport.locator(orientationMarkerSelector));
      },
      showViewportNotificationText: async () => {
        await this.showLocatorElements(viewport.locator(viewportNotificationSelector));
      },
      showOpenedBadgeText: async () => {
        await this.showLocatorElements(viewport.locator(openedBadgeSelector));
      },
      showAllText: async () => {
        await textVisibilityMethods.showViewportOverlayText();
        await textVisibilityMethods.showAnnotationText();
        await textVisibilityMethods.showOrientationMarkerText();
        await textVisibilityMethods.showViewportNotificationText();
        await textVisibilityMethods.showOpenedBadgeText();
      },
    };

    return textVisibilityMethods;
  }

  private async getOverlayMenu(viewport: Locator) {
    const { page } = this;
    return {
      dataOverlay: new DataOverlayPageObject(this.page, await this.getViewportId(viewport)),
      get orientation() {
        const button = viewport.getByTestId('orientationMenu-btn');
        // The compass renders in a portal, outside the viewport. The trigger names its popover.
        const trigger = viewport.locator('[aria-controls]', {
          has: page.getByTestId('orientationMenu-btn'),
        });
        return {
          button,
          async getCompass() {
            const popoverId = await trigger.getAttribute('aria-controls');
            return page.locator(`[id="${popoverId}"]`).getByTestId('volume3d-compass');
          },
          async click() {
            await button.click();
          },
        };
      },
      get windowLevel() {
        const button = viewport.getByTestId('windowLevelMenu-btn');
        return {
          button,
          async click() {
            await button.click();
          },
        };
      },
      get volumeCropping() {
        const button = viewport.getByTestId('volumeCroppingMenu-btn');
        return {
          button,
          async click() {
            await button.click();
          },
        };
      },
    };
  }

  private getSvg(viewport: Locator, innerElement?: SvgInnerElement) {
    return viewport.locator(`svg.svg-layer${innerElement ? ` ${innerElement}` : ''}`);
  }

  private getNavigationArrows(viewport: Locator) {
    const container = viewport.getByTestId('viewport-action-arrows');
    const prevButton = viewport.getByTestId('viewport-action-arrows-left');
    const nextButton = viewport.getByTestId('viewport-action-arrows-right');
    return {
      locator: container,
      prev: {
        button: prevButton,
        click: async () => {
          await prevButton.click();
        },
      },
      next: {
        button: nextButton,
        click: async () => {
          await nextButton.click();
        },
      },
    };
  }

  /**
   * toSlice, toFirstSlice, toLastSlice and scrollBy wait until the viewport is on the slice and has
   * rendered it.
   */
  private getSliceNavigation(viewport: Locator) {
    const page = this.page;

    const jumpToImage = async (imageIndex: number) => {
      const viewportId = await this.getViewportId(viewport);
      await page.evaluate(
        ({ viewportId, imageIndex }) => {
          const { commandsManager } = window as Window & AppTypes.Test;
          return commandsManager.runCommand('jumpToImage', {
            imageIndex,
            viewport: { id: viewportId },
          });
        },
        {
          viewportId,
          imageIndex,
        }
      );
    };

    const scrollBy = async (delta: number) => {
      const viewportId = await this.getViewportId(viewport);
      // The slice index is the one asked for. Its image can come later.
      const targetSliceIndex = await page.evaluate(
        ({ viewportId, delta }) => {
          const { services, cornerstone } = window as Window & AppTypes.Test;
          const cornerstoneViewport =
            services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
          if (!(cornerstoneViewport instanceof cornerstone.PlanarViewport)) {
            throw new Error(`No planar viewport found for ${viewportId}`);
          }
          void cornerstoneViewport.scroll(delta);
          return cornerstoneViewport.getSliceIndex();
        },
        { viewportId, delta }
      );
      await waitForSliceIndex(targetSliceIndex);
      await waitForViewportsRendered(page);
    };

    // A negative index counts back from the last slice, as it does for jumpToImage.
    const waitForSliceIndex = async (imageIndex: number) => {
      const viewportId = await this.getViewportId(viewport);
      await page.waitForFunction(
        ({ viewportId, imageIndex }) => {
          const { services, cornerstone } = window as Window & AppTypes.Test;
          const cornerstoneViewport =
            services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
          if (!(cornerstoneViewport instanceof cornerstone.PlanarViewport)) {
            return false;
          }
          const sliceIndex =
            imageIndex < 0 ? cornerstoneViewport.getNumberOfSlices() + imageIndex : imageIndex;
          // The view reference names the slice on display.
          return cornerstoneViewport.getViewReference().sliceIndex === sliceIndex;
        },
        { viewportId, imageIndex }
      );
    };

    const toSlice = async (imageIndex: number) => {
      await jumpToImage(imageIndex);
      await waitForSliceIndex(imageIndex);
      await waitForViewportsRendered(page);
    };

    return {
      toSlice,
      toFirstSlice: () => toSlice(0),
      toLastSlice: () => toSlice(-1),
      scrollBy,
    };
  }

  private async viewportPageObjectFactory(viewport: Locator): Promise<IViewportPageObject> {
    return {
      nthAnnotation: (nth: number) => this.getAnnotation(viewport, nth),
      doubleClickAt: async (point: { x: number; y: number }) => {
        await simulateDoubleClickOnElement({
          locator: viewport,
          point,
        });
      },
      clickAt: async (points: { x: number; y: number }[], button?: MouseButton) => {
        await simulateClicksOnElement({
          locator: viewport,
          points,
          button,
        });
      },
      normalizedClickAt: async (
        normalizedPoints: { x: number; y: number }[],
        button?: MouseButton
      ) => {
        await simulateNormalizedClicksOnElement({
          locator: viewport,
          normalizedPoints,
          button,
        });
      },
      normalizedDoubleClickAt: async (normalizedPoint: { x: number; y: number }) => {
        await simulateNormalizedDoubleClickOnElement({
          locator: viewport,
          normalizedPoint,
        });
      },
      normalizedDragAt: async (params: NormalizedDragParams) => {
        await simulateNormalizedDragOnElement({
          locator: viewport,
          start: params.start,
          end: params.end,
          button: params.config?.button,
          delay: params.config?.delay,
          steps: params.config?.steps,
        });
      },
      normalizedPathClickAt: async (params: NormalizedPathClickParams) => {
        const { path, closePath = false } = params;
        await simulateNormalizedClicksOnElement({
          locator: viewport,
          normalizedPoints: path,
        });
        if (closePath) {
          // Click the first point to close the path, held past the 400ms double-click window.
          await simulateNormalizedClickOnElement({
            locator: viewport,
            normalizedPoint: path[0],
            delay: 500,
          });
        }
      },
      normalizedPathDragAt: async (params: NormalizedPathDragParams) => {
        await simulateNormalizedPathDragOnElement({
          locator: viewport,
          path: params.path,
          button: params.config?.button,
          delay: params.config?.delay,
          steps: params.config?.steps,
        });
      },
      orientationMarkers: this.getOrientationMarkers(viewport),
      overlayText: this.getOverlayText(viewport),
      cine: {
        playPause: viewport.getByTestId('cine-player-play-pause'),
        close: viewport.getByTestId('cine-player-close'),
        groupSlider: viewport.getByTestId('cine-player').getByRole('slider'),
      },
      missingImages: this.getMissingImages(viewport),
      overlayMenu: await this.getOverlayMenu(viewport),
      pane: viewport,
      getViewportType: async () => {
        const viewportId = await this.getViewportId(viewport);
        return this.page.evaluate(
          ({ services, viewportId }) =>
            (services as any).cornerstoneViewportService.getCornerstoneViewport(viewportId)?.type,
          { viewportId, services: await this.page.evaluateHandle('window.services') }
        );
      },
      getActiveToolName: async () => {
        const viewportId = await this.getViewportId(viewport);
        return this.page.evaluate(
          ({ services, viewportId }) =>
            (services as any).toolGroupService.getActiveToolForViewport(viewportId),
          { viewportId, services: await this.page.evaluateHandle('window.services') }
        );
      },
      svg: (innerElement?: SvgInnerElement) => {
        return this.getSvg(viewport, innerElement);
      },
      getSvgAnnotationStatTextLines: (uid: string) => {
        return this.getSvg(viewport).locator(`g[data-annotation-uid="${uid}"]`).locator('tspan');
      },
      annotationTextBoxes: this.getSvg(viewport).locator('g[data-annotation-uid] > text'),
      annotationShapes: this.getSvg(viewport).locator(
        ':is(circle, ellipse, rect, line, polyline, path, text):not(defs *)'
      ),
      bidirectionalAxes: this.getSvg(viewport).locator(
        'line[data-id$="-line-1"], line[data-id$="-line-2"]'
      ),
      navigationArrows: this.getNavigationArrows(viewport),
      sliceNavigation: this.getSliceNavigation(viewport),
      magnifyGlass: new MagnifyGlassPageObject(this.page, viewport),
      ...this.getTextVisibilityMethods(viewport),
    };
  }

  private getMissingImages(viewport: Locator) {
    const message = viewport.getByTestId('viewport-missing-images');
    const button = message.getByRole('button', { name: 'Retry' });
    return { message, retry: { button, click: () => button.click() } };
  }

  get active(): Promise<IViewportPageObject> {
    const viewport = this.page.locator('[data-cy="viewport-pane"][data-is-active="true"]');
    return this.viewportPageObjectFactory(viewport);
  }

  /** A source may already be in the registry while a different image is still on screen. */
  async waitForActiveDisplaySet(): Promise<void> {
    await this.page.waitForFunction(() => {
      const services = (window as any).services;
      const grid = services?.viewportGridService;
      const id = grid?.getActiveViewportId();
      const source = id && grid.get(id)?.source;
      const pane = id && services.cornerstoneViewportService?.getRenderState(id);
      return (
        !!source &&
        pane?.status === 'rendered' &&
        pane.committed?.sourceDisplaySetId === source &&
        !!services.displaySetService.getDisplaySetByUID(source)?.imageIds?.length
      );
    });
  }

  get crosshairs() {
    const page = this.page;

    const crosshairHoverTimeout = 20000;

    // Drive the drag from the handle's own bounding-box center rather than the
    // async window.mouseX/Y tracker: the tracker can lag behind the hover, which
    // makes the drag start from a stale point and rotate/resize nothing. Stepped
    // moves emit intermediate mousemove events so cornerstone registers a real
    // drag instead of a single teleport (which can be dropped or mis-deltad).
    const DRAG_DISTANCE = 100;
    const DRAG_STEPS = 10;

    async function dragHandleFromCenter(handle: Locator, dx: number, dy: number) {
      const box = await handle.boundingBox();
      if (!box) {
        throw new Error('Could not resolve crosshairs handle bounding box for drag');
      }
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;

      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + dx, cy + dy, { steps: DRAG_STEPS });
      await page.mouse.up();
    }

    async function increaseSlabThickness(locator: Locator, lineNumber: number, axis: string) {
      const lineLocator = locator.locator('line').nth(lineNumber);
      await lineLocator.click({ force: true });

      // Hover a quarter of the way along the line to expose the rectangular
      // slab handles. The midpoint is reserved for rotation.
      const bounds = await lineLocator.boundingBox();
      if (!bounds) {
        throw new Error('Could not locate the crosshair line for a slab drag');
      }
      await lineLocator.hover({
        force: true,
        position: { x: bounds.width / 4, y: bounds.height / 4 },
        timeout: crosshairHoverTimeout,
      });

      const slabHandleLocator = locator.locator('rect').first();
      await slabHandleLocator.hover({ force: true, timeout: crosshairHoverTimeout });

      const dx = axis === 'x' ? DRAG_DISTANCE : 0;
      const dy = axis === 'y' ? DRAG_DISTANCE : 0;
      await dragHandleFromCenter(slabHandleLocator, dx, dy);
    }

    async function rotateCrosshairs(locator: Locator, lineNumber: number) {
      const lineLocator = locator.locator('line').nth(lineNumber);
      await lineLocator.click({ force: true });
      await lineLocator.hover({ force: true, timeout: crosshairHoverTimeout });

      // The rotation handle is at the midpoint of the hovered line. Drag across
      // that line. Dragging along it can leave the crosshairs at the same angle.
      await locator.locator('circle').nth(1).waitFor({
        state: 'attached',
        timeout: crosshairHoverTimeout,
      });
      const bounds = await lineLocator.boundingBox();
      if (!bounds) {
        throw new Error('Could not locate the crosshair line for a rotation');
      }
      const vertical = bounds.height > bounds.width;
      await dragHandleFromCenter(
        lineLocator,
        vertical ? DRAG_DISTANCE : 0,
        vertical ? 0 : DRAG_DISTANCE
      );
    }

    function crosshairsFactory(
      locator: Locator,
      increaseLineNumber: number,
      increaseAxis: 'x' | 'y',
      rotateLineNumber: number
    ) {
      return {
        increase: async () => {
          await increaseSlabThickness(locator, increaseLineNumber, increaseAxis);
        },
        locator,
        rotate: () => {
          return rotateCrosshairs(locator, rotateLineNumber);
        },
      };
    }

    return {
      axial: crosshairsFactory(page.locator('#svg-layer-mpr-axial'), 0, 'x', 3),
      sagittal: crosshairsFactory(page.locator('#svg-layer-mpr-sagittal'), 2, 'x', 0),
      coronal: crosshairsFactory(page.locator('#svg-layer-mpr-coronal'), 0, 'y', 0),
    };
  }

  async getAll(): Promise<IViewportPageObject[]> {
    const viewports = await this.panes.all();
    return await Promise.all(viewports.map(viewport => this.viewportPageObjectFactory(viewport)));
  }

  getNth(index: number): Promise<IViewportPageObject> {
    const viewport = this.getNthLocator(index);
    return this.viewportPageObjectFactory(viewport);
  }

  getNthLocator(index: number): Locator {
    return this.panes.nth(index);
  }

  // Every viewport pane in the grid
  get panes(): Locator {
    return this.page.getByTestId('viewport-pane');
  }

  getById(viewportId: string): Promise<IViewportPageObject> {
    const viewport = this.page.locator(
      `[data-cy="viewport-pane"]:has(div[data-viewportid="${viewportId}"])`
    );
    return this.viewportPageObjectFactory(viewport);
  }

  get grid() {
    return this.page.getByTestId('viewport-grid');
  }
}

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

export type SvgInnerElement = 'circle' | 'path' | 'line' | 'polyline' | 'g';

export type ViewportOrientation = 'axial' | 'sagittal' | 'coronal' | 'acquisition' | 'reformat';

type NormalizedDragParams = {
  start: { x: number; y: number };
  end: { x: number; y: number };
  config?: { button?: MouseButton; delay?: number; steps?: number };
};

type NormalizedPathClickParams = {
  path: { x: number; y: number }[];
  closePath?: boolean;
};

type NormalizedWheelParams = {
  point: { x: number; y: number };
  deltaY: number;
  times?: number;
};

type NormalizedPathDragParams = {
  path: { x: number; y: number }[];
  config?: { button?: MouseButton; delay?: number; steps?: number };
};

export interface IOverlayText {
  locator: Locator;
  get windowLevel(): Locator;
  get instanceNumber(): Locator;
  /** The zoom readout, e.g. 'Zoom:2.00x'. It shows once the image is zoomed. */
  get zoom(): Locator;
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
    get zoom() {
      return locator.locator('.overlay-item', { hasText: 'Zoom:' });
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
  /** Turns the mouse wheel over a point of the viewport, `times` times with no wait in between. */
  normalizedWheelAt: (params: NormalizedWheelParams) => Promise<void>;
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
  overlayMenu: {
    dataOverlay: DataOverlayPageObject;
    orientation: {
      button: Locator;
      /** The view directions of the 3D compass of this viewport, in the open menu. */
      getCompass: () => Promise<Locator>;
      click: () => Promise<void>;
      /** Opens the menu and picks an orientation. */
      select: (orientation: ViewportOrientation) => Promise<void>;
    };
    windowLevel: {
      button: Locator;
      menu: Locator;
      click: () => Promise<void>;
      selectPreset: (name: string) => Promise<void>;
    };
    volumeCropping: {
      button: Locator;
      click: () => Promise<void>;
    };
  };
  /** The cine bar shown over the viewport. */
  cinePlayer: {
    playPause: Locator;
    close: Locator;
    fpsInput: Locator;
    /** Types a frame rate in the FPS box and waits until the cine player plays at it. */
    setFps: (fps: number) => Promise<void>;
  };
  pane: Locator;
  /** The id of the Cornerstone viewport shown in the pane, e.g. 'default' or 'mpr-axial'. */
  getViewportId: () => Promise<string>;
  /** The Cornerstone viewport type, e.g. 'stack', 'orthographic' or 'volume3d'. */
  getCornerstoneViewportType: () => Promise<string | undefined>;
  /** The zoom Cornerstone holds for the viewport; 1 is the image fitted to the pane. */
  getCornerstoneZoom: () => Promise<number>;
  /** How far Cornerstone has moved the image from its fitted position, in canvas pixels. */
  getCornerstonePan: () => Promise<[number, number]>;
  /** The window width and center Cornerstone applies to the viewport's image. */
  getCornerstoneWindowLevel: () => Promise<{ windowWidth: number; windowCenter: number }>;
  /** The tool the primary mouse button uses in this viewport, e.g. 'Length'. */
  getToolGroupActiveToolName: () => Promise<string | undefined>;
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
  hideModalityLoadBadgeText: () => Promise<void>;
  hideAllText: () => Promise<void>;
  showViewportOverlayText: () => Promise<void>;
  showAnnotationText: () => Promise<void>;
  showOrientationMarkerText: () => Promise<void>;
  showViewportNotificationText: () => Promise<void>;
  showModalityLoadBadgeText: () => Promise<void>;
  showAllText: () => Promise<void>;
}

const viewportOverlaySelector = '[data-cy^="viewport-overlay-"]';
const annotationTextSelector = 'g[data-annotation-uid] text';
const orientationMarkerSelector = '.ViewportOrientationMarkers';
// Hydration / measurement-tracking prompt shown over the viewport.
const viewportNotificationSelector = '[data-cy="viewport-notification"]';
// "SEG" / "RTSTRUCT" / "SR" badge (with its LOAD button); rendered only while unhydrated.
const modalityLoadBadgeSelector = '[data-cy^="ModalityLoadBadge-"]';
const allViewportTextSelector = [
  viewportOverlaySelector,
  annotationTextSelector,
  orientationMarkerSelector,
  viewportNotificationSelector,
  modalityLoadBadgeSelector,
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
      hideModalityLoadBadgeText: async () => {
        await this.hideLocatorElements(viewport.locator(modalityLoadBadgeSelector));
      },
      hideAllText: async () => {
        await textVisibilityMethods.hideViewportOverlayText();
        await textVisibilityMethods.hideAnnotationText();
        await textVisibilityMethods.hideOrientationMarkerText();
        await textVisibilityMethods.hideViewportNotificationText();
        await textVisibilityMethods.hideModalityLoadBadgeText();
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
      showModalityLoadBadgeText: async () => {
        await this.showLocatorElements(viewport.locator(modalityLoadBadgeSelector));
      },
      showAllText: async () => {
        await textVisibilityMethods.showViewportOverlayText();
        await textVisibilityMethods.showAnnotationText();
        await textVisibilityMethods.showOrientationMarkerText();
        await textVisibilityMethods.showViewportNotificationText();
        await textVisibilityMethods.showModalityLoadBadgeText();
      },
    };

    return textVisibilityMethods;
  }

  // The orientation and window level buttons show only in the active viewport.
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
          async select(orientation: ViewportOrientation) {
            await button.click();
            await page.getByTestId(`orientation-${orientation}`).click();
          },
        };
      },
      get windowLevel() {
        const button = viewport.getByTestId('windowLevelMenu-btn');
        const menu = page.getByTestId('windowLevelMenu-content');
        return {
          button,
          menu,
          async click() {
            await button.click();
          },
          /** Picks a preset from the open menu by its label, e.g. 'Lung'. */
          async selectPreset(name: string) {
            await menu.getByText('Modality Window Presets', { exact: true }).click();
            await menu.getByText(name, { exact: true }).click();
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

  private getCinePlayer(viewport: Locator) {
    const playPause = viewport.getByTestId('cine-player-play-pause');
    // The FPS box has no test id; it is the only input in the bar that holds the play button.
    const fpsInput = playPause.locator('xpath=..').locator('input');
    return {
      playPause,
      close: viewport.getByTestId('cine-player-close'),
      fpsInput,
      setFps: async (fps: number) => {
        await fpsInput.fill(String(fps));
        await fpsInput.press('Enter');
        // The cine bar hands a new frame rate to the cine service after a short delay.
        const viewportId = await this.getViewportId(viewport);
        await this.page.waitForFunction(
          ({ viewportId, fps }) =>
            (window as any).services.cineService.getState().cines[viewportId]?.frameRate === fps,
          { viewportId, fps }
        );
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
        ({ commandsManager, viewportId, imageIndex }) => {
          return commandsManager.runCommand('jumpToImage', {
            imageIndex,
            viewport: { id: viewportId },
          });
        },
        {
          viewportId,
          imageIndex,
          commandsManager: await page.evaluateHandle('window.commandsManager'),
        }
      );
    };

    const scrollBy = async (delta: number) => {
      const viewportId = await this.getViewportId(viewport);
      // Returns the slice the scroll is headed to. A stack viewport may load it after a short
      // delay, so its target is read from getTargetImageIdIndex; a volume viewport is already on it.
      const targetSliceIndex = await page.evaluate(
        ({ services, viewportId, delta }) => {
          const cornerstoneViewport = (
            services as any
          ).cornerstoneViewportService.getCornerstoneViewport(viewportId);
          if (!cornerstoneViewport) {
            throw new Error(`No Cornerstone viewport found for ${viewportId}`);
          }
          cornerstoneViewport.scroll(delta);
          return (
            cornerstoneViewport.getTargetImageIdIndex?.() ?? cornerstoneViewport.getSliceIndex()
          );
        },
        {
          viewportId,
          delta,
          services: await page.evaluateHandle('window.services'),
        }
      );
      await waitForSliceIndex(targetSliceIndex);
      await waitForViewportsRendered(page);
    };

    // A negative index counts back from the last slice, as it does for jumpToImage.
    const waitForSliceIndex = async (imageIndex: number) => {
      const viewportId = await this.getViewportId(viewport);
      await page.waitForFunction(
        ({ viewportId, imageIndex }) => {
          const cornerstoneViewport = (
            window as any
          ).services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
          if (!cornerstoneViewport) {
            return false;
          }
          const sliceIndex =
            imageIndex < 0 ? cornerstoneViewport.getNumberOfSlices() + imageIndex : imageIndex;
          return cornerstoneViewport.getSliceIndex() === sliceIndex;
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
      normalizedWheelAt: async ({ point, deltaY, times = 1 }: NormalizedWheelParams) => {
        const box = await viewport.boundingBox();
        if (!box) {
          throw new Error('Could not resolve the viewport bounding box for the wheel');
        }
        await this.page.mouse.move(box.x + box.width * point.x, box.y + box.height * point.y);
        for (let i = 0; i < times; i++) {
          await this.page.mouse.wheel(0, deltaY);
        }
      },
      orientationMarkers: this.getOrientationMarkers(viewport),
      overlayText: this.getOverlayText(viewport),
      overlayMenu: await this.getOverlayMenu(viewport),
      cinePlayer: this.getCinePlayer(viewport),
      pane: viewport,
      getViewportId: () => this.getViewportId(viewport),
      getCornerstoneViewportType: async () => {
        const viewportId = await this.getViewportId(viewport);
        return this.page.evaluate(
          ({ services, viewportId }) =>
            (services as any).cornerstoneViewportService.getCornerstoneViewport(viewportId)?.type,
          { viewportId, services: await this.page.evaluateHandle('window.services') }
        );
      },
      getCornerstoneZoom: async () => {
        const viewportId = await this.getViewportId(viewport);
        return this.page.evaluate(
          viewportId =>
            (window as any).services.cornerstoneViewportService
              .getCornerstoneViewport(viewportId)
              .getZoom(),
          viewportId
        );
      },
      getCornerstonePan: async () => {
        const viewportId = await this.getViewportId(viewport);
        return this.page.evaluate(
          viewportId =>
            (window as any).services.cornerstoneViewportService
              .getCornerstoneViewport(viewportId)
              .getPan(),
          viewportId
        );
      },
      getCornerstoneWindowLevel: async () => {
        const viewportId = await this.getViewportId(viewport);
        return this.page.evaluate(viewportId => {
          const { cornerstone, services } = window as any;
          const { voiRange, VOILUTFunction } = services.cornerstoneViewportService
            .getCornerstoneViewport(viewportId)
            .getProperties();
          const { lower, upper } = voiRange;
          return cornerstone.utilities.windowLevel.toWindowLevel(lower, upper, VOILUTFunction);
        }, viewportId);
      },
      getToolGroupActiveToolName: async () => {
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

  get active(): Promise<IViewportPageObject> {
    const viewport = this.page.locator('[data-cy="viewport-pane"][data-is-active="true"]');
    return this.viewportPageObjectFactory(viewport);
  }

  /**
   * Waits until the active viewport has a display set with image ids.
   *
   * A display set does not get `imageIds` when it is made: `makeImageSetDisplaySet`
   * computes the ids but does not store them. `CornerstoneCacheService` sets
   * `displaySet.imageIds` only when the viewport component mounts and builds its
   * viewport data. The order is:
   *
   * 1. The hanging protocol puts the display set UID in the viewport grid state.
   * 2. The viewport component mounts and calls `createViewportData` (async).
   * 3. `CornerstoneCacheService` sets `displaySet.imageIds`.
   *
   * Between steps 1 and 3, "Add segmentation" throws in `createAndCacheDerivedImages`,
   * because `_createSegmentationForDisplaySet` reads the undefined `imageIds`. A wait on
   * the UID alone stops at step 1, so this wait also checks `imageIds`.
   */
  async waitForActiveDisplaySet(): Promise<void> {
    await this.page.waitForFunction(() => {
      const services = (window as any).services;
      const state = services?.viewportGridService?.getState();
      const uid = state?.viewports.get(state.activeViewportId)?.displaySetInstanceUIDs?.[0];
      return !!uid && !!services.displaySetService.getDisplaySetByUID(uid)?.imageIds?.length;
    });
  }

  get crosshairs() {
    const page = this.page;

    const crosshairHoverTimeout = 20000;

    async function getSlabHandleLocator(locator: Locator) {
      const startTime = Date.now();
      const rectLocator = locator.locator('rect').first();
      const circleLocator = locator.locator('circle').first();

      while (Date.now() - startTime < crosshairHoverTimeout) {
        if ((await rectLocator.count()) > 0) {
          return rectLocator;
        }

        if ((await circleLocator.count()) > 0) {
          return circleLocator;
        }

        await page.waitForTimeout(250);
      }

      throw new Error('Could not find slab thickness handle for crosshairs interaction');
    }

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
      await lineLocator.hover({ force: true, timeout: crosshairHoverTimeout });

      const slabHandleLocator = await getSlabHandleLocator(locator);
      await slabHandleLocator.hover({ force: true, timeout: crosshairHoverTimeout });

      const dx = axis === 'x' ? DRAG_DISTANCE : 0;
      const dy = axis === 'y' ? DRAG_DISTANCE : 0;
      await dragHandleFromCenter(slabHandleLocator, dx, dy);
    }

    async function rotateCrosshairs(locator: Locator, lineNumber: number) {
      const lineLocator = locator.locator('line').nth(lineNumber);
      await lineLocator.click({ force: true });
      await lineLocator.hover({ force: true, timeout: crosshairHoverTimeout });

      const circleLocator = locator.locator('circle').nth(1);
      await circleLocator.waitFor({ state: 'attached', timeout: crosshairHoverTimeout });
      await circleLocator.hover({ force: true, timeout: crosshairHoverTimeout });

      await dragHandleFromCenter(circleLocator, 0, DRAG_DISTANCE);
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

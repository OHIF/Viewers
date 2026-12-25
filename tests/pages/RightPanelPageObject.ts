import { Locator, Page } from '@playwright/test';

import { DOMOverlayPageObject } from './DOMOverlayPageObject';
import { ViewportPageObject } from './ViewportPageObject';

/** The segmentation selector (dropdown) returned by the segmentation panels. */
export type SegmentationSelect = {
  locator: Locator;
  selectedValue: Locator;
  getSegmentationLabels: () => Promise<Locator>;
  close: () => Promise<void>;
  nthSegmentation: (n: number) => Promise<Locator>;
  selectNthSegmentation: (n: number) => Promise<void>;
};

export class RightPanelPageObject {
  readonly page: Page;
  private readonly DOMOverlayPageObject: DOMOverlayPageObject;

  constructor(page: Page) {
    this.page = page;
    this.DOMOverlayPageObject = new DOMOverlayPageObject(page);
  }

  /**
   * Expands the collapsible segmentation appearance config section
   */
  private async expandSegmentationConfig(typeSuffix: string) {
    const opacityControl = this.page.getByTestId(`segmentation-config-opacity-${typeSuffix}`);
    if (await opacityControl.isVisible()) {
      return;
    }
    await this.page.getByTestId(`segmentation-config-toggle-${typeSuffix}`).click();
    await opacityControl.waitFor({ state: 'visible' });
  }

  /**
   * A numeric config control such as Opacity or Border, set through its number input. The
   * input applies a typed value on blur, restoring the previous one if it is not a number.
   */
  private getNumericConfig(control: 'opacity' | 'border' | 'opacity-inactive', typeSuffix: string) {
    const numberInput = this.page
      .getByTestId(`segmentation-config-${control}-${typeSuffix}`)
      .locator('input[inputmode="decimal"]');

    return {
      numberInput,
      setValue: async (value: string) => {
        await this.expandSegmentationConfig(typeSuffix);
        await numberInput.fill(value);
        await numberInput.blur();
      },
    };
  }

  /**
   * The appearance config shared by the segmentation panels.
   */
  private getSegmentationConfig(typeSuffix: string) {
    const page = this.page;
    const openFillOutlineBorderConfig = () => this.expandSegmentationConfig(typeSuffix);
    const renderInactiveSwitch = page.getByTestId(
      `segmentation-config-render-inactive-${typeSuffix}`
    );
    const displayMode = (mode: 'fill-and-outline' | 'outline' | 'fill') => {
      const button = page.getByTestId(`segmentation-config-display-${mode}-${typeSuffix}`);
      return {
        button,
        click: async () => {
          await openFillOutlineBorderConfig();
          await button.click();
        },
      };
    };

    return {
      open: openFillOutlineBorderConfig,
      display: {
        fillAndOutline: displayMode('fill-and-outline'),
        outline: displayMode('outline'),
        fill: displayMode('fill'),
      },
      opacity: this.getNumericConfig('opacity', typeSuffix),
      border: this.getNumericConfig('border', typeSuffix),
      opacityInactive: this.getNumericConfig('opacity-inactive', typeSuffix),
      renderInactiveSegmentations: {
        locator: renderInactiveSwitch,
        toggleDisplayInactiveSwitch: async () => {
          await openFillOutlineBorderConfig();
          await renderInactiveSwitch.click();
        },
      },
    };
  }

  private getCollapsedMoreMenu(typeSuffix?: string) {
    const page = this.page;
    const testId = typeSuffix
      ? `segmentation-collapsed-more-btn-${typeSuffix}`
      : 'segmentation-collapsed-more-btn';
    const button = page.getByTestId(testId);

    return {
      button,
      click: async () => {
        await button.click();
      },
      delete: async () => {
        await button.click();
        await page.getByRole('menuitem', { name: 'Delete' }).click();
      },
      removeFromViewport: async () => {
        await button.click();
        await page.getByRole('menuitem', { name: 'Remove from Viewport' }).click();
      },
      rename: async (text: string) => {
        await button.click();
        await page.getByRole('menuitem', { name: 'Rename' }).click();
        await this.DOMOverlayPageObject.dialog.input.fillAndSave(text);
      },
      cancelRename: async (newName?: string) => {
        await button.click();
        await page.getByRole('menuitem', { name: 'Rename' }).click();
        if (newName) {
          await this.DOMOverlayPageObject.dialog.input.fillAndCancel(newName);
        } else {
          await this.DOMOverlayPageObject.dialog.input.cancel();
        }
      },
      createNewSegmentation: async () => {
        await button.click();
        await page.getByRole('menuitem', { name: 'Create New Segmentation' }).click();
      },
    };
  }

  private getActionsMenu(row: Locator) {
    const actionsButton = row.getByTestId('actionsMenuTrigger');
    const lockToggle = this.page.getByTestId('LockToggle');

    return {
      button: actionsButton,
      click: async () => {
        await actionsButton.click();
      },
      delete: async () => {
        await actionsButton.click();
        await this.page.getByTestId('Delete').click();
      },
      // Opens the actions menu and returns the lock/unlock menu item locator
      lockToggleMenuItem: async () => {
        await actionsButton.click();
        return lockToggle;
      },
      toggleLock: async () => {
        await actionsButton.click();
        await lockToggle.click();
      },
      rename: async (text: string) => {
        await actionsButton.click();
        await this.page.getByTestId('Rename').click();
        await this.DOMOverlayPageObject.dialog.input.fillAndSave(text);
      },
      cancelRename: async (newName?: string) => {
        await actionsButton.click();
        await this.page.getByTestId('Rename').click();
        if (newName) {
          await this.DOMOverlayPageObject.dialog.input.fillAndCancel(newName);
        } else {
          await this.DOMOverlayPageObject.dialog.input.cancel();
        }
      },
      duplicate: async () => {
        await actionsButton.click();
        await this.page.getByTestId('Duplicate').click();
      },
      openChangeColor: async () => {
        await actionsButton.click();
        await this.page.getByTestId('Change Color').click();
      },
      changeColor: async (hex: string) => {
        await actionsButton.click();
        await this.page.getByTestId('Change Color').click();
        await this.DOMOverlayPageObject.dialog.colorPicker.fillHexAndSave(hex);
      },
      // This function assumes the user opens the change color dialog,
      // but then cancels out of it instead of saving a new color.
      cancelChangeColor: async (hex?: string) => {
        await actionsButton.click();
        await this.page.getByTestId('Change Color').click();
        if (hex) {
          await this.DOMOverlayPageObject.dialog.colorPicker.fillHexAndCancel(hex);
        } else {
          await this.DOMOverlayPageObject.dialog.colorPicker.cancel();
        }
      },
    };
  }

  private getPanelRowDataObject(row: Locator) {
    const getActionsMenu = (row: Locator) => this.getActionsMenu.bind(this)(row);

    return {
      get actions() {
        return getActionsMenu(row);
      },
      get title() {
        return row.getByTestId('data-row-title');
      },
      get lockIcon() {
        return row.locator('g#Lock');
      },
      get rowDataColorHex() {
        return row.getByTestId('data-row-colorhex');
      },
      click: async () => {
        await row.getByTestId('data-row-title').click();
      },
      locator: row,
      toggleVisibility: async () => {
        await row.getByTestId('data-row-visibility-toggle').click();
      },
    };
  }

  /**
   * The statistics computed for a segment. They show in a hover card that opens while the
   * segment row is hovered, once the stats are computed.
   */
  private getSegmentStats(rowTitle: Locator) {
    const locator = this.page.locator('.segment-statistics');
    const entries = locator.locator('.segment-statistics-body > div > div');
    // Each entry is a name cell followed by a cell holding the value and unit spans.
    const valueSpans = (label: string) =>
      entries
        .filter({ has: this.page.getByText(label, { exact: true }) })
        .locator(':scope > div:last-child > span');

    // Close the card by leaving it with the pointer. Escape is not enough: each time the
    // pointer enters the card, a timer starts that opens it, and Escape does not stop that
    // timer, so the card can come back by itself. Leaving the card stops it. Computing a
    // measurement replaces the button under the pointer, after which no leave may be sent.
    // Therefore move over the card first.
    const close = async () => {
      const [centre] = await locator.evaluateAll(cards =>
        cards.map(card => {
          const { x, y, width, height } = card.getBoundingClientRect();
          return { x: x + width / 2, y: y + height / 2 };
        })
      );
      if (centre) {
        await this.page.mouse.move(centre.x, centre.y);
      }
      await this.page.mouse.move(0, 0);
      await locator.waitFor({ state: 'hidden' });
    };

    const open = async () => {
      await close();
      await rowTitle.hover();
      await locator.waitFor({ state: 'visible' });
    };

    const computeButton = locator.getByTestId('segment-bidirectional-compute');

    return {
      locator,
      // The stat names, in the order the card lists them
      labels: entries.locator(':scope > div:first-child'),
      // The stat values, in the same order
      values: entries.locator(':scope > div:last-child > span:first-child'),
      value: (label: string) => valueSpans(label).first(),
      unit: (label: string) => valueSpans(label).last(),
      open,
      close,
      // The segment's largest bidirectional measurement, at the top of the card
      bidirectional: {
        computeButton,
        length: locator.getByTestId('segment-bidirectional-length'),
        width: locator.getByTestId('segment-bidirectional-width'),
        compute: async () => {
          await open();
          await computeButton.click();
        },
        jumpTo: async () => {
          await open();
          await locator.getByTestId('segment-bidirectional-jump').click();
        },
      },
    };
  }

  /** Adds the segment's computed statistics to a segmentation panel row. */
  private getRowWithSegmentStats<T extends { title: Locator }>(row: T) {
    return { ...row, stats: this.getSegmentStats(row.title) };
  }

  private getPanelRowByIdx(index: number) {
    const row = this.page.getByTestId('data-row').nth(index);
    return this.getPanelRowDataObject(row);
  }

  private getPanelRowByText(text: string) {
    const row = this.page.getByTestId('data-row').filter({ hasText: text });
    return this.getPanelRowDataObject(row);
  }

  async toggle() {
    await this.page.getByTestId('side-panel-header-right').click();
  }

  get measurementsPanel() {
    const page = this.page;
    const trackedMeasurementsPanel = page.getByTestId('trackedMeasurements-panel').last();
    const measurementTableRows = trackedMeasurementsPanel.locator(
      '[data-cy^="measurement-table-row-"]'
    );
    const getMeasurementStatsAt = (index: number) => {
      const dataRow = trackedMeasurementsPanel
        .getByTestId(`measurement-table-row-${index}`)
        .getByTestId('data-row');
      const locator = dataRow.locator('..').getByTestId('data-row-details');
      const primaryLocator = locator.getByTestId('data-row-details-primary');
      const secondaryLocator = locator.getByTestId('data-row-details-secondary');
      return {
        locator,
        primary: {
          locator: primaryLocator,
          lines: primaryLocator.getByTestId('data-row-detail-line'),
        },
        secondary: {
          locator: secondaryLocator,
          lines: secondaryLocator.getByTestId('data-row-detail-line'),
        },
      };
    };
    const getMeasurementDataRowAt = (index: number) => {
      const rowWrapper = trackedMeasurementsPanel.getByTestId(`measurement-table-row-${index}`);
      const dataRow = rowWrapper.getByTestId('data-row');
      const row = this.getPanelRowDataObject(rowWrapper);
      // Selection highlight (bg-popover) is on the inner DataRow, not the measurement-table-row wrapper
      return {
        ...row,
        locator: dataRow,
        stats: getMeasurementStatsAt(index),
      };
    };
    const trackedMeasurementsMenu = page.getByTestId('trackedMeasurements-btn');

    return {
      panel: {
        save: async () => {
          await page.getByTestId('save-measurements').click();
        },
        deleteAll: async () => {
          await page.getByRole('button', { name: 'Delete' }).click();
        },
        getMeasurementCount: async () => {
          return await measurementTableRows.count();
        },
        rows: measurementTableRows,
        locator: trackedMeasurementsPanel,
        nthMeasurement(index: number) {
          return getMeasurementDataRowAt(index);
        },
      },
      select: async () => {
        await trackedMeasurementsMenu.click();
      },
    };
  }

  private getSegmentationSelect(type: string): SegmentationSelect {
    const page = this.page;
    const suffix = type ? `-${type}` : '';
    const locator = page.getByTestId(`segmentation-select${suffix}`);
    const selectedValue = page.getByTestId(`segmentation-select-value${suffix}`);

    const nthSegmentation = async (n: number) => {
      await locator.click();
      return page.getByRole('option').nth(n);
    };

    return {
      /** The SelectTrigger button element */
      locator,
      /** The span showing the currently selected segmentation label */
      selectedValue,
      // Opens the dropdown and returns the option locator; leaves it open, so call close() after.
      getSegmentationLabels: async () => {
        await locator.click();
        return page.getByRole('option');
      },
      // Click the selected option to dismiss without changing the active segmentation.
      close: async () => {
        await page.getByRole('option', { selected: true }).click();
      },
      /** Opens the dropdown and returns a locator for the nth option (0-based) */
      nthSegmentation,
      /** Opens the dropdown and clicks the nth segmentation (0-based) */
      selectNthSegmentation: async (n: number) => {
        await (await nthSegmentation(n)).click();
      },
    };
  }

  private get addSegmentationButton() {
    const page = this.page;
    const button = page.getByTestId('addSegmentation');
    return {
      button,
      click: async () => {
        // "Add segmentation" fails until the active viewport has loaded its display set.
        await new ViewportPageObject(page).waitForActiveDisplaySet();
        await button.click();
      },
    };
  }

  /** The "Add Segment" row button of the active segmentation in the visible panel */
  private get addSegmentButton() {
    const button = this.page.getByRole('button', { name: 'Add Segment' });
    return {
      button,
      click: async () => {
        await button.click();
      },
    };
  }

  private getSegmentsVisibilityToggle(type?: string) {
    const testId = type
      ? `all-segments-visibility-toggle-${type}`
      : 'all-segments-visibility-toggle';
    const button = this.page.getByTestId(testId);
    return {
      button,
      click: async () => {
        await button.click();
      },
    };
  }

  get segmentationPanelStatus() {
    const page = this.page;
    const readOnly = page.getByTestId('segmentation-read-only');
    const loadButton = readOnly.getByTestId('segmentation-load');
    return {
      readOnly,
      load: {
        button: loadButton,
        click: async () => {
          await loadButton.click();
        },
      },
      saveState: page.getByTestId('segmentation-save-state'),
    };
  }

  private getSegmentationPanel(typeSuffix?: string) {
    const page = this.page;
    const getSegmentByIdx = (index: number) =>
      this.getRowWithSegmentStats(this.getPanelRowByIdx(index));
    const getSegmentByText = (text: string) =>
      this.getRowWithSegmentStats(this.getPanelRowByText(text));
    const moreMenu = this.getCollapsedMoreMenu(typeSuffix);

    return {
      moreMenu,
      // Retrying-friendly locator for `expect(...).toHaveCount(n)` — prefer this
      // over the one-shot getSegmentCount() when asserting row counts.
      rows: page.getByTestId('data-row'),
      // get all the segment titles in the panel
      getSegmentLabels: () => {
        return page.getByTestId('data-row-title');
      },
      // No data-cy exists in this panel, using Segmentation header button
      locator: page.getByRole('button', { name: 'Segmentations' }),
      nthSegment(index: number) {
        return getSegmentByIdx(index);
      },
      segmentByText(text: string) {
        return getSegmentByText(text);
      },
    };
  }

  get contourSegmentationPanel() {
    const page = this.page;
    const addSegmentationButton = this.addSegmentationButton;
    const addSegmentButton = this.addSegmentButton;
    const panel = this.getSegmentationPanel('Contour');
    const menuButton = page.getByTestId('panelSegmentationWithToolsContour-btn');
    const segmentationSelect = this.getSegmentationSelect('Contour');
    const segmentsVisibilityToggle = this.getSegmentsVisibilityToggle('Contour');

    return {
      addSegmentationButton,
      addSegmentButton,
      menuButton,
      segmentsVisibilityToggle,
      panel,
      segmentationSelect,
      select: async () => {
        await menuButton.click();
      },
      // Switches to the contour tab and creates a new Contour-type segmentation,
      // which enables the contour drawing tools (Spline / Livewire / Freehand).
      addSegmentation: async () => {
        await menuButton.click();
        await addSegmentationButton.click();
      },
      tools: {
        get splineContour() {
          const button = page.getByTestId('SplineContourSegmentationTool-btn');
          // Maps a friendly spline name to the underlying cornerstone tool name,
          // which is also the data-cy of its option in the Spline Type dropdown.
          const splineTypeToolNames = {
            catmullRom: 'CatmullRomSplineROI',
            linear: 'LinearSplineROI',
            bSpline: 'BSplineROI',
          } as const;
          return {
            button,
            // Activates the Spline Contour tool, arming the spline variant currently
            // selected in the Spline Type dropdown. This defaults to Catmull-Rom until
            // selectType is used to switch it.
            click: async () => {
              await button.click();
            },
            // Opens the Spline Type dropdown (rendered once the tool is active) and
            // switches to the requested spline variant.
            selectType: async (type: keyof typeof splineTypeToolNames) => {
              await page.getByTestId('splineTypeSelect').getByRole('combobox').click();
              await page.getByTestId(splineTypeToolNames[type]).click();
            },
          };
        },
        get livewireContour() {
          const button = page.getByTestId('LivewireContourSegmentationTool-btn');
          return {
            button,
            click: async () => {
              await button.click();
            },
          };
        },
        get freehandContour() {
          const button = page.getByTestId('PlanarFreehandContourSegmentationTool-btn');
          return {
            button,
            click: async () => {
              await button.click();
              // data-active is stamped on the tool's span wrapper, not the button.
              await page.waitForSelector(
                '[data-cy="PlanarFreehandContourSegmentationTool"][data-active="true"]'
              );
            },
            // Fills the slices between two drawn contours. The option shows while the tool is active.
            toggleInterpolation: async () => {
              await page.locator('#planarFreehandInterpolateContours').click();
            },
          };
        },
        get sculptor() {
          const button = page.getByTestId('SculptorTool-btn');
          return {
            button,
            click: async () => {
              await button.click();
              // data-active is stamped on the tool's span wrapper, not the button.
              await page.waitForSelector('[data-cy="SculptorTool"][data-active="true"]');
            },
          };
        },
      },
      config: this.getSegmentationConfig('Contour'),
      // The "Combine Contours" utility popover. Its toggle button closes an open
      // popover, so every action opens it only when it is not already showing.
      get combineContours() {
        const toggleButton = page.getByTestId('LogicalContourOperations');
        const applyButton = page.getByTestId('apply-logical-contour-operation');
        const open = async () => {
          if (await applyButton.isVisible()) {
            return;
          }
          await toggleButton.click();
          await applyButton.waitFor({ state: 'visible' });
        };
        const close = async () => {
          await page.keyboard.press('Escape');
          await applyButton.waitFor({ state: 'hidden' });
        };
        return {
          toggleButton,
          open,
          // Dismisses the popover so it no longer overlaps the viewport.
          close,
          selectOperation: async (operation: 'merge' | 'intersect' | 'subtract') => {
            await open();
            await page.getByTestId(`logical-contour-operation-${operation}`).click();
          },
          selectSegmentA: async (label: string) => {
            await open();
            await page.getByTestId('logical-contour-segment-a-trigger').click();
            await page.getByRole('option', { name: label }).click();
          },
          selectSegmentB: async (label: string) => {
            await open();
            await page.getByTestId('logical-contour-segment-b-trigger').click();
            await page.getByRole('option', { name: label }).click();
          },
          apply: async () => {
            await open();
            await applyButton.click();
            await close();
          },
          enableCreateNewSegment: async () => {
            await open();
            await page.getByTestId('logical-contour-create-new-segment-switch').click();
          },
        };
      },
      // The "Smooth Contours" utility popover. Its actions operate on the active
      // segment only, so a segment row must be clicked before invoking them. The
      // toggle button closes an open popover, so every action opens it only when
      // it is not already showing.
      get smoothContours() {
        const toggleButton = page.getByTestId('SmoothContours');
        const smoothEdgesButton = page.getByRole('button', { name: 'Smooth Edges' });
        const removePointsButton = page.getByRole('button', { name: 'Remove Points' });
        const open = async () => {
          if (await smoothEdgesButton.isVisible()) {
            return;
          }
          await toggleButton.click();
          await smoothEdgesButton.waitFor({ state: 'visible' });
        };
        const close = async () => {
          await page.keyboard.press('Escape');
          await smoothEdgesButton.waitFor({ state: 'hidden' });
        };
        return {
          toggleButton,
          open,
          // Dismisses the popover so it no longer overlaps the viewport.
          close,
          smoothEdges: async () => {
            await open();
            await smoothEdgesButton.click();
            await close();
          },
          // Runs the decimateContours command (removes redundant outline points).
          removePoints: async () => {
            await open();
            await removePointsButton.click();
            await close();
          },
        };
      },
    };
  }
  get labelMapSegmentationPanel() {
    const page = this.page;
    const addSegmentationButton = this.addSegmentationButton;
    const addSegmentButton = this.addSegmentButton;
    const panel = this.getSegmentationPanel('Labelmap');
    const menuButton = page.getByTestId('panelSegmentationWithToolsLabelMap-btn');
    const segmentationSelect = this.getSegmentationSelect('Labelmap');
    const segmentsVisibilityToggle = this.getSegmentsVisibilityToggle('Labelmap');

    return {
      addSegmentationButton,
      addSegmentButton,
      menuButton,
      segmentsVisibilityToggle,
      panel,
      segmentationSelect,
      select: async () => {
        await menuButton.click();
      },
      tools: {
        get brush() {
          const button = page.getByTestId('Brush-btn');
          const input = page.locator(`css=div[data-cy="brush-radius"] input`);
          return {
            button,
            input,
            click: async () => {
              await button.click();
            },
            setRadius: async (radius: number) => {
              await input.fill(radius.toString());
            },
          };
        },
        get eraser() {
          const button = page.getByTestId('Eraser-btn');
          const input = page.locator(`css=div[data-cy="eraser-radius"] input`);
          return {
            button,
            input,
            click: async () => {
              await button.click();
            },
            setRadius: async (radius: number) => {
              await input.fill(radius.toString());
            },
          };
        },
        get threshold() {
          const button = page.getByTestId('Threshold-btn');
          const input = page.locator(`css=div[data-cy="threshold-radius"] input`);
          const rangeContainer = page.getByTestId('threshold-range');
          const rangeInputs = rangeContainer.locator('input');
          const rangeSliders = rangeContainer.getByRole('slider');
          return {
            button,
            input,
            click: async () => {
              await button.click();
            },
            setRadius: async (radius: number) => {
              await input.fill(radius.toString());
            },
            range: {
              select: async () => {
                await page.getByTestId('dynamic-mode-ThresholdRange').click();
              },
              lowerInput: rangeInputs.nth(0),
              upperInput: rangeInputs.nth(1),
              lowerSlider: rangeSliders.nth(0),
              upperSlider: rangeSliders.nth(1),
            },
          };
        },
        /** Marker Guided Labelmap: include and exclude markers for the AI model. */
        get markers() {
          const button = page.getByTestId('MarkerLabelmap-btn');
          return {
            button,
            click: async () => {
              await button.click();
            },
          };
        },
      },

      config: this.getSegmentationConfig('Labelmap'),

      get interpolate() {
        const button = page.getByTestId('InterpolateLabelmap');
        return {
          button,
          click: async () => {
            await button.click();
          },
        };
      },

      get segmentBidirectional() {
        const button = page.getByTestId('SegmentBidirectional');
        return {
          button,
          click: async () => {
            await button.click();
          },
        };
      },
    };
  }

  get noToolsSegmentationPanel() {
    const page = this.page;
    const panel = this.getSegmentationPanel();
    const menuButton = page.getByTestId(/^panelSegmentation.*-btn$/).first();

    return {
      menuButton,
      panel,
      select: async () => {
        await menuButton.click();
      },
    };
  }

  get tmtvPanel() {
    const page = this.page;

    return {
      get addSegmentationButton() {
        const button = page.getByTestId('addSegmentation');
        return {
          button,
          click: async () => {
            await button.click();
          },
        };
      },
      async exportTmtvCsvReport() {
        await page.getByTestId('exportTmtvCsvReport').click();
      },
      tools: {
        get brush() {
          const button = page.getByTestId('Brush-btn');
          const input = page.locator(`css=div[data-cy="brush-radius"] input`);
          return {
            button,
            input,
            click: async () => {
              await button.click();
            },
            setRadius: async (radius: number) => {
              await input.fill(radius.toString());
            },
          };
        },
        get rectangleROIThreshold() {
          const button = page.getByTestId('RectangleROIStartEndThreshold-btn');
          const input = page.getByTestId('percentage-of-max-suv-input');
          const runButton = page.getByTestId('apply-rectangle-threshold');
          return {
            button,
            click: async () => {
              await button.click();
            },
            /** Fills the active segment from the selected rectangles. */
            run: {
              button: runButton,
              click: () => runButton.click(),
            },
            getPercentageOfMaxSUV: async () => {
              return await input.inputValue();
            },
            setPercentageOfMaxSUV: async (percentage: string) => {
              await input.fill(percentage);
            },
          };
        },
      },
    };
  }

  /** The TMTV mode's PET SUV panel, where the patient data the SUV is computed from is edited. */
  get petSUVPanel() {
    const page = this.page;
    const menuButton = page.getByTestId('petSUV-btn');
    const panel = page.getByTestId('petSUV-panel');
    const reloadDataButton = panel.getByTestId('pet-reload-data');

    return {
      menuButton,
      select: async () => {
        await menuButton.click();
      },
      nativeUnits: panel.getByTestId('pet-native-units'),
      patientSexInput: panel.getByTestId('pet-sex-input'),
      weightInput: panel.getByTestId('weight-input'),
      totalDoseInput: panel.getByTestId('pet-total-dose-input'),
      injectionTimeInput: panel.getByTestId('pet-injection-time-input'),
      reloadDataButton,
      /** Applies the edited patient data, which recomputes the SUV of the PT series. */
      reloadData: async () => {
        await reloadDataButton.click();
      },
    };
  }

  get microscopyPanel() {
    const page = this.page;
    const getMeasurementByIdx = (index: number) => this.getPanelRowByIdx(index);

    return {
      locator: page.getByTestId('measurements-panel'),
      getMeasurementCount: async () => {
        return await page.getByTestId('data-row').count();
      },
      nthMeasurement(index: number) {
        return getMeasurementByIdx(index);
      },
    };
  }
}

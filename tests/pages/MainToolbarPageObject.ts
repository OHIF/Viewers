import { Page } from '@playwright/test';

export class MainToolbarPageObject {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  get capture() {
    const button = this.page.getByTestId('Capture');
    return {
      button,
      async click() {
        await button.click();
      },
    };
  }

  get crosshairs() {
    const button = this.page.getByTestId('Crosshairs');
    return {
      button,
      async click() {
        await button.click();
      },
    };
  }
  get layoutSelection() {
    const page = this.page;
    const self = this;

    const button = page.getByTestId('Layout');
    const layoutSelection = {
      button,
      async click() {
        await button.click();
      },
    };

    return {
      ...layoutSelection,
      grid(cols: number, rows: number) {
        const button = page.getByTestId(`Layout-${cols - 1}-${rows - 1}`);
        return {
          button,
          async click() {
            await layoutSelection.click();
            await button.click();
          },
        };
      },
      get axialPrimary() {
        const button = page.getByTestId('Axial Primary');
        return {
          button,
          async click() {
            await layoutSelection.click();
            await button.click();
          },
        };
      },
      get frameView() {
        const button = page.getByTestId('Frame View');
        return {
          button,
          async click() {
            await layoutSelection.click();
            await button.click();
          },
        };
      },
      get MPR() {
        const button = page.getByTestId('MPR');
        return {
          button,
          async click() {
            await layoutSelection.click();
            await button.click();
          },
        };
      },
      get threeDFourUp() {
        const button = page.getByTestId('3D four up');
        return {
          button,
          async click() {
            await layoutSelection.click();
            await button.click();
          },
        };
      },
      get threeDMain() {
        const button = page.getByTestId('3D main');
        return {
          button,
          async click() {
            await layoutSelection.click();
            await button.click();
          },
        };
      },
      get threeDOnly() {
        const button = page.getByTestId('3D only');
        return {
          button,
          async click() {
            await layoutSelection.click();
            await button.click();
          },
        };
      },
      get threeDPrimary() {
        const button = page.getByTestId('3D primary');
        return {
          button,
          async click() {
            await layoutSelection.click();
            await button.click();
          },
        };
      },
    };
  }

  get measurementTools() {
    const page = this.page;

    const button = page.getByTestId('MeasurementTools-split-button-secondary');
    const measurementTools = {
      button,
      async click() {
        await button.click();
      },
    };

    return {
      ...measurementTools,
      get selectedTool() {
        const button = page.getByTestId('MeasurementTools-split-button-primary');
        return {
          button,
          async click() {
            await button.click();
          },
        };
      },
      get arrowAnnotate() {
        const button = page.getByTestId('ArrowAnnotate');
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
      get bidirectional() {
        const button = page.getByTestId('Bidirectional');
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
      get circleROI() {
        const button = page.getByTestId('CircleROI');
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
      get ellipticalROI() {
        const button = page.getByTestId('EllipticalROI');
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
      get length() {
        const button = page.locator('[data-cy="Length"][role="menuitem"]');
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
      get livewireContour() {
        const button = page.getByTestId('LivewireContour');
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
      get rectangleROI() {
        const button = page.getByTestId('RectangleROI');
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
      get splineROI() {
        const button = page.getByTestId('SplineROI');
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
      get freehandROI() {
        const button = page.getByTestId('PlanarFreehandROI');
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
      /* microscopy specific tools */
      // `.last()` targets the menu item inside the dropdown, not the active-tool
      // indicator inside the split-button primary
      // because both share the same data-cy value (e.g. "line")
      // Other microscopy tools might follow the same pattern
      get line() {
        const button = page.getByTestId('line').last();
        return {
          button,
          async click() {
            await measurementTools.click();
            await button.click();
          },
        };
      },
    };
  }

  get moreTools() {
    const page = this.page;

    const button = page.getByTestId('MoreTools-split-button-secondary');
    const moreTools = {
      button,
      async click() {
        await button.click();
      },
    };

    return {
      ...moreTools,
      get angle() {
        const button = page.getByTestId('Angle');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get cobbAngle() {
        const button = page.getByTestId('CobbAngle');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get flipHorizontal() {
        const button = page.getByTestId('flipHorizontal');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get imageSliceSync() {
        // Qualified by role because the MoreTools split button surfaces the same
        // data-cy on its primary slot, same reason as `reset` below.
        const button = page.locator('[data-cy="ImageSliceSync"][role="menuitem"]');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get invert() {
        const button = page.getByTestId('invert');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get probe() {
        const button = page.getByTestId('Probe');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get reset() {
        const button = page.locator('[data-cy="Reset"][role="menuitem"]');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get rotateRight() {
        const button = page.getByTestId('rotate-right');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get tagBrowser() {
        const button = page.getByTestId('TagBrowser');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get volumeCropping() {
        // Qualified by role for the same reason as `imageSliceSync`.
        const button = page.locator('[data-cy="VolumeCropping"][role="menuitem"]');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
      get magnify() {
        const button = page.getByTestId('Magnify');
        return {
          button,
          async click() {
            await moreTools.click();
            await button.click();
          },
        };
      },
    };
  }

  get panTool() {
    const button = this.page.getByTestId('Pan');
    return {
      button,
      async click() {
        await button.click();
      },
    };
  }
  get zoomTool() {
    const button = this.page.getByTestId('Zoom');
    return {
      button,
      async click() {
        await button.click();
      },
    };
  }
  get undo() {
    const button = this.page.getByTestId('undo-btn');
    return {
      button,
      async click() {
        await button.click();
      },
    };
  }
  get redo() {
    const button = this.page.getByTestId('redo-btn');
    return {
      button,
      async click() {
        await button.click();
      },
    };
  }
}

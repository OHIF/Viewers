import { Locator, Page } from '@playwright/test';
import { readWhenSettled } from '../utils/readWhenSettled';
import { DicomTagBrowserPageObject } from './DicomTagBrowserPageObject';

export class DOMOverlayPageObject {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  get dialog() {
    const page = this.page;

    return {
      get confirmation() {
        const cancelButton = page.getByTestId('untracked-series-modal-cancel-button');
        const confirmButton = page.getByTestId('untracked-series-modal-confirm-button');
        return {
          cancel: {
            button: cancelButton,
            click: async () => {
              await cancelButton.click();
            },
          },
          confirm: {
            button: confirmButton,
            click: async () => {
              await confirmButton.click();
            },
          },
        };
      },
      get input() {
        const locator = page.getByTestId('dialog-input');
        const saveButton = page.getByTestId('input-dialog-save-button');
        const cancelButton = page.getByTestId('input-dialog-cancel-button');
        return {
          locator,
          fill: async (text: string) => {
            await locator.fill(text);
          },
          fillAndSave: async (text: string) => {
            await locator.fill(text);
            await saveButton.click();
          },
          save: async () => {
            await saveButton.click();
          },
          fillAndCancel: async (text: string) => {
            await locator.fill(text);
            await cancelButton.click();
          },
          cancel: async () => {
            await cancelButton.click();
          },
        };
      },

      get dicomTagBrowser() {
        return new DicomTagBrowserPageObject(page);
      },

      get captureViewport() {
        const includeAnnotations = page.getByTestId('capture-include-annotations');
        const cancelButton = page.getByTestId('capture-cancel-btn');
        const saveButton = page.getByTestId('capture-save-btn');
        return {
          includeAnnotations,
          width: page.getByPlaceholder('Width', { exact: true }),
          height: page.getByPlaceholder('Height', { exact: true }),
          saveButton,
          cancelButton,
          toggleAnnotations: async () => {
            await includeAnnotations.click();
          },
          cancel: async () => {
            await cancelButton.click();
          },
        };
      },

      get colorPicker() {
        const locator = page.getByTestId('color-picker-dialog');
        const hexInput = locator.getByLabel('hex');
        const saveButton = locator.getByTestId('color-picker-save-btn');
        const cancelButton = locator.getByTestId('color-picker-cancel-btn');
        return {
          locator,
          hexInput,
          saveButton,
          cancelButton,
          fillHex: async (hex: string) => {
            await hexInput.fill(hex);
            await hexInput.press('Enter');
          },
          save: async () => {
            await saveButton.click();
          },
          cancel: async () => {
            await cancelButton.click();
          },
          fillHexAndSave: async (hex: string) => {
            await hexInput.fill(hex);
            await hexInput.press('Enter');
            await saveButton.click();
          },
          fillHexAndCancel: async (hex: string) => {
            await hexInput.fill(hex);
            await hexInput.press('Enter');
            await cancelButton.click();
          },
        };
      },

      title: page.locator('[role="dialog"] h2'),
    };
  }

  get viewport() {
    const page = this.page;

    return {
      get annotationContextMenu() {
        return {
          get addLabel() {
            const button = page.getByTestId('context-menu-item').filter({ hasText: 'Add Label' });
            return {
              locator: button,
              click: async () => {
                await button.click();
              },
            };
          },
          get delete() {
            const button = page.getByTestId('context-menu-item').filter({ hasText: 'Delete' });
            return {
              locator: button,
              click: async () => {
                await button.click();
              },
            };
          },
          open: async (annotation: Locator) => {
            // A side panel that opens resizes the pane, and the annotation moves with it.
            await readWhenSettled({
              read: () => annotation.boundingBox(),
              interval: 200,
              message: 'Expected the annotation to stand still before the right click',
            });
            await annotation.click({ button: 'right', force: true });
          },
        };
      },
      get measurementTracking() {
        const cancelButton = page.getByTestId('prompt-begin-tracking-cancel-btn');
        const noAndNotAskAgainButton = page.getByTestId(
          'prompt-begin-tracking-no-do-not-ask-again-btn'
        );
        const confirmButton = page.getByTestId('prompt-begin-tracking-yes-btn');
        return {
          locator: page.getByTestId('viewport-notification'),
          cancel: {
            button: cancelButton,
            click: async () => {
              await cancelButton.click();
            },
          },
          noAndNotAskAgain: {
            button: noAndNotAskAgainButton,
            click: async () => {
              await noAndNotAskAgainButton.click();
            },
          },
          confirm: {
            button: confirmButton,
            click: async () => {
              await confirmButton.click();
            },
          },
        };
      },
      get openedBadges() {
        return page.locator('css=div[data-cy^="OpenedBadge-"]');
      },
      /**
       * Every prompt shown over a viewport. Opening a SEG, RTSTRUCT or SR shows
       * its findings read-only with no prompt, so a spec expects none.
       */
      get notifications() {
        return page.getByTestId('viewport-notification');
      },
      /**
       * The badge of the findings that a pane reviews ("SEG · Read only"), with
       * Load and Close. Either ends the review, and the badge goes with it.
       */
      openedBadge(viewportId: string) {
        const locator = page.getByTestId(`OpenedBadge-${viewportId}`);
        const loadButton = locator.getByRole('button', { name: 'Load' });
        const closeButton = locator.getByRole('button', { name: 'Close' });
        return {
          locator,
          load: {
            button: loadButton,
            click: async () => {
              await loadButton.click();
            },
          },
          close: {
            button: closeButton,
            click: async () => {
              await closeButton.click();
            },
          },
        };
      },
    };
  }
}

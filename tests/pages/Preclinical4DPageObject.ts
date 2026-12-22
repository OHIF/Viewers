import { Page } from '@playwright/test';

type ComputedOperation = 'SUM' | 'AVERAGE' | 'SUBTRACT';

/**
 * The controls of the preclinical 4D mode (`/dynamic-volume`): the workflow
 * steps of the toolbar, the 4D Workflow panel, the ROI tools of the ROI
 * Quantification step and the chart pane of the Kinetic Analysis step.
 */
export class Preclinical4DPageObject {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** The 4D Workflow panel: playback, dimension group and computed image of the 4D series. */
  get panel() {
    const panel = this.page.getByTestId('dynamic-volume-panel');
    // The inputs of the panel: the dimension group, the frame rate, then the
    // first and the last dimension group of the computed operation.
    const inputs = panel.locator('input');
    const commit = async (index: number, value: number) => {
      const input = inputs.nth(index);
      await input.fill(String(value));
      await input.press('Enter');
    };
    return {
      locator: panel,
      dynamicTab: panel.getByRole('tab', { name: '4D', exact: true }),
      computedTab: panel.getByRole('tab', { name: 'Computed', exact: true }),
      playPause: panel.locator('#play-pause-button'),
      operation: (name: ComputedOperation) => panel.getByRole('tab', { name, exact: true }),
      generate: panel.getByRole('button', { name: 'Generate' }),
      /** Shown while a dimension group that the operation reads has not loaded. */
      loading: panel.getByTestId('dynamic-volume-loading'),
      generateWaiting: panel.getByTestId('dynamic-volume-generate-waiting'),
      dimensionGroupInput: inputs.nth(0),
      /** Shows a dimension group in the active pane, from the panel's stepper. */
      setDimensionGroup: async (dimensionGroupNumber: number) => {
        await commit(0, dimensionGroupNumber);
      },
      /** The dimension groups that the computed operation reads. */
      setRange: async (first: number, last: number) => {
        await commit(2, first);
        await commit(3, last);
      },
    };
  }

  /** Moves the workflow to a step from the step dropdown of the toolbar, by the step's name. */
  async selectStep(name: string) {
    const current = await this.page.evaluate(
      () => (window as any).services.workflowStepsService.activeWorkflowStep?.name as string
    );
    // The selected step opens the list of the steps.
    await this.page.getByText(current, { exact: true }).first().click();
    await this.page.getByText(name, { exact: true }).last().click();
  }

  /** The tools of the segmentation panel of the ROI Quantification step. */
  get roiTools() {
    return {
      addSegmentation: this.page.getByTestId('addSegmentation'),
      brush: this.page.getByTestId('Brush-btn'),
      timeDataExport: this.page.getByRole('button', { name: 'Time Data' }),
      roiStatsExport: this.page.getByRole('button', { name: 'ROI Stats' }),
    };
  }

  /** The pane of the Kinetic Analysis step that draws the chart of the segmentations. */
  get chartPane() {
    return this.page.locator('[data-cy="viewport-pane"]').filter({ hasText: /Time \(/ });
  }
}

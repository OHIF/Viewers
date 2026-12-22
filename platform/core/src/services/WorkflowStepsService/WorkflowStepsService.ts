import { CommandsManager } from '../../classes';
import { ExtensionManager } from '../../extensions';
import type { PanelLayout } from '../PanelService/PanelService';
import { PubSubService } from '../_shared/pubSubServiceInterface';

export const EVENTS = {
  ACTIVE_STEP_CHANGED: 'event::workflowStepsService:activateStepChanged',
  STEPS_CHANGED: 'event::workflowStepsService:stepsChanged',
};

/*
  A mode may define a workflow and each workflow may have one or more steps.
  Each step may define a different set of tools, hanging protocol and panels
  layout that will be applied to the viewer once it gets activated making the
  viewer work in a more dynamic way.

  Example:
    All keys inside brackets are optionals.

    workflow: {
      [initialStepId]: 'step1',
      steps: [
        {
          id: 'firstStep',
          name: 'First Step',
          [toolbar]: {
            buttons: firstStepToolbarButtons,
            sections: [
              {
                key: 'primary',
                buttons: [ 'MeasurementTools', 'Zoom', ... ],
              },
            ],
          },
          [layout]: {
            [panels]: {
              left: ['firstLeftPanelId', 'secondLeftPanelId'],
              right: ['firstRightPanelId'],
            },
          },
          [hangingProtocol]: {
            protocolId: 'default',
            [stepId]: 'firstStep',
          },
        },
        {
          id: 'secondStep',
          name: 'Second Step',
          ...
        },
      ]
    }

  If workflow steps are defined but `initialStepId` is not set then the first
  step is set as active during mode initialization.
*/

type StepCallback =
  | (() => void)
  | {
      commandName: string;
      options?: Record<string, unknown>;
    };
type ToolbarSection = { buttonSection: string; buttons: string[] };

export type WorkflowStep = {
  id: string;
  name: string;
  info?: string;
  toolbarButtons?: ToolbarSection | ToolbarSection[];
  hangingProtocol?: {
    protocolId: string;
    stageId?: string;
    stageIndex?: number;
  };
  layout?: {
    panels: PanelLayout;
    options?: {
      leftPanelClosed?: boolean;
      rightPanelClosed?: boolean;
      bottomPanelClosed?: boolean;
    };
  };
  onEnter?: StepCallback | StepCallback[];
  onExit?: StepCallback | StepCallback[];
};

type WorkflowState = Readonly<{
  steps: readonly WorkflowStep[];
  activeStep: WorkflowStep | null;
  furthestStepIndex: number;
}>;

function initialState(): WorkflowState {
  return { steps: [], activeStep: null, furthestStepIndex: -1 };
}

class WorkflowStepsService extends PubSubService {
  private state = initialState();
  private _servicesManager: AppTypes.ServicesManager;
  private _commandsManager: CommandsManager;

  constructor(
    _extensionManager: ExtensionManager,
    commandsManager: CommandsManager,
    servicesManager: AppTypes.ServicesManager
  ) {
    super(EVENTS);
    this._commandsManager = commandsManager;
    this._servicesManager = servicesManager;
  }

  /** The snapshot stays stable until the workflow or active step changes. */
  public getState(): WorkflowState {
    return this.state;
  }

  public get workflowSteps(): WorkflowStep[] {
    return [...this.state.steps];
  }

  public get activeWorkflowStep(): WorkflowStep | null {
    return this.state.activeStep;
  }

  public addWorkflowSteps(workflowSteps: WorkflowStep[]): void {
    if (!workflowSteps.length) {
      return;
    }
    const ids = new Set(this.state.steps.map(step => step.id));
    for (const { id } of workflowSteps) {
      if (ids.has(id)) {
        throw new Error('Duplicated workflow step id (' + id + ')');
      }
      ids.add(id);
    }
    this.state = { ...this.state, steps: [...this.state.steps, ...workflowSteps] };
    this._broadcastEvent(EVENTS.STEPS_CHANGED, {});
  }

  private _updateToolBar(workflowStep: WorkflowStep) {
    const { toolbarService } = this._servicesManager.services;
    const { toolbarButtons = [] } = workflowStep;

    const toUse = Array.isArray(toolbarButtons) ? toolbarButtons : [toolbarButtons];

    toUse.forEach(({ buttonSection, buttons }) => {
      toolbarService.clearButtonSection(buttonSection);
      toolbarService.updateSection(buttonSection, buttons);
    });
  }

  private _updatePanels(workflowStep: WorkflowStep) {
    const { panelService } = this._servicesManager.services;
    const panels = workflowStep?.layout?.panels;

    if (!panels) {
      return;
    }

    panelService.setPanels(panels, workflowStep?.layout?.options);
  }

  private _updateHangingProtocol(workflowStep: WorkflowStep) {
    const { hangingProtocol } = workflowStep;

    if (!hangingProtocol) {
      return;
    }

    this._commandsManager.runCommand('setHangingProtocol', {
      protocolId: hangingProtocol.protocolId,
      stageId: hangingProtocol.stageId,
      stageIndex: hangingProtocol.stageIndex,
    });
  }

  private _invokeCallbacks(callbacks: StepCallback | StepCallback[] = []) {
    for (const action of Array.isArray(callbacks) ? callbacks : [callbacks]) {
      if (typeof action === 'function') {
        action();
      } else {
        this._commandsManager.runCommand(action.commandName, action.options);
      }
    }
  }

  public setActiveWorkflowStep(workflowStepId: string): void {
    const previousWorkflowStep = this.state.activeStep;

    if (workflowStepId === previousWorkflowStep?.id) {
      return;
    }

    const index = this.state.steps.findIndex(step => step.id === workflowStepId);
    const newWorkflowStep = this.state.steps[index];

    if (!newWorkflowStep) {
      throw new Error(`Invalid workflowStepId (${workflowStepId})`);
    }

    if (previousWorkflowStep) {
      this._invokeCallbacks(previousWorkflowStep.onExit);
    }

    // onEnter prepares the step before its panes exist. Actions that need
    // the new layout subscribe to ACTIVE_STEP_CHANGED.
    this._invokeCallbacks(newWorkflowStep.onEnter);

    this.state = {
      ...this.state,
      activeStep: newWorkflowStep,
      furthestStepIndex: Math.max(index, this.state.furthestStepIndex),
    };
    this._updateToolBar(newWorkflowStep);
    this._updatePanels(newWorkflowStep);
    this._updateHangingProtocol(newWorkflowStep);
    this._broadcastEvent(EVENTS.ACTIVE_STEP_CHANGED, {
      activeWorkflowStep: newWorkflowStep,
    });
  }

  public reset(): void {
    this.state = initialState();
    this._broadcastEvent(EVENTS.STEPS_CHANGED, {});
  }

  public onModeEnter(): void {
    this.reset();
  }

  public onModeExit(): void {
    super.reset();
    this.state = initialState();
  }

  public static REGISTRATION = {
    name: 'workflowStepsService',
    create: ({ extensionManager, commandsManager, servicesManager }): WorkflowStepsService => {
      return new WorkflowStepsService(extensionManager, commandsManager, servicesManager);
    },
  };
}

export { WorkflowStepsService as default, WorkflowStepsService };

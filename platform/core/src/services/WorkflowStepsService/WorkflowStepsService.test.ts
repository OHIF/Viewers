import { WorkflowStepsService, EVENTS } from './WorkflowStepsService';

it('runs preparation before the stage and announces it after the panel and protocol update', () => {
  const calls: string[] = [];
  const commands = { runCommand: (name: string) => calls.push(name) };
  const panelService = { setPanels: jest.fn(() => calls.push('panels')) };
  const workflow = new WorkflowStepsService(
    undefined,
    commands as never,
    { services: { panelService } } as never
  );
  const panels = { left: [['dynamic', 'windowLevel']] };
  workflow.addWorkflowSteps([
    { id: 'prepare', name: 'Data Preparation', onExit: () => calls.push('exit') },
    {
      id: 'kinetic',
      name: 'Kinetic Analysis',
      layout: { panels },
      onEnter: [{ commandName: 'prepareData' }],
      hangingProtocol: { protocolId: 'dynamic', stageId: 'kinetic' },
    },
  ]);
  workflow.subscribe(EVENTS.ACTIVE_STEP_CHANGED, () => calls.push(workflow.activeWorkflowStep.id));
  workflow.setActiveWorkflowStep('prepare');
  workflow.setActiveWorkflowStep('kinetic');
  workflow.setActiveWorkflowStep('kinetic');
  expect(calls).toEqual([
    'prepare',
    'exit',
    'prepareData',
    'panels',
    'setHangingProtocol',
    'kinetic',
  ]);
  expect(panelService.setPanels).toHaveBeenCalledWith(panels, undefined);
});

it('keeps a stable progress snapshot across panel remounts and clears it for a new mode', () => {
  const service = new WorkflowStepsService(undefined, undefined, { services: {} } as never);
  service.addWorkflowSteps([
    { id: 'start', name: 'Start' },
    { id: 'finish', name: 'Finish' },
  ]);
  const first = service.getState();
  expect(first).toBe(service.getState());
  expect(first.furthestStepIndex).toBe(-1);
  expect(() =>
    service.addWorkflowSteps([
      { id: 'extra', name: 'Extra' },
      { id: 'start', name: 'Duplicate' },
    ])
  ).toThrow('Duplicated workflow step');
  expect(service.getState()).toBe(first);
  expect(service.workflowSteps).toHaveLength(2);

  service.setActiveWorkflowStep('finish');
  service.setActiveWorkflowStep('start');
  expect(service.getState()).toMatchObject({ activeStep: { id: 'start' }, furthestStepIndex: 1 });
  expect(first.activeStep).toBeNull();
  const previousMode = jest.fn();
  service.subscribe(EVENTS.ACTIVE_STEP_CHANGED, previousMode);
  service.onModeExit();
  service.onModeEnter();
  expect(service.getState()).toEqual({ steps: [], activeStep: null, furthestStepIndex: -1 });
  service.addWorkflowSteps([{ id: 'start', name: 'Start' }]);
  service.setActiveWorkflowStep('start');
  expect(previousMode).not.toHaveBeenCalled();
});

import React, { useCallback, useSyncExternalStore } from 'react';
import { ProgressDropdown } from '@ohif/ui-next';
import { useSystem } from '@ohif/core';

export function ProgressDropdownWithService() {
  const { servicesManager } = useSystem();
  const { workflowStepsService: workflow } = servicesManager.services;
  const subscribe = useCallback(
    (onChange: () => void) => {
      const steps = workflow.subscribe(workflow.EVENTS.STEPS_CHANGED, onChange);
      const active = workflow.subscribe(workflow.EVENTS.ACTIVE_STEP_CHANGED, onChange);
      return () => {
        steps.unsubscribe();
        active.unsubscribe();
      };
    },
    [workflow]
  );
  const { steps, activeStep, furthestStepIndex } = useSyncExternalStore(subscribe, () =>
    workflow.getState()
  );

  return (
    <ProgressDropdown
      options={steps.map((step, index) => ({
        label: step.name,
        value: step.id,
        info: step.info,
        completed: index <= furthestStepIndex,
      }))}
      value={activeStep?.id}
      onChange={({ selectedOption }) => workflow.setActiveWorkflowStep(selectedOption.value)}
    />
  );
}

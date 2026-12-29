---
sidebar_position: 9
sidebar_label: WorkflowStep Service
title: WorkflowStep Service
summary: Documentation for OHIF's WorkflowStepService, which enables structured multi-step clinical workflows with customizable hanging protocols, layouts, and toolbars for each step, providing guided navigation through complex imaging tasks.
---

# Workflow Step Service

This service allows you to manage your workflow in smaller steps. It provides a structured way to define and navigate through different stages
or phases of a larger process or workflow. Each step can have its own configuration, layout, toolbar buttons, and other settings tailored to the specific requirements of that stage.

## Anatomy of a Workflow Step

The anatomy of a workflow step refers to the different components or properties that define and configure each individual step within the workflow. Each step can be customized with various settings to tailor the user interface, available tools, and behavior of the application for that specific stage of the workflow. Here are the key components that make up a workflow step:

- `id`: A unique identifier for the step
- `name`: A human-readable name or title for the step, which can be displayed in the user interface to help users understand the current stage of the workflow.
- `hangingProtocol`:  The hanging protocol configuration specifies the protocol and stage ID to be used for displaying the images. This ensures that the appropriate data viewports and presentation are used for the current workflow step.
- `layout`: The layout configuration defines the arrangement and visibility of various panels or viewports within the application's user interface for the specific step. This can include specifying which panels should be visible on the left or right side of the screen, as well as any options for panel visibility or behavior.
- `toolbarButtons`: Each step can define a set of toolbar buttons that should be available and displayed in the application's toolbar during that step. Remember the button definitions should already be registered to toolbarService beforehand, here we are just referencing the buttons id in each section.
- `info` : An optional description or additional information about the current workflow step can be provided. which
will be displayed as tooltip in the UI.

- The optional `onExit` and `onEnter` callbacks run in that order before the next step changes panels or applies its hanging protocol. Each accepts a function, a command, or an array of these. Use `ACTIVE_STEP_CHANGED` to run a command that needs the new layout.

`workflowStepsService.getState()` returns a stable snapshot with `steps`,
`activeStep` and `furthestStepIndex`. The last field starts at -1 and records
the highest step index reached in this mode. A remounted workflow selector
can show progress without firing step callbacks again. Subscribe to
`STEPS_CHANGED` and `ACTIVE_STEP_CHANGED` to read the next snapshot.

The preclinical 4D mode uses three of its steps as follows.

```js
const dynamicVolume = {
  sopClassHandler:
    "@ohif/extension-cornerstone-dynamic-volume.sopClassHandlerModule.dynamic-volume",
  leftPanel:
    "@ohif/extension-cornerstone-dynamic-volume.panelModule.dynamic-volume",
  segmentation:
    "@ohif/extension-cornerstone-dynamic-volume.panelModule.dynamic-segmentation",
}

const steps = [
  {
    id: "dataPreparation",
    name: "Data Preparation",
    layout: {
      panels: {
        left: [dynamicVolume.leftPanel],
      },
    },
    toolbarButtons: {
      buttonSection: "primary",
      buttons: ["MeasurementTools", "Zoom", "WindowLevel", "Crosshairs", "Pan"],
    },
    hangingProtocol: {
      protocolId: "default4D",
      stageId: "dataPreparation",
    },
    info: "In the Data Preparation step...",
  },
  {
    id: "roiQuantification",
    name: "ROI Quantification",
    layout: {
      panels: {
        left: [dynamicVolume.leftPanel],
        right: [
          [dynamicVolume.segmentation],
        ],
      },
      options: {
        leftPanelClosed: false,
        rightPanelClosed: false,
      },
    },
    toolbarButtons: [
      {
        buttonSection: "primary",
        buttons: [
          "MeasurementTools",
          "Zoom",
          "WindowLevel",
          "Crosshairs",
          "Pan",
        ],
      },
      {
        buttonSection: "dynamic-toolbox",
        buttons: ["BrushTools", "RectangleROIStartEndThreshold"],
      },
    ],
    hangingProtocol: {
      protocolId: "default4D",
      stageId: "roiQuantification",
    },
    info: "The ROI quantification step ...",
  },
  {
    id: "kineticAnalysis",
    name: "Kinetic Analysis",
    layout: {
      panels: {
        left: [dynamicVolume.leftPanel],
        right: [],
      },
    },
    toolbarButtons: {
      buttonSection: "primary",
      buttons: ["MeasurementTools", "Zoom", "WindowLevel", "Crosshairs", "Pan"],
    },
    hangingProtocol: {
      protocolId: "default4D",
      stageId: "kineticAnalysis",
    },
    info: "The Kinetic Analysis step ...",
  },
]

```

## Integration

Declare `const unsubscriptions = []` in the mode factory and register the steps in `onSetupRouteComplete`. The `showSegmentationsChart` command opens a chart in the viewport created by the kinetic analysis stage. Running it from the step's `onEnter` would target the previous layout.

```js
// Inside the mode definition. The mode keeps its unsubscribe callbacks.
onModeEnter({ servicesManager, commandsManager }) {
  const { workflowStepsService } = servicesManager.services;
  const subscription = workflowStepsService.subscribe(
    workflowStepsService.EVENTS.ACTIVE_STEP_CHANGED,
    () => {
      if (workflowStepsService.activeWorkflowStep?.id === 'kineticAnalysis') {
        commandsManager.run('showSegmentationsChart');
      }
    }
  );
  unsubscriptions.push(subscription.unsubscribe);
},
onSetupRouteComplete({ servicesManager }) {
  const { workflowStepsService } = servicesManager.services;
  workflowStepsService.addWorkflowSteps(steps);
  workflowStepsService.setActiveWorkflowStep(steps[0].id);
},
onModeExit() {
  unsubscriptions.splice(0).forEach(unsubscribe => unsubscribe());
},
```

See `modes/preclinical-4d/src/index.tsx` for the complete workflow.

## User Interface

We have developed a simple dropdown UI element that you can use to navigate between the different steps of your workflow. This dropdown can be added to the toolbar like below:

```js
toolbarService.addButtons([
  {
    id: 'ProgressDropdown',
    uiType: 'ohif.progressDropdown',
  },
])
toolbarService.createButtonSection('secondary', ['ProgressDropdown']);
```

It will appear in the `secondary` location in the toolbar.

![alt text](../../../assets/img/progressDropdown.png)

:::note
if you like to place the progressbar in a different location, you can use the Toolbox component
to create a button section and place the progress bar there.

Read more in the [Toolbar module](../../extensions//modules/toolbar.md)
:::

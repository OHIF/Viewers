import ExampleViewport from './viewports/ExampleViewport';

/**
 * Registers viewport components. This entry becomes
 * `{{name}}.viewportModule.example`; a mode's layout lists it under `viewports`
 * with the SOP class handler ids whose display sets it shows
 * (`displaySetsToDisplay`). The wrapper adds the managers to the grid's props.
 */
export default function getViewportModule({ servicesManager, extensionManager }) {
  return [
    {
      name: 'example',
      component: props => <ExampleViewport {...props} servicesManager={servicesManager} />,
    },
  ];
}

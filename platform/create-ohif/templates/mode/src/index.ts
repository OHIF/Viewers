import { id } from './id';
import toolbarButtons from './toolbarButtons';

// Namespaced module ids resolved from this mode's extension dependencies.
// Format: <extensionId>.<moduleType>.<entryName>.
const ohif = {
  layout: '@ohif/extension-default.layoutTemplateModule.viewerLayout',
  sopClassHandler: '@ohif/extension-default.sopClassHandlerModule.image',
  thumbnailList: '@ohif/extension-default.panelModule.seriesList',
  measurements: '@ohif/extension-cornerstone.panelModule.panelMeasurement',
};

const cs3d = {
  viewport: '@ohif/extension-cornerstone.viewportModule.cornerstone',
};

/**
 * Every extension named here must be present in the host — bundled into the
 * viewer build or itself loaded as a runtime extension. The host validates
 * these before the mode becomes routable. The version ranges are not checked
 * at present.
 */
const extensionDependencies = {
  '@ohif/extension-default': '{{coreRange}}',
  '@ohif/extension-cornerstone': '{{coreRange}}',
};

function modeFactory({ modeConfiguration }) {
  return {
    /**
     * Required. MUST equal package.json `name` (see src/id.ts).
     */
    id,
    routeName: '{{dirName}}',
    // Double-quoted so scaffold-time descriptions survive substitution intact.
    displayName: "{{description}}",

    /**
     * Runs when the mode route mounts: set up tool bindings and the toolbar.
     */
    onModeEnter: ({ servicesManager, extensionManager }) => {
      const { toolbarService, toolGroupService } = servicesManager.services;
      const utilityModule = extensionManager.getModuleEntry(
        '@ohif/extension-cornerstone.utilityModule.tools'
      );
      const { toolNames, Enums } = utilityModule.exports;

      toolGroupService.createToolGroupAndAddTools('default', {
        active: [
          {
            toolName: toolNames.WindowLevel,
            bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
          },
          {
            toolName: toolNames.Pan,
            bindings: [{ mouseButton: Enums.MouseBindings.Auxiliary }],
          },
          {
            toolName: toolNames.Zoom,
            bindings: [{ mouseButton: Enums.MouseBindings.Secondary }, { numTouchPoints: 2 }],
          },
          {
            toolName: toolNames.StackScroll,
            bindings: [{ mouseButton: Enums.MouseBindings.Wheel }, { numTouchPoints: 3 }],
          },
        ],
      });

      toolbarService.register(toolbarButtons);
      toolbarService.updateSection('primary', ['WindowLevel', 'Pan', 'Zoom']);
    },

    validationTags: {
      study: [],
      series: [],
    },

    /**
     * Decides whether this mode is offered for a study. Return
     * `{ valid: false, description }` to hide it (e.g. unsupported modalities).
     */
    isValidMode: ({ modalities }) => ({ valid: true, description: '' }),

    routes: [
      {
        path: '{{dirName}}',
        layoutTemplate: () => ({
          id: ohif.layout,
          props: {
            leftPanels: [ohif.thumbnailList],
            leftPanelResizable: true,
            rightPanels: [ohif.measurements],
            rightPanelResizable: true,
            // A pane's source display set opens in the viewport whose
            // displaySetsToDisplay lists its SOPClassHandlerId.
            viewports: [
              {
                namespace: cs3d.viewport,
                displaySetsToDisplay: [ohif.sopClassHandler],
              },
            ],
          },
        }),
      },
    ],
    extensions: extensionDependencies,
    hangingProtocol: 'default',
    // The display set handlers of the mode, by split-rule handler name: the
    // first handler here that declares a name serves its display sets.
    sopClassHandlers: [ohif.sopClassHandler],
  };
}

/**
 * The mode object. The host registers it by `id` and calls `modeFactory`
 * when the route is entered. Keep this the default export: the UMD bundle
 * exposes it as window['{{name}}'].default.
 */
export default {
  id,
  modeFactory,
  extensionDependencies,
};

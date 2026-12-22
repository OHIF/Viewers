import { exampleDisplaySetRule } from './getSopClassHandlerModule';

/**
 * Customizations a mode applies by id. This entry is
 * `{{name}}.customizationModule.exampleDisplaySetRule`, the split rule that
 * gives the example SOP class handler its display sets. A mode that uses the
 * handler lists it in `sopClassHandlers`, maps it to a viewport in its layout,
 * and applies the rule in its onModeEnter, before the study loads:
 *
 *   servicesManager.services.customizationService.setCustomizations([
 *     '{{name}}.customizationModule.exampleDisplaySetRule',
 *   ]);
 */
export default function getCustomizationModule() {
  return [
    {
      name: 'exampleDisplaySetRule',
      value: exampleDisplaySetRule,
    },
  ];
}

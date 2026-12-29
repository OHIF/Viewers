import { id } from './id';

// Split rules (@cornerstonejs/metadata) make every display set: a rule claims
// instances and names a handler, and the display set service gives each display
// set the rule makes to the SOP class handler of the mode that declares that
// name in `handlerNames`. The handler's `extendDisplaySet` adds its fields. The
// service never calls `getDisplaySetsFromSeries`.

// Placeholder: replace with the SOP Class UID(s) of the objects you show.
const SOP_CLASS_UIDS = ['1.2.3.4.5.6'];

// The handler name, which is also the id of the rule below. Derived from the
// package name, so it cannot collide with another extension's.
const HANDLER_NAME = `${id}.example`;

/** This handler's id; a mode's layout maps it to a viewport (`displaySetsToDisplay`). */
export const SOP_CLASS_HANDLER_ID = `${id}.sopClassHandlerModule.example`;

/**
 * The split rule of this handler, as a customization: one display set for
 * each series of these SOP classes. First in the rule order, so it claims the
 * instances before any default rule. src/getCustomizationModule.ts registers
 * it; a mode that uses this handler applies it in its onModeEnter.
 */
export const exampleDisplaySetRule = {
  useMetadataDisplaySet: {
    displaySetRules: {
      $merge: {
        [HANDLER_NAME]: {
          description: 'Example: one display set for each series of the example SOP classes.',
          handler: HANDLER_NAME,
          matches: { SOPClassUID: SOP_CLASS_UIDS },
          groupBy: ['SeriesInstanceUID'],
        },
      },
    },
    displaySetRuleOrder: { $unshift: [HANDLER_NAME] },
  },
};

/**
 * Adds this handler's fields to a display set the rule made, in place and
 * synchronously. The second argument is `{ addedInstances, servicesManager,
 * extensionManager }`; `addedInstances` is undefined for a new display set and
 * lists the new instances (already in `displaySet.instances`) when its series
 * grows. Returning `false` for a new display set drops it. Asynchronous work
 * goes in a `load` attached here, which `displaySetService.load` runs.
 */
function extendDisplaySet(displaySet) {
  Object.assign(displaySet, {
    // Chooses the viewport: the one whose `displaySetsToDisplay` names this id.
    SOPClassHandlerId: SOP_CLASS_HANDLER_ID,
    // No image thumbnail in the series list.
    thumbnailSrc: null,
  });
}

export default function getSopClassHandlerModule() {
  return [
    {
      name: 'example',
      sopClassUids: SOP_CLASS_UIDS,
      handlerNames: [HANDLER_NAME],
      extendDisplaySet,
    },
  ];
}

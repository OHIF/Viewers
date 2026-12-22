---
sidebar_position: 4
sidebar_label: SOP Class Handler
title: SOP Class Handler Module
summary: Documentation for OHIF SOP Class Handler Module, which adds the fields of a kind of DICOM object to the display sets that the split rules make - its handler names, its extendDisplaySet function, and the load and reference resolution of derived objects such as SEG, RTSTRUCT and SR.
---
# Module: SOP Class Handler

## Overview
This module defines how the display sets of a specific kind of DICOM object are prepared for viewing. An extension can register a [SOP Class][sop-class-link] Handler Module by defining a `getSopClassHandlerModule` method.

The mode chooses what SOPClassHandlers to use, so you could process a series in a different way depending on mode within the same application.

The `@cornerstonejs/metadata` split rules make every display set (see
[Display Set Splitting](../../services/customization-service/displaySetSplitting.md)).
A rule names a generic **handler** for its display sets, such as `image`,
`segmentation` or `structuredReport`. A SOP class handler serves one or more of
these names, and adds the fields of its kind of object to the display sets.
It defines:

- `name`: the name of the handler. Its id is
  `${extensionId}.sopClassHandlerModule.${name}`, and a mode lists that id in
  its `sopClassHandlers`.
- `sopClassUids`: the SOP Class UIDs of the objects that the handler serves.
- `handlerNames`: the handler names of the split rules that the handler serves.
- `extendDisplaySet(displaySet, { addedInstances, servicesManager, extensionManager })`:
  adds the handler fields to a display set that a rule made, in place and
  synchronously.

When two handlers of a mode declare the same name, the first one in the mode's
`sopClassHandlers` serves it. `DisplaySetService` does not call
`getDisplaySetsFromSeries`.

## What `extendDisplaySet` adds

`DisplaySetService` builds the display set of a rule with its identity
(`displaySetInstanceUID`, `StudyInstanceUID`, `SeriesInstanceUID`, `splitKey`,
`splitRuleId`, `handler`) and its `instances`. The handler adds the rest.

- The fields that the viewer shows and matches on, such as `Modality`,
  `SeriesDescription`, `SeriesNumber`, `SeriesDate`, `SeriesTime` and `label`.
- `SOPClassHandlerId`, which chooses the viewport host of the display set. See
  [Choosing the host of a viewport](./viewport.md#choosing-the-host-of-a-viewport).
- For a derived object, these fields too.
  - `isOverlayDisplaySet` and `isDerivedDisplaySet`.
  - `load({ signal, onProgress })`, which loads its data. `DisplaySetService.load`
    runs it once for all callers.
  - `resolveReferences()`, which names the display sets that it references.
  - `getInitialView(source)`, which returns the view to open the source at, for
    example the first image with a segment.

`addedInstances` is undefined when the display set is new, and lists the new
instances (already in `displaySet.instances`) when the display set grows.
Asynchronous work stays in `load`. Returning `false` for a new display set
means that the handler cannot show it, and the service drops it.

A SEG, an RTSTRUCT, a parametric map and an SR are kept per SOP instance: each
instance is a display set of its own and never grows.

## Example SOP Class Handler Module

The SEG handler of `@ohif/extension-cornerstone-dicom-seg`, simplified:

```js title="extensions/cornerstone-dicom-seg/src/getSopClassHandlerModule.ts (simplified)"
import { derivedDisplaySets, utils } from '@ohif/core';
import { isSegmentationImported, loadSegmentation } from './loadSegmentation';

const sopClassUids = ['1.2.840.10008.5.1.4.1.1.66.4', '1.2.840.10008.5.1.4.1.1.66.7'];

function extendSegDisplaySet(displaySet, { servicesManager, extensionManager }) {
  const instance = displaySet.instance ?? displaySet.instances.at(-1);
  if (!instance) {
    return false;
  }
  const { displaySetService, segmentationService } = servicesManager.services;
  // The date/time of a derived display set is the one of the instance it shows.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(instance);

  Object.assign(displaySet, {
    Modality: 'SEG',
    SOPClassHandlerId: '@ohif/extension-cornerstone-dicom-seg.sopClassHandlerModule.dicom-seg',
    SOPInstanceUID: instance.SOPInstanceUID,
    SeriesDescription: instance.SeriesDescription,
    SeriesNumber: instance.SeriesNumber,
    SeriesDate,
    SeriesTime,
    instance,
    isOverlayDisplaySet: true,
    isDerivedDisplaySet: true,
  });

  // `resolveReferences`, `referencedDisplaySetInstanceUID`, `isReconstructable`
  // and `isLoaded`, computed when read, from the catalog and the loaded state.
  const references = derivedDisplaySets.getImageDerivedReferences(instance);
  derivedDisplaySets.defineDerivedFields(displaySet, {
    resolve: () =>
      derivedDisplaySets.resolveReferencedDisplaySetsCached(
        displaySet,
        references,
        displaySetService.getActiveDisplaySets()
      ),
    isLoaded: () => isSegmentationImported(segmentationService, displaySet.displaySetInstanceUID),
  });
  displaySet.getInitialView = source => derivedDisplaySets.firstSegmentedView(displaySet, source);
  displaySet.load = options =>
    loadSegmentation(displaySet, { servicesManager, extensionManager }, options);
  return true;
}

function getSopClassHandlerModule({ servicesManager, extensionManager }) {
  return [
    {
      name: 'dicom-seg',
      sopClassUids,
      handlerNames: ['segmentation'],
      extendDisplaySet: displaySet =>
        extendSegDisplaySet(displaySet, { servicesManager, extensionManager }),
    },
  ];
}
```

The `load` of the SEG reads the object, and registers it as a read-only
segmentation whose id and collection are the display set UID
(`segmentationService.createSegmentationForSEGDisplaySet`). It takes no
viewport: the viewport grid decides where the loaded data shows.

### A handler for a private SOP class

The default `unsupported` rule claims each instance that no other rule claims.
To serve a private SOP class, declare a handler name, and add a rule before the
default rules that claims the SOP class and names the handler:

```js
// getSopClassHandlerModule of the extension
{
  name: 'my-object',
  sopClassUids: ['1.2.3.4.5'],
  handlerNames: ['myPrivateObject'],
  extendDisplaySet: displaySet => {
    Object.assign(displaySet, {
      Modality: 'OT',
      SOPClassHandlerId: '@my-org/extension-my-object.sopClassHandlerModule.my-object',
    });
  },
}

// A customization of the mode
customizationService.setCustomizations({
  useMetadataDisplaySet: {
    displaySetRules: {
      $merge: {
        myPrivateObject: {
          description: 'My private SOP class: one display set for each instance.',
          handler: 'myPrivateObject',
          matches: { SOPClassUID: '1.2.3.4.5' },
          groupBy: ['SeriesInstanceUID', 'SOPInstanceUID'],
        },
      },
    },
    displaySetRuleOrder: { $unshift: ['myPrivateObject'] },
  },
});
```

The mode lists the handler in its `sopClassHandlers`, and a viewport whose
`displaySetsToDisplay` names the handler id shows its display sets.

### More examples :
The handlers of `@ohif/extension-default` (`image`, `unsupported`, `chart`),
`@ohif/extension-cornerstone-dicom-rt` (`rtStructureSet`),
`@ohif/extension-cornerstone-dicom-pmap` (`parametricMap`) and
`@ohif/extension-cornerstone-dicom-sr` (`structuredReport`) follow the same
pattern.

## `@ohif/app` usage

We use the `sopClassHandlerModule`s in `DisplaySetService`, which makes the
display sets with the split rules and gives each display set to the handler of
its rule. You can read more about DisplaySetService
[here](../../services/data/DisplaySetService.md).

<!-- prettier-ignore-start -->
[sop-class-link]: http://dicom.nema.org/dicom/2013/output/chtml/part04/sect_B.5.html
<!-- prettier-ignore-end -->

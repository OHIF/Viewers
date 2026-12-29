---
id: display-sets-and-sources
sidebar_position: 4
title: Display sets and data sources
summary: Convert an OHIF SOP class handler from getDisplaySetsFromSeries to handlerNames and extendDisplaySet, replace ImageSet, keep identity and cleanup correct, report changes, and update a custom data source for OHIF 3.15.
---

# Display sets and data sources

Your handler no longer builds display sets. The split rules of
`@cornerstonejs/metadata` group the instances of a series, and each rule names a
handler that adds the fields for its kind of object. The
[guide for humans](../for-humans/2-display-sets.md) explains why.

## Replace `getDisplaySetsFromSeries`

The mode does not open while one of its handlers has only the old method. The
error names the handler and asks for `handlerNames` and `extendDisplaySet`.

First find the rule that already claims your objects. Most handlers can use one of
these names and need no rule of their own.

| Objects | `handlerNames` | Grouping |
| --- | --- | --- |
| CT, MR, PT and other images | `image` | By the [default rules](../../../platform/services/customization-service/displaySetSplitting.md#the-default-rules) |
| Video, ECG | `video`, `ecg` | One per SOP instance |
| SEG, RTSTRUCT, parametric map, SR | `segmentation`, `rtStructureSet`, `parametricMap`, `structuredReport` | One per SOP instance |
| Whole slide, bulk annotations | `wholeSlide`, `bulkAnnotation` | One per series |
| PDF and other documents, charts | `encapsulatedDocument`, `chart` | One per document, together with its later revisions |

If several handlers declare the same name, the first one in the mode's
`sopClassHandlers` gets the display sets. Put your handler before the built-in one
to take over. A handler that already supported the optional splitter of 3.14 has
both forms, so you can delete the old one.

The parametric map handler of OHIF is a good model for anything drawn on top of
another series.

```diff title="extensions/cornerstone-dicom-pmap/src/getSopClassHandlerModule.ts (shortened)"
-function _getDisplaySetsFromSeries(instances, servicesManager, extensionManager) {
-  const displaySet = { displaySetInstanceUID: `pmap.${utils.guid()}`, instances: [instances[0]] };
-  _extendDisplaySet(displaySet, { servicesManager, extensionManager });
-  return [displaySet];
-}
-
 function extendPmapDisplaySet(displaySet, { servicesManager, extensionManager }) {
   const { displaySetService } = servicesManager.services;
   Object.assign(displaySet, {
     Modality: 'PMAP',
     SOPClassHandlerId,
     isDerivedDisplaySet: true,
-    loadStatus: { loading: false, loaded: false },
   });

-  displaySet.getReferenceDisplaySet = () =>
-    displaySetService.getDisplaySetsForSeries(displaySet.referencedSeriesInstanceUID)[0];
-  displaySet.load = ({ headers }) =>
-    _load(displaySet, servicesManager, extensionManager, headers);
+  const references = derivedDisplaySets.getImageDerivedReferences(displaySet.instance);
+  derivedDisplaySets.defineDerivedFields(displaySet, {
+    resolve: () =>
+      derivedDisplaySets.resolveReferencedDisplaySetsCached(
+        displaySet,
+        references,
+        displaySetService.getActiveDisplaySets()
+      ),
+    isLoaded: () => isParametricMapLoaded(displaySet),
+  });
+  displaySet.load = options =>
+    loadParametricMap(
+      displaySet,
+      { servicesManager, extensionManager, getReferences: () => references },
+      options
+    );
+  displaySet.release = releaseParametricMap;
   return true;
 }

 return [
   {
     name: 'dicom-pmap',
     sopClassUids,
-    getDisplaySetsFromSeries: instances =>
-      _getDisplaySetsFromSeries(instances, servicesManager, extensionManager),
     handlerNames: ['parametricMap'],
-    extendDisplaySet: (displaySet, options) => _extendDisplaySet(displaySet, options),
+    extendDisplaySet: displaySet =>
+      extendPmapDisplaySet(displaySet, { servicesManager, extensionManager }),
   },
 ];
```

Use this table to decide where each part of your old handler goes.

| Old code | New place |
| --- | --- |
| A loop that groups instances | A split rule. Keep the grouping your protocols depend on. |
| A generated `displaySetInstanceUID` | Nothing. The service assigns a stable ID. |
| Fields such as `Modality`, `label` and `SOPClassHandlerId` | `extendDisplaySet`, written onto the display set you receive |
| `getDisplaySetsForSeries(uid)[0]` to find the source images | `derivedDisplaySets`, as above. It finds the images by SOP instance and never guesses between two candidates. |
| `loading`, `loadStatus` or a cached promise | Nothing. `displaySetService.load` runs one load for all callers. |
| `isLoaded` | Keep it. It must be `true` when `load` resolves. |
| `SEGMENTATION_LOADING_COMPLETE` events | The `onProgress` callback that `load` receives |
| `dicomLoaderService.findDicomDataPromise` | `derivedDisplaySets.retrievePart10` |
| Cache cleanup on mode exit | `release()` on the display set |

`extendDisplaySet` runs synchronously. It runs again with `addedInstances` when a
series grows, and returning `false` for a new display set drops it. Leave
asynchronous work to `load`.

### Write the loader

`load` receives `{ signal, onProgress }`. It takes no headers and no viewport,
because the data source owns the credentials and the grid decides where the
result shows.

```ts title="A loader and its release"
import { derivedDisplaySets, getDisplaySetDataSource } from '@ohif/core';

async function loadMap(
  displaySet: AppTypes.DisplaySet,
  { servicesManager, extensionManager }: AppTypes.Managers,
  { signal, onProgress }: AppTypes.DisplaySetLoadOptions = {}
) {
  if (displaySet.isLoaded) {
    return;
  }
  const { displaySetService } = servicesManager.services;
  const source = getDisplaySetDataSource(displaySet, extensionManager);
  const bytes = await derivedDisplaySets.retrievePart10(source, displaySet.instance, signal);
  onProgress?.({ fraction: 0.6 });

  const volumeId = await createMapVolume(displaySet, bytes);
  try {
    // The user may have left, or the row may have been replaced.
    derivedDisplaySets.requireCurrentDisplaySet(displaySetService, displaySet, signal);
  } catch (error) {
    removeMapVolume(volumeId);
    throw error;
  }
  displaySet.volumeId = volumeId;
  displaySet.isLoaded = true;
}

function releaseMap(this: AppTypes.DisplaySet) {
  if (this.volumeId) {
    removeMapVolume(this.volumeId);
  }
  delete this.volumeId;
  this.isLoaded = false;
}
```

`createMapVolume` and `removeMapVolume` stand for your own code. Two fields matter
to OHIF. `volumeId` makes the display set mountable, and OHIF registers it with
Cornerstone after `load` resolves. `isLoaded` tells the grid that the data is there.
Without it the viewport reports
`The loader for … finished without providing its data`.

### Private objects

An object that no rule claims appears as unsupported. Give it a rule in front of
the default ones, and a handler name that cannot collide with another extension.
This is a private scalar map that draws over the images it references.

```ts title="A handler and its rule"
const SOP_CLASS_UID = '1.2.826.0.1.3680043.10.9999.1';
const HANDLER_NAME = 'acme.researchMap';

export const researchMapRule = {
  useMetadataDisplaySet: {
    displaySetRules: {
      $merge: {
        [HANDLER_NAME]: {
          description: 'Research map, one display set for each instance.',
          handler: HANDLER_NAME,
          matches: { SOPClassUID: SOP_CLASS_UID },
          groupBy: ['SeriesInstanceUID', 'SOPInstanceUID'],
        },
      },
    },
    displaySetRuleOrder: { $unshift: [HANDLER_NAME] },
  },
  // How the grid opens it. An unknown name would open as a source image.
  'viewportGrid.openRoles': { $apply: roles => ({ ...roles, [HANDLER_NAME]: 'layer' }) },
};

export default function getSopClassHandlerModule({ servicesManager, extensionManager }) {
  return [
    {
      name: 'research-map',
      sopClassUids: [SOP_CLASS_UID],
      handlerNames: [HANDLER_NAME],
      extendDisplaySet(displaySet: AppTypes.DisplaySet) {
        displaySet.SOPClassHandlerId = '@acme/extension-maps.sopClassHandlerModule.research-map';
        displaySet.isDerivedDisplaySet = true;
        displaySet.load = options =>
          loadMap(displaySet, { servicesManager, extensionManager }, options);
        displaySet.release = releaseMap;
      },
    },
  ];
}
```

Apply `researchMapRule` with `customizationService.setCustomizations` in the
mode's `onModeEnter`, before the study loads. `$merge`, `$unshift` and `$apply` add
to the existing values, where a plain object would overwrite the roles that
another extension has set.

The `ReferencedSeriesSequence` of the object is enough to find its images. Add
`resolveReferences` when only the decoded data names them.

Do not set `isOverlayDisplaySet` on a layer. That flag marks objects such as a
SEG, which have no pixels of their own, and OHIF then never registers the volume.

The `create-ohif` extension template contains a tested handler, rule and
customization module. See also
[a handler for a private SOP class](../../../platform/extensions/modules/sop-class-handler.md#a-handler-for-a-private-sop-class).

### Turn off the 3.14 split option

Remove `?customization=split/enableNewSplit`, the
`@ohif/extension-default.customizationModule.metadataDisplaySet` reference and the
`enabled` field of `useMetadataDisplaySet`. The rules are always on.

## Read and order the instances

A display set is a plain object and `classes.ImageSet` is gone.

| Old code | New code |
| --- | --- |
| `new ImageSet(instances)` | Take the display set that `extendDisplaySet` receives |
| `imageSet.uid` | `displaySet.displaySetInstanceUID` |
| `imageSet.setAttribute('label', value)` | `displaySet.label = value` |
| `imageSet.images`, `imageSet.getImage(0)` | `displaySet.instances`, `displaySet.instances[0]` |

`displaySet.instances` is already in display order, and `displaySet.instance` is
the first of them. OHIF updates both when slices arrive, so never sort the list in
place. Sort a copy when you need another order.

```ts
import { utils } from '@ohif/core';

const sorted = utils.sortImageInstances([...displaySet.instances], {
  isReconstructable: displaySet.isReconstructable,
  criteria: customizationService.getCustomization('instanceSortingCriteria'),
});
```

To change how a group becomes a display set, set `createDisplaySetFromGroup` in
`useMetadataDisplaySet` and start from `createDefaultDisplaySet(group, options)`
of `@ohif/core`. It assigns the ID and removes duplicate instances. Its third
argument is a callback that prepares geometry and thumbnails, both when the group
is made and when it grows.

## Identity and lifetime

Search for code that stores or compares display set IDs, and choose the right one.

| Value | Use it for |
| --- | --- |
| `displaySetInstanceUID` | Everything within a session, including grid sources, layers and the Cornerstone registry |
| `dataSourceName`, `StudyInstanceUID`, `SeriesInstanceUID` and `splitKey` together | Finding the same group again from a layout that you stored. Add `SOPInstanceUID` for a SEG, RTSTRUCT, parametric map or SR. |
| `SOPInstanceUID` | One stored object. Several revisions can share a series, so never pick a report by its position. |
| `collectionId` | A set of segmentations or measurements with its own access in each viewport. For a saved SEG, RTSTRUCT or SR it is normally the display set ID. |
| `segmentationId` | One segmentation. A saved SEG or RTSTRUCT uses its display set ID, and keeps it after **Load**, edits and saves. |

Look a stored group up with a filter. The result can be empty, because the series
may not have arrived yet.

```ts
const [displaySet] = displaySetService.getDisplaySetsBy(
  row =>
    row.dataSourceName === saved.dataSourceName &&
    row.StudyInstanceUID === saved.StudyInstanceUID &&
    row.SeriesInstanceUID === saved.SeriesInstanceUID &&
    row.splitKey === saved.splitKey
);
```

`getDisplaySetForSOPInstanceUID` returns `undefined` when more than one display set
holds the instance. Handle that case.

### Ownership rules

- Set `imageId`, `imageIds`, `volumeId` or `geometryId` on the display set, and let
  OHIF register it. Do not call the Cornerstone `displaySetRegistry` for it.
- Attach a synchronous `release()` if you allocate anything. It runs when the row
  is removed or replaced and when the mode exits, even if the row never loaded.
  Free only what you created. A row can come back later and load again.
- Use `addDisplaySets` for content you generate. Adding a different object under an
  existing ID replaces the row and clears the viewports that showed it.
- `cornerstoneViewportService.mount` checks the registration of each display set, so
  a custom Cornerstone host has nothing to register. It restores a lost registration
  and refuses a foreign object under the same ID.

### Load and resolve through the service

Call the service and never a row's own `load`. An ordinary open does this for you,
so you need it only for preloading and computation.

```ts
const { displaySetService } = servicesManager.services;

const sourceIds = await displaySetService.resolveReferences(derivedId);
await displaySetService.load(derivedId, {
  signal: controller.signal,
  onProgress: ({ fraction }) => updateProgress(fraction),
});
```

Callers share one load. A caller that aborts stops waiting, and the load itself
stops when the last caller has left. A failed load can be tried again.

### Read the catalog in React

`useDisplaySets()` of `@ohif/core` returns the live list, and
`useActiveViewportDisplaySets()` returns what the active viewport has mounted. Both
follow removals and late arrivals. Treat the list as read-only.

A custom study browser passes its rows to `utils.createStudyBrowserTabs`. Studies
need `studyInstanceUid`, and series need `StudyInstanceUID` and
`displaySetInstanceUID`. The types `StudyBrowserTab` and `StudyBrowserThumbnail`
come from `@ohif/ui-next`.

## Say what changed

`setDisplaySetMetadataInvalidated` only said that something was different.
`notifyDisplaySetUpdated` says what, so that OHIF redraws no more than it must.

```diff
-displaySetService.setDisplaySetMetadataInvalidated(id, true);
+displaySetService.notifyDisplaySetUpdated(id, 'reload');
```

| `change` | When |
| --- | --- |
| `'metadata'` | You edited a label, a date or another attribute |
| `'pixels'` | You wrote new values into the same buffer, for example when recalculating a 4D image. The view stays and segment statistics are replaced. |
| `'remount'` | You made a new buffer because the old one was lost |
| `'reload'` | The source has new data |

Listeners receive `DISPLAY_SET_UPDATED` with `{ displaySetInstanceUID, change }`.
Keep the inputs of a computed image on its display set, so that its `load` can
make the data again when another stage opens it.

## Update a custom data source

Check each operation that your source implements. The first two are the ones that
fail in practice.

| Operation | What 3.15 expects | What you see without it |
| --- | --- | --- |
| `store.dicom(dataset, request, dicomDict)` | Resolves with an object whose `SOPInstanceUID` is the one it stored | `The data source did not confirm the requested SOP instance.` The edit stays unsaved. |
| `retrieve.part10({ instance, signal })` | Resolves with one complete DICOM file as a nonempty `ArrayBuffer` | Parametric maps fail with `The owning data source does not provide Part 10 retrieval`. So do RTSTRUCT files whose metadata lacks the contours. |
| `retrieve.series.metadata({ returnPromises: true })` | Resolves with one `{ metadata, start }` for each series | The protocol waits for the whole study, and the source cannot join a merge |
| `retrieve.renderedURL(params, { signal })` | Resolves with `{ url, revoke? }` for a video that needs credentials | OHIF falls back to `retrieve.directURL` |
| `retrieve.bulkDataURI`, `retrieve.prefetchInstanceFrames` | Unchanged | |

OHIF 3.14 ignored the result of `store.dicom`. A source that resolved without a
value looked fine there and fails now. Do not return the identifier unless the
server confirmed the instance, because the unsaved-changes warning depends on it.

```ts title="The two new requirements in a custom source"
import { IWebApiDataSource } from '@ohif/core';

export function createArchiveDataSource(configuration, servicesManager) {
  const { userAuthenticationService } = servicesManager.services;
  const headers = () => ({ ...userAuthenticationService.getAuthorizationHeader() });

  return IWebApiDataSource.create({
    // Your existing query, metadata and image ID functions stay here.
    ...existingOperations(configuration, headers),
    retrieve: {
      ...existingRetrieve(configuration, headers),
      part10: async ({ instance, signal }) => {
        const url = `${configuration.root}/instances/${instance.SOPInstanceUID}/file`;
        const response = await fetch(url, { headers: headers(), signal });
        if (!response.ok) {
          throw new Error(`The archive returned ${response.status} for the instance.`);
        }
        return response.arrayBuffer();
      },
    },
    store: {
      dicom: async dataset => {
        const receipt = await sendToArchive(configuration, headers(), dataset);
        if (!receipt.stored.includes(dataset.SOPInstanceUID)) {
          throw new Error('The archive did not accept the instance.');
        }
        return { SOPInstanceUID: dataset.SOPInstanceUID };
      },
    },
  });
}
```

The built-in DICOMweb source reads the confirmation from the STOW-RS response in
`extensions/default/src/DicomWebDataSource/utils/confirmStore.ts`.

### Join a merge

A merge now chooses one owner for each series before anything reaches the
catalog. When it asks for `deferSeriesMetadata: true`, return the series summary
in `metadata` and add nothing to `DicomMetadataStore` until `start()` runs.
[Supplying series to a merge](../../../platform/extensions/modules/data-source.md#supply-series-to-a-merge)
has the full contract.

Each display set keeps the `dataSourceName` of its owner. Retrieve through
`getDisplaySetDataSource(displaySet, extensionManager)` and not through the active
source. If a named source has been removed, the read fails on purpose.
`mergedDataSourceName` marks the series of one merge, so that a report from one
member can refer to images from another in the same study. Never use it to retrieve.

### Thumbnails

`getThumbnailSrc` on a display set receives an object with a `signal` and
`getImageSrc`, and no longer an image ID.

```diff
-displaySet.getThumbnailSrc = imageId => renderThumbnail(imageId);
+displaySet.getThumbnailSrc = ({ getImageSrc }) => getImageSrc(displaySet.imageIds[0]);
```

Set `thumbnailSrc` to `null` when there is nothing to show.

## Checkpoint

- Every series gives the rows you recorded in the baseline.
- The console has no message about a missing SOP class handler, a missing handler
  name or a rejected split rule.
- A SEG, an RTSTRUCT and each private object load. Closing the study while one is
  loading leaves no error and no stray data in the next study.
- A series that receives slices while it is open keeps their order.
- A save against a test server succeeds, and a refused save reports an error.

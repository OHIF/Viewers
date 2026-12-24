---
id: modes-and-protocols
sidebar_position: 3
title: Modes and protocols
summary: Move an OHIF mode to the shared Cornerstone viewport host, remove cleanup that the services now do, and update tool groups, toolbar buttons, hanging protocols, sync groups and custom viewports for OHIF 3.15.
---

# Modes and protocols

A 3.14 mode named a viewport for every kind of object. In 3.15 the mode names one
Cornerstone host for images and keeps a handler for each object that can be drawn
on them. Most of this page is deletion.

## Point image viewports at the Cornerstone host {#point-image-panes-at-the-cornerstone-host}

Change the image handler first, then the `viewports` of the layout. This is the
ultrasound mode of OHIF, which started as a copy of the longitudinal mode. Many
custom modes have the same shape.

```diff title="modes/usAnnotation/src/index.ts"
 const ohif = {
-  sopClassHandler: '@ohif/extension-default.sopClassHandlerModule.stack',
+  sopClassHandler: '@ohif/extension-default.sopClassHandlerModule.image',
 };

 const cornerstone = {
   segmentation: '@ohif/extension-cornerstone.panelModule.panelSegmentation',
+  viewport: '@ohif/extension-cornerstone.viewportModule.cornerstone',
 };

 const tracked = {
   measurements: '@ohif/extension-measurement-tracking.panelModule.trackedMeasurements',
   thumbnailList: '@ohif/extension-measurement-tracking.panelModule.seriesList',
-  viewport: '@ohif/extension-measurement-tracking.viewportModule.cornerstone-tracked',
 };

 viewports: [
   {
-    namespace: tracked.viewport,
+    namespace: cornerstone.viewport,
     displaySetsToDisplay: [
       ohif.sopClassHandler,
       dicomvideo.sopClassHandler,
-      dicomsr.sopClassHandler3D,
       ohif.wsiSopClassHandler,
     ],
   },
   {
     namespace: dicomsr.viewport,
-    displaySetsToDisplay: [dicomsr.sopClassHandler],
+    displaySetsToDisplay: [dicomsr.sopClassHandler, dicomsr.sopClassHandler3D],
   },
   {
     namespace: dicompdf.viewport,
     displaySetsToDisplay: [dicompdf.sopClassHandler],
   },
-  {
-    namespace: dicomSeg.viewport,
-    displaySetsToDisplay: [dicomSeg.sopClassHandler],
-  },
-  {
-    namespace: dicomPmap.viewport,
-    displaySetsToDisplay: [dicomPmap.sopClassHandler],
-  },
-  {
-    namespace: dicomRT.viewport,
-    displaySetsToDisplay: [dicomRT.sopClassHandler],
-  },
 ],
```

Four rules explain the result.

- The source of a viewport chooses its host. A SEG, RTSTRUCT, parametric map or
  measurement SR draws on another display set, so it needs no entry in
  `viewports`.
- The `sopClassHandlers` list of the mode still names every handler, including
  the SEG, RTSTRUCT and SR handlers. A series without a handler shows up as
  unsupported.
- The order of `sopClassHandlers` matters. The first handler that declares a
  handler name gets its display sets.
- The SR viewport shows reports that have no measurements. Give it both SR
  handlers, because either one can own such a report.

A mode that never opens these objects can be much smaller. The
[mode template](https://github.com/OHIF/Viewers/tree/master/platform/create-ohif/templates/mode)
of `create-ohif` has one viewport entry and one handler.

### Modes that extend a built-in mode

Check the imports of a derived mode. `@ohif/mode-basic` no longer exports
`segmentation`, and its `dicomSeg`, `dicomRT` and `dicomPmap` objects have lost
their `viewport`. The `tracked` object of `@ohif/mode-longitudinal` has lost it
too. An `undefined` namespace fails in the same way as a wrong one.

A change that addresses `viewports` by position needs a second look, because the
list went from six entries to three.

## Drop the cleanup that services now do

Every service now ends its own state when a mode exits. The old `destroy()` calls
still work, so nothing fails if you leave them in. They run before the extensions
exit, though, and an extension that saves something at that point finds its
viewports gone. This is the change in the basic mode, which most OHIF modes share.

```diff title="modes/basic/src/index.tsx"
 export function onModeEnter({ servicesManager, extensionManager, commandsManager }) {
-  const { measurementService, toolbarService, toolGroupService, customizationService } =
-    servicesManager.services;
-
-  measurementService.clearMeasurements();
+  const { toolbarService, toolGroupService, customizationService } = servicesManager.services;
   // ...
 }

-export function onModeExit({ servicesManager }) {
-  const {
-    toolGroupService, syncGroupService, segmentationService,
-    cornerstoneViewportService, uiDialogService, uiModalService,
-  } = servicesManager.services;
-
+export function onModeExit() {
   this._unsubscriptions?.forEach(unsubscribe => unsubscribe());
   this._unsubscriptions = [];
-
-  uiDialogService.hideAll();
-  uiModalService.hide();
-  toolGroupService.destroy();
-  syncGroupService.destroy();
-  segmentationService.destroy();
-  cornerstoneViewportService.destroy();
 }
```

Keep the cleanup that belongs to the mode. That means its own subscriptions,
timers and listeners, and any application setting it changed. The ultrasound mode
still restores `appConfig.measurementTrackingMode`, for example.

The exit runs in a fixed order, so code that saves state on exit can rely on it.

1. The mode's `onModeExit`, while every service is still usable
2. The abort signal of the route, then its subscriptions
3. The `onModeExit` of each extension, which now receives the same parameters as
   `onModeEnter`
4. The services, in reverse registration order

An exception in one step is logged and the next step still runs.

### A custom route `init`

`route.init` still runs before the default loading. Three things changed around it.

- It receives a `signal` that aborts when the user leaves. Pass it to your own
  requests.
- The functions it returns run on exit. OHIF 3.14 ignored them, so check that
  they are safe to call.
- `hangingProtocolService.run({ studies, activeStudy })` reads the display sets
  from the catalog each time the layout changes. A `displaySets` list that you
  pass stays fixed, and a series that arrives later can never match. Leave it out
  unless you want that.

OHIF no longer applies the protocol a second time after the remaining series
arrive, so a mode cannot count on a second `PROTOCOL_CHANGED` event.

### A custom application shell

A fork that replaces a dialog, modal or notification provider has to return the
release function that `setServiceImplementation` gives back. Without it, the
service goes on calling a provider that has unmounted. This is how the modal
provider does it.

```tsx title="platform/ui-next/src/contextProviders/ModalProvider.tsx"
useEffect(() => service?.setServiceImplementation({ show, hide }), [hide, service, show]);
```

Pass `uiViewportDialogService` to `ViewportDialogProvider` as its `service`. The
service now holds the prompt and clears it on exit.

`userAuthenticationService` now owns the user and the `enabled` flag, and
`useUserAuthentication()` still returns `[state, api]`. Its `reset()` signs the
user out and keeps the sign-in requirement. It does not release the
`getAuthorizationHeader` or `handleUnauthenticated` that an integration bound with
`setServiceImplementation`, so the integration has to do that itself.

## Update tool groups and the toolbar

Reported findings use the normal tools of the viewport, so the SR tool group is gone.

```diff title="modes/basic/src/initToolGroups.ts"
 function initToolGroups({ extensionManager, toolGroupService, commandsManager }) {
   initDefaultToolGroup(extensionManager, toolGroupService, commandsManager, 'default');
-  initSRToolGroup(extensionManager, toolGroupService);
   initMPRToolGroup(extensionManager, toolGroupService, commandsManager);
   initVolume3DToolGroup(extensionManager, toolGroupService);
 }
```

Remove `SRToolGroup` from every `toolGroupIds` list and from `toolGroupAdditions`.
A direct `toolGroupService.addToolsToToolGroup('SRToolGroup', tools)` throws
`Unknown tool group SRToolGroup`. An entry in `toolGroupAdditions` for a group
that does not exist is skipped without a message.

Crosshairs that looked up the viewport to find a line color can use the shared
function.

```diff title="modes/basic/src/initToolGroups.ts"
 toolName: toolNames.Crosshairs,
 configuration: {
-  getReferenceLineColor: viewportId => {
-    const viewportInfo = cornerstoneViewportService.getViewportInfo(viewportId);
-    // ...
-  },
+  getReferenceLineColor: utilityModule.exports.getReferenceLineColor,
 },
```

On a PET/CT fusion the CT is the source of the viewport, so an ellipse would measure
the CT. The TMTV mode sends it to the PET by modality. Delete
`setFusionActiveVolume` if you copied it from the 3.14 mode, because it built a
volume ID that no longer exists.

```js title="modes/tmtv/src/initToolGroups.js"
import { toolGroupIds, fusionPETMeasurementTargets } from '@ohif/extension-tmtv';

toolGroupService.createToolGroupAndAddTools(toolGroupIds.Fusion, {
  ...tools,
  passive: tools.passive.map(tool =>
    tool.toolName === toolNames.EllipticalROI
      ? { ...tool, configuration: { ...tool.configuration, ...fusionPETMeasurementTargets } }
      : tool
  ),
});
```

In the toolbar, rename the badge that shows an open SEG, RTSTRUCT or SR with its
**Load** and **Close** buttons. It has a new button ID, a new `uiType` and a new
evaluator.

```diff
 toolbarService.updateSection(toolbarService.sections.viewportActionMenu.topRight, [
-  'modalityLoadBadge',
+  'openedBadge',
   'trackingStatus',
   'navigationComponent',
 ]);
```

## Update hanging protocols

Most protocols need two edits per viewport.

```diff title="extensions/cornerstone/src/hps/mpr.ts"
 viewportOptions: {
   viewportId: 'mpr-axial',
   toolGroupId: 'mpr',
-  viewportType: 'volume',
+  viewportType: 'planar',
   orientation: 'axial',
   initialImageOptions: { preset: 'middle' },
-  syncGroups: [VOI_SYNC_GROUP, HYDRATE_SEG_SYNC_GROUP],
+  syncGroups: [VOI_SYNC_GROUP],
 },
```

`planar` is the default. A viewport without an `orientation` shows the acquired
images. A viewport with one shows that plane of the volume, and Cornerstone uses the
acquired images when the series was already scanned in it. The old values
`'stack'` and `'volume'` still draw a planar viewport, so nothing on the screen tells
you that you missed one. Keep `'volume3d'`.

Check viewports that set `orientation` and omit `viewportType`. In 3.14 the default
stack ignored that orientation. In 3.15 the planar viewport applies it. Remove
`orientation` if the user should always see the acquired images.

Before you delete a `hydrateseg` group, note which viewports it connected. It made
an opened segmentation appear in all of them. In 3.15 a segmentation does that once
the user loads it. If the owner wants it as soon as it opens, open it with
[`share: 'compatible'`](./5-panes-and-findings.md#open-and-assign-panes).

### PET and fusion viewports {#pet-and-fusion-panes}

Three things change in a PET/CT protocol. The example is the fusion viewport of the
TMTV layout.

```diff title="extensions/tmtv/src/utils/hpViewports.ts"
 {
   viewportOptions: {
     viewportId: 'fusionAXIAL',
-    viewportType: 'volume',
+    viewportType: 'planar',
     orientation: 'axial',
     toolGroupId: 'fusionToolGroup',
+    display: { scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } } },
   },
   displaySets: [
     { id: 'ctDisplaySet' },
     {
       id: 'ptDisplaySet',
       options: {
         colormap: {
           name: 'hsv',
-          opacity: [
+          opacityMapping: [
             { value: 0, opacity: 0 },
-            { value: 0.1, opacity: 0.8 },
-            { value: 1, opacity: 0.9 },
+            { value: 0.05, opacity: 0.25 },
+            { value: 0.1, opacity: 0.73 },
+            { value: 1, opacity: 1 },
           ],
         },
-        voi: { custom: 'getPTVOIRange' },
+        opacity: 0.25,
       },
     },
   ],
 }
```

- **Window.** Omit `voi` and Cornerstone picks the initial window from the decoded
  PET units. For SUV-scaled PET, expect `{ lower: 0, upper: 5 }` in the PET,
  fusion and MIP viewports. TMTV's old preset gave 0–4 SUV with the default
  `LINEAR` mapping. Check the effective range before updating screenshots.
  The TMTV mode used to register `getPTVOIRange` when it started. If your
  mode copied that call, remove it too. A protocol that still names the attribute
  stops with `Custom key "getPTVOIRange" not found in customAttributeRetrievalCallbacks.`
- **Opacity.** `opacityMapping` maps a value to an opacity, and the array itself
  keeps its format. The `opacity` beside `colormap` scales the whole layer and is
  what the opacity slider changes. TMTV chose new numbers for both. Rename your
  own array first and compare the fusion with your baseline screenshot before you
  tune it.
- **Measurements across series.** An annotation belongs to its display set. The
  `scope` above also shows it in the other viewports that share its frame of
  reference. Without it, a Length drawn on the CT does not appear on the PET.

The CT, PET and fusion viewports of one plane share a camera sync group, and the PET
covers a smaller field of view. Set `displayArea: { type: 'FIT' }` on the CT
viewports, as TMTV does. Otherwise a PET that finishes loading first sets the zoom and crops
the CT.

### Matching and navigation

- A protocol that calls `hangingProtocolService.setProtocol` can pass
  `{ stageId, stageIndex, activeStudyUID, reset, restoreCachedLayout }`. To go
  back and forth between two protocols, use `toggleProtocol(id, stageIndex)`. It
  restores the earlier stage and the series the user had chosen.
- `changeStage(1)` and `changeStage(-1)` move to the next and previous stage that
  can be shown.
- The `activeDisplaySet` selector matches the source of the active viewport and keeps
  what is open there. It does not match the layers. Add a selector for each
  extra layer that the protocol needs.
- A display set that your extension generates, such as a chart, can set
  `excludeFromHangingProtocol: true` to stay out of the matching.
- A VOI sync group with `groupBy: 'modality'` keeps its members when the source of
  a viewport changes and never shares a window between a CT and a PET.
- `syncGroupService.addViewportToSyncGroup` and `removeViewportFromSyncGroup` keep
  their arguments, and the change now lasts when the layout changes. Remove code
  that added the viewport again after each change.
- A filmstrip needs two numbers in each viewport, as in `@ohif/frameView`.
  `initialImageOptions: { custom: 'frameViewImage', defaultValue: { index, useOnce: true } }` is the
  image that it opens with, counted from where the user is in the series. `viewportIndex`, in the
  options of its `frameview` sync group, is its place in the strip. Use the same number for both.
  With `useOnce`, a series that is dropped on the viewport later starts at its own first image. A
  plain `{ index }` still works, but the viewport then loads that image first wherever the strip
  stands, and fails when it cannot be read.
- A synchronizer of your own that listens to `NEW_IMAGE` gets the event as its fourth argument. Return
  when `event.detail.cause` is `'betterStage'`. The image on display only got sharper, and
  following it can undo a scroll of the user.
- `callbacks.onViewportDataInitialized` runs when every viewport has reported that it
  is ready. Use it in place of a listener that counts loaded volumes.

The [protocol reference](../../../platform/extensions/modules/hpModule.md#viewports)
lists every field.

## Update a custom viewport

First ask whether you still need it. A component that wrapped the Cornerstone
viewport to show a SEG or to ask about hydration has no job left, so delete it
with its module entry. One that added buttons or text can usually become a
toolbar button or a
[viewport overlay](../../../platform/services/customization-service/viewportOverlay.md).

Keep a viewport that draws something Cornerstone does not, such as a chart or a
document. It has two obligations.

1. Register its element, so that code outside the viewport can find it.
2. Call `onViewportReady()` when the viewport shows its current content. Until
   every viewport has done so, the protocol callbacks do not run and prefetching does
   not start.

```tsx title="A viewport that loads its content"
import React, { useEffect, useState } from 'react';
import { useViewportElementRegistration } from '@ohif/core';

type ReportDisplaySet = AppTypes.DisplaySet & {
  loadReport: (options: { signal: AbortSignal }) => Promise<string>;
};

export default function ReportViewport({
  displaySets,
  viewportId,
  onViewportReady,
}: AppTypes.ViewportGrid.HostProps) {
  const { register, unregister } = useViewportElementRegistration(viewportId);
  const source = displaySets[0] as ReportDisplaySet;
  const [loaded, setLoaded] = useState<{ source: ReportDisplaySet; text: string }>();

  useEffect(() => {
    const controller = new AbortController();
    source
      .loadReport({ signal: controller.signal })
      .then(text => {
        if (!controller.signal.aborted) {
          setLoaded({ source, text });
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setLoaded({ source, text: `The report did not load. ${error.message}` });
        }
      });
    return () => controller.abort();
  }, [source]);

  // A late answer for the previous report must not mark this one as ready.
  const isCurrent = loaded?.source === source;
  useEffect(() => {
    if (isCurrent) {
      onViewportReady();
    }
  }, [isCurrent, onViewportReady]);

  return (
    <div
      className="h-full w-full"
      data-viewport-id={viewportId}
      ref={element => {
        if (element) {
          register(element);
          return unregister;
        }
      }}
    >
      {isCurrent ? loaded.text : 'Loading report'}
    </div>
  );
}
```

The PDF viewport in `extensions/dicom-pdf/src/viewports/EncapsulatedDocumentViewport.tsx`
is a complete version with error states and object URLs.

A component that still wraps the Cornerstone host should pass every prop through,
including `content` and `onViewportReady`. `content` is what `grid.get(viewportId)`
returns. The host no longer reads `onElementEnabled`, `onElementDisabled`,
`initialImageIndex` or `viewportOptions.needsRerendering`. Listen for
`RENDER_STATE_CHANGED` on `cornerstoneViewportService` when you need to know that
images are on the screen. Put a starting image into the `view` option of
[`open`](./5-panes-and-findings.md#open-and-assign-panes).

A component that mounts Cornerstone itself calls `attachElement`, `mount` and
`detachElement` of `cornerstoneViewportService`, and passes its `content` prop to
`mount`. The
[service page](../../../platform/services/data/CornerstoneViewportService.md)
describes the calls.

The [viewport module reference](../../../platform/extensions/modules/viewport.md#host-props)
describes the host props.

## Checkpoint

Start the viewer with the migrated mode and check these points before you go on.

- A CT opens, and its MPR opens and closes without an empty viewport.
- The console has no `Missing viewport module`, `Unknown synchronizer type`,
  `Unknown orientation` or `Unknown tool group` message.
- Crosshairs, window level and the badge in the corner of the viewport work.
- Leaving the mode and entering it again shows a clean viewer, without a leftover
  dialog, measurement or segmentation.

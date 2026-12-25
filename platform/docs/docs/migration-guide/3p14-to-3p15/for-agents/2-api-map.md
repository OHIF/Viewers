---
id: api-map
sidebar_position: 2
title: 3.14 API map
summary: Look up an OHIF 3.14 module ID, protocol field, toolbar name, command, customization, service method, event, store, hook, export or type and find what to use in 3.15.
---

# 3.14 API map

Search this page for the 3.14 name. In each table, **Before** is the 3.14 name and
**After** is what to use in 3.15.
For the reasons behind the service changes and before-and-after examples,
see [Service API changes](../for-humans/5-services.md).

`grid` stands for `viewportGridService`, and `share` takes `'viewport'` or
`'compatible'`. For calls into Cornerstone itself, use the
[Cornerstone 5.x API map](https://github.com/cornerstonejs/cornerstone3D/blob/v6.0.0-beta.31/packages/docs/docs/migration-guides/6x/for-agents/3-api-map.md).

## Module IDs

| Before | After |
| --- | --- |
| `@ohif/extension-default.sopClassHandlerModule.stack` | `@ohif/extension-default.sopClassHandlerModule.image`, both in `sopClassHandlers` and in `displaySetsToDisplay` |
| `@ohif/extension-measurement-tracking.viewportModule.cornerstone-tracked` | `@ohif/extension-cornerstone.viewportModule.cornerstone`. Keep the tracking extension for its panels. |
| `@ohif/extension-cornerstone-dicom-seg.viewportModule.dicom-seg` | Remove it. The Cornerstone host shows a SEG. Keep the SOP class handler. |
| `@ohif/extension-cornerstone-dicom-rt.viewportModule.dicom-rt` | Remove it, for the same reason. |
| `@ohif/extension-cornerstone-dicom-pmap.viewportModule.dicom-pmap` | Remove it. A parametric map is a layer of the image viewport. |
| `@ohif/extension-cornerstone-dicom-sr.viewportModule.dicom-sr` | The same ID, only for reports without measurements. List both SR handlers in its `displaySetsToDisplay`. |
| `@ohif/extension-default.customizationModule.metadataDisplaySet` | Remove it. The split rules are always on. |
| `@ohif/extension-cornerstone.utilityModule.volumeLoader` | `utilities.getDynamicVolumeInfo` of `@cornerstonejs/core` |
| `getEnabledElement`, `dicomLoaderService` of `@ohif/extension-cornerstone.utilityModule.common` | `getCornerstoneViewport(id)` of `cornerstoneViewportService`, and `derivedDisplaySets.retrievePart10`. `getCornerstoneLibraries` stays. |
| `isNextViewportsEnabled` of `@ohif/extension-cornerstone.utilityModule.tools` | Remove it. The module now also has `getReferenceLineColor`. |
| `@ohif/extension-cornerstone-dicom-sr.utilityModule.tools` | Keep it if you use `toolNames.DICOMSRDisplay`, `toolNames.SRRectangleROI` or `toolNames.SRPoint`. Remove the old `SRToolGroup` setup. |
| `@ohif/seg`, `@ohif/sr` protocols | An image protocol. Open the SEG or SR on it with `grid.open(viewportId, id, { share })`. |

## Hanging protocols

| Before | After |
| --- | --- |
| `viewportType: 'stack'` | `viewportType: 'planar'`. The old value draws a planar viewport without a warning, so search for it. |
| `viewportType: 'volume'` | `viewportType: 'planar'` with an `orientation`. The old value gives no warning either. `'volume3d'` stays. |
| A sync group of type `hydrateseg` | Remove it, or the console logs `Unknown synchronizer type`. A loaded SEG, RTSTRUCT or SR shows in every matching viewport. Open it with `share: 'compatible'` if it should do that before the user loads it. |
| A sync group of type `stackimage` | Use `imageSlice`. |
| `imageLoadStrategy` | Remove it. Set `volumeRetrieveOptions` on the data source. |
| `voi: { custom: 'getPTVOIRange' }` | Omit `voi`. An attribute that nobody registers throws. |
| `colormap: { name, opacity: [...] }` | `colormap: { name, opacityMapping: [...] }`. A constant `opacity` sits beside `colormap` and scales the mapping. |
| Measurements that cross series in one frame of reference | The measurements of a loaded report can cross compatible series by default. To include local drawings, set `display: { scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } } }` in the `viewportOptions` of each viewport. |
| `restoreProtocol` in the options of `setProtocol` | `restoreCachedLayout`, `reset`, `activeStudyUID` |

## Toolbar and tool groups

| Before | After |
| --- | --- |
| `modalityLoadBadge` button with `uiType: 'ohif.modalityLoadBadge'` | `openedBadge` with `uiType: 'ohif.openedBadge'` |
| `evaluate.modalityLoadBadge` | `evaluate.openedBadge` |
| `SRToolGroup` | Remove it, also from `toolGroupIds` and `toolGroupAdditions`. |
| `SRLength`, `SRBidirectional`, `SREllipticalROI`, `SRCircleROI`, `SRArrowAnnotate`, `SRAngle`, `SRCobbAngle`, `SRPlanarFreehandROI` | Remove them. Reported findings draw with the normal tools of the viewport. |
| `getToolConfiguration(groupId, toolName)` of `toolGroupService` | `getToolConfiguration(toolName)` on `toolGroupService.getToolGroup(groupId)`. It returns a copy, so changing it no longer changes the tool. |
| `setToolConfiguration(groupId, toolName, config)` of `toolGroupService` | `setToolConfiguration(toolName, config, true)` on `toolGroupService.getToolGroup(groupId)`. `true` replaces the configuration, as the old method did. Without it the values are merged. |
| The third argument of `addToolsToToolGroup` | `configuration` on each tool entry |
| `volumeId` in the configuration of a fusion tool | `fusionPETMeasurementTargets` from `@ohif/extension-tmtv`, which chooses the measured layer by modality |
| A button listener on `EVENTS.VIEWPORT_NEW_IMAGE_SET` that runs `toggleImageSliceSync` | Remove it. Sync groups belong to the viewport and survive a change of series. |

## Commands

A command that no longer exists logs `Command "name" not found in current context`
and returns `undefined`. Nothing throws, so check hotkeys, toolbar buttons and
workflow steps by name.

| Before | After |
| --- | --- |
| `setDisplaySetsForViewports` | `grid.open`, once for each viewport |
| `hydrateSecondaryDisplaySet`, `hydrateRTSDisplaySet`, `loadSegmentationDisplaySetsForViewport` | `grid.open` when the user opens it, then `loadOpened` when the user chooses **Load** |
| `hydrateStructuredReport` | `openStructuredReport` or `grid.open`, then `loadOpened`. `editStructuredReport` opens and loads in one step. |
| `loadSegmentationsForViewport` | `createLabelmapForViewport` or `createContourForViewport` |
| `loadDisplaySetData` | `displaySetService.load(id)` |
| `getVolumeIdForDisplaySet` | `displaySet.volumeId` |
| `updateStoredPositionPresentation` | `view.initialViewReference` in the options of `grid.open` |
| `updateStoredSegmentationPresentation` | Remove it. The grid keeps the `display` of each viewport. Change it with `grid.update` or `grid.setCollectionAccess`. |
| `triggerCreateAnnotationMemo` | Remove it. Pass `recordHistory: true` to the annotation call, such as `annotation.state.removeAnnotation`. Segment and contour edits [always record a step](./5-panes-and-findings.md#edit-segments-from-your-code). |
| `attachProtocolViewportDataListener` | Remove it. `callbacks.onViewportDataInitialized` runs when every viewport is ready. |
| `setVolumeRenderingQulaity` | `setVolumeRenderingQuality`. The old name had a typo. |
| `updateSegmentationsChartDisplaySet` | `showSegmentationsChart`. Run it after the stage shows its chart viewport. |
| `calculateTMTV`, `getSegmentationCSVReport`, `exportTMTVReportCSV`, `getMatchingPTDisplaySet` | Remove them. The TMTV panel calculates and exports. In your own code use `segmentationService.computeSegmentStatistics` and `utils.csvRow`. |

These commands are new. They work on a saved SEG, RTSTRUCT or SR, as described in
[Open, load and save](./5-panes-and-findings.md#edit-and-save-an-import).

| Command | What it does |
| --- | --- |
| `loadOpened` | The same as the **Load** button, for a SEG, RTSTRUCT or SR |
| `openStructuredReport` | Opens a report, at one of its findings if you pass `findingIndex` |
| `editStructuredReport` | Opens and loads a report, and returns its `collectionId` |
| `saveStructuredReport`, `deleteStructuredReport` | Store or delete a loaded report |

These commands kept their name and changed their contract.

| Command | Change |
| --- | --- |
| `toggleSynchronizer` | Takes `{ type, syncId, viewportIds }`. `type` is `'imageSlice'` or `'voi'`, and `viewports` is gone. |
| `removeSegmentationFromViewport` | `segmentationId` is a segmentation ID and not a display set UID. It affects the given viewport only. |
| `deleteSegmentation` | Asks first when there are unsaved changes, and resolves with whether it deleted anything. A saved SEG or RTSTRUCT stays in the study, and opening its row shows it as stored. |
| `generateSegmentation`, `downloadSegmentation` | Return a promise |
| `interpolateLabelmap` | Resolves with whether it stored something. On a 4D series the result goes to the dimension group where it started. |
| `createStoreFunction` | The function it returns resolves with `{ kind: 'stored', instance }`, or with `{ kind: 'download' }` or `{ kind: 'copyToClipboard' }` for a local export |
| `downloadCSVMeasurementsReport` | Writes no file while a selected [segment bidirectional is outdated](./5-panes-and-findings.md#read-measurements-from-their-source), and tells the user. |
| `storeMeasurements` | Resolves with the same receipt. It can write a whole collection with `collectionId`. |
| `setViewportColormap` | Leaves the opacity alone when you omit it, and has no `immediate` option |
| `jumpToMeasurement` | Takes `{ uid }` and has no `displayMeasurements` option |
| `arrowTextCallback` | Also receives `eventDetails` |
| `toggleSegmentVisibility`, `toggleSegmentationVisibility` | No longer take a `type`. They change the eye in one viewport, the active one unless you pass a `viewportId`. |
| `addSegment`, `deleteSegment`, `toggleSegmentLock` and the label and color commands | Accept a `viewportId` and check whether that viewport may make the change. A refused add, delete or rename returns `false`, and OHIF tells the user why. |
| `setActiveSegmentation` | Accepts a `viewportId`, and the choice lasts when the layout changes |

## Customizations

| Before | After |
| --- | --- |
| `cornerstone.segmentation.autoHydrateViewportTypes` | Remove it. [Ask the owner](./index.md#5-stop-and-ask) what it was for. |
| `measurement.promptHydrateStructuredReport`, `onBeforeSRHydration` | Remove them. `onBeforeSRAddMeasurement` still changes a finding before it shows. |
| `measurement.promptHasDirtyAnnotations`, `viewportNotification.discardDirtyMessage` | Remove them. The viewer asks before unsaved changes are lost. |
| `viewportNotification.hydrateSEGMessage`, `viewportNotification.hydrateRTMessage`, `viewportNotification.hydrateSRMessage` | Remove them. |
| `missingReferenceDisplaySetHandler` | Remove it. It is still accepted and never called. `grid.open` tells the user about a missing reference. |
| `panelSegmentation.jumpToSegmentHighlightAnimationConfig` | `panelSegmentation.segmentHighlight` with `{ enabled, opacity, durationMs, easing }` |
| `enabled` in `useMetadataDisplaySet` | Remove it. |
| A `cornerstone.windowLevelPresets` entry with `window: '0'` | `voiRange: { lower: 0, upper: 7 }` with `requiresSUV: true`. The old entry [does nothing](./5-panes-and-findings.md#update-pet-and-4d-settings). |
| `customOnDropHandler` that sets display sets | `customOnDropHandler` that calls `grid.open`. Return `{ handled: true }` to stop the default open. |
| `studyBrowser.thumbnailDoubleClickCallback` that calls `getViewportsRequireUpdate` | The same customization with `grid.open`. See [the example](./5-panes-and-findings.md#open-and-assign-panes). |

Two customizations are new. `viewportGrid.openRoles` decides how a handler name
opens, and `viewportGrid.isEligible` decides which images it may show on.

## Viewport grid service

| Before | After |
| --- | --- |
| `setDisplaySetsForViewport`, `setDisplaySetsForViewports` | `open(viewportId, id, { layers, view })` chooses the series. `update(viewportId, { view, layers, display })` changes how the viewport shows it. |
| `set(state)` | `restoreLayout(state)` for a saved layout, `setLayout(options)` for a new one, or `update(viewportId, changes)` for one viewport |
| `getActiveViewportOptionByKey(key)` | `getViewportState(getActiveViewportId())?.viewportOptions` |
| `getNumViewportPanes()` | `getState().viewports.size` |
| `getLayoutOptionsFromState(state)` | `getLayoutState()`. Includes the viewports that a one-up hides. |
| `setViewportIsReady`, `publishViewportsReady` | `onViewportReady()` in the host. The grid calls `markViewportReady`. |
| `needsRerendering` in the viewport options | Remove it. Compare the `content` prop instead. |
| A state object that you change in place | `getState()` returns a new object on every change |

`open`, `update`, `get` and `close` are the main calls. `get(viewportId)` returns what the
viewport shows, and its `opened` field names a SEG, RTSTRUCT or SR that is open and not
loaded yet. `close(viewportId)` puts that away and brings back the earlier series.
`isLocked(viewportId)` says whether a viewport is read-only. The names `getState`,
`getViewportState`, `setLayout` and `setActiveViewportId` stay.

`open` shows its own message when it cannot show something. Remove the notification
of the caller, or the user sees two.

## Cornerstone viewport service

| Before | After |
| --- | --- |
| `getViewportInfo(id)` | `grid.get(id)` for what was asked, `getRenderState(id)` for what is on the screen |
| `getViewportOptions(id)` | `grid.getViewportState(id)?.viewportOptions` |
| `getOrientation(id)` | `getCornerstoneViewport(id)?.getViewReference()` |
| `enableViewport`, `disableElement` | `attachElement`, `detachElement`, for a custom Cornerstone host only |
| `determineTargetViewportType` | Remove it. A video, a whole slide or an ECG chooses its own viewport. Everything else is planar unless the protocol asks for `volume3d`. |
| `setViewportData`, `updateViewport`, `setVolumesForViewport` | `grid.open` or `grid.update`. A custom host calls `mount`. |
| `findViewportConvertibleToVolume`, `findViewportShowingVolume`, `findViewportWithMatchingOrientation`, `findUpdateableViewportConfiguration` | `findNavigationCompatibleViewportId`. It takes the active viewport ID and a Cornerstone view reference, and no measurement metadata. |
| Event `VIEWPORT_VOLUMES_CHANGED` | `VIEWPORT_DATA_CHANGED` |
| `viewportData` and `viewportInfo` in an event | `{ viewportId, displaySetIds, sourceDisplaySetId, displaySets, viewport }` |

The event `RENDER_STATE_CHANGED` is new. It reports when the request of a viewport is
made, committed, rendered, failed or cancelled. A custom Cornerstone host calls
`attachElement`, `mount(viewportId, { content, displaySets, viewportOptions, displaySetOptions })`
and `detachElement`.

`retryMount(viewportId)` runs a failed request again, and loads a video that stopped again.
`retryImages(viewportId)` loads the images that are missing from a viewport that did mount.
See [Missing images](./5-panes-and-findings.md#missing-images).

## Cornerstone cache service

`cornerstoneCacheService` is gone. It never cached images. It prepared stack or volume
data for a viewport. Cornerstone's `cache` holds the images, before and after. One
viewport now draws stacks and volumes, so nothing has to be prepared.

| Before | After |
| --- | --- |
| `createViewportData(displaySets, viewportOptions, dataSource, initialImageIndex)`, and `setViewportData` with its result | `grid.open(viewportId, id, { layers, view })`. `view.initialImageIdIndex` replaces the last argument. |
| The load of a SEG, RTSTRUCT or parametric map inside `createViewportData` | `grid.open` loads it. For data that no viewport shows, use `displaySetService.load(id)`. |
| `invalidateViewportData(viewportData, id, dataSource, displaySetService)` | `displaySetService.notifyDisplaySetUpdated(id, 'reload')` |
| `stackImageIds`, `volumeImageIds` | `imageIds` and `volumeId` of the display set |
| `getCacheSize()` | `cache.getCacheSize()` of `@cornerstonejs/core` |
| `getCacheFreeSpace()` | `cache.getBytesAvailable()` of `@cornerstonejs/core` |

## Display set service

| Before | After |
| --- | --- |
| `getDisplaySetCache()` | `getActiveDisplaySets()`, `getDisplaySetsBy(predicate)`, `getDisplaySetByUID(id)`. Treat the list as read-only. |
| `_addDisplaySetsToCache(sets)` | `addDisplaySets(...sets)` |
| `setDisplaySetMetadataInvalidated(id, invalidateData)` | `notifyDisplaySetUpdated(id, change)`. `change` is `'metadata'`, `'pixels'`, `'remount'` or `'reload'`. |
| Event `DISPLAY_SET_SERIES_METADATA_INVALIDATED` | `DISPLAY_SET_UPDATED` with `{ displaySetInstanceUID, change }` |
| `getDisplaySetForSOPInstanceUID` | The same name, but it returns `undefined` when several display sets hold the instance |
| `displaySet.load({ headers })` | `displaySetService.load(id, { signal, onProgress })`. The data source adds the headers. |

## Display set fields

| Before | After |
| --- | --- |
| `classes.ImageSet` | A plain object |
| `imageSet.uid` | `displaySet.displaySetInstanceUID` |
| `setAttribute`, `setAttributes`, `getAttribute` | Typed fields |
| `imageSet.sort`, `imageSet.sortBy` | `utils.sortImageInstances([...displaySet.instances], options)` |
| `isHydrated`, `isRehydratable` | Remove them. `grid.get(viewportId)?.opened` names what is open in a viewport and not loaded yet. |
| `getThumbnailSrc(imageId)` | `getThumbnailSrc({ signal, getImageSrc })` |
| `videoUrl`, `getVideoUrl` | Remove them. The video handler gives the URL to Cornerstone. |

## Segmentation service

| Before | After |
| --- | --- |
| `addOrUpdateSegmentation` | `createLabelmapForDisplaySet`, `createContourForDisplaySet`. Edit through the service methods or Cornerstone state functions. |
| `timePointScope` | `dimensionGroupScope`, which is `'all'` or `'each'` |
| `convertStackToVolumeViewport`, `attemptStackToVolumeConversion`, `handleVolumeViewport` | Remove them. |
| `getRepresentationsForSegmentation(id)` | `getViewportIdsWithSegmentation(id)`, `getSegmentationRepresentations(viewportId)` |
| `getPresentation(viewportId)` | `grid.get(viewportId)?.display` |
| `clearSegmentationRepresentations` | `removeRepresentationsFromViewport(viewportId)`, or `grid.setCollectionAccess(viewportId, id, 'hide')` for one saved SEG or RTSTRUCT. The data stays. It stays out of that viewport until you add it again. |
| `config` in `addSegmentationRepresentation` | `setStyle(specifier, style)` |
| `resetToGlobalStyle`, `hasCustomStyles` | `segmentation.get(id).display.resetStyle()` of `@cornerstonejs/tools` |
| `jumpToSegmentCenter`, `jumpToSegmentNext`, `highlightSegment` | `jumpToSegment(id, index, { viewportId, direction, highlight })`. The positional alpha, highlight flag, length and easing are now `opacity`, `enabled`, `durationMs` and `easing` of `highlight`. |
| `getSegmentationGroupStats`, `setSegmentationGroupStats` | `computeSegmentStatistics(id, index, viewportId)` |
| Events `SEGMENTATION_LOADING_COMPLETE`, `SEGMENT_LOADING_COMPLETE` | `onProgress` of `displaySetService.load`, or `grid.getLoadState(viewportId)` |
| Code that adds a labelmap layer for segment 256 or for an overlap | Remove it. Cornerstone adds the layer. Read `segmentBindings` [after the edit](./5-panes-and-findings.md#edit-segments-from-your-code). |
| Your own record of the active segmentation of each viewport | `setActiveSegmentation(viewportId, id)`. The name is the same, and the grid remembers the choice after a layout change. |

`getSaveState(id)` returns `{ dirty, saved }` for any segmentation, and `SAVE_STATE_CHANGED`
reports a change. Code that stores a segmentation itself calls `beginSave(id)` and then
[`confirm`](./5-panes-and-findings.md#rules-for-your-own-storage-code).

## Measurement service

| Before | After |
| --- | --- |
| `addMapping(source, annotationType, matchingCriteria, toAnnotationSchema, toMeasurementSchema)` | `addMapping(source, toolName, toMeasurement)`. The old call throws. |
| `getIsMeasurementDeletedIndividually()`, `setIsMeasurementDeletedIndividually(value)` | Remove them. Use `servicesManager.hasUnsavedChanges()`, or `isDirty` of one measurement. |
| `addRawMeasurement`, `annotationToMeasurement` | Add the annotation to Cornerstone. The service reads it through its mapping. |
| `addMeasurementSchemaKeys` | Remove it. A mapping can return any field. |
| `getAnnotation(source, type, uid)` | `annotation.get(uid)` of `@cornerstonejs/tools` |
| Event `INTERNAL_MEASUREMENT_UPDATED` | `MEASUREMENT_UPDATED` |
| `updateColorMeasurement` | `changeMeasurementColor` command, or `annotation.get(uid).display.setStyle` |
| `update(uid, measurement, notYetUpdatedAtSource)` | `update(uid, { label, finding, findingSites })`. Returns `false` when the edit is refused. |
| `toMeasurementSchema(eventDetail)` | `toMeasurement({ annotation })`, the third argument of `addMapping`. Called on every read, so keep it free of side effects. |
| A measurement object that you keep and change | `getMeasurement(uid)` when you need it. Each read returns a new object. |

## Hanging protocol service

| Before | After |
| --- | --- |
| `registerImageLoadStrategy`, `runImageLoadStrategy`, `hasCustomImageLoadStrategy` | Remove them. |
| Event `CUSTOM_IMAGE_LOAD_PERFORMED` | Remove it. |
| Event `NEW_LAYOUT` | `LAYOUT_CHANGED` of the grid. For a stage, use `PROTOCOL_CHANGED`, and `PROTOCOL_RESTORED` when a saved layout comes back. |
| `getMissingViewport(protocolId, stageIdx, options)` | Remove it. `grid.resizeLayout({ numRows, numCols })` fills the new viewports by itself. |
| `setProtocol(id)` | Restores the last stage and layout on return unless you pass `{ reset: true }`. An unknown protocol ID now throws. |

`toggleProtocol(id, stageIndex)`, `changeStage(1)` and `changeStage(-1)` are new. They
remember the stage and the series that the user chose.

## Other services

| Before | After |
| --- | --- |
| `destroy()` of the tool group, sync group, segmentation and Cornerstone viewport services in `onModeExit` | Remove them. The services end their own state on exit. |
| `uiDialogService.hideAll()`, `uiModalService.hide()` in `onModeExit` | Remove them, for the same reason. |
| `measurementService.clearMeasurements()` in `onModeEnter` | Remove it. Nothing survives the previous mode. |
| `addViewportToSyncGroup`, `removeViewportFromSyncGroup` of `syncGroupService` | The same calls. The change now lasts when the layout changes. `grid.update(viewportId, { syncGroups })` sets the whole list. |
| `isImageSliceSyncronizer` of `syncGroupService` | `getSynchronizerType(synchronizer)` |
| `options.servicesManager` in a custom synchronizer | Capture `servicesManager` when you register the factory. OHIF no longer supplies it in the options. |
| `unRegisterSpatialRegistration` of `syncGroupService` | Remove it. Cornerstone releases the registration. |
| `getAnnotationsForSeries` of `microscopyService` | `getAnnotationsForDisplaySet(displaySetId)` |
| `addViewer(viewer, viewportId, container, study, series)` of `microscopyService` | `addViewer(viewer, viewportId, container, displaySet)` |
| `setServiceImplementation(...)` of a UI service | The same call, which now returns a release function. Return it from your effect. |

## Stores, hooks and exports

| Before | After |
| --- | --- |
| `useToggleOneUpViewportGridStore` | `grid.toggleOneUp()` |
| `useViewportsByPositionStore`, `useViewportGridStore` | `grid.resizeLayout`, `grid.captureLayout`, `grid.restoreLayout` |
| `useDisplaySetSelectorStore`, `useHangingProtocolStageIndexStore`, `useToggleHangingProtocolStore` | `hangingProtocolService.setProtocol`, `toggleProtocol`, `changeStage` |
| `useSegmentationPresentationStore`, `useSelectedSegmentationsForViewportStore` | `grid.get(viewportId)?.display`, and `segmentationService.setActiveSegmentation` to choose the one to edit |
| `useSynchronizersStore` | Remove it. The grid remembers the sync groups of each viewport. |
| `useViewportDisplaySets(id, options)` | `useViewportDisplaySets(id)`. Returns `viewport`, `viewportDisplaySets`, `backgroundDisplaySet` and `foregroundDisplaySets`. |
| `overlayDisplaySets`, `potentialOverlayDisplaySets` and similar results | `useViewportSegmentations`, `grid.getOpenRole`, `grid.isEligible` |
| `getViewportAdapter`, `isNextViewport`, `getViewportFocalPoint`, `isVolumeRenderingViewport` | The live viewport, tested with `viewport.type` |
| `getEnabledElement`, `setEnabledElement` of `@ohif/extension-cornerstone` | `getCornerstoneViewport(id)` of `cornerstoneViewportService`. `getEnabledElement` of `@cornerstonejs/core` stays. |
| `utils.promptHydrationDialog`, `utils.isReferenceViewable` of `@ohif/extension-cornerstone` | Remove them. |
| `VolumeLighting`, `VolumeShade`, `VolumeShift`, `VolumeRenderingQuality`, `getHydrationViewportTypeForModality`, `NEXT_FUSION_PT_OPACITY`, `NEXT_OVERLAY_OPACITY` of `@ohif/extension-cornerstone` | Remove them. They are no longer exported. |
| `hydrateStructuredReport`, `createReferencedImageDisplaySet`, `srProtocol` of `@ohif/extension-cornerstone-dicom-sr` | `parseMeasurementReport`, or the SR commands |
| `segmentation` of `@ohif/mode-basic` | `dicomSeg`. Neither it nor `dicomRT` and `dicomPmap` has a `viewport` any more. |
| `WrappedPanelStudyBrowser` | `PanelStudyBrowser` |

## Types

| Before | After |
| --- | --- |
| `import type { Button } from '@ohif/core/types'` | `Types.Button` from `@ohif/core` |
| `PublicViewportOptions` | `AppTypes.ViewportGrid.GridViewportOptions` |
| Props of a viewport component | `AppTypes.ViewportGrid.HostProps` |
| `DisplaySetSeriesMetadataInvalidatedEvent` | `AppTypes.DisplaySetUpdate` |

`AppTypes.ViewportGrid` also has the new types `ViewportContent`, `ViewportLayer`,
`ViewportView`, `ViewportDisplay`, `ViewportScope`, `LoadState`, `OpenOptions`,
`UpdateOptions` and `OpenResult`. For a custom Cornerstone host, `Types` of
`@ohif/extension-cornerstone` has `ViewportMountInput`, `ViewportRenderState` and
`RenderStateChangedEvent`.

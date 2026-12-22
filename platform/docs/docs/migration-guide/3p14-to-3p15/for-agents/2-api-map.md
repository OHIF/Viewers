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

`grid` stands for `viewportGridService`, and `share` takes `'pane'` or
`'compatible'`. For calls into Cornerstone itself, use the
[Cornerstone 5.x API map](https://github.com/cornerstonejs/cornerstone3D/blob/ba5b5eac93fe235c1791f69636d754750724eb30/packages/docs/docs/migration-guides/6x/for-agents/3-api-map.md).

## Module IDs

| Before | After |
| --- | --- |
| `@ohif/extension-default.sopClassHandlerModule.stack` | `@ohif/extension-default.sopClassHandlerModule.image`, both in `sopClassHandlers` and in `displaySetsToDisplay` |
| `@ohif/extension-measurement-tracking.viewportModule.cornerstone-tracked` | `@ohif/extension-cornerstone.viewportModule.cornerstone`. Keep the tracking extension for its panels. |
| `@ohif/extension-cornerstone-dicom-seg.viewportModule.dicom-seg` | Remove it. The Cornerstone host shows a SEG. Keep the SOP class handler. |
| `@ohif/extension-cornerstone-dicom-rt.viewportModule.dicom-rt` | Remove it, for the same reason. |
| `@ohif/extension-cornerstone-dicom-pmap.viewportModule.dicom-pmap` | Remove it. A parametric map is a layer of the image pane. |
| `@ohif/extension-cornerstone-dicom-sr.viewportModule.dicom-sr` | The same ID, only for reports without measurements. List both SR handlers in its `displaySetsToDisplay`. |
| `@ohif/extension-default.customizationModule.metadataDisplaySet` | Remove it. The split rules are always on. |
| `@ohif/extension-cornerstone.utilityModule.volumeLoader` | `utilities.getDynamicVolumeInfo` of `@cornerstonejs/core` |
| `getEnabledElement`, `dicomLoaderService` of `@ohif/extension-cornerstone.utilityModule.common` | `getCornerstoneViewport(id)` of `cornerstoneViewportService`, and `derivedDisplaySets.retrievePart10`. `getCornerstoneLibraries` stays. |
| `isNextViewportsEnabled` of `@ohif/extension-cornerstone.utilityModule.tools` | Remove it. The module now also has `getReferenceLineColor`. |
| `@ohif/extension-cornerstone-dicom-sr.utilityModule.tools` | Keep it if you use `toolNames.DICOMSRDisplay`, `toolNames.SRRectangleROI` or `toolNames.SRPoint`. Remove the old `SRToolGroup` setup. |
| `@ohif/seg`, `@ohif/sr` protocols | An image protocol. Open the finding on it with `grid.open(viewportId, id, { share })`. |

## Hanging protocols

| Before | After |
| --- | --- |
| `viewportType: 'stack'` | `viewportType: 'planar'`. The old value draws a planar pane without a warning, so search for it. |
| `viewportType: 'volume'` | `viewportType: 'planar'` with an `orientation`. The old value gives no warning either. `'volume3d'` stays. |
| A sync group of type `hydrateseg` | Remove it, or the console logs `Unknown synchronizer type`. Open findings with `share: 'compatible'` if they should follow. |
| A sync group of type `stackimage` | Use `imageSlice`. |
| `imageLoadStrategy` | Remove it. Set `volumeRetrieveOptions` on the data source. |
| `voi: { custom: 'getPTVOIRange' }` | Omit `voi`. An attribute that nobody registers throws. |
| `colormap: { name, opacity: [...] }` | `colormap: { name, opacityMapping: [...] }`. A constant `opacity` sits beside `colormap` and scales the mapping. |
| Measurements that cross series in one frame of reference | Loaded findings can cross compatible series by default. To include local drawings, set `display: { scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } } }` in each pane's `viewportOptions`. |
| `restoreProtocol` in the options of `setProtocol` | `restoreCachedLayout`, `reset`, `activeStudyUID` |

## Toolbar and tool groups

| Before | After |
| --- | --- |
| `modalityLoadBadge` button with `uiType: 'ohif.modalityLoadBadge'` | `findingsBadge` with `uiType: 'ohif.findingsBadge'` |
| `evaluate.modalityLoadBadge` | `evaluate.findingsBadge` |
| `SRToolGroup` | Remove it, also from `toolGroupIds` and `toolGroupAdditions`. |
| `SRLength`, `SRBidirectional`, `SREllipticalROI`, `SRCircleROI`, `SRArrowAnnotate`, `SRAngle`, `SRCobbAngle`, `SRPlanarFreehandROI` | Remove them. Reported findings draw with the normal tools of the pane. |
| `getToolConfiguration(groupId, toolName)` of `toolGroupService` | `getToolConfiguration(toolName)` on `toolGroupService.getToolGroup(groupId)`. It returns a copy, so changing it no longer changes the tool. |
| `setToolConfiguration(groupId, toolName, config)` of `toolGroupService` | `setToolConfiguration(toolName, config, true)` on `toolGroupService.getToolGroup(groupId)`. `true` replaces the configuration, as the old method did. Without it the values are merged. |
| The third argument of `addToolsToToolGroup` | `configuration` on each tool entry |
| `volumeId` in the configuration of a fusion tool | `fusionPETMeasurementTargets` from `@ohif/extension-tmtv`, which chooses the measured layer by modality |
| A button listener on `EVENTS.VIEWPORT_NEW_IMAGE_SET` that runs `toggleImageSliceSync` | Remove it. Sync groups belong to the pane and survive a change of series. |

## Commands

A command that no longer exists logs `Command "name" not found in current context`
and returns `undefined`. Nothing throws, so check hotkeys, toolbar buttons and
workflow steps by name.

| Before | After |
| --- | --- |
| `setDisplaySetsForViewports` | `grid.open` or `grid.setAssignments` |
| `hydrateSecondaryDisplaySet`, `hydrateRTSDisplaySet`, `loadSegmentationDisplaySetsForViewport` | `grid.open` to review, then `loadFindings` to keep the findings. Use `editCopy` for an explicit revision. |
| `hydrateStructuredReport` | `openStructuredReport` to review, then `loadFindings` to keep the findings. Use `editStructuredReport` for an explicit revision. |
| `loadSegmentationsForViewport` | `createLabelmapForViewport` or `createContourForViewport` |
| `loadDisplaySetData` | `displaySetService.load(id)` |
| `getVolumeIdForDisplaySet` | `displaySet.volumeId` |
| `updateStoredPositionPresentation` | `view.initialViewReference` in the assignment |
| `updateStoredSegmentationPresentation` | `display.collections` in the assignment |
| `triggerCreateAnnotationMemo` | Remove it. Pass `recordHistory: true` to the Cornerstone edit. |
| `attachProtocolViewportDataListener` | Remove it. `callbacks.onViewportDataInitialized` runs when every pane is ready. |
| `setVolumeRenderingQulaity` | `setVolumeRenderingQuality`. The old name had a typo. |
| `updateSegmentationsChartDisplaySet` | `showSegmentationsChart`. Run it after the stage shows its chart pane. |
| `calculateTMTV`, `getSegmentationCSVReport`, `exportTMTVReportCSV`, `getMatchingPTDisplaySet` | Remove them. The TMTV panel calculates and exports. In your own code use `segmentationService.computeSegmentStatistics` and `utils.csvRow`. |

These commands kept their name and changed their contract.

| Command | Change |
| --- | --- |
| `toggleSynchronizer` | Takes `{ type, syncId, viewportIds }`. `type` is `'imageSlice'` or `'voi'`, and `viewports` is gone. |
| `removeSegmentationFromViewport` | `segmentationId` is a segmentation ID and not a display set UID. It affects the given pane only. |
| `deleteSegmentation` | An imported SEG or RTSTRUCT leaves the pane and stays in the study |
| `generateSegmentation`, `downloadSegmentation` | Return a promise |
| `createStoreFunction` | The function it returns resolves with `{ kind: 'stored', instance }`, or with `{ kind: 'download' }` or `{ kind: 'copyToClipboard' }` for a local export |
| `storeMeasurements` | Resolves with the same receipt. It can write a whole collection with `collectionId`. |
| `setViewportColormap` | Leaves the opacity alone when you omit it, and has no `immediate` option |
| `jumpToMeasurement` | Takes `{ uid }` and has no `displayMeasurements` option |
| `arrowTextCallback` | Also receives `eventDetails` |
| `toggleSegmentVisibility`, `toggleSegmentationVisibility` | No longer take a `type`. They change the eye in one pane, the active one unless you pass a `viewportId`. |
| `addSegment`, `deleteSegment`, `toggleSegmentLock`, `setActiveSegmentation` and the label and color commands | Accept a `viewportId` and check whether that pane may make the change |

## Customizations

| Before | After |
| --- | --- |
| `cornerstone.segmentation.autoHydrateViewportTypes` | Remove it. [Ask the owner](./index.md#5-stop-and-ask) what it was for. |
| `measurement.promptHydrateStructuredReport`, `onBeforeSRHydration` | Remove them. `onBeforeSRAddMeasurement` still changes a finding before it shows. |
| `measurement.promptHasDirtyAnnotations`, `viewportNotification.discardDirtyMessage` | Remove them. The viewer asks before it discards unsaved revisions. |
| `viewportNotification.hydrateSEGMessage`, `viewportNotification.hydrateRTMessage`, `viewportNotification.hydrateSRMessage` | Remove them. |
| `missingReferenceDisplaySetHandler` | Remove it. It is still accepted and never called. The pane itself reports a missing reference. |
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
| `setDisplaySetsForViewport`, `setDisplaySetsForViewports` | `open(viewportId, id, { share })` for a choice of the user, `setAssignments([...])` for a known layout |
| `set(state)` | `restoreLayout(state)` or `setLayout(options)` |
| `getNumViewportPanes()` | `getState().viewports.size` |
| `getLayoutOptionsFromState(state)` | `getLayoutState()`. Includes the panes that a one-up hides. |
| `setViewportIsReady`, `publishViewportsReady` | `onViewportReady()` in the host. The grid calls `markViewportReady`. |
| `needsRerendering` in the viewport options | Remove it. Compare the assignment instead. |
| A state object that you change in place | `getState()` returns a new object on every change |

`getReview(viewportId)` returns the ID of the display set under review.
`closeReview(viewportId)` restores the previous series. `keepReview(viewportId)`
keeps the findings read-only. For the **Load** button's behavior, run
[`loadFindings` with the viewport ID](./5-panes-and-findings.md#edit-and-save-an-import).

## Cornerstone viewport service

| Before | After |
| --- | --- |
| `getViewportInfo(id)` | `grid.getAssignment(id)` for what was asked, `getViewportState(id)` for what is shown |
| `getViewportOptions(id)` | `grid.getViewportState(id)?.viewportOptions` |
| `getOrientation(id)` | `getCornerstoneViewport(id)?.getViewReference()` |
| `enableViewport`, `disableElement` | `attachElement`, `detachElement`, for a custom Cornerstone host only |
| `determineTargetViewportType` | Remove it. A video, a whole slide or an ECG chooses its own viewport. Everything else is planar unless the protocol asks for `volume3d`. |
| `setViewportData`, `updateViewport`, `setVolumesForViewport` | `grid.setAssignments`. A custom host calls `setViewportAssignment`. |
| `findViewportConvertibleToVolume`, `findViewportShowingVolume`, `findViewportWithMatchingOrientation`, `findUpdateableViewportConfiguration` | `findNavigationCompatibleViewportId`. It takes the active viewport ID and a Cornerstone view reference, and no measurement metadata. |
| Event `VIEWPORT_VOLUMES_CHANGED` | `VIEWPORT_DATA_CHANGED` |
| `viewportData` and `viewportInfo` in an event | `{ viewportId, displaySetIds, sourceDisplaySetId, displaySets, viewport }` |
| `cornerstoneCacheService` | `displaySetService.load(id)` and pane assignments. The service is gone. |

The event `VIEWPORT_STATE_CHANGED` is new. It reports when the request of a pane is
made, committed, rendered, failed or cancelled.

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
| `isHydrated`, `isRehydratable` | Remove them. Visibility belongs to the pane. |
| `getThumbnailSrc(imageId)` | `getThumbnailSrc({ signal, getImageSrc })` |
| `videoUrl`, `getVideoUrl` | Remove them. The video handler gives the URL to Cornerstone. |

## Segmentation service

| Before | After |
| --- | --- |
| `addOrUpdateSegmentation` | `createLabelmapForDisplaySet`, `createContourForDisplaySet`. Edit through the service methods or Cornerstone state functions. |
| `timePointScope` | `dimensionGroupScope`, which is `'all'` or `'each'` |
| `convertStackToVolumeViewport`, `attemptStackToVolumeConversion`, `handleVolumeViewport` | Remove them. |
| `getRepresentationsForSegmentation(id)` | `getViewportIdsWithSegmentation(id)`, `getSegmentationRepresentations(viewportId)` |
| `getPresentation(viewportId)` | `grid.getAssignment(viewportId)?.display` |
| `clearSegmentationRepresentations` | `removeRepresentationsFromViewport(viewportId)`, or `grid.setCollectionAccess(viewportId, collectionId, 'hide')` for one import. The data stays. The findings stay out of that pane until you add them again. |
| `config` in `addSegmentationRepresentation` | `setStyle(specifier, style)` |
| `resetToGlobalStyle`, `hasCustomStyles` | `segmentation.get(id).display.resetStyle()` of `@cornerstonejs/tools` |
| `jumpToSegmentCenter`, `jumpToSegmentNext`, `highlightSegment` | `jumpToSegment(id, index, { viewportId, direction, highlight })`. The positional alpha, highlight flag, length and easing are now `opacity`, `enabled`, `durationMs` and `easing` of `highlight`. |
| `getSegmentationGroupStats`, `setSegmentationGroupStats` | `computeSegmentStatistics(id, index, viewportId)` |
| Events `SEGMENTATION_LOADING_COMPLETE`, `SEGMENT_LOADING_COMPLETE` | `onProgress` of `displaySetService.load`, or `grid.getPaneLoadState(viewportId)` |

## Measurement service

| Before | After |
| --- | --- |
| `addRawMeasurement`, `annotationToMeasurement` | Add the annotation to Cornerstone. The service reads it through its mapping. |
| `addMeasurementSchemaKeys` | Remove it. A mapping can return any field. |
| `getAnnotation(source, type, uid)` | `annotation.get(uid)` of `@cornerstonejs/tools` |
| Event `INTERNAL_MEASUREMENT_UPDATED` | `MEASUREMENT_UPDATED` |
| `updateColorMeasurement` | `changeMeasurementColor` command, or `annotation.get(uid).display.setStyle` |
| `update(uid, measurement, notYetUpdatedAtSource)` | `update(uid, { label, finding, findingSites })`. Returns `false` when the edit is refused. |
| `toMeasurementSchema(eventDetail)` | `toMeasurementSchema({ annotation })`. Called on every read, so keep it free of side effects. |
| A measurement object that you keep and change | `getMeasurement(uid)` when you need it. Each read returns a new object. |

## Hanging protocol service

| Before | After |
| --- | --- |
| `registerImageLoadStrategy`, `runImageLoadStrategy`, `hasCustomImageLoadStrategy` | Remove them. |
| Event `CUSTOM_IMAGE_LOAD_PERFORMED` | Remove it. |
| Event `NEW_LAYOUT` | `LAYOUT_CHANGED` of the grid. For a stage, use `PROTOCOL_CHANGED`, and `PROTOCOL_RESTORED` when a saved layout comes back. |
| `getMissingViewport(protocolId, stageIdx, options)` | `createViewportMatcher()` with `grid.resizeLayout` |
| `setProtocol(id)` | Restores the last stage and layout on return unless you pass `{ reset: true }`. An unknown protocol ID now throws. |

`toggleProtocol(id, stageIndex)`, `changeStage(1)` and `changeStage(-1)` are new. They
remember the stage and the series that the reader chose.

## Other services

| Before | After |
| --- | --- |
| `destroy()` of the tool group, sync group, segmentation and Cornerstone viewport services in `onModeExit` | Remove them. The services end their own state on exit. |
| `uiDialogService.hideAll()`, `uiModalService.hide()` in `onModeExit` | Remove them, for the same reason. |
| `measurementService.clearMeasurements()` in `onModeEnter` | Remove it. Nothing survives the previous mode. |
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
| `useSegmentationPresentationStore`, `useSelectedSegmentationsForViewportStore` | `display` in the pane assignment |
| `useSynchronizersStore` | `syncGroups` in the viewport options |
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

`AppTypes.ViewportGrid` also has the new types `PaneAssignment`, `PaneDisplay`,
`OpenOptions` and `OpenResult`.

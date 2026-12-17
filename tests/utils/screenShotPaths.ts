/**
 * Paths to the screenshots of the tests.
 */
const screenShotPaths = {
  arrowAnnotate: {
    arrowAnnotateDisplayedCorrectly0: 'arrowAnnotateDisplayedCorrectly0.png',
    arrowAnnotateDisplayedCorrectly1: 'arrowAnnotateDisplayedCorrectly1.png',
    arrowAnnotateDisplayedCorrectly2: 'arrowAnnotateDisplayedCorrectly2.png',
  },
  angle: {
    angleDisplayedCorrectly: 'angleDisplayedCorrectly.png',
  },
  bidirectional: {
    bidirectionalDisplayedCorrectly: 'bidirectionalDisplayedCorrectly.png',
  },
  circle: {
    circleDisplayedCorrectly: 'circleDisplayedCorrectly.png',
  },
  cobbangle: {
    cobbangleDisplayedCorrectly: 'cobbangleDisplayedCorrectly.png',
  },
  contextMenu: {
    preContextMenuNearBottomEdge: 'preContextMenuNearBottomEdge.png',
    contextMenuNearBottomEdgeNotClipped: 'contextMenuNearBottomEdgeNotClipped.png',
  },
  ellipse: {
    ellipseDisplayedCorrectly: 'ellipseDisplayedCorrectly.png',
  },
  freehandContourSegmentation: {
    disjointContoursSeparate: 'disjointContoursSeparate.png',
    overlappingContoursMerged: 'overlappingContoursMerged.png',
    overlappingContourCarvedOut: 'overlappingContourCarvedOut.png',
    contourWithHole: 'contourWithHole.png',
    overlappingContoursNotMergedAcrossSegments: 'overlappingContoursNotMergedAcrossSegments.png',
    overlappingContourNotCarvedAcrossSegments: 'overlappingContourNotCarvedAcrossSegments.png',
  },
  labelMapSegLocking: {
    globalLockedSegPreEdit: 'lockedSegPreEdit.png',
    globalLockedSegPostEdit: 'lockedSegPostEdit.png',
    globalUnlockedSegPreEdit: 'unlockedSegPreEdit.png',
    globalUnlockedSegPostEdit: 'unlockedSegPostEdit.png',
  },
  labelMapSegmentationColorChange: {
    colorBeforeChange: 'labelMapSegmentationColor-beforeChange.png',
    colorAfterChange: 'labelMapSegmentationColor-afterChange.png',
    colorBeforeCancel: 'labelMapSegmentationColor-beforeCancel.png',
    colorAfterCancel: 'labelMapSegmentationColor-afterCancel.png',
  },
  length: {
    lengthDisplayedCorrectly: 'lengthDisplayedCorrectly.png',
  },
  livewire: {
    livewireDisplayedCorrectly: 'livewireDisplayedCorrectly.png',
  },
  livewireContourSegmentation: {
    overlappingContoursMerged: 'overlappingContoursMerged.png',
    contourWithHole: 'contourWithHole.png',
    differentSegmentsContoursSeparate: 'differentSegmentsContoursSeparate.png',
    overlappingContourNotCarvedAcrossSegments: 'overlappingContourNotCarvedAcrossSegments.png',
  },
  mpr: {
    mprDisplayedCorrectly: 'mprDisplayedCorrectly.png',
  },
  mpr2: {
    mprDisplayedCorrectly: 'mprDisplayedCorrectly.png',
    mprDisplayedCorrectlyZoomed: 'mprDisplayedCorrectlyZoomed.png',
  },
  threeDFourUp: {
    threeDFourUpDisplayedCorrectly: 'threeDFourUpDisplayedCorrectly.png',
  },
  threeDMain: {
    threeDMainDisplayedCorrectly: 'threeDMainDisplayedCorrectly.png',
  },
  threeDPrimary: {
    threeDPrimaryDisplayedCorrectly: 'threeDPrimaryDisplayedCorrectly.png',
  },
  threeDOnly: {
    threeDOnlyDisplayedCorrectly: 'threeDOnlyDisplayedCorrectly.png',
  },
  axialPrimary: {
    axialPrimaryDisplayedCorrectly: 'axialPrimaryDisplayedCorrectly.png',
  },
  probe: {
    probeDisplayedCorrectly: 'probeDisplayedCorrectly.png',
  },
  rectangle: {
    rectangleDisplayedCorrectly: 'rectangleDisplayedCorrectly.png',
  },
  scoord3dProbe: {
    scoord3dProbeDisplayedCorrectly: 'scoord3dProbeDisplayedCorrectly.png',
    scoord3dProbePreHydration: 'scoord3dProbePreHydration.png',
    scoord3dProbePostHydration: 'scoord3dProbePostHydration.png',
    scoord3dProbeJumpToMeasurement: 'scoord3dProbeJumpToMeasurement.png',
  },
  scoordRectangle: {
    scoordRectangleDisplayedCorrectly: 'scoordRectangleDisplayedCorrectly.png',
    scoordRectanglePreHydration: 'scoordRectanglePreHydration.png',
    scoordRectanglePostHydration: 'scoordRectanglePostHydration.png',
    scoordRectangleJumpToMeasurement: 'scoordRectangleJumpToMeasurement.png',
  },
  spline: {
    splineDisplayedCorrectly: 'splineDisplayedCorrectly.png',
  },
  splineContourSegmentation: {
    contourPersistedAfterNavigation: 'contourPersistedAfterNavigation.png',
    disjointContoursSeparate: 'disjointContoursSeparate.png',
    overlappingContoursMerged: 'overlappingContoursMerged.png',
    overlappingContourCarvedOut: 'overlappingContourCarvedOut.png',
    contourWithHole: 'contourWithHole.png',
    overlappingContoursNotMergedAcrossSegments: 'overlappingContoursNotMergedAcrossSegments.png',
    overlappingContourNotCarvedAcrossSegments: 'overlappingContourNotCarvedAcrossSegments.png',
  },
  dicomTagBrowser: {
    dicomTagBrowserDisplayedCorrectly: 'dicomTagBrowserDisplayedCorrectly.png',
    scrollBarRenderedProperly: 'scrollBarRenderedProperly.png',
  },
  rotateRight: {
    rotateRightDisplayedCorrectly: 'rotateRightDisplayedCorrectly.png',
  },
  invert: {
    invertDisplayedCorrectly: 'invertDisplayedCorrectly.png',
  },
  flipHorizontal: {
    flipHorizontalDisplayedCorrectly: 'flipHorizontalDisplayedCorrectly.png',
  },
  reset: {
    resetDisplayedCorrectly: 'resetDisplayedCorrectly.png',
  },
  zoomIn: {
    magnifyViewportDisplayedCorrectly: 'magnifyViewportDisplayedCorrectly.png',
  },
  rtDataOverlayForUnreferencedDisplaySetNoHydration: {
    overlayFirstImage: 'overlayFirstImage.png',
    overlayMiddleImage: 'overlayMiddleImage.png',
  },
  rtDataOverlayNoHydrationThenMPR: {
    rtDataOverlayNoHydrationPreMPR: 'rtDataOverlayNoHydrationPreMpr.png',
    rtDataOverlayNoHydrationPostMPR: 'rtDataOverlayNoHydrationPostMpr.png',
  },
  rtHydrationFromMPR: {
    mprBeforeRT: 'mprBeforeRT.png',
    mprAfterRT: 'mprAfterRT.png',
    mprAfterRTHydrated: 'mprAfterRTHydrated.png',
    mprAfterRTHydratedAfterLayoutChange: 'mprAfterRTHydratedAfterLayoutChange.png',
  },
  rtHydrationThenMPR: {
    rtPostHydration: 'rtPostHydration.png',
    rtPostHydrationMPRAxialPrimary: 'rtPostHydrationMPRAxialPrimary.png',
  },
  rtNoHydrationThenMPR: {
    rtNoHydrationPreMPR: 'rtNoHydrationPreMpr.png',
    rtNoHydrationPostMPR: 'rtNoHydrationPostMpr.png',
  },
  rtNonHydratedDelete: {
    viewportAfterDelete: 'viewportAfterDelete.png',
  },
  srHydration: {
    srPostHydration: 'srPostHydration.png',
    srPreHydration: 'srPreHydration.png',
    srJumpToMeasurement: 'srJumpToMeasurement.png',
  },
  segAcrossViewportTypes: {
    stackBeforeMPR: 'segAcrossViewportTypes-stackBeforeMPR.png',
    mprFromStack: 'segAcrossViewportTypes-mprFromStack.png',
    oneUpAfterMPR: 'segAcrossViewportTypes-oneUpAfterMPR.png',
    mprAfter3D: 'segAcrossViewportTypes-mprAfter3D.png',
    stackAfterColorChange: 'segAcrossViewportTypes-stackAfterColorChange.png',
    mprAfterColorChange: 'segAcrossViewportTypes-mprAfterColorChange.png',
  },
  segLayoutRenderPersistence: {
    oneUpWithContour: 'segLayoutRenderPersistence-oneUpWithContour.png',
    twoByTwoFromOneUp: 'segLayoutRenderPersistence-twoByTwoFromOneUp.png',
    leftPaneAfterColorChange: 'segLayoutRenderPersistence-leftPaneAfterColorChange.png',
    t2PaneWithLabelmap: 'segLayoutRenderPersistence-t2PaneWithLabelmap.png',
    adcPaneWithStroke: 'segLayoutRenderPersistence-adcPaneWithStroke.png',
  },
  segMPRDisplay: {
    mprAfterHydration: 'segMPRDisplay-mprAfterHydration.png',
    axialScrolled: 'segMPRDisplay-axialScrolled.png',
    sagittalScrolled: 'segMPRDisplay-sagittalScrolled.png',
    coronalScrolled: 'segMPRDisplay-coronalScrolled.png',
  },
  segHydration: {
    segPostHydration: 'segPostHydration.png',
    segPreHydration: 'segPreHydration.png',
    segJumpToSegment: 'segJumpToSegment.png',
  },
  segHydrationDeleteAndReload: {
    viewportAfterSecondHydration: 'viewportAfterSecondHydration.png',
    viewportAfterSecondDelete: 'viewportAfterSecondDelete.png',
  },
  segHydrationThenMPR: {
    segPostHydration: 'segPostHydration.png',
    segPostHydrationMPRAxialPrimary: 'segPostHydrationMPRAxialPrimary.png',
  },
  segHydrationFromMPR: {
    mprBeforeSEG: 'mprBeforeSEG.png',
    mprAfterSEG: 'mprAfterSEG.png',
    mprAfterSegHydrated: 'mprAfterSegHydrated.png',
    mprAfterSegHydratedAfterLayoutChange: 'mprAfterSegHydratedAfterLayoutChange.png',
  },
  segHydrationFrom3DFourUp: {
    threeDFourUpBeforeSEG: 'threeDFourUpBeforeSEG.png',
    threeDFourUpAfterSEG: 'threeDFourUpAfterSEG.png',
    threeDFourUpAfterSegHydrated: 'threeDFourUpAfterSegHydrated.png',
  },
  segHydrationAfterLayoutSwitchTo3By2: {
    afterSEGHydrated: 'afterSEGHydrated.png',
    backTo3DFourUp: 'backTo3DFourUp.png',
  },
  segNoHydrationThenMPR: {
    segNoHydrationPreMPR: 'segNoHydrationPreMpr.png',
    segNoHydrationPostMPR: 'segNoHydrationPostMpr.png',
  },
  segDataOverlayForUnreferencedDisplaySetNoHydration: {
    overlayFirstImage: 'overlayFirstImage.png',
    overlayMiddleImage: 'overlayMiddleImage.png',
  },
  segDataOverlayNoHydrationThenMPR: {
    segDataOverlayNoHydrationPreMPR: 'segDataOverlayNoHydrationPreMpr.png',
    segDataOverlayNoHydrationPostMPR: 'segDataOverlayNoHydrationPostMpr.png',
  },
  segDrawingToolsResizing: {
    brushTool: 'brushTool.png',
    eraserTool: 'eraserTool.png',
  },
  thresholdRange: {
    expandedRangePaint: 'expandedRangePaint.png',
  },
  mprThenRTOverlayNoHydration: {
    mprPreRTOverlayNoHydration: 'mprPreRTOverlayNoHydration.png',
    mprPostRTOverlayNoHydration: 'mprPostRTOverlayNoHydration.png',
  },
  mprThenSEGOverlayNoHydration: {
    mprPreSEGOverlayNoHydration: 'mprPreSEGOverlayNoHydration.png',
    mprPostSEGOverlayNoHydration: 'mprPostSEGOverlayNoHydration.png',
  },
  rtHydration: {
    rtPostHydration: 'rtPostHydration.png',
    rtPreHydration: 'rtPreHydration.png',
    rtJumpToStructure: 'rtJumpToStructure.png',
  },
  rtHydration2: {
    rtPostHydration: 'rtPostHydration.png',
    rtPreHydration: 'rtPreHydration.png',
  },
  rtHydrationDisableConfirmation: {
    firstLoadPostHydration: 'firstLoadPostHydration.png',
    viewportAfterFirstDelete: 'viewportAfterFirstDelete.png',
    secondLoadPostHydration: 'secondLoadPostHydration.png',
    viewportAfterSecondDelete: 'viewportAfterSecondDelete.png',
  },
  tmtvRendering: {
    tmtvDisplayedCorrectly: 'tmtvDisplayedCorrectly.png',
  },
  jumpToMeasurementMPR: {
    initialDraw: 'jumpToMeasurementMPR-initialDraw.png',
    scrollAway: 'jumpToMeasurementMPR-scrollAway.png',
    jumpToMeasurementStack: 'jumpToMeasurementMPR-jumpToMeasurementStack.png',
    goToMPR: 'jumpToMeasurementMPR-goToMPR.png',
    jumpInMPR: 'jumpToMeasurementMPR-jumpInMPR.png',
    changeSeriesInMPR: 'jumpToMeasurementMPR-changeSeriesInMPR.png',
    jumpToMeasurementAfterSeriesChange:
      'jumpToMeasurementMPR-jumpToMeasurementAfterSeriesChange.png',
  },
  dataOverlayMenu: {
    overlayMenuWithSegmentationSelected: 'overlayMenuWithSegmentationSelected.png',
    overlayMenuWith2d_tta_nnU_Net_SegmentationSelected:
      'overlayMenuWith2d_tta_nnU_Net_SegmentationSelected.png',
    overlayMenuWithSegmentationOverlaysRemoved: 'overlayMenuWithSegmentationOverlaysRemoved.png',
    overlay2d_tta_nnU_Net_Segmentation: 'overlay2d_tta_nnU_Net_Segmentation.png',
    overlaySegmentation: 'overlaySegmentation.png',
    noOverlay: 'noOverlay.png',
  },
  multipleSegmentationDataOverlays: {
    overlaysDisplayed: 'overlaysDisplayed.png',
    overlaySEGsAndRTDisplayed: 'overlaySEGsAndRTDisplayed.png',
  },
  overlappingSegmentationRendering: {
    overlappingSegmentsDisplayed: 'overlappingSegmentsDisplayed.png',
  },
  contourSmoothOperation: {
    smoothEdgesThresholdResult: 'smoothEdgesThresholdResult.png',
    removePointsBigSphereResult: 'removePointsBigSphereResult.png',
  },
  contourCombineOperations: {
    subtractBigSphereMinusSmallSphereResult: 'subtractBigSphereMinusSmallSphereResult.png',
    intersectBigSphereSmallSphereResult: 'intersectBigSphereSmallSphereResult.png',
    mergeBigSphereSmallSphereResult: 'mergeBigSphereSmallSphereResult.png',
  },
  workList: {
    scrollBarRenderedProperly: 'scrollBarRenderedProperly.png',
  },
  wsi: {
    wsiDisplayedCorrectly: 'wsiDisplayedCorrectly.png',
  },
};

export { screenShotPaths };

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
  rtEditCopyKeepsTheView: {
    beforeCopy: 'rtEditCopyKeepsTheView-beforeCopy.png',
    editingCopy: 'rtEditCopyKeepsTheView-editingCopy.png',
  },
  rtOpensReadOnlyContours: {
    openedReadOnly: 'rtOpensReadOnlyContours-openedReadOnly.png',
    jumpToStructure: 'rtOpensReadOnlyContours-jumpToStructure.png',
  },
  rtOverlayMenuAddsReadOnlyContours: {
    beforeMPR: 'rtOverlayMenuAddsReadOnlyContours-beforeMPR.png',
    afterMPR: 'rtOverlayMenuAddsReadOnlyContours-afterMPR.png',
    beforeOverlay: 'rtOverlayMenuAddsReadOnlyContours-beforeOverlay.png',
    overlayFirstImage: 'rtOverlayMenuAddsReadOnlyContours-overlayFirstImage.png',
    overlayMiddleImage: 'rtOverlayMenuAddsReadOnlyContours-overlayMiddleImage.png',
  },
  rtReadOnlyAcrossLayouts: {
    mprBeforeRT: 'rtReadOnlyAcrossLayouts-mprBeforeRT.png',
    beforeMPR: 'rtReadOnlyAcrossLayouts-beforeMPR.png',
  },
  rtRemoveFromViewportThenReopen: {
    opened: 'rtRemoveFromViewportThenReopen-opened.png',
    removed: 'rtRemoveFromViewportThenReopen-removed.png',
    reopened: 'rtRemoveFromViewportThenReopen-reopened.png',
    removedAgain: 'rtRemoveFromViewportThenReopen-removedAgain.png',
  },
  segOpensReadOnly: {
    zoomedReadOnly: 'segOpensReadOnly-zoomedReadOnly.png',
    openedReadOnly: 'segOpensReadOnly-openedReadOnly.png',
  },
  segOverlayMenuAddsReadOnlyFindings: {
    beforeMPR: 'segOverlayMenuAddsReadOnlyFindings-beforeMPR.png',
    beforeOverlay: 'segOverlayMenuAddsReadOnlyFindings-beforeOverlay.png',
  },
  segReadOnlyAcrossLayouts: {
    beforeMPR: 'segReadOnlyAcrossLayouts-beforeMPR.png',
    mprBeforeSEG: 'segReadOnlyAcrossLayouts-mprBeforeSEG.png',
  },
  segReadOnlyIn3DFourUp: {
    beforeSEG: 'segReadOnlyIn3DFourUp-beforeSEG.png',
  },
  segRemoveFromViewportThenReopen: {
    reopened: 'segRemoveFromViewportThenReopen-reopened.png',
    removedAgain: 'segRemoveFromViewportThenReopen-removedAgain.png',
  },
  srReviewAndEdit: {
    openedReadOnly: 'srReviewAndEdit-openedReadOnly.png',
    editingCopy: 'srReviewAndEdit-editingCopy.png',
    jumpToMeasurement: 'srReviewAndEdit-jumpToMeasurement.png',
  },
  scoordRectangle: {
    editingCopy: 'scoordRectangle-editingCopy.png',
    openedReadOnly: 'scoordRectangle-openedReadOnly.png',
    jumpToMeasurement: 'scoordRectangle-jumpToMeasurement.png',
  },
  segAcrossViewportTypes: {
    acquisitionBeforeMPR: 'segAcrossViewportTypes-acquisitionBeforeMPR.png',
    oneUpAfterMPR: 'segAcrossViewportTypes-oneUpAfterMPR.png',
    acquisitionAfterColorChange: 'segAcrossViewportTypes-acquisitionAfterColorChange.png',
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
  segDrawingToolsResizing: {
    brushTool: 'brushTool.png',
    eraserTool: 'eraserTool.png',
  },
  thresholdRange: {
    expandedRangePaint: 'expandedRangePaint.png',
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

import { visitStudy, visitStudyOptions } from './visitStudy';
import { addOHIFConfiguration, addOHIFGlobalCustomizations } from './OHIFConfiguration';
import { checkForScreenshot } from './checkForScreenshot';
import { checkForGridScreenshot } from './checkForGridScreenshot';
import { checkForViewportScreenshot } from './checkForViewportScreenshot';
import { screenShotPaths } from './screenShotPaths';
import {
  simulateClicksOnElement,
  simulateDoubleClickOnElement,
  simulateNormalizedClickOnElement,
  simulateNormalizedClicksOnElement,
  simulateNormalizedDoubleClickOnElement,
} from './simulateClicksOnElement';
import {
  simulateNormalizedDragOnElement,
  simulateNormalizedPathDragOnElement,
} from './simulateDragOnElement';
import { reduce3DViewportSize } from './reduce3DviewportSize';
import { getMousePosition, initializeMousePositionTracker, type MouseButton } from './mouseUtils';
import { getSUV } from './getSUV';
import { getTMTVModalityUnit } from './getTMTVModalityUnit';
import { getAnnotationStats } from './getAnnotationStats';
import { getSegmentStats } from './getSegmentStats';
import { roundNumbers } from './roundNumbers';
import {
  expectAnnotationLabelText,
  expectAnnotationStatsText,
  measurementTextFormatters,
} from './expectAnnotationText';
import { clearAllAnnotations } from './clearAllAnnotations';
import { drawFreehandContour } from './drawFreehandContour';
import { scrollVolumeViewport } from './scrollVolumeViewport';
import { attemptAction } from './attemptAction';
import { addLengthMeasurement } from './addLengthMeasurement';
import { getSvgAttribute } from './getSvgAttribute';
import { countSvgPathPoints } from './countSvgPathPoints';
import { getViewportCanvasStats } from './getViewportCanvasStats';
import { navigateWithViewportArrow } from './navigateWithViewportArrow';
import { contourShowOnlyNthSegment } from './contourShowOnlyNthSegment';
import { visitStudyAndHydrate } from './visitStudyAndHydrate';
import { forceViewportFidelity } from './forceViewportFidelity';
import { test, expect } from './fixture';
import { press, withKeyHeld } from './keyboardUtils';
import { subscribeToMeasurementAdded } from './subscribeToMeasurement';
import {
  waitForAnyViewportNeedsRender,
  waitForViewportsRendered,
  waitForViewportRenderCycle,
  waitForRenderCycleForAction,
  waitForPaintToSettle,
} from './waitForViewportsRendered';
import { waitForViewportNotBlank } from './waitForViewportNotBlank';
import { waitForAnnotationCompleted } from './waitForAnnotationCompleted';
import { readWhenSettled } from './readWhenSettled';
import {
  expectNoUncaughtErrors,
  recordUncaughtErrors,
  stopRecordingUncaughtErrors,
  type UncaughtErrorRecorder,
} from './uncaughtErrors';

export {
  visitStudy,
  visitStudyOptions,
  addOHIFConfiguration,
  addOHIFGlobalCustomizations,
  checkForScreenshot,
  checkForGridScreenshot,
  checkForViewportScreenshot,
  screenShotPaths,
  simulateClicksOnElement,
  simulateDoubleClickOnElement,
  simulateNormalizedClickOnElement,
  simulateNormalizedClicksOnElement,
  simulateNormalizedDoubleClickOnElement,
  simulateNormalizedDragOnElement,
  simulateNormalizedPathDragOnElement,
  reduce3DViewportSize,
  getMousePosition,
  initializeMousePositionTracker,
  type MouseButton,
  getSUV,
  getTMTVModalityUnit,
  getAnnotationStats,
  getSegmentStats,
  roundNumbers,
  expectAnnotationLabelText,
  expectAnnotationStatsText,
  measurementTextFormatters,
  clearAllAnnotations,
  drawFreehandContour,
  scrollVolumeViewport,
  attemptAction,
  addLengthMeasurement,
  subscribeToMeasurementAdded,
  getSvgAttribute,
  countSvgPathPoints,
  getViewportCanvasStats,
  navigateWithViewportArrow,
  contourShowOnlyNthSegment,
  visitStudyAndHydrate,
  forceViewportFidelity,
  waitForAnyViewportNeedsRender,
  waitForViewportsRendered,
  waitForViewportRenderCycle,
  waitForRenderCycleForAction,
  waitForPaintToSettle,
  waitForViewportNotBlank,
  waitForAnnotationCompleted,
  readWhenSettled,
  expectNoUncaughtErrors,
  recordUncaughtErrors,
  stopRecordingUncaughtErrors,
  type UncaughtErrorRecorder,
  press,
  withKeyHeld,
  test,
  expect,
};

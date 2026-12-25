import {
  AdvancedMagnifyTool,
  CrosshairsTool,
  OrientationControllerTool,
  PlanarFreehandContourSegmentationTool,
  ReferenceLinesTool,
} from '@cornerstonejs/tools';
import { LabelmapSlicePropagationTool, MarkerLabelmapTool } from '@cornerstonejs/ai';
import isMeasurementTool from './isMeasurementTool';

it.each([
  CrosshairsTool.toolName,
  LabelmapSlicePropagationTool.toolName,
  MarkerLabelmapTool.toolName,
  ReferenceLinesTool.toolName,
  AdvancedMagnifyTool.toolName,
  PlanarFreehandContourSegmentationTool.toolName,
  OrientationControllerTool.toolName,
])('excludes %s and its tool group aliases without changing the Cornerstone class', toolName => {
  expect(toolName).toBeTruthy();
  expect(isMeasurementTool(toolName)).toBe(false);
  expect(isMeasurementTool('alias', Object.freeze({ toolName }))).toBe(false);
});

it('allows findings and respects a custom tool opt-out', () => {
  expect(isMeasurementTool('Length')).toBe(true);
  expect(isMeasurementTool('Custom')).toBe(true);
  expect(isMeasurementTool('Custom', { isAnnotation: false })).toBe(false);
});

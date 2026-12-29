import {
  AdvancedMagnifyTool,
  CrosshairsTool,
  OrientationControllerTool,
  PlanarFreehandContourSegmentationTool,
  ReferenceLinesTool,
} from '@cornerstonejs/tools';
import { LabelmapSlicePropagationTool, MarkerLabelmapTool } from '@cornerstonejs/ai';

// These tools draw guides and editing handles using Cornerstone's annotation
// rendering path. OHIF must not present those records as findings.
const guides = new Set([
  CrosshairsTool.toolName,
  LabelmapSlicePropagationTool.toolName,
  MarkerLabelmapTool.toolName,
  ReferenceLinesTool.toolName,
  AdvancedMagnifyTool.toolName,
  PlanarFreehandContourSegmentationTool.toolName,
  OrientationControllerTool.toolName,
]);

/** Registered aliases use their parent tool's name. Custom tools can opt out. */
export default function isMeasurementTool(name: string, Tool?: object): boolean {
  if (
    !name ||
    guides.has(name) ||
    (Tool && 'isAnnotation' in Tool && Tool.isAnnotation === false)
  ) {
    return false;
  }
  const parent = Tool && 'toolName' in Tool ? Tool.toolName : undefined;
  return typeof parent !== 'string' || !guides.has(parent);
}

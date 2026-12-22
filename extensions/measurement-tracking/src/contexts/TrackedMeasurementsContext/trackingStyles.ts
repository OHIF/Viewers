import { context } from '@cornerstonejs/tools';

/** How the measurements of a series that is not tracked are drawn: dashed. */
export const UNTRACKED_STYLE = Object.freeze({ lineDash: '4,4' });

const EVERY_TOOL = { toolName: '*' } as const;
const REFERENCE_LINES = { toolName: 'ReferenceLines' } as const;

type Viewport = Parameters<typeof context.forViewport>[0] & { render?: () => void };

/**
 * Draws the measurements of a pane solid when it shows a tracked series, and
 * dashed when it does not. A tracked pane draws its reference lines dashed,
 * so they do not read as measurements.
 */
export function applyTrackingStyle(viewport: Viewport, isTracked: boolean): void {
  const view = context.forViewport(viewport);
  if (isTracked) {
    view.resetDefaultStyle(EVERY_TOOL, 'lineDash');
    view.setDefaultStyle(REFERENCE_LINES, UNTRACKED_STYLE);
  } else {
    view.resetDefaultStyle(REFERENCE_LINES, 'lineDash');
    view.setDefaultStyle(EVERY_TOOL, UNTRACKED_STYLE);
  }
  viewport.render?.();
}

/** Whether the series a pane draws is tracked. */
export function isPaneTracked(
  servicesManager: AppTypes.ServicesManager,
  viewportId: string,
  trackedSeries: string[]
): boolean {
  const { viewportGridService, displaySetService } = servicesManager.services;
  const source = viewportGridService.getAssignment(viewportId)?.source;
  const displaySet = source ? displaySetService.getDisplaySetByUID(source) : undefined;
  return !!displaySet && trackedSeries.includes(displaySet.SeriesInstanceUID);
}

/** Styles every pane of the grid that has a Cornerstone viewport. */
export function applyTrackingStyles(
  servicesManager: AppTypes.ServicesManager,
  trackedSeries: string[]
): void {
  const { viewportGridService, cornerstoneViewportService } = servicesManager.services;
  for (const viewportId of viewportGridService.getState().viewports.keys()) {
    const viewport = cornerstoneViewportService?.getCornerstoneViewport(viewportId);
    if (viewport) {
      applyTrackingStyle(viewport, isPaneTracked(servicesManager, viewportId, trackedSeries));
    }
  }
}

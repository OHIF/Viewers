import { Enums } from '@cornerstonejs/core';
import toolNames from './tools/toolNames';
import {
  findStructuredReportSession,
  getStructuredReportSession,
} from './structuredReport/sessions';

const subscriptions = new WeakMap<object, () => void>();

/** Add the report-only graphics to the actual planar groups of the mode.
 * Modes may create more groups when a hanging protocol changes. */
function installReportTools(
  { toolGroupService, cornerstoneViewportService }: AppTypes.Services,
  viewportId: string
) {
  if (
    cornerstoneViewportService.getCornerstoneViewport(viewportId)?.type !==
    Enums.ViewportType.PLANAR
  ) {
    return;
  }
  const group = toolGroupService.getToolGroupForViewport(viewportId);
  if (!group) {
    return;
  }
  for (const name of Object.values(toolNames)) {
    if (group.hasTool(name)) {
      continue;
    }
    group.addTool(name);
    if (name === toolNames.DICOMSRDisplay) {
      group.setToolEnabled(name);
    } else {
      group.setToolPassive(name);
    }
  }
}

/** A route starts: reports load their findings for this route only. */
export default function onModeEnter({ servicesManager, extensionManager }: withAppTypes) {
  getStructuredReportSession(servicesManager, extensionManager).start();
  const { toolGroupService, cornerstoneViewportService } = servicesManager.services;
  subscriptions.get(servicesManager)?.();
  for (const viewportId of cornerstoneViewportService.getViewportIds()) {
    installReportTools(servicesManager.services, viewportId);
  }
  const { unsubscribe } = toolGroupService.subscribe(
    toolGroupService.EVENTS.VIEWPORT_ADDED,
    ({ viewportId }) => installReportTools(servicesManager.services, viewportId)
  );
  subscriptions.set(servicesManager, unsubscribe);
}

/** A route ends: the findings of the reports it loaded leave the annotation store. */
export function onModeExit({ servicesManager }: withAppTypes) {
  subscriptions.get(servicesManager)?.();
  subscriptions.delete(servicesManager);
  findStructuredReportSession(servicesManager)?.end();
}

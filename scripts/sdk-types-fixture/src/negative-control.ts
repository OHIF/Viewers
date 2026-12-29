// The negative control of the SDK consumer type check. Each line that ends with
// `// error TS<code>` must give that error, and the check fails on any other
// error. A package whose types fell back to any gives no error here, and fails.
import { utils } from '@ohif/core';
import { roiSpec } from '@ohif/extension-cornerstone';
import { utils as uiUtils } from '@ohif/ui-next';
import i18n from '@ohif/i18n';
import { utils as defaultUtils } from '@ohif/extension-default';

export function negativeControl(servicesManager: AppTypes.ServicesManager, viewportId: string) {
  const { cornerstoneViewportService, customizationService } = servicesManager.services;
  const { displaySetService } = servicesManager.services;
  const legacy: AppTypes.DisplaySetLoadOptions = { headers: {} }; // error TS2353
  displaySetService.notifyDisplaySetUpdated('id', true); // error TS2345
  const rules = customizationService.getCustomization('useMetadataDisplaySet');
  const order: number[] = rules.displaySetRuleOrder; // error TS2322
  cornerstoneViewportService.notAMethod(viewportId); // error TS2339
  const state = cornerstoneViewportService.getRenderState(viewportId);
  const status: number = state.status; // error TS2322
  const host: AppTypes.ViewportGrid.HostProps['viewportId'] = 42; // error TS2322
  const wrongPlane: AppTypes.ViewportGrid.ViewportView = { orientation: 123 }; // error TS2322
  const wrongImage: AppTypes.ViewportGrid.ViewportView = { initialViewReference: { referencedImageId: 1 } }; // error TS2322
  const wrongAccess: AppTypes.ViewportGrid.ViewportDisplay = { collections: { original: 'modify' } }; // error TS2322
  const wrongScope: AppTypes.ViewportGrid.ViewportScope = { annotation: { dimensionGroup: false } }; // error TS2322
  const wrongLayer: AppTypes.ViewportGrid.ViewportLayer = { displaySetId: 'pt', appearance: { opacity: 'high' } }; // error TS2322
  utils.notAUtility(); // error TS2339
  roiSpec(42); // error TS2554
  uiUtils.notAUtility(); // error TS2339
  i18n.notAFunction(); // error TS2339
  i18n.addLocales(42); // error TS2345
  const language: number = i18n.currentLanguage().value; // error TS2322
  defaultUtils.notAUtility(); // error TS2339
  return { status, host };
}

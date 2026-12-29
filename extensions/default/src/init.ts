import type { Types } from '@ohif/core';
import { DicomMetadataStore, HotkeysManager } from '@ohif/core';
import { ActiveThemeProvider } from '@ohif/ui-next';

import { updateScalingModules } from './scalingModules';
import { registerHangingProtocolAttributes } from './hangingprotocols';

/**
 *
 * @param {Object} servicesManager
 * @param {Object} configuration
 */
export default function init({
  servicesManager,
  hotkeysManager,
  serviceProvidersManager,
  appConfig,
}: Types.Extensions.ExtensionParams): void {
  const hasThemeModule =
    Array.isArray(appConfig.customizationService) &&
    appConfig.customizationService.some(
      ref => typeof ref === 'string' && ref.includes('customizationModule.theme')
    );

  if (hasThemeModule) {
    serviceProvidersManager.registerProvider('activeTheme', ActiveThemeProvider);
  }
  const { toolbarService, cineService } = servicesManager.services;

  toolbarService.registerEventForToolbarUpdate(cineService, [
    cineService.EVENTS.CINE_STATE_CHANGED,
  ]);

  toolbarService.registerEventForToolbarUpdate(hotkeysManager, [
    HotkeysManager.EVENTS.HOTKEY_PRESSED,
  ]);

  DicomMetadataStore.subscribe(DicomMetadataStore.EVENTS.INSTANCES_ADDED, updateScalingModules);

  // If the metadata for PET has changed by the user (e.g. manually changing the PatientWeight)
  // we need to recalculate the SUV Scaling Factors
  DicomMetadataStore.subscribe(DicomMetadataStore.EVENTS.SERIES_UPDATED, updateScalingModules);

  // Adds extra custom attributes for use by hanging protocols
  registerHangingProtocolAttributes({ servicesManager });
}

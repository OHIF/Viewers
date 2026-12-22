import { MeasurementService, ServicesManager } from '@ohif/core';
import init from './init';

jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));

/** The exit guard asks every registered service, in every mode. */
it('lets the viewer ask for unsaved changes of a loaded report', () => {
  const servicesManager = new ServicesManager({} as never);
  servicesManager.registerServices([MeasurementService.REGISTRATION]);
  init({ servicesManager, extensionManager: {} } as never);
  const { structuredReportService: reports } = servicesManager.services;

  expect(servicesManager.hasUnsavedChanges()).toBe(false);
  jest.spyOn(reports, 'hasUnsavedChanges').mockReturnValue(true);
  expect(servicesManager.hasUnsavedChanges()).toBe(true);
});

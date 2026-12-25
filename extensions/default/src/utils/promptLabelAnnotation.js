import { callInputDialogAutoComplete } from './callInputDialog';

export default async function promptLabelAnnotation({ servicesManager }, _ctx, evt) {
  const { measurementService, customizationService, toolGroupService, uiDialogService } =
    servicesManager.services;
  const { viewportId, StudyInstanceUID, SeriesInstanceUID, measurementId, toolName } = evt;
  const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);
  const measurement = measurementService.getMeasurement(measurementId);
  if (
    measurement &&
    !measurement.isReadOnly &&
    !toolGroup?.getToolConfiguration(toolName)?.getTextCallback
  ) {
    const label = await callInputDialogAutoComplete({
      measurement: { label: measurement.label },
      uiDialogService,
      labelConfig: customizationService.getCustomization('measurementLabels'),
      renderContent: customizationService.getCustomization('ui.labellingComponent'),
    });
    if (typeof label === 'string') {
      measurementService.update(measurementId, { label });
    }
  }
  return { StudyInstanceUID, SeriesInstanceUID, viewportId };
}

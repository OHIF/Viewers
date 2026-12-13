import { callInputDialogAutoComplete } from './callInputDialog';

async function promptLabelAnnotation({ servicesManager }, ctx, evt) {
  const { measurementService, customizationService, toolGroupService, uiDialogService } =
    servicesManager.services;
  const { viewportId, StudyInstanceUID, SeriesInstanceUID, measurementId, toolName } = evt;
  const next = { StudyInstanceUID, SeriesInstanceUID, viewportId };
  const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);
  if (toolGroup?.getToolConfiguration(toolName)?.getTextCallback) return next;

  const measurement = measurementService.getMeasurement(measurementId);
  if (!measurement || !measurementService.canChange(measurementId)) return next;
  const label = await callInputDialogAutoComplete({
    measurement,
    uiDialogService,
    labelConfig: customizationService.getCustomization('measurementLabels'),
    renderContent: customizationService.getCustomization('ui.labellingComponent'),
  });
  if (
    label != null &&
    measurementService.getMeasurement(measurementId) === measurement &&
    measurementService.canChange(measurementId)
  ) {
    measurementService.update(measurementId, { ...measurement, label }, true);
  }
  return next;
}

export default promptLabelAnnotation;

import { hasUnsavedDrawings, trackedEditableFilter } from './structuredReports';

/**
 * A prompt that can drop the tracked drawings reads `isDirty` to offer a save
 * first. The drawings answer when the prompt asks: a flag kept by the machine
 * would miss an undo, which restores the tracked series before their drawings.
 */
const withUnsavedDrawings = ({ measurementService }, ctx) => ({
  ...ctx,
  get isDirty() {
    return hasUnsavedDrawings(measurementService, ctx);
  },
});

const promptBeginTrackingWrapper = ({ servicesManager, extensionManager }, ctx, evt) => {
  const { customizationService } = servicesManager.services;
  const promptBeginTracking = customizationService.getCustomization(
    'measurement.promptBeginTracking'
  );
  return promptBeginTracking({ servicesManager, extensionManager }, ctx, evt);
};

const promptTrackNewSeriesWrapper = ({ servicesManager, extensionManager }, ctx, evt) => {
  const { customizationService } = servicesManager.services;
  const promptTrackNewSeries = customizationService.getCustomization(
    'measurement.promptTrackNewSeries'
  );
  return promptTrackNewSeries(
    { servicesManager, extensionManager },
    withUnsavedDrawings(servicesManager.services, ctx),
    evt
  );
};

const promptTrackNewStudyWrapper = ({ servicesManager, extensionManager }, ctx, evt) => {
  const { customizationService } = servicesManager.services;
  const promptTrackNewStudy = customizationService.getCustomization(
    'measurement.promptTrackNewStudy'
  );
  return promptTrackNewStudy(
    { servicesManager, extensionManager },
    withUnsavedDrawings(servicesManager.services, ctx),
    evt
  );
};

const promptLabelAnnotationWrapper = ({ servicesManager }, ctx, evt) => {
  const { customizationService } = servicesManager.services;
  const promptLabelAnnotation = customizationService.getCustomization(
    'measurement.promptLabelAnnotation'
  );
  return promptLabelAnnotation({ servicesManager }, ctx, evt);
};

/**
 * Saves the tracked report. What it saves is the editable measurements of the
 * tracked study and series: a report open for review is read-only and is not
 * saved again.
 */
const promptSaveReportWrapper = (
  { servicesManager, commandsManager, extensionManager },
  ctx,
  evt
) => {
  const { customizationService } = servicesManager.services;
  const promptSaveReport = customizationService.getCustomization('measurement.promptSaveReport');
  return promptSaveReport(
    { servicesManager, commandsManager, extensionManager },
    { ...ctx, measurementFilter: ctx.measurementFilter ?? trackedEditableFilter(ctx) },
    evt
  );
};

export {
  promptBeginTrackingWrapper,
  promptTrackNewSeriesWrapper,
  promptTrackNewStudyWrapper,
  promptLabelAnnotationWrapper,
  promptSaveReportWrapper,
};

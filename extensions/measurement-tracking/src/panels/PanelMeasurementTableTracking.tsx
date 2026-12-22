import React from 'react';
import { useSystem } from '@ohif/core';
import {
  getReportTarget,
  getDisplayedReportFilter,
  trackedEditableFilter,
  isDrawing,
} from '../contexts/TrackedMeasurementsContext/structuredReports';
import { AccordionTrigger, MeasurementTable, ScrollArea, useViewportGrid } from '@ohif/ui-next';
import {
  StudyMeasurements,
  StudySummaryFromMetadata,
  AccordionGroup,
  StudyMeasurementsActions,
  MeasurementsOrAdditionalFindings,
  useMeasurements,
} from '@ohif/extension-cornerstone';

import { useTrackedMeasurements } from '../getContextModule';
import { UntrackSeriesModal } from './PanelStudyBrowserTracking/untrackSeriesModal';

const EmptyComponent = () => (
  <div data-cy="trackedMeasurements-panel">
    <MeasurementTable
      title="Measurements"
      isExpanded={false}
    >
      <MeasurementTable.Body />
    </MeasurementTable>
  </div>
);

const TrackingHeader = ({ actions, ...props }) => (
  <AccordionTrigger
    asChild={true}
    className="px-0"
  >
    <div data-cy="TrackingHeader">
      <StudySummaryFromMetadata
        {...props}
        actions={actions}
      />
    </div>
  </AccordionTrigger>
);

/**
 * The tracked drawings, while the viewport edits a report. Saving or deleting the
 * report leaves them alone, so they have a table of their own below it. Their row
 * numbers continue those of the report.
 */
const MeasurementsOutsideReport = ({ drawings, firstIndex }) => {
  const { commandsManager } = useSystem();
  const onAction = (_event, command, uid) =>
    commandsManager.run(command, { uid, annotationUID: uid, displayMeasurements: drawings });

  return (
    <MeasurementTable
      title="Measurements not in this report"
      data={drawings}
      onAction={onAction}
    >
      <div className="space-y-px">
        {drawings.map((item, index) => (
          <MeasurementTable.Row
            key={item.uid}
            item={item}
            index={firstIndex + index}
          />
        ))}
      </div>
    </MeasurementTable>
  );
};

function PanelMeasurementTableTracking(props) {
  const [viewportGrid] = useViewportGrid();
  const { servicesManager, commandsManager } = useSystem();
  const { measurementService, uiModalService } = servicesManager.services;

  const [trackedMeasurements, sendTrackedMeasurementsEvent] = useTrackedMeasurements();
  const { trackedStudy, trackedSeries } = trackedMeasurements.context;
  const pane = viewportGrid.viewports.get(viewportGrid.activeViewportId)?.assignment;
  const report = getReportTarget(servicesManager, pane);
  const opened =
    pane?.opened && servicesManager.services.displaySetService.getDisplaySetByUID(pane.opened);
  // A report that was added to what the viewport shows leaves its drawings editable.
  const review = opened?.isImagingMeasurementReport && pane.display?.editing === false;
  const trackedFilter = trackedStudy
    ? trackedEditableFilter({ trackedStudy, trackedSeries })
    : undefined;
  // What the panel saves and deletes. The findings of a stored report are only listed.
  const editableFilter = report?.filter ?? trackedFilter ?? isDrawing;
  const isDisplayedReport = getDisplayedReportFilter(servicesManager.services, pane);
  const measurementFilter = review
    ? measurement => measurement.collectionId === pane.opened
    : measurement => editableFilter(measurement) || isDisplayedReport(measurement);

  // Read the service once. Keep the separate drawings out of all report actions.
  const outsideReport = report && trackedFilter;
  const rows = useMeasurements({
    measurementFilter: outsideReport
      ? measurement => measurementFilter(measurement) || outsideReport(measurement)
      : measurementFilter,
  });
  const items = outsideReport ? rows.filter(measurementFilter) : rows;
  const drawings = outsideReport ? rows.filter(outsideReport) : [];

  const onDelete = () => {
    if (report) {
      commandsManager.runCommand('deleteStructuredReport', { displaySetInstanceUID: report.id });
      return;
    }
    if (review) {
      return;
    }
    const onConfirm = () =>
      sendTrackedMeasurementsEvent('UNTRACK_ALL', { trackedStudy, trackedSeries });
    if (measurementService.getMeasurements(editableFilter).length > 0) {
      uiModalService.show({
        title: 'Untrack Study',
        content: UntrackSeriesModal,
        contentProps: {
          onConfirm,
          message: 'Are you sure you want to untrack study and delete all measurements?',
        },
      });
    } else {
      onConfirm();
    }
  };

  const actions = {
    // Other panes can list the loaded report without owning its bulk actions.
    editableFilter,
    createSR: ({ StudyInstanceUID }) => {
      if (report) {
        return commandsManager.runCommand('promptSaveReport', {
          StudyInstanceUID,
          measurementFilter: editableFilter,
        });
      }
      if (review) {
        return;
      }
      sendTrackedMeasurementsEvent('SAVE_REPORT', {
        viewportId: viewportGrid.activeViewportId,
        isBackupSave: true,
        StudyInstanceUID,
        measurementFilter: editableFilter,
      });
    },
    onDelete,
  };

  return (
    <ScrollArea>
      <div data-cy="trackedMeasurements-panel">
        {items.length ? (
          <StudyMeasurements
            items={items}
            grouping={props.grouping}
          >
            <AccordionGroup.Trigger
              key="trackingMeasurementsHeader"
              asChild={true}
            >
              <TrackingHeader actions={actions} />
            </AccordionGroup.Trigger>
            <MeasurementsOrAdditionalFindings
              key="measurementsOrAdditionalFindings"
              activeStudyUID={report?.study ?? trackedStudy}
              customHeader={StudyMeasurementsActions}
              measurementFilter={measurementFilter}
              actions={actions}
            />
          </StudyMeasurements>
        ) : (
          <EmptyComponent />
        )}
        {drawings.length > 0 && (
          <MeasurementsOutsideReport
            drawings={drawings}
            firstIndex={items.length}
          />
        )}
      </div>
    </ScrollArea>
  );
}

export default PanelMeasurementTableTracking;

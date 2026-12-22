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
  PanelMeasurement,
  StudyMeasurements,
  StudySummaryFromMetadata,
  AccordionGroup,
  StudyMeasurementsActions,
  MeasurementsOrAdditionalFindings,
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
  const review = opened?.isImagingMeasurementReport && pane.display?.editing === false;
  // What the panel saves and deletes. The findings of a stored report are only listed.
  const editableFilter =
    report?.filter ??
    (trackedStudy ? trackedEditableFilter({ trackedStudy, trackedSeries }) : isDrawing);
  const isDisplayedReport = getDisplayedReportFilter(servicesManager.services, pane);
  const measurementFilter = review
    ? measurement => measurement.collectionId === pane.opened
    : measurement => editableFilter(measurement) || isDisplayedReport(measurement);

  const onDelete = () => {
    if (report) {
      commandsManager.runCommand('discardCopy', { id: report.copy.id });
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
          workingCopyId: report.copy.id,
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
        <PanelMeasurement
          measurementFilter={measurementFilter}
          emptyComponent={EmptyComponent}
          sourceChildren={props.children}
        >
          <StudyMeasurements grouping={props.grouping}>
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
        </PanelMeasurement>
      </div>
    </ScrollArea>
  );
}

export default PanelMeasurementTableTracking;

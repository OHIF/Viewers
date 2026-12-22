import React from 'react';
import getSopClassHandlerModule from './getSopClassHandlerModule';
import onModeEnter, { onModeExit } from './onModeEnter';
import getCommandsModule from './commandsModule';
import preRegistration from './init';
import { id } from './id.js';
import toolNames from './tools/toolNames';
import Enums from './enums';
import { getStructuredReportSession } from './structuredReport/sessions';
import { REPORT_COLLECTION_STYLE } from './structuredReport/StructuredReportSession';
// Import types to ensure they're included in the build
import './types';

const Component = React.lazy(() => {
  return import(/* webpackPrefetch: true */ './components/OHIFCornerstoneSRTextViewport');
});

const ReportContent = props => {
  return (
    <React.Suspense fallback={<div>Loading...</div>}>
      <Component {...props} />
    </React.Suspense>
  );
};

/**
 * DICOM SR. A measurement report opens on the images it measures: its
 * findings load, read-only, into a collection whose id is the display set
 * id, and the image viewport draws them. Load makes the same findings
 * editable, and a save stores them as a new report. A text report, a dose report and
 * the other reports without measurements show in the `dicom-sr` viewport.
 */
const dicomSRExtension = {
  /**
   * Only required property. Should be a unique value across all extensions.
   */
  id,

  onModeEnter,
  onModeExit,

  preRegistration,

  getViewportModule() {
    return [{ name: 'dicom-sr', component: ReportContent }];
  },
  getCommandsModule,
  getSopClassHandlerModule,
  // Include dynamically computed values such as toolNames not known till instantiation
  getUtilityModule({ servicesManager, extensionManager }) {
    const session = getStructuredReportSession(servicesManager, extensionManager);
    return [
      {
        name: 'tools',
        exports: {
          toolNames,
        },
      },
      {
        name: 'structuredReport',
        exports: {
          /** The collection of a report's findings; undefined before they are in the viewer. */
          getCollectionId: (displaySetInstanceUID: string) =>
            session.getCollectionId(displaySetInstanceUID),
          /** The display sets a report's findings are on, read from the report itself. */
          getReferencedDisplaySetIds: (displaySetInstanceUID: string) => {
            const displaySet =
              servicesManager.services.displaySetService.getDisplaySetByUID(displaySetInstanceUID);
            return displaySet ? (session.resolveReferences(displaySet) ?? []) : [];
          },
          REPORT_COLLECTION_STYLE,
        },
      },
    ];
  },
};

export default dicomSRExtension;

// Put static exports here so they can be type checked
export { Enums, toolNames };
export { extensionCornerstoneDicomSrLog } from './log';
export { parseMeasurementReport } from './structuredReport/parseMeasurementReport';
export type { StructuredReportFinding, ReportedValue } from './structuredReport/types';

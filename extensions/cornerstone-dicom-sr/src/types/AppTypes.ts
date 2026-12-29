import type { StructuredReportSession } from '../structuredReport/StructuredReportSession';

declare global {
  namespace AppTypes {
    export interface Services {
      /** @internal The reports loaded in the viewer, and their unsaved changes. */
      structuredReportService?: StructuredReportSession;
    }
  }
}

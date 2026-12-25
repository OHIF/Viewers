import React from 'react';
import { Button } from '@ohif/ui-next';

import createAndDownloadTMTVReport from '../../utils/createAndDownloadTMTVReport';
import { useAssignedPet } from '../useAssignedPet';
import { useTmtvReport } from './useTmtvReport';

export default function PanelROIThresholdExport() {
  const id = useAssignedPet()?.displaySetInstanceUID;
  return id ? (
    <ReportExport
      key={id}
      sourceId={id}
    />
  ) : null;
}

function ReportExport({ sourceId }: { sourceId: string }) {
  const report = useTmtvReport(sourceId);
  return (
    <div className="mb-1 flex flex-col">
      <div className="invisible-scrollbar overflow-y-auto overflow-x-hidden">
        <div className="bg-popover flex items-baseline justify-between px-2 py-1">
          <div className="py-1">
            <span className="text-muted-foreground text-base font-bold uppercase">{'TMTV: '}</span>
            <span className="text-foreground">{report ? `${report.tmtv.toFixed(3)} mL` : ''}</span>
          </div>
          <div className="flex items-center">
            <Button
              dataCY="exportTmtvCsvReport"
              size="sm"
              variant="ghost"
              disabled={!report}
              onClick={() => report && createAndDownloadTMTVReport(report)}
            >
              <span className="pl-1">CSV</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

import React from 'react';
import { PanelSegmentation } from '@ohif/extension-cornerstone';
import PanelROIThresholdExport from './PanelROIThresholdSegmentation/PanelROIThresholdExport';

/** The segmentations of the active pane, with the TMTV and its CSV report. */
export default function PanelTMTV() {
  return (
    <PanelSegmentation>
      <PanelROIThresholdExport />
    </PanelSegmentation>
  );
}

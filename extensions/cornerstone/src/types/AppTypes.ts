/* eslint-disable @typescript-eslint/no-namespace */
import CornerstoneViewportServiceType from '../services/ViewportService/CornerstoneViewportService';
import SegmentationServiceType from '../services/SegmentationService';
import SyncGroupServiceType from '../services/SyncGroupService';
import ToolGroupServiceType from '../services/ToolGroupService';
import ColorbarServiceType from '../services/ColorbarService';
import ViewedDataServiceType from '../services/ViewedDataService';
import * as cornerstone from '@cornerstonejs/core';
import * as cornerstoneTools from '@cornerstonejs/tools';

import type {
  SegmentRepresentation as SegmentRep,
  SegmentationData as SegData,
  SegmentationRepresentation as SegRep,
  SegmentationInfo as SegInfo,
} from '../services/SegmentationService/SegmentationService';
declare global {
  namespace AppTypes {
    export type CornerstoneViewportService = CornerstoneViewportServiceType;
    export type SegmentationService = SegmentationServiceType;
    export type SyncGroupService = SyncGroupServiceType;
    export type ToolGroupService = ToolGroupServiceType;
    export type ColorbarService = ColorbarServiceType;
    export type ViewedDataService = ViewedDataServiceType;

    export interface Services {
      cornerstoneViewportService?: CornerstoneViewportServiceType;
      toolGroupService?: ToolGroupServiceType;
      syncGroupService?: SyncGroupServiceType;
      segmentationService?: SegmentationServiceType;
      colorbarService?: ColorbarServiceType;
      viewedDataService?: ViewedDataServiceType;
    }

    export namespace Segmentation {
      export type SegmentRepresentation = SegmentRep;
      export type SegmentationData = SegData;
      export type SegmentationRepresentation = SegRep;
      export type SegmentationInfo = SegInfo;
    }

    export interface ModuleEntries {
      '@ohif/extension-cornerstone.utilityModule.tools'?: {
        exports: {
          toolNames: typeof import('../initCornerstoneTools').toolNames;
          getReferenceLineColor: (viewportId: string) => string;
          Enums: typeof cornerstoneTools.Enums;
        };
      };
      '@ohif/extension-cornerstone.utilityModule.core'?: {
        exports: { Enums: typeof cornerstone.Enums };
      };
    }

    export interface Customizations {
      /**
       * The bar of the DICOM upload dialog. `progress` is the percent of all
       * bytes sent, 0 to 100, or undefined for an indeterminate bar. The
       * default is `ProgressLoadingBar` from ui-next, which extension-default
       * registers.
       */
      'ui.progressLoadingBar': React.ComponentType<{ progress?: number }>;
      'panelSegmentation.segmentHighlight': import('../services/SegmentationService/SegmentationService').SegmentHighlight;
      'cornerstone.orientationControllerTools': Parameters<
        ToolGroupServiceType['addToolsToToolGroup']
      >[1];
      autoCineModalities: string[];
      dicomUploadComponent: typeof import('../components/DicomUpload/DicomUpload').default & {
        containerClassName?: string;
      };
      cinePlayer: typeof import('@ohif/ui-next').CinePlayer;
      'cornerstone.modalityOverlayDefaultColorMaps': {
        defaultSettings: Record<string, { colormap: string; opacity: number }>;
      };
      'ohif.captureViewportModal': React.ComponentType<
        import('../customizations/captureViewportModalCustomization').ViewportDownloadFormNewProps
      >;
      'cornerstone.colorbar': import('./Colorbar').ColorbarProperties;
      /**
       * Maximum number of undo/redo history items to keep. Segmentation memos
       * hold full labelmap buffers, so a large history can cause out-of-memory
       * or buffer allocation issues. Applied on mode entry; when unset, the
       * size is 50. A value that is not a valid array length throws.
       */
      'cornerstone.maxUndoRedoCacheSize': number | undefined;
    }

    export interface PresentationIds {
      lutPresentationId?: string;
      positionPresentationId?: string;
    }

    export interface Test {
      services?: Services;
      cornerstone?: typeof cornerstone;
      cornerstoneTools?: typeof cornerstoneTools;
    }

    /** The options of a grid pane: OHIF no longer keeps a second copy per viewport. */
    export type ViewportOptions = ViewportGrid.GridViewportOptions;
  }
}

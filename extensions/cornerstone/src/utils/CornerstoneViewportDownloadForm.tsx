import { utils } from '@ohif/core';
import React, { useEffect, useState } from 'react';
import html2canvas from 'html2canvas';
import { getEnabledElement } from '@cornerstonejs/core';
import { ToolGroupManager, segmentation, Enums } from '@cornerstonejs/tools';
import { getEnabledElement as OHIFgetEnabledElement } from '../state';
import { getViewportAdapter } from '../services/ViewportService/adapter';
import { toolNames } from '../initCornerstoneTools';
import { useSystem } from '@ohif/core/src';

const { downloadUrl } = utils;

const DEFAULT_SIZE = 512;
const MAX_TEXTURE_SIZE = 10000;
const VIEWPORT_ID = 'cornerstone-viewport-download-form';

const FILE_TYPE_OPTIONS = [
  {
    value: 'jpg',
    label: 'JPG',
  },
  {
    value: 'png',
    label: 'PNG',
  },
];

type ViewportDownloadFormProps = {
  hide: () => void;
  activeViewportId: string;
};

/**
 * Mounts the source viewport's displayed content onto the capture viewport and
 * re-applies its segmentation overlays, returning the clamped capture size.
 *
 * Module scope on purpose: the optional chaining inside this try/catch is a
 * React Compiler limitation ("value blocks within a try/catch") that bails the
 * whole component when inlined. Plain functions are never compiled.
 */
async function mountCaptureViewport(
  viewport: any,
  downloadViewport: any,
  segmentationRepresentations: any[] | undefined,
  width: number,
  height: number
): Promise<{ width: number; height: number } | undefined> {
  try {
    // Capture current viewport state. The download (capture) viewport is created
    // with the SAME type as the source (see handleEnableViewport), so source and
    // capture are both legacy or both native, and the source's adapter can mount
    // its displayed content (data + appearance + view state) onto the capture
    // viewport directly.
    await getViewportAdapter(viewport).copyDisplayedContentTo(downloadViewport);

    downloadViewport.render();

    // Re-apply segmentation overlays to the download viewport
    if (segmentationRepresentations?.length) {
      segmentationRepresentations.forEach(segRepresentation => {
        const { segmentationId, colorLUTIndex, type } = segRepresentation;

        if (type === Enums.SegmentationRepresentations.Labelmap) {
          segmentation.addLabelmapRepresentationToViewportMap({
            [downloadViewport.id]: [
              {
                segmentationId,
                type: Enums.SegmentationRepresentations.Labelmap,
                config: { colorLUTOrIndex: colorLUTIndex },
              },
            ],
          });
        }

        if (type === Enums.SegmentationRepresentations.Contour) {
          segmentation.addContourRepresentationToViewportMap({
            [downloadViewport.id]: [
              {
                segmentationId,
                type: Enums.SegmentationRepresentations.Contour,
                config: { colorLUTOrIndex: colorLUTIndex },
              },
            ],
          });
        }
      });
    }

    return {
      width: Math.min(width || DEFAULT_SIZE, MAX_TEXTURE_SIZE),
      height: Math.min(height || DEFAULT_SIZE, MAX_TEXTURE_SIZE),
    };
  } catch (error) {
    console.error('Error loading image:', error);
  }
}

const CornerstoneViewportDownloadForm = ({
  hide,
  activeViewportId: activeViewportIdProp,
}: ViewportDownloadFormProps) => {
  const { servicesManager } = useSystem();
  const { customizationService, cornerstoneViewportService } = servicesManager.services;
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [viewportDimensions, setViewportDimensions] = useState({
    width: DEFAULT_SIZE,
    height: DEFAULT_SIZE,
  });

  const warningState = customizationService.getCustomization('viewportDownload.warningMessage') as {
    enabled: boolean;
    value: string;
  };

  const refViewportEnabledElementOHIF = OHIFgetEnabledElement(activeViewportIdProp);
  const activeViewportElement = refViewportEnabledElementOHIF?.element;
  const { viewportId: activeViewportId, renderingEngineId } =
    getEnabledElement(activeViewportElement);

  const renderingEngine = cornerstoneViewportService.getRenderingEngine();
  const toolGroup = ToolGroupManager.getToolGroupForViewport(activeViewportId, renderingEngineId);

  useEffect(() => {
    const toolModeAndBindings = Object.keys(toolGroup.toolOptions).reduce((acc, toolName) => {
      const tool = toolGroup.toolOptions[toolName];
      const { mode, bindings } = tool;

      return {
        ...acc,
        [toolName]: { mode, bindings },
      };
    }, {});

    // A cube timer from an earlier close can still run before the first toggle.
    if (toolGroup.hasTool(toolNames.OrientationController)) {
      toolGroup.setToolDisabled(toolNames.OrientationController);
    }

    return () => {
      Object.keys(toolModeAndBindings).forEach(toolName => {
        const { mode, bindings } = toolModeAndBindings[toolName];
        try {
          toolGroup.setToolMode(toolName, mode, { bindings });
        } catch (error) {
          // Handle errors when restoring tool mode during cleanup (e.g., when tool state is undefined)
          console.debug('Error restoring tool mode during cleanup:', toolName, error);
        }
      });
    };
  }, []);

  const handleEnableViewport = (viewportElement: HTMLElement) => {
    if (!viewportElement) {
      return;
    }

    const { viewport } = getEnabledElement(activeViewportElement);

    const viewportInput = {
      viewportId: VIEWPORT_ID,
      element: viewportElement,
      type: viewport.type,
      defaultOptions: {
        background: viewport.defaultOptions.background,
        orientation: viewport.defaultOptions.orientation,
      },
    };

    renderingEngine.enableElement(viewportInput);
  };

  const handleDisableViewport = async () => {
    renderingEngine.disableElement(VIEWPORT_ID);
  };

  const handleLoadImage = async (width: number, height: number) => {
    if (!activeViewportElement) {
      return;
    }

    const activeViewportEnabledElement = getEnabledElement(activeViewportElement);
    if (!activeViewportEnabledElement) {
      return;
    }

    const segmentationRepresentations =
      segmentation.state.getViewportSegmentationRepresentations(activeViewportId);

    const { viewport } = activeViewportEnabledElement;
    const downloadViewport = renderingEngine.getViewport(VIEWPORT_ID);

    return mountCaptureViewport(
      viewport,
      downloadViewport,
      segmentationRepresentations,
      width,
      height
    );
  };

  const handleToggleAnnotations = (show: boolean) => {
    const activeViewportEnabledElement = getEnabledElement(activeViewportElement);
    if (!activeViewportEnabledElement) {
      return;
    }

    const downloadViewport = renderingEngine.getViewport(VIEWPORT_ID);
    if (!downloadViewport) {
      return;
    }

    const { viewportId: activeViewportId, renderingEngineId } = activeViewportEnabledElement;
    const { id: downloadViewportId } = downloadViewport;

    const toolGroup = ToolGroupManager.getToolGroupForViewport(activeViewportId, renderingEngineId);
    toolGroup.addViewport(downloadViewportId, renderingEngineId);

    const toolInstances = toolGroup.getToolInstances();
    const toolInstancesArray = Object.values(toolInstances);

    toolInstancesArray.forEach(toolInstance => {
      if (toolInstance.constructor.isAnnotation !== false) {
        // The orientation cube is a control, so a captured image never shows it.
        if (show && toolInstance.toolName !== toolNames.OrientationController) {
          toolGroup.setToolEnabled(toolInstance.toolName);
        } else {
          toolGroup.setToolDisabled(toolInstance.toolName);
        }
      }
    });
  };

  useEffect(() => {
    if (viewportDimensions.width && viewportDimensions.height) {
      setTimeout(() => {
        handleLoadImage(viewportDimensions.width, viewportDimensions.height);
        handleToggleAnnotations(showAnnotations);
        // we need a resize here to make suer annotations world to canvas
        // are properly calculated
        renderingEngine.resize();
        renderingEngine.render();
      }, 100);
    }
  }, [viewportDimensions, showAnnotations]);

  const handleDownload = async (baseFilename: string, fileType: string) => {
    const divForDownloadViewport = document.querySelector(
      `div[data-viewport-uid="${VIEWPORT_ID}"]`
    );

    if (!divForDownloadViewport) {
      console.debug('No viewport found for download');
      return;
    }

    const filename = `${baseFilename}.${fileType}`;
    const canvas = await html2canvas(divForDownloadViewport as HTMLElement);
    downloadUrl(canvas.toDataURL(`image/${fileType}`, 1.0), { filename });
  };

  const handleCopyToClipboard = async () => {
    const divForDownloadViewport = document.querySelector(
      `div[data-viewport-uid="${VIEWPORT_ID}"]`
    );

    if (!divForDownloadViewport) {
      console.debug('No viewport found for copy');
      return;
    }

    try {
      const canvas = await html2canvas(divForDownloadViewport as HTMLElement);

      // Clipboard API only supports PNG format in most browsers
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          blob => {
            if (blob) {
              resolve(blob);
            } else {
              reject(new Error('Failed to create blob from canvas'));
            }
          },
          'image/png',
          1.0
        );
      });

      // Copy to clipboard using the Clipboard API
      await navigator.clipboard.write([
        new ClipboardItem({
          'image/png': blob,
        }),
      ]);

      console.log('Image copied to clipboard successfully');
    } catch (error) {
      console.error('Failed to copy image to clipboard:', error);
      throw error;
    }
  };

  const ViewportDownloadFormNew = customizationService.getCustomization(
    'ohif.captureViewportModal'
  );

  return (
    <ViewportDownloadFormNew
      onClose={hide}
      defaultSize={DEFAULT_SIZE}
      fileTypeOptions={FILE_TYPE_OPTIONS}
      viewportId={VIEWPORT_ID}
      showAnnotations={showAnnotations}
      onAnnotationsChange={setShowAnnotations}
      dimensions={viewportDimensions}
      onDimensionsChange={setViewportDimensions}
      onEnableViewport={handleEnableViewport}
      onDisableViewport={handleDisableViewport}
      onDownload={handleDownload}
      onCopyToClipboard={handleCopyToClipboard}
      warningState={warningState}
    />
  );
};

export default CornerstoneViewportDownloadForm;

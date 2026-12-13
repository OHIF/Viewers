import { useCustomization, useSystem, utils } from '@ohif/core';
import React, { useEffect, useRef, useState } from 'react';
import html2canvas from 'html2canvas';
import { displaySetRegistry, getEnabledElement } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type capture from '../customizations/captureViewportModalCustomization';
import { ToolGroupManager, display } from '@cornerstonejs/tools';
import { getEnabledElement as OHIFgetEnabledElement } from '../state';

const { downloadUrl } = utils;

const DEFAULT_SIZE = 512;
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
 * Whether a display set that a viewport shows is the labelmap of a
 * segmentation: the tools register it with a reference of kind
 * 'segmentation'. The capture shows a segmentation through its
 * representation, not through this layer.
 */
function isSegmentationLayer(displaySetId: string): boolean {
  const reference = displaySetRegistry.get(displaySetId)?.reference as
    | { kind?: string }
    | undefined;

  return reference?.kind === 'segmentation';
}

/**
 * Shows on the capture viewport the view of the source viewport: its view
 * reference, then its framing. The framing is relative to the fit, so a
 * capture of another size shows the same part of the image.
 */
function showSourceView(
  viewport: Types.IViewport,
  downloadViewport: Types.IViewport,
  showAnnotations = true
): void {
  // Copy the selected phase to the capture, without moving any other pane.
  downloadViewport.setViewReference(viewport.getViewReference());
  const settings = display.forViewport(viewport).snapshot('effective');
  if (!showAnnotations) {
    settings.overrides = settings.overrides?.map(item =>
      item.target.annotationUID ? { ...item, visible: false } : item
    );
  }
  display.forViewport(downloadViewport).set(settings);

  const framing = viewport.getViewFraming();
  if (framing) {
    downloadViewport.setViewFraming(framing);
  }

  downloadViewport.render();
}

/**
 * Mounts on the capture viewport every display set of the source viewport
 * that is not the labelmap of a segmentation, each with the options of its
 * mount (orientation, volume, role) and the appearance that a user set on it, shows
 * the view of the source and copies the same collection, eye and style settings.
 *
 * Module scope on purpose: the optional chaining inside this try/catch is a
 * React Compiler limitation ("value blocks within a try/catch") that bails the
 * whole component when inlined. Plain functions are never compiled.
 */
async function mountCaptureViewport(
  viewport: Types.IViewport,
  downloadViewport: Types.IViewport,
  showAnnotations = true
): Promise<void> {
  try {
    const layers = viewport
      .getDisplaySets()
      .filter(({ displaySetId }) => !isSegmentationLayer(displaySetId))
      .map(({ displaySetId, options }) => ({
        displaySetId,
        options: {
          ...(options as Record<string, unknown>),
          appearance: viewport.getDisplaySetAppearance(displaySetId) ?? {},
        },
      }));

    await downloadViewport.setDisplaySets(...layers);

    if (!downloadViewport.isDestroyed) showSourceView(viewport, downloadViewport, showAnnotations);
  } catch (error) {
    console.error('Error loading image:', error);
  }
}

type CaptureModal = (typeof capture)['ohif.captureViewportModal'];

function CornerstoneViewportDownloadForm(props: ViewportDownloadFormProps) {
  const Modal = useCustomization<CaptureModal>('ohif.captureViewportModal');
  return (
    <CaptureViewport
      {...props}
      Modal={Modal}
    />
  );
}

const CaptureViewport = ({
  hide,
  Modal,
  activeViewportId: activeViewportIdProp,
}: ViewportDownloadFormProps & { Modal: CaptureModal }) => {
  const { servicesManager } = useSystem();
  const { cornerstoneViewportService } = servicesManager.services;
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [viewportDimensions, setViewportDimensions] = useState({
    width: DEFAULT_SIZE,
    height: DEFAULT_SIZE,
  });

  const warningState = useCustomization('viewportDownload.warningMessage') as {
    enabled: boolean;
    value: string;
  };

  const refViewportEnabledElementOHIF = OHIFgetEnabledElement(activeViewportIdProp);
  const activeViewportElement = refViewportEnabledElementOHIF?.element;
  const { viewportId: activeViewportId, renderingEngineId } =
    getEnabledElement(activeViewportElement);

  const renderingEngine = cornerstoneViewportService.getRenderingEngine();
  const toolGroup = ToolGroupManager.getToolGroupForViewport(activeViewportId, renderingEngineId);
  const captureMount = useRef<{ viewport: Types.IViewport; mounted: Promise<void> } | null>(null);

  const handleEnableViewport = (viewportElement: HTMLElement) => {
    if (!(viewportElement instanceof HTMLDivElement)) {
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
    toolGroup?.addViewport(VIEWPORT_ID, renderingEngineId);
  };

  const handleDisableViewport = async () => {
    captureMount.current = null;
    toolGroup?.removeViewports(renderingEngineId, VIEWPORT_ID);
    renderingEngine.disableElement(VIEWPORT_ID);
  };

  useEffect(() => {
    if (!viewportDimensions.width || !viewportDimensions.height) return;
    async function loadImage() {
      if (!activeViewportElement) {
        return;
      }

      const activeViewportEnabledElement = getEnabledElement(activeViewportElement);
      const downloadViewport = renderingEngine.getViewport(VIEWPORT_ID);
      if (!activeViewportEnabledElement || !downloadViewport) {
        return;
      }

      const { viewport } = activeViewportEnabledElement;

      if (captureMount.current?.viewport === downloadViewport) {
        await captureMount.current.mounted;
        if (!downloadViewport.isDestroyed)
          showSourceView(viewport, downloadViewport, showAnnotations);
        return;
      }

      const mounted = mountCaptureViewport(viewport, downloadViewport, showAnnotations);

      captureMount.current = { viewport: downloadViewport, mounted };

      return mounted;
    }
    const frame = requestAnimationFrame(() => {
      renderingEngine.resize();
      void loadImage();
    });
    return () => cancelAnimationFrame(frame);
  }, [viewportDimensions, showAnnotations, renderingEngine, activeViewportElement]);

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

  return (
    <Modal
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

export { mountCaptureViewport, showSourceView };
export default CornerstoneViewportDownloadForm;

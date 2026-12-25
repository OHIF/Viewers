import type { ViewportDownloadFormNewProps } from '../customizations/captureViewportModalCustomization';
import { useCustomization, useSystem, utils } from '@ohif/core';
import React, { useEffect, useState } from 'react';
import html2canvas from 'html2canvas';
import { CAPTURE_VIEWPORT_ID, renderCapture } from './captureViewport';

const DEFAULT_SIZE = 512;
const MAX_TEXTURE_SIZE = 10000;
const FILE_TYPE_OPTIONS = [
  { value: 'jpg', label: 'JPG' },
  { value: 'png', label: 'PNG' },
];

type ViewportDownloadFormProps = { hide: () => void; activeViewportId: string };

function size(value: number) {
  return Math.max(1, Math.min(value || DEFAULT_SIZE, MAX_TEXTURE_SIZE));
}

export default function CornerstoneViewportDownloadForm({
  hide,
  activeViewportId,
}: ViewportDownloadFormProps) {
  const { servicesManager } = useSystem();
  const { cornerstoneViewportService } = servicesManager.services;
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [dimensions, setDimensions] = useState({ width: DEFAULT_SIZE, height: DEFAULT_SIZE });
  const [element, setElement] = useState<HTMLDivElement>();
  const [result, setResult] = useState<{
    element: HTMLDivElement;
    dimensions: typeof dimensions;
    showAnnotations: boolean;
    failed: boolean;
  }>();
  const warningState = useCustomization<ViewportDownloadFormNewProps['warningState']>(
    'viewportDownload.warningMessage'
  );
  const CaptureModal = useCustomization<React.ComponentType<ViewportDownloadFormNewProps>>(
    'ohif.captureViewportModal'
  );
  const current =
    result?.element === element &&
    dimensions === result?.dimensions &&
    result?.showAnnotations === showAnnotations;
  const ready = current && !result.failed;

  useEffect(() => {
    if (!element) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const engine = cornerstoneViewportService.getRenderingEngine();
    const frame = requestAnimationFrame(() => {
      renderCapture(engine, activeViewportId, element, showAnnotations, signal).then(
        () => {
          if (!signal.aborted) {
            setResult({ element, dimensions, showAnnotations, failed: false });
          }
        },
        error => {
          if (!signal.aborted) {
            console.warn('Unable to capture viewport', error);
            setResult({ element, dimensions, showAnnotations, failed: true });
          }
        }
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      controller.abort();
    };
  }, [cornerstoneViewportService, activeViewportId, element, dimensions, showAnnotations]);

  async function canvas() {
    if (!element?.isConnected || !ready) {
      throw new Error('The preview is not ready.');
    }
    // html2canvas replays the modal entrance animation in its cloned document.
    // Measuring the scaled rectangle there crops and shrinks the saved image.
    return html2canvas(element, {
      scale: 1,
      width: dimensions.width,
      height: dimensions.height,
      onclone: (_, preview) => {
        const dialog = preview.closest<HTMLElement>('[role="dialog"]');
        if (dialog) {
          dialog.style.animation = 'none';
          dialog.style.transform = 'none';
        }
      },
    });
  }

  async function download(baseFilename: string, fileType: string) {
    const image = await canvas();
    const mimeType = fileType === 'jpg' ? 'image/jpeg' : 'image/png';
    utils.downloadUrl(image.toDataURL(mimeType, 1), { filename: `${baseFilename}.${fileType}` });
  }

  async function copy() {
    const blob = canvas().then(
      image =>
        new Promise<Blob>((resolve, reject) => {
          image.toBlob(
            data => (data ? resolve(data) : reject(new Error('Could not encode image.'))),
            'image/png'
          );
        })
    );
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  }

  return React.createElement(CaptureModal, {
    onClose: hide,
    defaultSize: DEFAULT_SIZE,
    fileTypeOptions: FILE_TYPE_OPTIONS,
    viewportId: CAPTURE_VIEWPORT_ID,
    showAnnotations,
    onAnnotationsChange: setShowAnnotations,
    dimensions,
    onDimensionsChange: ({ width, height }) =>
      setDimensions({ width: size(width), height: size(height) }),
    onEnableViewport: setElement,
    onDisableViewport: () => setElement(undefined),
    onDownload: download,
    onCopyToClipboard: copy,
    ready,
    failed: current && result.failed,
    warningState,
  });
}

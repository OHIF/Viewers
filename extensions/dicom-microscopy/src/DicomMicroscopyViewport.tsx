import React, { useEffect, useRef, useState } from 'react';
import { useSystem } from '@ohif/core';
import { cleanDenaturalizedDataset, dicomWebUtils } from '@ohif/extension-default';
import { useResizeDetector } from 'react-resize-detector';
import dcmjs from 'dcmjs';
import './DicomMicroscopyViewport.css';
import ViewportOverlay from './components/ViewportOverlay';
import getMicroscopySource from './utils/dicomWebClient';
import type ViewerManager from './tools/viewerManager';
import { attachSlideOverlay } from './utils/attachSlideOverlay';

type SlideOverlay = AppTypes.DisplaySet & { overlay: { slideId: string } };

function slideImages(source: AppTypes.DisplaySet, metadataUtils, dataSourceConfig) {
  const volumeImages = [];
  source.instances.forEach(level => {
    const m = {
      ...level,
      FrameOfReferenceUID: source.FrameOfReferenceUID ?? level.FrameOfReferenceUID,
    };
    // Some data sources give ImageType as one backslash-joined value.
    dicomWebUtils.fixMultiValueKeys(m);

    const inst = cleanDenaturalizedDataset(dcmjs.data.DicomMetaDictionary.denaturalizeDataset(m), {
      StudyInstanceUID: m.StudyInstanceUID,
      SeriesInstanceUID: m.SeriesInstanceUID,
      dataSourceConfig,
    });
    if (!inst['00480105']) {
      // Optical Path Sequence, no OpticalPathIdentifier?
      // NOTE: this is actually a not-well formatted DICOM VL Whole Slide Microscopy Image.
      inst['00480105'] = {
        vr: 'SQ',
        Value: [
          {
            '00480106': {
              vr: 'SH',
              Value: ['1'],
            },
          },
        ],
      };
    }
    const image = new metadataUtils.VLWholeSlideMicroscopyImage({
      metadata: inst,
    });

    const imageFlavor = image.ImageType[2];
    if (imageFlavor === 'VOLUME' || imageFlavor === 'THUMBNAIL') {
      volumeImages.push(image);
    }
  });

  return volumeImages;
}

function DicomMicroscopyViewport({
  displaySets,
  viewportId,
  onViewportReady,
}: {
  displaySets: AppTypes.DisplaySet[];
  viewportId: string;
  onViewportReady?: () => void;
}) {
  const { servicesManager, extensionManager } = useSystem();
  const { microscopyService, customizationService, displaySetService } = servicesManager.services;
  const [displaySet] = displaySets;
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const overlayElement = useRef<HTMLDivElement>(null);
  const managed = useRef<ViewerManager | undefined>(undefined);
  const { ref: container } = useResizeDetector<HTMLDivElement>({
    onResize: () => managed.current?.viewer.resize(),
    refreshMode: 'debounce',
    refreshRate: 100,
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const element = container.current;

    async function mount() {
      const [module, loaded] = await Promise.all([
        microscopyService.importDicomMicroscopyViewer(),
        displaySet.isOverlayDisplaySet
          ? displaySetService.load(displaySet.displaySetInstanceUID, { signal })
          : undefined,
      ]);
      if (signal.aborted) {
        return;
      }
      const source = loaded
        ? displaySetService.getDisplaySetByUID((loaded as SlideOverlay).overlay.slideId)
        : displaySet;
      if (!source) {
        throw new Error('The source slide is no longer available.');
      }
      const { client, config } = getMicroscopySource({
        extensionManager,
        servicesManager,
        displaySet: source,
      });
      const viewer = new module.viewer.VolumeImageViewer({
        client,
        metadata: slideImages(source, module.metadata, config),
        retrieveRendered: false,
        controls: ['overview', 'position'],
      });
      try {
        if (overlayElement.current) {
          viewer.addViewportOverlay({
            element: overlayElement.current,
            coordinates: [0, 0],
            navigate: true,
            className: 'OpenLayersOverlay',
          });
        }
        viewer.render({ container: element });
        // The opened row owns its annotations. Different reports on the same
        // slide and the unannotated slide have independent sets of regions.
        managed.current = microscopyService.addViewer(viewer, viewportId, element, displaySet);
      } catch (error) {
        viewer.cleanup();
        throw error;
      }
      if (loaded) {
        await attachSlideOverlay(loaded, source, managed.current, microscopyService, signal);
      }
      if (!signal.aborted) {
        setStatus('ready');
      }
    }
    mount().catch(error => {
      if (!signal.aborted) {
        console.error('Could not display the microscopy slide', error);
        setStatus('failed');
      }
    });
    return () => {
      controller.abort();
      if (managed.current) {
        microscopyService.removeViewer(managed.current);
        managed.current = undefined;
      }
    };
  }, [
    container,
    displaySet,
    displaySetService,
    extensionManager,
    microscopyService,
    servicesManager,
    viewportId,
  ]);

  useEffect(() => {
    if (status !== 'loading') {
      onViewportReady?.();
    }
  }, [status, onViewportReady]);

  const overlayData = customizationService.getCustomization('microscopyViewport.overlay');
  const LoadingIndicator = customizationService.getCustomization('ui.loadingIndicatorProgress');
  const instance = displaySet.instance;

  return (
    <div
      className="DicomMicroscopyViewer h-full w-full"
      data-viewport-id={viewportId}
      onContextMenu={event => event.preventDefault()}
    >
      <div className="hidden">
        <div className="h-full w-full" ref={overlayElement}>
          <div className="relative h-full w-full">
            {instance?.imageId && (
              <ViewportOverlay
                overlayData={overlayData}
                displaySet={displaySet}
                instance={instance}
                metadata={instance}
              />
            )}
          </div>
        </div>
      </div>
      <div className="h-full w-full" data-viewportid={viewportId} ref={container} />
      {status === 'loading' &&
        LoadingIndicator &&
        React.createElement(LoadingIndicator as React.ComponentType<{ className: string }>, {
          className: 'h-full w-full bg-black',
        })}
      {status === 'failed' && (
        <div
          role="alert"
          className="absolute inset-0 flex items-center justify-center bg-black text-white"
        >
          Could not display this slide or its annotations.
        </div>
      )}
    </div>
  );
}

export default DicomMicroscopyViewport;

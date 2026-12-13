import React, { useEffect, useState } from 'react';
import { display } from '@cornerstonejs/tools';
import { OHIFCornerstoneViewport } from '@ohif/extension-cornerstone';
import { useSystem } from '@ohif/core/src/contextProviders/SystemProvider';
import createReferencedImageDisplaySet from '../utils/createReferencedImageDisplaySet';

/** Keep the report in the grid. Its first measurement supplies the images
 * and initial reference for a regular viewport, including late-arriving series. */
export default function OHIFCornerstoneSRMeasurementViewport(props) {
  const { servicesManager, commandsManager } = useSystem();
  const { displaySetService, cornerstoneViewportService, uiNotificationService } =
    servicesManager.services;
  const {
    displaySets: [report],
    viewportOptions,
    children,
  } = props;
  const { viewportId } = viewportOptions;
  const { instance } = report;
  const [source, setSource] = useState<AppTypes.DisplaySet>();

  useEffect(() => {
    let current = true;
    let stopWaiting: () => void;
    const open = () => {
      const first = report.measurements?.[0];
      if (!current || report.instance !== instance || !first?.displaySetInstanceUID) return;
      const series = displaySetService.getDisplaySetByUID(first.displaySetInstanceUID);
      if (!series) return;
      stopWaiting?.();
      if (!report.keyImageDisplaySet && first.imageId) {
        report.keyImageDisplaySet = createReferencedImageDisplaySet(displaySetService, report);
      }
      setSource(series);
    };
    const load = async () => {
      await report.load();
      if (!current || report.instance !== instance) return;
      const waiting = displaySetService.subscribe(
        displaySetService.EVENTS.DISPLAY_SETS_ADDED,
        open
      );
      stopWaiting = () => waiting.unsubscribe();
      open();
    };
    const mounted = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      (event: AppTypes.ViewportDataChanged) => {
        if (!current || event.viewportId !== viewportId || report.instance !== instance) return;
        const first = report.measurements?.[0];
        if (
          !first ||
          !event.viewportData.data.some(
            item => item.displaySetInstanceUID === first.displaySetInstanceUID
          )
        )
          return;
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
        if (!viewport) return;
        if (first.annotationUID)
          display
            .forViewport(viewport)
            .setStyle({ annotationUID: first.annotationUID }, { color: 'rgb(0, 255, 0)' });
        // A 3D finding has no prescribed opening image. Keep the series'
        // initial slice until the reader selects a finding or an arrow.
        if (first.imageId) {
          viewport.setViewReference(first.viewReference ?? { referencedImageId: first.imageId });
        }
        mounted.unsubscribe();
      }
    );
    load().catch(error => {
      if (current)
        uiNotificationService.show({
          type: 'error',
          title: 'Error loading report',
          message: error.message,
        });
    });
    return () => {
      current = false;
      stopWaiting?.();
      mounted.unsubscribe();
    };
  }, [
    report,
    instance,
    viewportId,
    displaySetService,
    cornerstoneViewportService,
    uiNotificationService,
  ]);
  if (!source) return null;

  return (
    <div className="relative flex h-full w-full flex-row overflow-hidden">
      <OHIFCornerstoneViewport
        {...props}
        servicesManager={servicesManager}
        commandsManager={commandsManager}
        displaySets={[source]}
        viewportOptions={{
          ...viewportOptions,
          toolGroupId: 'SRToolGroup',
          viewportType: 'stack',
          readingDisplaySetUID: report.displaySetInstanceUID,
        }}
      />
      {React.Children.map(children, child =>
        React.isValidElement<{ viewportId?: string }>(child)
          ? React.cloneElement(child, { viewportId })
          : child
      )}
    </div>
  );
}

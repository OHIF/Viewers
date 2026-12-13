import React, { useEffect, useState } from 'react';
import { useViewportGrid } from '@ohif/ui-next';
import OHIFCornerstoneViewport from './OHIFCornerstoneViewport';
import promptHydrationDialog from '../utils/promptHydrationDialog';
import { isMaskRead } from '../services/SegmentationService/ViewportReadings';

/** Both opening a SEG and opening an RTSTRUCT mean showing a series of
 * ordinary source images. Only the loading affordance and tool group differ. */
export default function ViewportContent(
  props: React.ComponentProps<typeof OHIFCornerstoneViewport>
) {
  const first = props.displaySets[0];
  if (!isMaskRead(first) && first?.Modality !== 'PMAP')
    return <OHIFCornerstoneViewport {...props} />;
  const key = JSON.stringify([
    props.viewportOptions.viewportId,
    first.displaySetInstanceUID,
    first.SOPInstanceUID,
  ]);
  const Indicator = props.servicesManager.services.customizationService.getCustomization(
    'ui.loadingIndicatorTotalPercent'
  );
  if (first.Modality === 'PMAP')
    return (
      <OpenMap
        key={key}
        {...props}
        Indicator={Indicator}
      />
    );
  return (
    <OpenRead
      key={key}
      {...props}
      Indicator={Indicator}
    />
  );
}

type DerivedProps = React.ComponentProps<typeof OHIFCornerstoneViewport> & {
  Indicator: AppTypes.Customizations['ui.loadingIndicatorTotalPercent'];
};

const mapOptions = [
  {},
  {
    options: {
      colormap: {
        name: 'rainbow_2',
        opacityMapping: [
          { value: 0, opacity: 0 },
          { value: 0.25, opacity: 0.25 },
          { value: 0.5, opacity: 0.5 },
          { value: 0.75, opacity: 0.75 },
          { value: 0.9, opacity: 0.99 },
        ],
      },
      voi: { windowCenter: 50, windowWidth: 100 },
    },
  },
];

function OpenMap({ Indicator, ...props }: DerivedProps) {
  const {
    displaySets: [map],
    viewportOptions,
    servicesManager,
  } = props;
  const {
    customizationService,
    segmentationService,
    uiNotificationService,
    cornerstoneViewportService,
  } = servicesManager.services;
  const source = map.getReferenceDisplaySet();
  const [pending, setPending] = useState(!map.isLoaded);
  const { viewportId } = viewportOptions;
  useEffect(() => {
    if (!source) {
      customizationService.getCustomization('missingReferenceDisplaySetHandler')?.();
      return;
    }
    let current = true;
    queueMicrotask(() => {
      if (current)
        uiNotificationService.show({
          title: 'Parametric Map',
          type: 'warning',
          message: 'The values are multiplied by 100 in the viewport for better visibility',
        });
    });
    const done = segmentationService.subscribe(
      segmentationService.EVENTS.SEGMENTATION_LOADING_COMPLETE,
      (event: { pmapDisplaySet: AppTypes.DisplaySet }) => {
        if (event.pmapDisplaySet === map) setPending(false);
      }
    );
    const mounted = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      (event: AppTypes.ViewportDataChanged) => {
        if (
          event.viewportId === viewportId &&
          event.viewportData.data.some(
            item => item.displaySetInstanceUID === map.displaySetInstanceUID
          )
        )
          setPending(false);
      }
    );
    return () => {
      current = false;
      done.unsubscribe();
      mounted.unsubscribe();
    };
  }, [
    map,
    source,
    viewportId,
    customizationService,
    segmentationService,
    uiNotificationService,
    cornerstoneViewportService,
  ]);
  if (!source) return null;
  // The cache mounts the source first. PMAP decoding needs that volume.
  return (
    <div className="relative flex h-full w-full flex-row overflow-hidden">
      <OHIFCornerstoneViewport
        {...props}
        displaySets={[source, map]}
        displaySetOptions={mapOptions}
        viewportOptions={{
          ...viewportOptions,
          viewportType: 'volume',
          readingDisplaySetUID: map.displaySetInstanceUID,
          syncGroups: [],
        }}
      />
      {pending && Indicator && (
        <Indicator
          className="absolute inset-0 h-full w-full"
          loadingText="Loading Parametric Map..."
        />
      )}
      <ViewportChildren viewportId={viewportId}>{props.children}</ViewportChildren>
    </div>
  );
}

function ViewportChildren({
  children,
  viewportId,
}: {
  children: React.ReactNode;
  viewportId: string;
}) {
  return (
    <>
      {React.Children.map(children, child =>
        React.isValidElement<{ viewportId?: string }>(child)
          ? React.cloneElement(child, { viewportId })
          : child
      )}
    </>
  );
}

function OpenRead({ Indicator: Loading, ...props }: DerivedProps) {
  const {
    displaySets: [read],
    viewportOptions,
    servicesManager,
    commandsManager,
  } = props;
  const {
    segmentationService,
    customizationService,
    displaySetService,
    toolGroupService,
    cornerstoneViewportService,
    userAuthenticationService,
    uiNotificationService,
  } = servicesManager.services;
  const [{ activeViewportId }] = useViewportGrid();
  const { viewportId } = viewportOptions;
  const { displaySetInstanceUID, referencedDisplaySetInstanceUID, Modality } = read;
  const source =
    referencedDisplaySetInstanceUID &&
    displaySetService.getDisplaySetByUID(referencedDisplaySetInstanceUID);
  const toolGroupId = (Modality === 'SEG' ? 'SEGToolGroup-' : 'RTToolGroup-') + viewportId;
  const [progress, setProgress] = useState({ percentComplete: 0, numSegments: 0 });
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (!source) {
      customizationService.getCustomization('missingReferenceDisplaySetHandler')?.();
      return;
    }
    let current = true;
    const existing = toolGroupService.getToolGroup(toolGroupId);
    if (!existing) {
      const tools = customizationService.getCustomization('cornerstone.overlayViewportTools');
      const options =
        Modality === 'SEG' ? commandsManager.run('initializeSegmentLabelTool', { tools }) : tools;
      toolGroupService.createToolGroupAndAddTools(toolGroupId, options as typeof tools);
    }
    const progressListener = segmentationService.subscribe(
      segmentationService.EVENTS.SEGMENT_LOADING_COMPLETE,
      ({ segmentationId, percentComplete, numSegments }) => {
        if (segmentationId === displaySetInstanceUID) setProgress({ percentComplete, numSegments });
      }
    );
    const ready = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      (event: AppTypes.ViewportDataChanged) => {
        if (event.viewportId !== viewportId || !current) return;
        const pane = cornerstoneViewportService.getCornerstoneViewport(viewportId);
        if (
          !pane ||
          !event.viewportData.data.some(
            item => item.displaySetInstanceUID === source.displaySetInstanceUID
          )
        )
          return;
        setMounted(true);
        ready.unsubscribe();
      }
    );
    // A cached load already has the data. There may be no new completion event.
    const load = async () => {
      await read.load({ headers: userAuthenticationService.getAuthorizationHeader() });
      if (current) setState('ready');
    };
    load().catch(error => {
      if (!current || error.name === 'AbortError') return;
      setState('failed');
      uiNotificationService.show({
        title: 'Error loading ' + Modality,
        message: error.message,
        type: 'error',
      });
    });
    return () => {
      current = false;
      ready.unsubscribe();
      progressListener.unsubscribe();
      if (!existing) toolGroupService.destroyToolGroup(toolGroupId);
    };
  }, [
    read,
    source,
    servicesManager,
    commandsManager,
    viewportId,
    toolGroupId,
    Modality,
    displaySetInstanceUID,
    cornerstoneViewportService,
    segmentationService,
    toolGroupService,
    customizationService,
    userAuthenticationService,
    uiNotificationService,
  ]);

  useEffect(() => {
    if (!mounted || activeViewportId !== viewportId || read.isHydrated) return;
    promptHydrationDialog({
      servicesManager,
      viewportId,
      displaySet: read,
      type: Modality,
      hydrateCallback: async () => {
        await commandsManager.runCommand('hydrateSecondaryDisplaySet', {
          displaySet: read,
          viewportId,
        });
        return true;
      },
    });
  }, [mounted, activeViewportId, viewportId, read, Modality, servicesManager, commandsManager]);

  if (!source || state === 'failed') return null;
  return (
    <div className="relative flex h-full w-full flex-row overflow-hidden">
      {state === 'loading' && Loading && (
        <Loading
          className="h-full w-full"
          totalNumbers={progress.numSegments}
          percentComplete={progress.percentComplete}
          loadingText={'Loading ' + Modality + '...'}
        />
      )}
      {state === 'ready' && (
        <OHIFCornerstoneViewport
          {...props}
          displaySets={[source]}
          viewportOptions={{
            ...viewportOptions,
            readingDisplaySetUID: displaySetInstanceUID,
            toolGroupId,
            syncGroups: [],
          }}
        />
      )}
      <ViewportChildren viewportId={viewportId}>{props.children}</ViewportChildren>
    </div>
  );
}

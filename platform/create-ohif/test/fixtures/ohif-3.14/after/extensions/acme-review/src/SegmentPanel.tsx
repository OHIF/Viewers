import { useEffect } from 'react';

export default function SegmentPanel({ servicesManager, viewportId, segmentationId }) {
  const { displaySetService, segmentationService, toolGroupService, viewportGridService } =
    servicesManager.services;

  useEffect(() => {
    const { unsubscribe } = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SET_UPDATED,
      ({ displaySetInstanceUID }) => console.log(displaySetInstanceUID)
    );
    return unsubscribe;
  }, [displaySetService]);

  function openSeries(displaySetInstanceUID) {
    viewportGridService.setDisplaySetsForViewport({
      viewportId,
      displaySetInstanceUIDs: [displaySetInstanceUID],
    });
  }

  function limitCrosshairs(displaySetInstanceUID) {
    const config = toolGroupService.getToolGroup('fusionToolGroup')?.getToolConfiguration('Crosshairs');
    toolGroupService.getToolGroup('fusionToolGroup').setToolConfiguration(
      'Crosshairs',
      { ...config, filterActorUIDsToSetSlabThickness: [displaySetInstanceUID] },
      true
    );
  }

  return (
    <>
      <button onClick={() => segmentationService.jumpToSegment(segmentationId, 1, { viewportId })}>
        Center
      </button>
      <button onClick={() => segmentationService.jumpToSegment(segmentationId, 1, { viewportId, direction: -1 })}>
        Previous
      </button>
      <button onClick={() => segmentationService.highlightSegment(segmentationId, 1)}>Show</button>
      <button onClick={() => openSeries('1.2.3')}>Open</button>
      <button onClick={() => limitCrosshairs('1.2.3')}>Limit</button>
      <button onClick={() => displaySetService.notifyDisplaySetUpdated('1.2.3', 'metadata')}>
        Refresh
      </button>
    </>
  );
}

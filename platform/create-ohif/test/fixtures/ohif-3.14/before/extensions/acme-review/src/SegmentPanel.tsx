import { useEffect } from 'react';

export default function SegmentPanel({ servicesManager, viewportId, segmentationId }) {
  const { displaySetService, segmentationService, toolGroupService, viewportGridService } =
    servicesManager.services;

  useEffect(() => {
    const { unsubscribe } = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SET_SERIES_METADATA_INVALIDATED,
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
    const config = toolGroupService.getToolConfiguration('fusionToolGroup', 'Crosshairs');
    toolGroupService.setToolConfiguration(
      'fusionToolGroup',
      'Crosshairs',
      { ...config, filterActorUIDsToSetSlabThickness: [displaySetInstanceUID] }
    );
  }

  return (
    <>
      <button onClick={() => segmentationService.jumpToSegmentCenter(segmentationId, 1, viewportId)}>
        Center
      </button>
      <button onClick={() => segmentationService.jumpToSegmentNext(segmentationId, 1, viewportId, -1)}>
        Previous
      </button>
      <button onClick={() => segmentationService.highlightSegment(segmentationId, 1)}>Show</button>
      <button onClick={() => openSeries('1.2.3')}>Open</button>
      <button onClick={() => limitCrosshairs('1.2.3')}>Limit</button>
      <button onClick={() => displaySetService.setDisplaySetMetadataInvalidated('1.2.3', false)}>
        Refresh
      </button>
    </>
  );
}

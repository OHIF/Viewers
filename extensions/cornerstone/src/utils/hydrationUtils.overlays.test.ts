import {
  applyViewportUpdateAndJumpToMeasurement,
  getDisplaySetInstanceUIDsForStoredPosition,
  getViewportUpdateKeepingDerivedOverlays,
  shouldAddDerivedDisplaySetAsLayer,
} from './hydrationUtils';

jest.mock('../services/ViewportService/adapter', () => ({
  getViewportAdapter: ({ mountedUID }) => ({
    isVolumeMounted: uid => uid === mountedUID,
  }),
}));

/**
 * Two reconstructions of one CT in the same frame of reference (BONE and STANDARD), a SEG made
 * on the STANDARD one and an SR made on the BONE one.
 */
const FRAME_OF_REFERENCE = '1.2.3';

const displaySets = {
  bone: {
    displaySetInstanceUID: 'bone',
    SeriesInstanceUID: 'bone-series',
    Modality: 'CT',
    FrameOfReferenceUID: FRAME_OF_REFERENCE,
    isReconstructable: true,
  },
  standard: {
    displaySetInstanceUID: 'standard',
    Modality: 'CT',
    FrameOfReferenceUID: FRAME_OF_REFERENCE,
    isReconstructable: true,
  },
  other: {
    displaySetInstanceUID: 'other',
    Modality: 'CT',
    FrameOfReferenceUID: '9.9.9',
    isReconstructable: true,
  },
  seg: {
    displaySetInstanceUID: 'seg',
    Modality: 'SEG',
    isOverlayDisplaySet: true,
    referencedDisplaySetInstanceUID: 'standard',
    FrameOfReferenceUID: FRAME_OF_REFERENCE,
    isReconstructable: true,
  },
  sr: {
    displaySetInstanceUID: 'sr',
    Modality: 'SR',
  },
};

function makeServicesManager({
  viewportDisplaySetUIDs,
  viewportType = 'stack',
  hydrated = [] as string[],
  measuredSeriesUIDs = ['bone-series'],
  autoHydrateViewportTypes = null as string[] | null,
}: {
  viewportDisplaySetUIDs: string[];
  viewportType?: string;
  hydrated?: string[];
  measuredSeriesUIDs?: string[];
  autoHydrateViewportTypes?: string[] | null;
}) {
  const all = Object.values(displaySets).map(displaySet => ({
    ...displaySet,
    isHydrated: hydrated.includes(displaySet.displaySetInstanceUID),
  }));
  const byUID = uid => all.find(displaySet => displaySet.displaySetInstanceUID === uid);
  const viewport = {
    viewportId: 'default',
    displaySetInstanceUIDs: viewportDisplaySetUIDs,
    viewportOptions: { viewportType, viewportId: 'default' },
  };

  return {
    services: {
      displaySetService: {
        getDisplaySetByUID: jest.fn(byUID),
        getActiveDisplaySets: jest.fn(() => all),
      },
      viewportGridService: {
        getState: jest.fn(() => ({ viewports: new Map([['default', viewport]]) })),
        getDisplaySetsUIDsForViewport: jest.fn(() => viewportDisplaySetUIDs),
      },
      customizationService: { getCustomization: jest.fn(() => autoHydrateViewportTypes) },
      measurementService: {
        getMeasurements: jest.fn(() =>
          measuredSeriesUIDs.map(referenceSeriesUID => ({ referenceSeriesUID }))
        ),
      },
      cornerstoneViewportService: {
        getViewportInfo: jest.fn(() => ({ getOrientation: () => 'axial' })),
      },
    },
  } as unknown as AppTypes.ServicesManager;
}

describe('shouldAddDerivedDisplaySetAsLayer', () => {
  it('adds a SEG as a layer over measurements on another series in its frame of reference', () => {
    const servicesManager = makeServicesManager({ viewportDisplaySetUIDs: ['bone'] });

    expect(
      shouldAddDerivedDisplaySetAsLayer({
        viewportId: 'default',
        displaySetInstanceUID: 'seg',
        servicesManager,
      })
    ).toBe(true);
  });

  it('keeps the usual hydration when no measurement is drawn on the series shown', () => {
    const servicesManager = makeServicesManager({
      viewportDisplaySetUIDs: ['bone'],
      measuredSeriesUIDs: [],
    });

    expect(
      shouldAddDerivedDisplaySetAsLayer({
        viewportId: 'default',
        displaySetInstanceUID: 'seg',
        servicesManager,
      })
    ).toBe(false);
  });

  it('keeps the usual hydration over the series the SEG was made on', () => {
    const servicesManager = makeServicesManager({ viewportDisplaySetUIDs: ['standard'] });

    expect(
      shouldAddDerivedDisplaySetAsLayer({
        viewportId: 'default',
        displaySetInstanceUID: 'seg',
        servicesManager,
      })
    ).toBe(false);
  });

  it('keeps the usual hydration over a series in another frame of reference', () => {
    const servicesManager = makeServicesManager({ viewportDisplaySetUIDs: ['other'] });

    expect(
      shouldAddDerivedDisplaySetAsLayer({
        viewportId: 'default',
        displaySetInstanceUID: 'seg',
        servicesManager,
      })
    ).toBe(false);
  });

  it('does nothing for a display set that is not a SEG or RTSTRUCT, or is already shown', () => {
    expect(
      shouldAddDerivedDisplaySetAsLayer({
        viewportId: 'default',
        displaySetInstanceUID: 'sr',
        servicesManager: makeServicesManager({ viewportDisplaySetUIDs: ['bone'] }),
      })
    ).toBe(false);
    expect(
      shouldAddDerivedDisplaySetAsLayer({
        viewportId: 'default',
        displaySetInstanceUID: 'seg',
        servicesManager: makeServicesManager({ viewportDisplaySetUIDs: ['bone', 'seg'] }),
      })
    ).toBe(false);
  });
});

describe('getViewportUpdateKeepingDerivedOverlays', () => {
  it('only sets the display set when no SEG can be drawn over it', () => {
    const servicesManager = makeServicesManager({ viewportDisplaySetUIDs: ['sr'] });

    expect(
      getViewportUpdateKeepingDerivedOverlays({
        viewportId: 'default',
        backgroundDisplaySetInstanceUID: 'bone',
        servicesManager,
      })
    ).toEqual({ viewportId: 'default', displaySetInstanceUIDs: ['bone'] });
  });

  it('keeps a SEG layer and shows the series as a volume', () => {
    const servicesManager = makeServicesManager({
      viewportDisplaySetUIDs: ['standard', 'seg'],
    });

    expect(
      getViewportUpdateKeepingDerivedOverlays({
        viewportId: 'default',
        backgroundDisplaySetInstanceUID: 'bone',
        servicesManager,
      })
    ).toEqual({
      viewportId: 'default',
      displaySetInstanceUIDs: ['bone', 'seg'],
      viewportOptions: { viewportId: 'default', viewportType: 'volume', orientation: 'axial' },
      displaySetOptions: [{}, {}],
    });
  });

  it('shows the series as a volume when a SEG hydrated on another series can be drawn over it', () => {
    const servicesManager = makeServicesManager({
      viewportDisplaySetUIDs: ['sr'],
      hydrated: ['seg'],
    });

    const update = getViewportUpdateKeepingDerivedOverlays({
      viewportId: 'default',
      backgroundDisplaySetInstanceUID: 'bone',
      servicesManager,
    });

    expect(update.displaySetInstanceUIDs).toEqual(['bone']);
    expect(update.viewportOptions?.viewportType).toBe('volume');
  });

  it('keeps the viewport type when hydrated SEGs are not shown in volumes automatically', () => {
    const update = (viewportDisplaySetUIDs: string[]) =>
      getViewportUpdateKeepingDerivedOverlays({
        viewportId: 'default',
        backgroundDisplaySetInstanceUID: 'bone',
        servicesManager: makeServicesManager({
          viewportDisplaySetUIDs,
          hydrated: ['seg'],
          autoHydrateViewportTypes: ['stack'],
        }),
      });

    expect(update(['sr'])).toEqual({ viewportId: 'default', displaySetInstanceUIDs: ['bone'] });
    /** A SEG the viewport shows as a layer is explicit, so it still gets its volume. */
    expect(update(['standard', 'seg']).viewportOptions?.viewportType).toBe('volume');
  });

  it('leaves the viewport type alone for a SEG hydrated on the same series', () => {
    const servicesManager = makeServicesManager({
      viewportDisplaySetUIDs: ['sr'],
      hydrated: ['seg'],
    });

    expect(
      getViewportUpdateKeepingDerivedOverlays({
        viewportId: 'default',
        backgroundDisplaySetInstanceUID: 'standard',
        servicesManager,
      })
    ).toEqual({ viewportId: 'default', displaySetInstanceUIDs: ['standard'] });
  });
});

describe('getDisplaySetInstanceUIDsForStoredPosition', () => {
  const positionUIDs = (
    viewportDisplaySetUIDs: string[],
    backgroundDisplaySetInstanceUID: string
  ) =>
    getDisplaySetInstanceUIDsForStoredPosition(
      getViewportUpdateKeepingDerivedOverlays({
        viewportId: 'default',
        backgroundDisplaySetInstanceUID,
        servicesManager: makeServicesManager({ viewportDisplaySetUIDs }),
      })
    );

  it('includes the overlay a stack keeps', () => {
    expect(positionUIDs(['standard', 'seg'], 'standard')).toEqual(['standard', 'seg']);
  });

  it('is the background alone for a plain update and for a volume', () => {
    expect(positionUIDs(['sr'], 'bone')).toEqual(['bone']);
    expect(positionUIDs(['standard', 'seg'], 'bone')).toEqual(['bone']);
  });
});

describe('applyViewportUpdateAndJumpToMeasurement', () => {
  const REQUESTED = ['bone', 'seg'];

  function setup({ gridUIDs, mountedUID }: { gridUIDs: string[]; mountedUID?: string }) {
    const state = { gridUIDs, mountedUID, isInLayout: true };
    const listeners = new Set<(evt) => void>();
    const gridListeners = new Set<() => void>();
    const jumpToMeasurement = jest.fn();
    const servicesManager = {
      services: {
        viewportGridService: {
          EVENTS: { GRID_STATE_CHANGED: 'gridStateChanged' },
          getDisplaySetsUIDsForViewport: () => state.gridUIDs,
          getState: () => ({ viewports: new Map(state.isInLayout ? [['default', {}]] : []) }),
          subscribe: (_event, listener) => {
            gridListeners.add(listener);
            return { unsubscribe: () => gridListeners.delete(listener) };
          },
        },
        cornerstoneViewportService: {
          EVENTS: { VIEWPORT_VOLUMES_CHANGED: 'volumesChanged' },
          subscribe: (_event, listener) => {
            listeners.add(listener);
            return { unsubscribe: () => listeners.delete(listener) };
          },
          getCornerstoneViewport: () => ({ mountedUID: state.mountedUID }),
        },
        measurementService: { jumpToMeasurement },
      },
    } as unknown as AppTypes.ServicesManager;

    const update = (measurementUID: string, viewportType = 'volume') =>
      applyViewportUpdateAndJumpToMeasurement({
        viewportUpdate: {
          viewportId: 'default',
          displaySetInstanceUIDs: REQUESTED,
          viewportOptions: { viewportType },
        },
        measurementUID,
        applyUpdate: () => {
          state.gridUIDs = REQUESTED;
        },
        servicesManager,
      });

    const finishMount = (mounted: string, viewportId = 'default') => {
      if (viewportId === 'default') {
        state.mountedUID = mounted;
      }
      [...listeners].forEach(listener =>
        listener({ viewportInfo: { getViewportId: () => viewportId } })
      );
    };

    const changeGrid = () => [...gridListeners].forEach(listener => listener());

    return {
      state,
      update,
      jumpToMeasurement,
      listeners,
      gridListeners,
      finishMount,
      changeGrid,
    };
  }

  it('waits for the volume that replaces a stack, and jumps once', () => {
    const { state, update, jumpToMeasurement, finishMount } = setup({ gridUIDs: ['sr'] });

    update('first');
    expect(state.gridUIDs).toEqual(REQUESTED);
    finishMount('bone', 'another');
    expect(jumpToMeasurement).not.toHaveBeenCalled();

    finishMount('bone');
    finishMount('bone');
    expect(jumpToMeasurement.mock.calls).toEqual([['default', 'first']]);
  });

  it('keeps waiting when an earlier volume finishes mounting first', () => {
    const { update, jumpToMeasurement, finishMount } = setup({ gridUIDs: ['standard'] });

    update('first');
    finishMount('standard');
    expect(jumpToMeasurement).not.toHaveBeenCalled();

    finishMount('bone');
    expect(jumpToMeasurement).toHaveBeenCalledTimes(1);
  });

  it('only makes the latest jump when two are requested before the volume is mounted', () => {
    const { update, jumpToMeasurement, listeners, finishMount } = setup({ gridUIDs: ['sr'] });

    update('first');
    update('second');
    expect(jumpToMeasurement).not.toHaveBeenCalled();

    finishMount('bone');
    expect(jumpToMeasurement.mock.calls).toEqual([['default', 'second']]);
    expect(listeners.size).toBe(0);
  });

  it('does not jump when something else was put in the viewport meanwhile', () => {
    const { state, update, jumpToMeasurement, listeners, finishMount } = setup({
      gridUIDs: ['sr'],
    });

    update('first');
    state.gridUIDs = ['other'];
    finishMount('other');
    expect(jumpToMeasurement).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it('stops waiting when the viewport is removed, not on other grid changes', () => {
    const { state, update, listeners, gridListeners, changeGrid } = setup({ gridUIDs: ['sr'] });

    update('first');
    changeGrid();
    expect(listeners.size).toBe(1);

    state.isInLayout = false;
    changeGrid();
    expect(listeners.size).toBe(0);
    expect(gridListeners.size).toBe(0);
  });

  it('jumps right away in a volume that is already mounted', () => {
    const { update, jumpToMeasurement, listeners } = setup({
      gridUIDs: REQUESTED,
      mountedUID: 'bone',
    });

    update('first');
    expect(jumpToMeasurement).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });

  it('only applies the update of a stack, and drops a jump that was waiting', () => {
    const { update, jumpToMeasurement, listeners } = setup({ gridUIDs: ['sr'] });

    update('first');
    update('second', 'stack');
    expect(jumpToMeasurement).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });
});

import {
  getDisplaySetInstanceUIDsForStoredPosition,
  getViewportUpdateKeepingDerivedOverlays,
  shouldAddDerivedDisplaySetAsLayer,
} from './hydrationUtils';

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

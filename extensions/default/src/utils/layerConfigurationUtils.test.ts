import {
  configureViewportForLayerAddition,
  configureViewportForLayerRemoval,
  DEFAULT_OPACITY,
} from './layerConfigurationUtils';

/**
 * Services of a mounted viewport that shows a CT and takes a layer from the
 * data overlay menu: a PT, a SEG or an RTSTRUCT of the CT or of another
 * series. `dataShape` is the shape of the data that OHIF mounted in it.
 */
function makeServicesManager(dataShape = 'volume') {
  const displaySets = {
    ct: { displaySetInstanceUID: 'ct', Modality: 'CT' },
    pt: { displaySetInstanceUID: 'pt', Modality: 'PT' },
    segOfCT: {
      displaySetInstanceUID: 'segOfCT',
      Modality: 'SEG',
      isOverlayDisplaySet: true,
      referencedDisplaySetInstanceUID: 'ct',
    },
    segOfMR: {
      displaySetInstanceUID: 'segOfMR',
      Modality: 'SEG',
      isOverlayDisplaySet: true,
      referencedDisplaySetInstanceUID: 'mr',
    },
    rtOfCT: {
      displaySetInstanceUID: 'rtOfCT',
      Modality: 'RTSTRUCT',
      isOverlayDisplaySet: true,
      referencedDisplaySetInstanceUID: 'ct',
    },
    rtOfPT: {
      displaySetInstanceUID: 'rtOfPT',
      Modality: 'RTSTRUCT',
      isOverlayDisplaySet: true,
      referencedDisplaySetInstanceUID: 'pt',
    },
  };

  return {
    services: {
      cornerstoneViewportService: {
        getCornerstoneViewport: () => ({}),
        getViewportInfo: () => ({ getDataShape: () => dataShape }),
        getOrientation: () => 'axial',
      },
      displaySetService: { getDisplaySetByUID: (uid: string) => displaySets[uid] },
      customizationService: { getCustomization: () => undefined },
    },
  } as unknown as AppTypes.ServicesManager;
}

function addLayer(displaySetInstanceUID: string, dataShape?: string) {
  return configureViewportForLayerAddition({
    viewport: { viewportId: 'default', displaySetInstanceUIDs: ['ct'], viewportOptions: {} },
    displaySetInstanceUID,
    currentDisplaySetUIDs: ['ct'],
    servicesManager: makeServicesManager(dataShape),
  });
}

function addPT() {
  return addLayer('pt');
}

describe('a display set added as a layer from the data overlay menu', () => {
  it('starts over a live viewport at the opacity that 3.13 drew the 0.9 of the menu with', () => {
    const legacyLook = 1 - (1 - DEFAULT_OPACITY) ** 0.125;

    const { displaySetOptions } = addPT();

    expect(displaySetOptions[0]).toEqual({});
    expect(displaySetOptions[1].colormap).toEqual({ name: 'hsv' });
    expect(displaySetOptions[1].opacity).toBe(0.25);
    expect(displaySetOptions[1].opacity).toBeCloseTo(legacyLook, 3);
  });
});

describe('the viewport type of a viewport that takes a layer from the data overlay menu', () => {
  it.each([
    ['a PT', 'pt'],
    ['a SEG of the CT', 'segOfCT'],
    ['a SEG of another series', 'segOfMR'],
    ['an RTSTRUCT of the CT', 'rtOfCT'],
  ])('keeps a stack a stack for %s: Cornerstone3D places it by position', (_name, uid) => {
    expect(addLayer(uid, 'stack').viewportOptions.viewportType).toBe('stack');
  });

  it('shows an RTSTRUCT of another display set in a viewport of type volume (M103)', () => {
    expect(addLayer('rtOfPT', 'stack').viewportOptions.viewportType).toBe('volume');
  });

  it('keeps a viewport whose data OHIF mounted as volumes a volume', () => {
    expect(addLayer('pt', 'volume').viewportOptions.viewportType).toBe('volume');
  });
});
describe('configureViewportForLayerRemoval', () => {
  type DisplaySetStub = {
    displaySetInstanceUID?: string;
    isOverlayDisplaySet: boolean;
    referencedDisplaySetInstanceUID?: string;
  };

  const createServicesManager = (displaySets: Record<string, DisplaySetStub>) =>
    ({
      services: {
        cornerstoneViewportService: {
          getViewportInfo: () => ({ getDataShape: () => 'stack' }),
          getOrientation: jest.fn(),
        },
        displaySetService: {
          getDisplaySetByUID: jest.fn(uid => displaySets[uid]),
        },
      },
    }) as unknown as AppTypes.ServicesManager;

  it('keeps the referenced images when removing the only overlay display set', () => {
    const overlayDisplaySetInstanceUID = 'rtstruct-display-set';
    const referencedDisplaySetInstanceUID = 'pet-display-set';
    const viewport = {
      viewportId: 'default',
      displaySetInstanceUIDs: [overlayDisplaySetInstanceUID],
      displaySetOptions: [{}],
      viewportOptions: { orientation: 'axial', viewportType: 'stack' },
    };
    const displaySets = {
      [overlayDisplaySetInstanceUID]: {
        displaySetInstanceUID: overlayDisplaySetInstanceUID,
        isOverlayDisplaySet: true,
        referencedDisplaySetInstanceUID,
      },
      [referencedDisplaySetInstanceUID]: {
        displaySetInstanceUID: referencedDisplaySetInstanceUID,
        isOverlayDisplaySet: false,
      },
    };
    const servicesManager = createServicesManager(displaySets);

    configureViewportForLayerRemoval({
      viewport,
      displaySetInstanceUID: overlayDisplaySetInstanceUID,
      currentDisplaySetUIDs: [overlayDisplaySetInstanceUID],
      servicesManager,
    });

    expect(viewport.displaySetInstanceUIDs).toEqual([referencedDisplaySetInstanceUID]);
  });

  it('does not duplicate referenced images that are already configured', () => {
    const overlayDisplaySetInstanceUID = 'rtstruct-display-set';
    const referencedDisplaySetInstanceUID = 'pet-display-set';
    const viewport = {
      viewportId: 'default',
      displaySetInstanceUIDs: [referencedDisplaySetInstanceUID, overlayDisplaySetInstanceUID],
      displaySetOptions: [{}, {}],
      viewportOptions: { orientation: 'axial', viewportType: 'stack' },
    };
    const servicesManager = createServicesManager({
      [overlayDisplaySetInstanceUID]: {
        isOverlayDisplaySet: true,
        referencedDisplaySetInstanceUID,
      },
      [referencedDisplaySetInstanceUID]: { isOverlayDisplaySet: false },
    });

    configureViewportForLayerRemoval({
      viewport,
      displaySetInstanceUID: overlayDisplaySetInstanceUID,
      currentDisplaySetUIDs: viewport.displaySetInstanceUIDs,
      servicesManager,
    });

    expect(viewport.displaySetInstanceUIDs).toEqual([referencedDisplaySetInstanceUID]);
  });
});

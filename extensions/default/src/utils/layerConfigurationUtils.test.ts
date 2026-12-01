import { configureViewportForLayerAddition, DEFAULT_OPACITY } from './layerConfigurationUtils';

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

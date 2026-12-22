import { adaptersRT, adaptersSEG } from '@cornerstonejs/adapters';
import commandsModule from './commandsModule';

jest.mock('@cornerstonejs/adapters', () => ({
  version: '9.9.9',
  adaptersSEG: {
    Cornerstone3D: { Segmentation: { generateSegmentation: jest.fn(() => ({ dataset: {} })) } },
  },
  adaptersRT: {
    Cornerstone3D: { RTSS: { generateRTSSFromRepresentation: jest.fn(async () => ({})) } },
  },
}));
jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  cache: {
    getImage: (imageId: string) =>
      imageId === 'seg:0'
        ? {
            imageId,
            referencedImageId: 'ref:0',
            getPixelData: () => new Uint8Array([1]),
            rows: 1,
            columns: 1,
          }
        : { imageId },
    getVolume: () => undefined,
  },
}));
jest.mock('@cornerstonejs/tools', () => ({
  segmentation: {
    state: {
      getSegmentation: () => ({
        segmentationId: 'seg',
        segments: { 1: { segmentIndex: 1, label: 'Liver', color: [255, 0, 0, 255] } },
        representationData: {
          Labelmap: { imageIds: ['seg:0'], referencedImageIds: ['ref:0'] },
          Contour: {},
        },
      }),
    },
  },
}));
jest.mock('@ohif/extension-default', () => ({
  createReportDialogPrompt: jest.fn(),
  useUIStateStore: jest.fn(),
}));

const { generateSegmentation } = adaptersSEG.Cornerstone3D.Segmentation;
const { generateRTSSFromRepresentation } = adaptersRT.Cornerstone3D.RTSS;

const OHIF_WRITER = {
  Manufacturer: 'OHIF',
  ManufacturerModelName: '@cornerstonejs/adapters',
  SoftwareVersions: ['OHIF 3.14.0', 'CS3D 9.9.9'],
};

const stored = {
  segmentationId: 'seg',
  segments: { 1: { segmentIndex: 1, label: 'Liver' } as { color?: number[] } },
};

function getActions() {
  const segmentationService = {
    getSegmentation: () => stored,
    getSegmentColor: () => [0, 0, 255, 255],
  };
  const { actions } = commandsModule({
    servicesManager: {
      services: { segmentationService, customizationService: { getCustomization: () => {} } },
    },
    extensionManager: { getActiveDataSourceDefinition: () => ({}) },
    commandsManager: {},
  } as never);
  return actions;
}

describe('SEG and RTSTRUCT writer header', () => {
  const env = { ...process.env };

  beforeEach(() => {
    process.env.VERSION_NUMBER = '3.14.0';
    jest.clearAllMocks();
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('names OHIF and the CS3D adapters as the writer of the SEG', async () => {
    await getActions().generateSegmentation({ segmentationId: 'seg' });

    expect(jest.mocked(generateSegmentation).mock.calls[0][3]).toMatchObject(OHIF_WRITER);
  });

  it('names OHIF and the CS3D adapters as the writer of the RTSTRUCT', async () => {
    await getActions().generateContour({ segmentationId: 'seg' });

    expect(jest.mocked(generateRTSSFromRepresentation).mock.calls[0][1]).toMatchObject(OHIF_WRITER);
  });

  it('keeps a writer value that the caller gives', async () => {
    const options = { Manufacturer: 'Site viewer' };
    const actions = getActions();
    await actions.generateSegmentation({ segmentationId: 'seg', options });
    await actions.generateContour({ segmentationId: 'seg', options });

    expect(jest.mocked(generateSegmentation).mock.calls[0][3].Manufacturer).toBe('Site viewer');
    expect(jest.mocked(generateRTSSFromRepresentation).mock.calls[0][1].Manufacturer).toBe(
      'Site viewer'
    );
  });

  it('writes the stored segment color into an RTSTRUCT without changing the segmentation', async () => {
    await getActions().generateContour({ segmentationId: 'seg' });

    const [written] = jest.mocked(generateRTSSFromRepresentation).mock.calls[0];
    expect(written.segments[1].color).toEqual([0, 0, 255, 255]);
    expect(stored.segments[1].color).toBeUndefined();
  });
});

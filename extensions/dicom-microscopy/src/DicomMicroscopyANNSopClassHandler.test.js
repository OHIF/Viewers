import getDicomMicroscopyANNSopClassHandler from './DicomMicroscopyANNSopClassHandler';
import loadAnnotation from './utils/loadAnnotation';

jest.mock('./utils/loadAnnotation', () => jest.fn(() => Promise.resolve()));

const annotation = (SOPInstanceUID, ContentDate) => ({
  StudyInstanceUID: 'study-1',
  SeriesInstanceUID: 'ann-series',
  SOPInstanceUID,
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.91.1',
  SeriesNumber: 9,
  ContentDate,
  ContentTime: '120000',
});

describe('DicomMicroscopyANNSopClassHandler extendDisplaySet', () => {
  afterEach(() => {
    jest.mocked(loadAnnotation).mockClear();
  });

  it('serves the bulkAnnotation handler name of the split rules, with no legacy builder', () => {
    const handler = getDicomMicroscopyANNSopClassHandler();
    expect(handler.handlerNames).toEqual(['bulkAnnotation']);
    expect(handler.getDisplaySetsFromSeries).toBeUndefined();
  });

  it('shows the most recent instance of the series, and loads with the service options', async () => {
    const slide = { Modality: 'SM', StudyInstanceUID: 'study-1', displaySetInstanceUID: 'slide' };
    const servicesManager = {
      services: {
        displaySetService: { getActiveDisplaySets: () => [slide] },
        microscopyService: {},
      },
    };
    const extensionManager = {};
    const displaySet = {
      displaySetInstanceUID: 'ann-ds',
      instances: [annotation('ann-1', '20250101'), annotation('ann-2', '20260101')],
    };

    getDicomMicroscopyANNSopClassHandler().extendDisplaySet(displaySet, {
      servicesManager,
      extensionManager,
    });

    expect(displaySet).toMatchObject({
      displaySetInstanceUID: 'ann-ds',
      Modality: 'ANN',
      plugin: 'microscopy',
      isOverlayDisplaySet: true,
      SOPInstanceUID: 'ann-2',
      SeriesDate: '20260101',
    });

    expect(displaySet.instance.SOPInstanceUID).toBe('ann-2');
    const { signal } = new AbortController();
    await displaySet.load({ signal });

    expect(loadAnnotation).toHaveBeenCalledWith({
      signal,
      microscopyService: servicesManager.services.microscopyService,
      displaySet,
      extensionManager,
      servicesManager,
    });
  });
});

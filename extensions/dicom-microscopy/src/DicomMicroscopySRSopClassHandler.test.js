import getDicomMicroscopySRSopClassHandler from './DicomMicroscopySRSopClassHandler';
import loadSR from './utils/loadSR';

jest.mock('./utils/loadSR', () => jest.fn(() => Promise.resolve()));

const COMPREHENSIVE_3D_SR = '1.2.840.10008.5.1.4.1.1.88.34';

/** A Comprehensive 3D SR whose one measurement group names `frameOfReferenceUID`. */
const report = (SOPInstanceUID, frameOfReferenceUID) => ({
  StudyInstanceUID: 'study-1',
  SeriesInstanceUID: 'sr-series',
  SOPInstanceUID,
  SOPClassUID: COMPREHENSIVE_3D_SR,
  SeriesDescription: 'Slide findings',
  SeriesNumber: 7,
  ContentDate: '20260101',
  ContentTime: '101010',
  ContentSequence: [
    {
      ConceptNameCodeSequence: { CodeValue: '126010' },
      ContentSequence: [
        {
          ConceptNameCodeSequence: { CodeValue: '125007' },
          ContentSequence: [
            {
              ConceptNameCodeSequence: { CodeValue: '111030' },
              ReferencedFrameOfReferenceUID: frameOfReferenceUID,
            },
          ],
        },
      ],
    },
  ],
});

describe('DicomMicroscopySRSopClassHandler extendDisplaySet', () => {
  afterEach(() => {
    jest.mocked(loadSR).mockClear();
  });

  it('serves the structuredReport handler name of the split rules, with no legacy builder', () => {
    const handler = getDicomMicroscopySRSopClassHandler();
    expect(handler.handlerNames).toEqual(['structuredReport']);
    expect(handler.getDisplaySetsFromSeries).toBeUndefined();
  });

  it('gives an SR that is not Comprehensive 3D SR to the unsupported handler', () => {
    const unsupported = { extendDisplaySet: jest.fn() };
    const extensionManager = { getModuleEntry: jest.fn(() => unsupported) };
    const handler = getDicomMicroscopySRSopClassHandler();
    const displaySet = {
      instances: [{ SOPClassUID: '1.2.840.10008.5.1.4.1.1.88.11' }], // Basic Text SR
    };
    const options = { extensionManager, servicesManager: { services: {} } };

    handler.extendDisplaySet(displaySet, options);

    expect(extensionManager.getModuleEntry).toHaveBeenCalledWith(
      '@ohif/extension-default.sopClassHandlerModule.not-supported-display-sets-handler'
    );
    expect(unsupported.extendDisplaySet).toHaveBeenCalledWith(displaySet, options);
    expect(displaySet.plugin).toBeUndefined();
  });

  // Each stored report is a display set of its own: a second report of the
  // series reads its own content, not the one of the first report.
  it('reads the report the display set holds', () => {
    const slide = {
      displaySetInstanceUID: 'slide-ds',
      Modality: 'SM',
      StudyInstanceUID: 'study-1',
      SeriesInstanceUID: 'slide-series',
      FrameOfReferenceUID: 'frame-2',
    };
    const displaySetService = { getActiveDisplaySets: () => [slide] };
    const microscopyService = {};
    const handler = getDicomMicroscopySRSopClassHandler();
    const second = report('sr-2', 'frame-2');
    const displaySet = { displaySetInstanceUID: 'sr-ds-2', instances: [second] };

    handler.extendDisplaySet(displaySet, {
      servicesManager: { services: { displaySetService, microscopyService } },
      extensionManager: {},
    });

    expect(displaySet).toMatchObject({
      plugin: 'microscopy',
      isOverlayDisplaySet: true,
      SOPInstanceUID: 'sr-2',
      ReferencedFrameOfReferenceUID: 'frame-2',
      SeriesDate: '20260101',
      SeriesTime: '101010',
    });
    expect(displaySet.instance).toBe(second);
    expect(displaySet.resolveReferences()).toEqual([slide.displaySetInstanceUID]);
  });

  it('finds its slide by its first region, although its first group has none', () => {
    const slide = id => ({
      displaySetInstanceUID: id,
      Modality: 'SM',
      StudyInstanceUID: 'study-1',
      SeriesInstanceUID: id,
      FrameOfReferenceUID: id + '-frame',
    });
    const displaySetService = { getActiveDisplaySets: () => [slide('a'), slide('b')] };
    const stored = report('sr-1', 'b-frame');
    const [measurements] = stored.ContentSequence;
    measurements.ContentSequence.unshift({
      ConceptNameCodeSequence: { CodeValue: '125007' },
      ContentSequence: [],
    });
    const displaySet = { displaySetInstanceUID: 'sr-ds', instances: [stored] };

    getDicomMicroscopySRSopClassHandler().extendDisplaySet(displaySet, {
      servicesManager: { services: { displaySetService, microscopyService: {} } },
      extensionManager: {},
    });

    expect(displaySet.resolveReferences()).toEqual(['b']);
  });

  // `DisplaySetService.load` calls the load with its options; the report draws
  // on the slide that it references.
  it('loads on its source display set whatever options the service passes', async () => {
    const slide = {
      displaySetInstanceUID: 'slide-ds',
      Modality: 'SM',
      StudyInstanceUID: 'study-1',
      SeriesInstanceUID: 'slide-series',
      FrameOfReferenceUID: 'frame-1',
    };
    const displaySetService = { getActiveDisplaySets: () => [slide] };
    const microscopyService = {};
    const handler = getDicomMicroscopySRSopClassHandler();
    const displaySet = { displaySetInstanceUID: 'sr-ds', instances: [report('sr-1', 'frame-1')] };
    handler.extendDisplaySet(displaySet, {
      servicesManager: { services: { displaySetService, microscopyService } },
      extensionManager: {},
    });

    await displaySet.load({ signal: new AbortController().signal, onProgress: jest.fn() });

    expect(loadSR).toHaveBeenCalledTimes(1);
    expect(loadSR).toHaveBeenCalledWith(microscopyService, displaySet, slide);
  });
});

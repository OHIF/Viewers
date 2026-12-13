const mockGetUIDsFromImageID = jest.fn();
const mockAddSRAnnotation = jest.fn();

jest.mock('@ohif/core', () => ({
  utils: {
    sopClassDictionary: {
      BasicTextSR: 'basic-text-sr',
      EnhancedSR: 'enhanced-sr',
      ComprehensiveSR: 'comprehensive-sr',
      Comprehensive3DSR: 'comprehensive-3d-sr',
      XRayRadiationDoseSR: 'xray-radiation-dose-sr',
    },
    sortStudyInstances: jest.fn(),
    sortDisplaySetsCopy: (sets: unknown[]) => [...sets],
    getLatestInstanceDateTime: () => ({}),
    guid: () => 'display-set-1',
  },
  classes: {
    MetadataProvider: {
      getUIDsFromImageID: (...args: unknown[]) => mockGetUIDsFromImageID(...args),
    },
  },
  DisplaySetMessageList: class {},
  Types: {},
}));

jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));

jest.mock('@cornerstonejs/adapters', () => ({
  adaptersSR: {
    Cornerstone3D: { TEXT_ANNOTATION_POSITION: {}, COMMENT_CODE: {}, CodeScheme: {} },
  },
}));

jest.mock('./utils/addSRAnnotation', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockAddSRAnnotation(...args),
}));

jest.mock('./utils/isRehydratable', () => ({ __esModule: true, default: jest.fn() }));

import getSopClassHandlerModule, {
  _checkIfCanAddMeasurementsToDisplaySet,
  _processNonGeometricallyDefinedMeasurement,
  releaseReports,
} from './getSopClassHandlerModule';
import { SOPClassHandlerId } from './id';

const servicesManager = {
  services: { customizationService: { getCustomization: () => undefined } },
};

const srWithOneMeasurementOn = (SOPInstanceUID: string, ReferencedFrameNumber?: number[]) => ({
  SOPClassUID: 'comprehensive-sr',
  measurements: [
    {
      loaded: false,
      coords: [
        {
          ReferencedSOPSequence: {
            ReferencedSOPInstanceUID: SOPInstanceUID,
            ReferencedFrameNumber,
          },
        },
      ],
    },
  ],
});

describe('_checkIfCanAddMeasurementsToDisplaySet', () => {
  beforeEach(() => {
    mockGetUIDsFromImageID.mockReset();
    mockAddSRAnnotation.mockReset();
  });

  // Loading an SR after a segmentation was opened ended the session: the hydrated
  // segmentation's display set carries labelmap `derived:` image ids, which resolve
  // to no UIDs.
  it('leaves the display set of a hydrated segmentation alone', () => {
    const srDisplaySet = srWithOneMeasurementOn('sop-1');
    const segDisplaySet = {
      displaySetInstanceUID: 'seg',
      Modality: 'SEG',
      isDerivedDisplaySet: true,
      images: [{ imageId: 'derived:labelmap-1' }],
    };
    const dataSource = { getImageIdsForDisplaySet: jest.fn(() => ['derived:labelmap-1']) };
    mockGetUIDsFromImageID.mockReturnValue(undefined);

    expect(() =>
      _checkIfCanAddMeasurementsToDisplaySet(
        srDisplaySet as never,
        segDisplaySet as never,
        dataSource,
        servicesManager as never
      )
    ).not.toThrow();

    expect(dataSource.getImageIdsForDisplaySet).not.toHaveBeenCalled();
    expect(srDisplaySet.measurements[0].loaded).toBe(false);
  });

  // A segmentation that the client makes carries `isDerived` and
  // `isOverlayDisplaySet`, and it carries no `isDerivedDisplaySet`.
  it('leaves the display set of a segmentation that the client made alone', () => {
    const srDisplaySet = srWithOneMeasurementOn('sop-1');
    const clientSegDisplaySet = {
      displaySetInstanceUID: 'seg-in-client',
      Modality: 'SEG',
      madeInClient: true,
      isDerived: true,
      isOverlayDisplaySet: true,
    };
    const dataSource = { getImageIdsForDisplaySet: jest.fn(() => []) };

    _checkIfCanAddMeasurementsToDisplaySet(
      srDisplaySet as never,
      clientSegDisplaySet as never,
      dataSource,
      servicesManager as never
    );

    expect(dataSource.getImageIdsForDisplaySet).not.toHaveBeenCalled();
    expect(srDisplaySet.measurements[0].loaded).toBe(false);
  });

  // A custom SOP class handler, or a custom data source, can give an image id
  // that the metadata provider does not know, and it can set no derived flag.
  it('skips an image id that the metadata provider does not know', () => {
    const srDisplaySet = srWithOneMeasurementOn('sop-1');
    const displaySet = { displaySetInstanceUID: 'custom', Modality: 'OT' };
    const dataSource = {
      getImageIdsForDisplaySet: jest.fn(() => ['custom:unknown-1', 'wadors:known-1']),
    };
    mockGetUIDsFromImageID.mockImplementation(imageId =>
      imageId === 'wadors:known-1' ? { SOPInstanceUID: 'sop-1', frameNumber: '1' } : undefined
    );

    expect(() =>
      _checkIfCanAddMeasurementsToDisplaySet(
        srDisplaySet as never,
        displaySet as never,
        dataSource,
        servicesManager as never
      )
    ).not.toThrow();

    expect(srDisplaySet.measurements[0]).toMatchObject({
      loaded: true,
      imageId: 'wadors:known-1',
    });
  });

  it('still places a measurement on the source image it references', () => {
    const srDisplaySet = srWithOneMeasurementOn('sop-1');
    const sourceDisplaySet = { displaySetInstanceUID: 'nm', Modality: 'NM' };
    const imageId = 'wadors:https://host/studies/st/series/se/instances/sop-1/frames/1';
    const dataSource = { getImageIdsForDisplaySet: jest.fn(() => [imageId]) };
    mockGetUIDsFromImageID.mockReturnValue({ SOPInstanceUID: 'sop-1', frameNumber: '1' });

    _checkIfCanAddMeasurementsToDisplaySet(
      srDisplaySet as never,
      sourceDisplaySet as never,
      dataSource,
      servicesManager as never
    );

    expect(mockAddSRAnnotation).toHaveBeenCalledWith(
      expect.objectContaining({ imageId, displaySet: sourceDisplaySet })
    );
    expect(srDisplaySet.measurements[0]).toMatchObject({
      loaded: true,
      imageId,
      displaySetInstanceUID: 'nm',
    });
  });

  // An empty ReferencedFrameNumber is invalid DICOM, but some writers emit it;
  // dcmjs 1.0 naturalizes it as [], and 0.52 gave null. Both mean frame 1.
  it('places a measurement with an empty ReferencedFrameNumber on frame 1', () => {
    const srDisplaySet = srWithOneMeasurementOn('sop-1', []);
    const imageId = 'wadors:https://host/studies/st/series/se/instances/sop-1/frames/1';
    const dataSource = { getImageIdsForDisplaySet: jest.fn(() => [imageId]) };
    mockGetUIDsFromImageID.mockReturnValue({ SOPInstanceUID: 'sop-1', frameNumber: '1' });

    _checkIfCanAddMeasurementsToDisplaySet(
      srDisplaySet as never,
      { displaySetInstanceUID: 'ct', Modality: 'CT' } as never,
      dataSource,
      servicesManager as never
    );

    expect(srDisplaySet.measurements[0]).toMatchObject({ loaded: true, imageId, frameNumber: 1 });
  });
});

describe('_processNonGeometricallyDefinedMeasurement', () => {
  // Cornerstone3D adds a HAS CONCEPT MOD calibration item to each NUM of a
  // calibrated SR. Only the first NUM also has the SCOORD.
  it('keeps the labels of a calibrated SR with several NUM items', () => {
    const calibration = { ValueType: 'CODE', RelationshipType: 'HAS CONCEPT MOD' };
    const num = (CodeMeaning, NumericValue, ContentSequence?) => ({
      ValueType: 'NUM',
      ConceptNameCodeSequence: { CodeMeaning },
      MeasuredValueSequence: { NumericValue, MeasurementUnitsCodeSequence: { CodeValue: 'mm' } },
      ContentSequence,
    });
    const scoord = { ValueType: 'SCOORD', GraphicType: 'CIRCLE', GraphicData: [0, 0, 1, 1] };
    const measurement = _processNonGeometricallyDefinedMeasurement([
      { ValueType: 'UIDREF', UID: 'uid-1', ConceptNameCodeSequence: {} },
      {
        ValueType: 'TEXT',
        TextValue: 'tracking',
        ConceptNameCodeSequence: { CodeValue: '112039' },
      },
      num('Perimeter', [6.28], [scoord, calibration]),
      num('Area', [3.14], calibration),
      num('Radius', [], calibration),
      num('Mean', [1, 2, 3]),
      { ...num('Max', [], calibration), MeasuredValueSequence: [] },
    ]);

    expect(measurement.coords).toHaveLength(1);
    expect(measurement.labels).toEqual([
      { label: 'Perimeter', value: '6.28 mm' },
      { label: 'Area', value: '3.14 mm' },
      { label: 'Radius', value: ' mm' },
      { label: 'Mean', value: '1.00, 2.00, 3.00 mm' },
    ]);
  });
});

describe('getSopClassHandlerModule', () => {
  afterEach(() => releaseReports());

  function makeReport() {
    const report = (id: string) => ({
      StudyInstanceUID: 'study',
      SeriesInstanceUID: 'series',
      SOPClassUID: 'enhanced-sr',
      SOPInstanceUID: id,
      imageId: 'dicom:' + id,
      ContentSequence: [{ ValueType: 'CONTAINER', GraphicData: { BulkDataURI: id } }],
    });
    const bulkDataURI = jest.fn();
    const mapped = jest.fn().mockReturnValue([]);
    const handlers = getSopClassHandlerModule({
      servicesManager: {
        services: {
          displaySetService: { activeDisplaySets: [] },
          measurementService: { getSourceMappings: mapped },
        },
      },
      extensionManager: { getDataSources: () => [{ retrieve: { bulkDataURI } }] },
    } as never);
    const [ds] = handlers[0].getDisplaySetsFromSeries([report('one')]);
    return { ds, report, bulkDataURI, mapped };
  }

  it('deduplicates concurrent opens and keeps an already accepted report accepted', async () => {
    const { ds, bulkDataURI, mapped } = makeReport();
    bulkDataURI.mockResolvedValue(new Float32Array(3));
    await Promise.all([ds.load(), ds.load()]);
    ds.isHydrated = true;
    await ds.load();
    expect(bulkDataURI).toHaveBeenCalledTimes(1);
    expect(mapped).toHaveBeenCalledTimes(1);
    expect(ds.isHydrated).toBe(true);
  });

  it('discards the first response if a newer SOP in the same series loaded first', async () => {
    const { ds, report, bulkDataURI, mapped } = makeReport();
    let finish: () => void;
    bulkDataURI
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = () => resolve(new Float32Array(3));
          })
      )
      .mockResolvedValue(new Float32Array(3));
    const first = ds.load();
    await Promise.resolve();
    ds.addInstances([report('two')]);
    expect(ds.SOPInstanceUID).toBe('two');
    expect(ds.predecessorImageId).toBe('dicom:two');
    await ds.load();
    ds.isHydrated = true;
    finish();
    await first;
    expect(mapped).toHaveBeenCalledTimes(1);
    expect(ds.isHydrated).toBe(true);
  });

  it('clears the failed request for retry and drops work that finishes after mode exit', async () => {
    const { ds, bulkDataURI, mapped } = makeReport();
    bulkDataURI
      .mockRejectedValueOnce(new Error('bad response'))
      .mockResolvedValue(new Float32Array(3));
    await expect(ds.load()).rejects.toThrow('bad response');
    const retry = ds.load();
    await Promise.resolve();
    releaseReports();
    await retry;
    expect(mapped).not.toHaveBeenCalled();
    expect(ds.isLoaded).toBe(false);
  });
  // No handler listed the X-Ray Radiation Dose SR SOP class, so the viewer showed
  // a dose report as an unsupported series. The report holds no TID 1500
  // measurements, so it belongs in the SR text viewport.
  it('makes a text SR display set of an X-Ray Radiation Dose SR', () => {
    const doseReport = {
      StudyInstanceUID: 'study-1',
      SeriesInstanceUID: 'series-1',
      SOPInstanceUID: 'sop-dose-1',
      SOPClassUID: 'xray-radiation-dose-sr',
      // (113701, DCM, "X-Ray Radiation Dose Report"), the root of TID 10001 and TID 10011
      ConceptNameCodeSequence: { CodeValue: '113701', CodingSchemeDesignator: 'DCM' },
      ContentSequence: [{ ValueType: 'CONTAINER' }],
    };
    const handlers = getSopClassHandlerModule({ servicesManager, extensionManager: {} } as never);
    // The display set service takes the first handler that lists the SOP class.
    const handler = handlers.find(h => h.sopClassUids.includes(doseReport.SOPClassUID));

    expect(handler?.name).toBe('dicom-sr');
    expect(handler.getDisplaySetsFromSeries([doseReport])).toMatchObject([
      { SOPClassHandlerId, isImagingMeasurementReport: false },
    ]);
  });
});

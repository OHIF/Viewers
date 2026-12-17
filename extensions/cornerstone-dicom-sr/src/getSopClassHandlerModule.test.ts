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
    Cornerstone3D: {
      TEXT_ANNOTATION_POSITION: {},
      COMMENT_CODE: { schemeDesignator: 'DCM', value: '121106' },
      CodeScheme: {},
    },
  },
}));

jest.mock('./utils/addSRAnnotation', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockAddSRAnnotation(...args),
}));

jest.mock('./utils/isRehydratable', () => ({ __esModule: true, default: jest.fn() }));

import getSopClassHandlerModule, {
  _checkIfCanAddMeasurementsToDisplaySet,
  _processMeasurement,
  _processNonGeometricallyDefinedMeasurement,
} from './getSopClassHandlerModule';
import { SOPClassHandlerId } from './id';

const servicesManager = {
  services: { customizationService: { getCustomization: () => undefined } },
};

const srWithOneMeasurementOn = (SOPInstanceUID: string) => ({
  SOPClassUID: 'comprehensive-sr',
  measurements: [
    {
      loaded: false,
      coords: [{ ReferencedSOPSequence: { ReferencedSOPInstanceUID: SOPInstanceUID } }],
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
    const srDisplaySet = srWithOneMeasurementOn('sop-1');
    srDisplaySet.measurements[0].coords[0].ReferencedSOPSequence.ReferencedFrameNumber = [];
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
    const num = (CodeMeaning, NumericValue, ContentSequence) => ({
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

describe('_processMeasurement', () => {
  const lesion = { CodeValue: '52988006', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Lesion' };
  const lung = { CodeValue: '39607008', CodingSchemeDesignator: 'SCT', CodeMeaning: 'Lung' };

  const trackingItems = [
    { ValueType: 'UIDREF', ConceptNameCodeSequence: { CodeValue: '112040' }, UID: '1.2.3' },
    {
      ValueType: 'TEXT',
      ConceptNameCodeSequence: { CodeValue: '112039' },
      TextValue: 'Point',
    },
  ];
  const findingItem = {
    ValueType: 'CODE',
    ConceptNameCodeSequence: { CodeValue: '121071', CodeMeaning: 'Finding' },
    ConceptCodeSequence: lesion,
  };
  const findingSiteItem = {
    ValueType: 'CODE',
    ConceptNameCodeSequence: {
      CodeValue: '363698007',
      CodingSchemeDesignator: 'SCT',
      CodeMeaning: 'Finding Site',
    },
    ConceptCodeSequence: lung,
  };

  it('keeps the coded finding and finding sites of a TID 1410 measurement', () => {
    const measurement = _processMeasurement([
      ...trackingItems,
      {
        ValueType: 'SCOORD',
        GraphicType: 'POINT',
        GraphicData: [10, 20],
        ConceptNameCodeSequence: { CodeValue: '111030', CodingSchemeDesignator: 'DCM' },
      },
      findingItem,
      findingSiteItem,
    ]);

    expect(measurement.srFinding).toBe(lesion);
    expect(measurement.srFindingSites).toEqual([lung]);
  });

  it('labels the finding site with its concept name rather than the raw code', () => {
    const measurement = _processMeasurement([
      ...trackingItems,
      {
        ValueType: 'SCOORD',
        GraphicType: 'POINT',
        GraphicData: [10, 20],
        ConceptNameCodeSequence: { CodeValue: '111030', CodingSchemeDesignator: 'DCM' },
      },
      findingSiteItem,
    ]);

    expect(measurement.labels).toContainEqual({ label: 'Finding Site', value: 'Lung' });
    expect(measurement.srFinding).toBeUndefined();
  });

  it('keeps the coded finding of a measurement without geometry', () => {
    const measurement = _processMeasurement([...trackingItems, findingItem]);

    expect(measurement.srFinding).toBe(lesion);
    expect(measurement.srFindingSites).toEqual([]);
  });

  it('keeps an SRT finding site and the comment of a measurement without geometry', () => {
    const srtSite = {
      ValueType: 'CODE',
      ConceptNameCodeSequence: { CodeValue: 'G-C0E3', CodingSchemeDesignator: 'SRT' },
      ConceptCodeSequence: lung,
    };
    const comment = {
      ValueType: 'TEXT',
      ConceptNameCodeSequence: { CodeValue: '121106', CodingSchemeDesignator: 'DCM' },
      TextValue: 'Target A',
    };
    const measurement = _processMeasurement([...trackingItems, findingItem, srtSite, comment]);

    expect(measurement.srFindingSites).toEqual([lung]);
    expect(measurement.srComment).toBe('Target A');
  });
});

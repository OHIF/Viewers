/**
 * Round trips of measurement reports through DICOM Part 10: a report that
 * Cornerstone tools wrote through the real beta SR adapters, extended by
 * another vendor, loaded into the real Cornerstone 6 annotation store,
 * copied by the real working copies of the segmentation service, edited,
 * saved by `generateReport`, written as a file and loaded again. Only the
 * OHIF services around them are stand-ins; no viewport is mounted.
 */
import { metaData } from '@cornerstonejs/core';
import { annotation } from '@cornerstonejs/tools';
import { DicomMetadataStore } from '@ohif/core';

import SegmentationService from '../../../cornerstone/src/services/SegmentationService/SegmentationService';
import { extendStructuredReportDisplaySet } from '../getSopClassHandlerModule';
import generateReport from '../utils/generateReport';
import { codeOf, toList } from './parseMeasurementReport';
import { getStructuredReportSession } from './sessions';
import * as fx from './__tests__/roundtripFixtures';

jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));

metaData.addProvider(fx.roundtripMetadataProvider, 10000);

const EDITABLE = ['Length', 'Bidirectional', 'ArrowAnnotate', 'CircleROI'];

type Dataset = Record<string, any>;

const conceptValue = (item: Dataset) => codeOf(item?.ConceptNameCodeSequence)?.CodeValue;
const rootItem = (dataset: Dataset, codeValue: string) =>
  toList(dataset.ContentSequence).find(item => conceptValue(item) === codeValue);
const groupsOf = (dataset: Dataset) => toList(rootItem(dataset, '126010')?.ContentSequence);
const trackingUIDOf = (group: Dataset) =>
  toList<string>(
    toList(group.ContentSequence).find(item => conceptValue(item) === '112040')?.UID
  )[0];
const groupByTrackingUID = (dataset: Dataset, uid: string) =>
  groupsOf(dataset).find(group => trackingUIDOf(group) === uid);
const itemsOf = (group: Dataset, codeValue: string) =>
  toList(group.ContentSequence).filter(item => conceptValue(item) === codeValue);
const withoutConcept = (group: Dataset, codeValue: string) =>
  toList(group.ContentSequence).filter(item => conceptValue(item) !== codeValue);
const sopsOf = (sequence: unknown) =>
  toList(sequence).flatMap(study =>
    toList(study.ReferencedSeriesSequence).flatMap(series =>
      toList(series.ReferencedSOPSequence).map(sop => sop.ReferencedSOPInstanceUID)
    )
  );

function setup(editable = EDITABLE) {
  const catalog: Dataset[] = [
    fx.imageDisplaySet('ct', [1, 2, 3, 4].map(fx.ctImageId)),
    fx.imageDisplaySet(
      'mf',
      Array.from({ length: fx.MF_FRAMES }, (_, i) => fx.mfImageId(i + 1)),
      fx.MF_SERIES
    ),
    fx.imageDisplaySet('prior', [1, 2].map(fx.priorImageId), fx.PRIOR_SERIES),
  ];
  const displaySetService = {
    EVENTS: { DISPLAY_SETS_ADDED: 'added', DISPLAY_SETS_REMOVED: 'removed' },
    subscribe: () => ({ unsubscribe: () => undefined }),
    getActiveDisplaySets: () => catalog,
    getDisplaySetByUID: (id: string) => catalog.find(ds => ds.displaySetInstanceUID === id),
    getDisplaySetForSOPInstanceUID: jest.fn(),
    notifyDisplaySetUpdated: jest.fn(),
  };
  const servicesManager: Dataset = {
    services: {
      displaySetService,
      viewportGridService: {},
      cornerstoneViewportService: { getCornerstoneViewport: () => undefined },
      measurementService: {
        getSourceMappings: () => editable.map(annotationType => ({ annotationType })),
      },
      customizationService: { getCustomization: () => undefined },
    },
  };
  const segmentationService = new SegmentationService({ servicesManager } as never);
  segmentationService.onModeEnter();
  servicesManager.services.segmentationService = segmentationService;
  const dataSource = { retrieve: { bulkDataURI: jest.fn() } };
  const extensionManager = {
    getDataSources: () => [dataSource],
    getActiveDataSource: () => [dataSource],
  };
  const session = getStructuredReportSession(servicesManager as never, extensionManager as never);
  session.start();

  /** A report as an archive holds it: written to a file, and read from it. */
  const addStoredReport = (dataset: Dataset, displaySetInstanceUID: string) => {
    const stored = fx.throughPart10(dataset);
    stored.imageId = fx.reportImageId(stored.SOPInstanceUID);
    fx.registerReport(stored.imageId, stored);
    const displaySet: Dataset = {
      displaySetInstanceUID,
      instances: [stored],
      dataSourceName: 'dicomweb',
    };
    extendStructuredReportDisplaySet(
      displaySet as never,
      {
        servicesManager,
        extensionManager,
      } as never
    );
    catalog.push(displaySet);
    return displaySet;
  };

  return { catalog, segmentationService, session, addStoredReport };
}

/**
 * A report that the Cornerstone tools wrote through the beta adapters, which
 * another vendor then extended: a coded qualitative evaluation of the Length,
 * a point on two frames with a laterality and a precise volume, a 3D point,
 * and a report-level qualitative evaluation.
 */
function vendorExtendedReport() {
  const length = fx.lengthAnnotation(fx.ctImageId(1), 'Lesion A');
  const bidirectional = fx.bidirectionalAnnotation(fx.ctImageId(2), 'Lesion B');
  const arrow = fx.arrowAnnotation(fx.ctImageId(3), 'Look here', fx.codes.nodule);
  const circle = fx.circleAnnotation(fx.ctImageId(4), 'Liver ROI');
  // On an image that the viewer never loads: it stays pending.
  const later = fx.lengthAnnotation(fx.ctImageId(9), 'Not loaded');
  const written = generateReport([length, bidirectional, arrow, circle, later], {
    SeriesInstanceUID: fx.SR_SERIES,
    SeriesNumber: 4001,
    SeriesDescription: 'Measurements',
  });
  const report = fx.throughPart10(written);

  const measurements = rootItem(report, '126010');
  const groups = toList(measurements.ContentSequence);
  const lengthGroup = groups[0];
  lengthGroup.ContentSequence = [
    ...toList(lengthGroup.ContentSequence),
    fx.qualitativeEvaluation(fx.codes.margin, fx.codes.spiculated),
  ];
  measurements.ContentSequence = [
    ...groups,
    fx.vendorPointGroup('1.2.826.0.1.3680043.8.498.77.90', [2, 3]),
    fx.vendorPoint3DGroup('1.2.826.0.1.3680043.8.498.77.91'),
  ];
  report.ContentSequence = [...toList(report.ContentSequence), fx.reportQualitativeEvaluations()];
  report.CurrentRequestedProcedureEvidenceSequence = [
    ...toList(report.CurrentRequestedProcedureEvidenceSequence),
    {
      StudyInstanceUID: fx.STUDY,
      ReferencedSeriesSequence: [
        {
          SeriesInstanceUID: fx.MF_SERIES,
          ReferencedSOPSequence: [
            { ReferencedSOPClassUID: fx.MF_CLASS, ReferencedSOPInstanceUID: fx.MF_SOP },
          ],
        },
      ],
    },
  ];
  report.SOPClassUID = fx.COMPREHENSIVE_3D_SR;
  return report;
}

describe('a measurement report saved again', () => {
  let context: ReturnType<typeof setup>;

  beforeEach(() => {
    context = setup();
  });

  afterEach(() => {
    context.session.end();
    context.segmentationService.destroy();
    annotation.state.removeAllAnnotations();
  });

  async function loadAndCopy() {
    const sr = context.addStoredReport(vendorExtendedReport(), 'sr-1');
    await sr.load({});
    const copy = context.segmentationService.createAnnotationWorkingCopy({
      sourceCollectionId: 'sr-1',
    });
    const records = () => annotation.state.getAnnotations({ collectionId: copy.collectionId });
    const byTrackingUID = (uid: string) =>
      records().find(record => record.data.TrackingUniqueIdentifier === uid);
    return { sr, stored: sr.instance as Dataset, records, byTrackingUID };
  }

  it('loads every finding: the tool ones as tools, the rest as the report draws them', async () => {
    const { sr } = await loadAndCopy();

    expect(
      sr.measurements.map(finding => [finding.status, finding.isNative ? 'native' : 'display'])
    ).toEqual([
      ['shown', 'native'],
      ['shown', 'native'],
      ['shown', 'native'],
      ['shown', 'native'],
      ['pending', 'display'],
      ['shown', 'display'],
      ['shown', 'display'],
    ]);
    // The point is drawn on the first frame it lists; it keeps both.
    expect(sr.measurements[5]).toMatchObject({ frameNumber: 2, frameNumbers: [2, 3] });
  });

  it('writes an unchanged copy, hidden findings included, as the report stored it', async () => {
    const { stored, records } = await loadAndCopy();
    for (const record of records()) {
      annotation.get(record.annotationUID).display.setVisible(false);
    }

    const saved = fx.throughPart10(generateReport(records(), {}));

    expect(groupsOf(saved).map(group => fx.comparable(group))).toEqual(
      groupsOf(stored).map(group => fx.comparable(group))
    );
    expect(saved.SOPClassUID).toBe(fx.COMPREHENSIVE_3D_SR);
    expect(saved.PatientName).toEqual(stored.PatientName);
    expect(saved.StudyInstanceUID).toBe(fx.STUDY);
    // Saved into a new series, it still names the report whose content it holds.
    expect(sopsOf(saved.PredecessorDocumentsSequence)).toEqual([stored.SOPInstanceUID]);
    expect(saved.SeriesInstanceUID).not.toBe(stored.SeriesInstanceUID);
  });

  it('keeps the list of frames of a moved finding on the same image', async () => {
    const length = fx.lengthAnnotation(fx.mfImageId(2), 'On a cine');
    const report = fx.throughPart10(generateReport([length], {}));
    const scoord = toList(
      toList(groupsOf(report)[0].ContentSequence).find(item => item.ValueType === 'NUM')
        .ContentSequence
    )[0];
    const reference = toList(toList(scoord.ContentSequence)[0].ReferencedSOPSequence)[0];
    // The report says the Length is on frames 2 and 3, which no adapter writes.
    reference.ReferencedFrameNumber = [2, 3];
    const sr = context.addStoredReport(report, 'sr-1');
    await sr.load({});
    expect(sr.measurements[0]).toMatchObject({ isNative: true, frameNumbers: [2, 3] });
    const copy = context.segmentationService.createAnnotationWorkingCopy({
      sourceCollectionId: 'sr-1',
    });
    const [record] = annotation.state.getAnnotations({ collectionId: copy.collectionId });
    record.data.handles.points[0] = fx.world(fx.mfImageId(2), 2, 2);

    const saved = fx.throughPart10(generateReport([record], {}));

    const savedScoord = toList(
      toList(groupsOf(saved)[0].ContentSequence).find(item => item.ValueType === 'NUM')
        .ContentSequence
    )[0];
    expect(fx.comparable(savedScoord.GraphicData)).not.toEqual(fx.comparable(scoord.GraphicData));
    expect(
      toList(toList(savedScoord.ContentSequence)[0].ReferencedSOPSequence)[0].ReferencedFrameNumber
    ).toEqual([2, 3]);
  });

  it('changes only what was edited, and keeps the rest of every finding as stored', async () => {
    const { sr, stored, records, byTrackingUID } = await loadAndCopy();
    const [lengthUID, bidirectionalUID, arrowUID, circleUID, pendingUID] = sr.measurements.map(
      finding => finding.TrackingUniqueIdentifier
    );

    // The Length is moved, as its tool moves a handle and measures again.
    const length = byTrackingUID(lengthUID);
    length.data.handles.points[1] = fx.world(fx.ctImageId(1), 24, 14);
    annotation.state.updateAnnotationData(length.annotationUID, {
      cachedStats: { [`imageId:${fx.ctImageId(1)}`]: { length: 15.5, unit: 'mm' } },
    });
    // The Bidirectional is renamed, the arrow gets another finding, the circle is hidden.
    annotation.state.updateAnnotationData(byTrackingUID(bidirectionalUID).annotationUID, {
      label: 'Target lesion 1',
    });
    annotation.state.updateAnnotationData(byTrackingUID(arrowUID).annotationUID, {
      finding: { ...fx.codes.mass, ref: 'SCT:4147007', text: 'Mass' },
    });
    annotation.get(byTrackingUID(circleUID).annotationUID).display.setVisible(false);

    const saved = fx.throughPart10(
      generateReport(records(), { predecessorImageId: stored.imageId })
    );

    // Every finding is there, in the report's order, under its tracking UID.
    expect(groupsOf(saved).map(trackingUIDOf)).toEqual(groupsOf(stored).map(trackingUIDOf));

    // Unchanged: hidden, pending, another vendor's, 3D. As stored, frames and precision included.
    for (const uid of [circleUID, pendingUID, ...groupsOf(stored).slice(5).map(trackingUIDOf)]) {
      expect(fx.comparable(groupByTrackingUID(saved, uid))).toEqual(
        fx.comparable(groupByTrackingUID(stored, uid))
      );
    }
    const vendorPoint = groupsOf(saved)[5];
    const frames = toList(vendorPoint.ContentSequence).find(
      item => item.ValueType === 'SCOORD'
    ).ContentSequence;
    expect(toList(toList(frames)[0].ReferencedSOPSequence)[0].ReferencedFrameNumber).toEqual([
      2, 3,
    ]);

    // Moved: the adapter writes the geometry and its value, the stored rest stays.
    const savedLength = groupByTrackingUID(saved, lengthUID);
    const storedLength = groupByTrackingUID(stored, lengthUID);
    const [num] = toList(savedLength.ContentSequence).filter(item => item.ValueType === 'NUM');
    expect(toList(toList(num.MeasuredValueSequence)[0].NumericValue)[0]).toBe(15.5);
    const [storedNum] = toList(storedLength.ContentSequence).filter(
      item => item.ValueType === 'NUM'
    );
    expect(fx.comparable(toList(num.ContentSequence)[0].GraphicData)).not.toEqual(
      fx.comparable(toList(storedNum.ContentSequence)[0].GraphicData)
    );
    expect(fx.comparable(toList(toList(num.ContentSequence)[0].ContentSequence)[0])).toEqual(
      fx.comparable(toList(toList(storedNum.ContentSequence)[0].ContentSequence)[0])
    );
    expect(fx.comparable(itemsOf(savedLength, 'RID5709'))).toEqual(
      fx.comparable(itemsOf(storedLength, 'RID5709'))
    );
    expect(fx.comparable(itemsOf(savedLength, '121106'))).toEqual(
      fx.comparable(itemsOf(storedLength, '121106'))
    );

    // Renamed: only the comment changes; the measured values stay as stored.
    const savedBidirectional = groupByTrackingUID(saved, bidirectionalUID);
    const storedBidirectional = groupByTrackingUID(stored, bidirectionalUID);
    expect(fx.comparable(withoutConcept(savedBidirectional, '121106'))).toEqual(
      fx.comparable(withoutConcept(storedBidirectional, '121106'))
    );
    expect(itemsOf(savedBidirectional, '121106').map(item => item.TextValue)).toEqual([
      'Target lesion 1',
    ]);

    // Another finding: only the Finding item changes, written as a code.
    const savedArrow = groupByTrackingUID(saved, arrowUID);
    const storedArrow = groupByTrackingUID(stored, arrowUID);
    expect(itemsOf(savedArrow, '121071').map(item => codeOf(item.ConceptCodeSequence))).toEqual([
      expect.objectContaining({ ...fx.codes.mass }),
    ]);
    expect(codeOf(itemsOf(savedArrow, '121071')[0].ConceptCodeSequence)).not.toHaveProperty('ref');
    expect(fx.comparable(withoutConcept(savedArrow, '121071'))).toEqual(
      fx.comparable(withoutConcept(storedArrow, '121071'))
    );

    // The report is valid: every referenced instance in the evidence and the
    // library, the source named as a predecessor, its own evaluations kept.
    expect(sopsOf(saved.CurrentRequestedProcedureEvidenceSequence).sort()).toEqual(
      [fx.ctSop(1), fx.ctSop(2), fx.ctSop(3), fx.ctSop(4), fx.ctSop(9), fx.MF_SOP].sort()
    );
    // The library of the report as it stored it, then a group of the images it did not list.
    const libraryGroups = toList(rootItem(saved, '111028').ContentSequence);
    expect(fx.comparable(libraryGroups[0])).toEqual(
      fx.comparable(toList(rootItem(stored, '111028').ContentSequence)[0])
    );
    const library = libraryGroups.flatMap(group => toList(group.ContentSequence));
    expect(
      library.map(item => toList(item.ReferencedSOPSequence)[0].ReferencedSOPInstanceUID).sort()
    ).toEqual([fx.ctSop(1), fx.ctSop(2), fx.ctSop(3), fx.ctSop(4), fx.ctSop(9), fx.MF_SOP].sort());
    expect(sopsOf(saved.PredecessorDocumentsSequence)).toEqual([stored.SOPInstanceUID]);
    expect(saved.SeriesInstanceUID).toBe(stored.SeriesInstanceUID);
    expect(saved.InstanceNumber).toBe(Number(stored.InstanceNumber) + 1);
    expect(toList(saved.ContentSequence).map(conceptValue).slice(-2)).toEqual([
      '126010',
      'C0034375',
    ]);
    expect(fx.comparable(rootItem(saved, 'C0034375'))).toEqual(
      fx.comparable(rootItem(stored, 'C0034375'))
    );
    expect(saved.SOPClassUID).toBe(fx.COMPREHENSIVE_3D_SR);

    // And it loads again, with every finding as before.
    const again = context.addStoredReport(saved, 'sr-2');
    await again.load({});
    expect(again.measurements.map(finding => finding.TrackingUniqueIdentifier)).toEqual(
      sr.measurements.map(finding => finding.TrackingUniqueIdentifier)
    );
    expect(again.measurements.map(finding => [finding.status, finding.isNative])).toEqual(
      sr.measurements.map(finding => [finding.status, finding.isNative])
    );
    const relabelled = annotation.state
      .getAnnotations({ collectionId: 'sr-2' })
      .find(record => record.data.TrackingUniqueIdentifier === bidirectionalUID);
    expect(relabelled.data.label).toBe('Target lesion 1');
  });

  it('keeps a second comment of the report when the label changes', async () => {
    const report = vendorExtendedReport();
    const [lengthGroup] = groupsOf(report);
    lengthGroup.ContentSequence = [
      ...toList(lengthGroup.ContentSequence),
      {
        RelationshipType: 'CONTAINS',
        ValueType: 'TEXT',
        ConceptNameCodeSequence: {
          CodeValue: '121106',
          CodingSchemeDesignator: 'DCM',
          CodeMeaning: 'Comment',
        },
        TextValue: 'Reviewed by the tumour board',
      },
    ];
    const sr = context.addStoredReport(report, 'sr-1');
    await sr.load({});
    const copy = context.segmentationService.createAnnotationWorkingCopy({
      sourceCollectionId: 'sr-1',
    });
    const records = annotation.state.getAnnotations({ collectionId: copy.collectionId });
    const length = records.find(
      record => record.data.TrackingUniqueIdentifier === sr.measurements[0].TrackingUniqueIdentifier
    );
    expect(length.data.label).toBe('Lesion A');
    annotation.state.updateAnnotationData(length.annotationUID, { label: 'Lesion A, grown' });

    const saved = fx.throughPart10(generateReport(records, {}));

    expect(
      itemsOf(groupByTrackingUID(saved, sr.measurements[0].TrackingUniqueIdentifier), '121106').map(
        item => item.TextValue
      )
    ).toEqual(['Lesion A, grown', 'Reviewed by the tumour board']);
  });

  it('writes a new measurement after the stored findings, and leaves out a deleted one', async () => {
    const { sr, stored, records, byTrackingUID } = await loadAndCopy();
    const circleUID = sr.measurements[3].TrackingUniqueIdentifier;
    const collectionId = records()[0].collectionId;
    const drawn = fx.lengthAnnotation(fx.ctImageId(2), 'Drawn in the copy');
    expect(annotation.state.addAnnotations([drawn as never], { collectionId })).toHaveLength(1);
    expect(annotation.state.removeAnnotation(byTrackingUID(circleUID).annotationUID)).toBe(true);

    const saved = fx.throughPart10(
      generateReport(records(), { predecessorImageId: stored.imageId })
    );

    const kept = groupsOf(stored)
      .map(trackingUIDOf)
      .filter(uid => uid !== circleUID);
    const savedUIDs = groupsOf(saved).map(trackingUIDOf);
    expect(savedUIDs.slice(0, -1)).toEqual(kept);
    expect(savedUIDs.at(-1)).toMatch(/^2\.25\./);
    expect(itemsOf(groupsOf(saved).at(-1), '121106')[0].TextValue).toBe('Drawn in the copy');
    for (const uid of kept) {
      expect(fx.comparable(groupByTrackingUID(saved, uid))).toEqual(
        fx.comparable(groupByTrackingUID(stored, uid))
      );
    }
    // The image of the deleted circle is no evidence of this report any more.
    expect(sopsOf(saved.CurrentRequestedProcedureEvidenceSequence).sort()).toEqual(
      [fx.ctSop(1), fx.ctSop(2), fx.ctSop(3), fx.ctSop(9), fx.MF_SOP].sort()
    );
  });

  it('keeps an image that the report lists for itself, with what it says of it, after its findings change', async () => {
    const report = vendorExtendedReport();
    // A source image of the findings that no finding references, as a
    // segmentation report lists its source images.
    const [libraryGroup] = toList(rootItem(report, '111028').ContentSequence);
    const ownImage = {
      RelationshipType: 'CONTAINS',
      ValueType: 'IMAGE',
      ReferencedSOPSequence: [
        { ReferencedSOPClassUID: fx.CT_CLASS, ReferencedSOPInstanceUID: fx.ctSop(5) },
      ],
      ContentSequence: [
        {
          RelationshipType: 'HAS ACQ CONTEXT',
          ValueType: 'NUM',
          ConceptNameCodeSequence: {
            CodeValue: '112225',
            CodingSchemeDesignator: 'DCM',
            CodeMeaning: 'Slice Thickness',
          },
          MeasuredValueSequence: [
            {
              MeasurementUnitsCodeSequence: {
                CodeValue: 'mm',
                CodingSchemeDesignator: 'UCUM',
                CodeMeaning: 'millimeter',
              },
              NumericValue: '2.5',
            },
          ],
        },
      ],
    };
    libraryGroup.ContentSequence = [...toList(libraryGroup.ContentSequence), ownImage];
    const [study] = toList(report.CurrentRequestedProcedureEvidenceSequence);
    const [series] = toList(study.ReferencedSeriesSequence);
    series.ReferencedSOPSequence = [
      ...toList(series.ReferencedSOPSequence),
      { ReferencedSOPClassUID: fx.CT_CLASS, ReferencedSOPInstanceUID: fx.ctSop(5) },
    ];
    const sr = context.addStoredReport(report, 'sr-1');
    await sr.load({});
    const copy = context.segmentationService.createAnnotationWorkingCopy({
      sourceCollectionId: 'sr-1',
    });
    const records = () => annotation.state.getAnnotations({ collectionId: copy.collectionId });
    const circle = records().find(
      record => record.data.TrackingUniqueIdentifier === sr.measurements[3].TrackingUniqueIdentifier
    );
    annotation.state.removeAnnotation(circle.annotationUID);

    const saved = fx.throughPart10(generateReport(records(), {}));

    const imagesOf = (dataset: Dataset) =>
      toList(rootItem(dataset, '111028').ContentSequence).flatMap(group =>
        toList(group.ContentSequence)
      );
    const imageOf = (dataset: Dataset, uid: string) =>
      imagesOf(dataset).find(
        item => toList(item.ReferencedSOPSequence)[0].ReferencedSOPInstanceUID === uid
      );
    const listed = imagesOf(saved).map(
      item => toList(item.ReferencedSOPSequence)[0].ReferencedSOPInstanceUID
    );
    expect(listed).toContain(fx.ctSop(5));
    expect(listed).not.toContain(fx.ctSop(4));
    expect(fx.comparable(imageOf(saved, fx.ctSop(5)))).toEqual(
      fx.comparable(imageOf(sr.instance, fx.ctSop(5)))
    );
    expect(toList(imageOf(saved, fx.ctSop(5)).ContentSequence)).toHaveLength(
      ownImage.ContentSequence.length
    );
    expect(sopsOf(saved.CurrentRequestedProcedureEvidenceSequence)).toContain(fx.ctSop(5));
  });

  it('leaves out the values that a moved finding of the viewer no longer has', async () => {
    const { sr, stored, records } = await loadAndCopy();
    const uid = sr.measurements[3].TrackingUniqueIdentifier;
    const circle = records().find(record => record.data.TrackingUniqueIdentifier === uid);
    expect(itemsOf(groupByTrackingUID(stored, uid), '373098007')).toHaveLength(1);
    circle.data.handles.points[1] = fx.world(fx.ctImageId(4), 22, 16);
    // Measured again without a mean, as when the pixels are not loaded yet.
    annotation.state.updateAnnotationData(circle.annotationUID, {
      cachedStats: {
        [`imageId:${fx.ctImageId(4)}`]: {
          area: 44.2,
          areaUnit: 'mm²',
          radius: 4.2,
          radiusUnit: 'mm',
        },
      },
    });

    const saved = fx.throughPart10(generateReport(records(), {}));

    const group = groupByTrackingUID(saved, uid);
    expect(itemsOf(group, '373098007')).toEqual([]);
    expect(trackingUIDOf(group)).toBe(uid);
  });

  it('refuses to save a moved finding that no adapter writes, and names it', async () => {
    const { records, sr } = await loadAndCopy();
    const point = records().find(
      record => record.data.TrackingUniqueIdentifier === sr.measurements[5].TrackingUniqueIdentifier
    );
    annotation.state.updateAnnotationData(point.annotationUID, {
      handles: { ...point.data.handles, points: [fx.world(fx.mfImageId(2), 1, 1)] },
    });

    expect(() => generateReport(records(), {})).toThrow(
      `${point.annotationUID} (DICOMSRDisplay): its geometry changed`
    );
  });

  it('writes a relabelled finding that no adapter reads, with its other content as stored', async () => {
    const { records, sr, stored } = await loadAndCopy();
    const uid = sr.measurements[5].TrackingUniqueIdentifier;
    const point = records().find(record => record.data.TrackingUniqueIdentifier === uid);
    expect(point.data.finding).toMatchObject({ CodeValue: fx.codes.nodule.CodeValue });
    annotation.state.updateAnnotationData(point.annotationUID, { label: 'Right lower lobe' });

    const saved = fx.throughPart10(generateReport(records(), {}));

    const group = groupByTrackingUID(saved, uid);
    expect(fx.comparable(withoutConcept(group, '121106'))).toEqual(
      fx.comparable(toList(groupByTrackingUID(stored, uid).ContentSequence))
    );
    // The comment goes after the measurements, where the adapters write it.
    expect(toList(group.ContentSequence).map(conceptValue).slice(-2)).toEqual([
      'RID5709',
      '121106',
    ]);
    expect(itemsOf(group, '121106')[0].TextValue).toBe('Right lower lobe');
  });
});

const OBSERVER = ['121005', '121008', '121012', '121013', 'V-1'];
const conceptsOf = (item: Dataset) => toList(item?.ContentSequence).map(conceptValue);
const observerOf = (item: Dataset) =>
  toList(item?.ContentSequence).filter(child => OBSERVER.includes(conceptValue(child)));
const personNameOf = (item: Dataset) => {
  const name = toList<any>(item?.PersonName)[0];
  return typeof name === 'object' ? name.Alphabetic : name;
};
/** The items of a group without those a save adds for its report: its observer, time point, language and algorithm. */
const withoutReportContext = (group: Dataset) => ({
  ...group,
  ContentSequence: toList(group.ContentSequence).filter(
    item => ![...OBSERVER, 'C2348792', '121049', '111001'].includes(conceptValue(item))
  ),
});

/**
 * The report of a device (an AI) in German, at a time point, as the AI
 * reports of IDC carry their context, with an algorithm identification for
 * its Imaging Measurements container.
 */
function deviceReport(options?: Parameters<typeof fx.deviceReportContext>[0]) {
  const report = fx.withRootContext(vendorExtendedReport(), fx.deviceReportContext(options));
  const measurements = rootItem(report, '126010');
  measurements.ContentSequence = [
    fx.algorithmIdentification(),
    ...toList(measurements.ContentSequence),
  ];
  return report;
}

describe('the context of a report saved again', () => {
  let context: ReturnType<typeof setup>;

  afterEach(() => {
    context.session.end();
    context.segmentationService.destroy();
    annotation.state.removeAllAnnotations();
  });

  async function loadCopy(report: Dataset, id: string) {
    const sr = context.addStoredReport(report, id);
    await sr.load({});
    const copy = context.segmentationService.createAnnotationWorkingCopy({
      sourceCollectionId: id,
    });
    const records = () => annotation.state.getAnnotations({ collectionId: copy.collectionId });
    const byTrackingUID = (uid: string) =>
      records().find(record => record.data.TrackingUniqueIdentifier === uid);
    return { sr, stored: sr.instance as Dataset, records, byTrackingUID };
  }

  it('keeps the language, procedures and time point of the report, names its writer as the observer, and keeps the device as the observer of what it left unchanged', async () => {
    context = setup();
    const { sr, stored, records, byTrackingUID } = await loadCopy(deviceReport(), 'sr-1');
    const uids = sr.measurements.map(finding => finding.TrackingUniqueIdentifier);
    const [lengthUID, bidirectionalUID] = uids;
    const length = byTrackingUID(lengthUID);
    length.data.handles.points[1] = fx.world(fx.ctImageId(1), 24, 14);
    annotation.state.updateAnnotationData(byTrackingUID(bidirectionalUID).annotationUID, {
      label: 'Target lesion 1',
    });
    const drawn = fx.lengthAnnotation(fx.ctImageId(2), 'Drawn by the editor');
    annotation.state.addAnnotations([drawn as never], { collectionId: records()[0].collectionId });

    const saved = fx.throughPart10(generateReport(records(), { PersonName: 'Editor^Eve' }));

    // The root: the report's language, time point and procedures; the writer observes.
    expect(conceptsOf(saved)).toEqual([
      '121049',
      '121008',
      'C2348792',
      '121058',
      '121058',
      '111028',
      '126010',
      'C0034375',
    ]);
    expect(codeOf(rootItem(saved, '121049').ConceptCodeSequence).CodeValue).toBe('de');
    expect(personNameOf(rootItem(saved, '121008'))).toBe('Editor^Eve');
    expect(
      toList(saved.ContentSequence)
        .filter(item => conceptValue(item) === '121058')
        .map(item => codeOf(item.ConceptCodeSequence).CodeValue)
    ).toEqual(['169069000', '363679005']);

    // What the device made and nobody changed is still the device's, algorithm included.
    const unchanged = uids.slice(2);
    for (const uid of unchanged) {
      const group = groupByTrackingUID(saved, uid);
      expect(conceptsOf(group).slice(2, 8)).toEqual([
        '121005',
        '121012',
        '121013',
        'V-1',
        '111001',
        expect.any(String),
      ]);
      expect(fx.comparable(withoutReportContext(group))).toEqual(
        fx.comparable(groupByTrackingUID(stored, uid))
      );
    }
    // The device's report-level evaluations too.
    expect(observerOf(rootItem(saved, 'C0034375')).map(conceptValue)).toEqual([
      '121005',
      '121012',
      '121013',
      'V-1',
    ]);
    // An edited finding and a new one are the writer's: no device, no algorithm.
    const newUID = groupsOf(saved).map(trackingUIDOf).at(-1);
    for (const uid of [lengthUID, bidirectionalUID, newUID]) {
      expect(
        conceptsOf(groupByTrackingUID(saved, uid)).filter(concept =>
          [...OBSERVER, '111001', 'C2348792', '121049'].includes(concept)
        )
      ).toEqual([]);
    }

    // Saved again unchanged by someone else: what Eve edited is now hers, the rest stays.
    const again = await loadCopy(saved, 'sr-2');
    const savedAgain = fx.throughPart10(
      generateReport(again.records(), { PersonName: 'Reviewer^Rob' })
    );
    for (const uid of unchanged) {
      expect(fx.comparable(groupByTrackingUID(savedAgain, uid))).toEqual(
        fx.comparable(groupByTrackingUID(saved, uid))
      );
    }
    for (const uid of [lengthUID, bidirectionalUID, newUID]) {
      const observers = observerOf(groupByTrackingUID(savedAgain, uid));
      expect(observers.map(personNameOf)).toEqual(['Editor^Eve']);
    }
    expect(personNameOf(rootItem(savedAgain, '121008'))).toBe('Reviewer^Rob');
    expect(rootItem(savedAgain, 'C2348792').TextValue).toBe('Baseline');
  });

  it('keeps the source study and context when every original finding has been replaced', async () => {
    context = setup();
    const { stored, records } = await loadCopy(deviceReport(), 'sr-1');
    const collectionId = records()[0].collectionId;
    annotation.state.removeAnnotations({ collectionId });
    const prior = fx.lengthAnnotation(fx.priorImageId(1), 'Replacement');
    annotation.state.addAnnotations([prior as never], { collectionId });

    const saved = fx.throughPart10(
      generateReport(records(), { PersonName: 'Editor^Eve' }, [], stored)
    );
    expect(groupsOf(saved)).toHaveLength(1);
    expect(saved.StudyInstanceUID).toBe(stored.StudyInstanceUID);
    expect(saved.PatientID).toBe(stored.PatientID);
    expect(codeOf(rootItem(saved, '121049').ConceptCodeSequence).CodeValue).toBe('de');
    expect(personNameOf(rootItem(saved, '121008'))).toBe('Editor^Eve');
    expect(sopsOf(saved.PredecessorDocumentsSequence)).toEqual([stored.SOPInstanceUID]);
    expect(sopsOf(saved.PertinentOtherEvidenceSequence)).toEqual([fx.priorSop(1)]);
  });

  it('puts the time point of the report with its findings when a new finding is on another study', async () => {
    context = setup();
    const { sr, stored, records } = await loadCopy(deviceReport(), 'sr-1');
    const uids = sr.measurements.map(finding => finding.TrackingUniqueIdentifier);
    // The only finding that the adapters write is on the prior study.
    const prior = fx.lengthAnnotation(fx.priorImageId(1), 'On the prior');
    annotation.state.addAnnotations([prior as never], { collectionId: records()[0].collectionId });

    const saved = fx.throughPart10(generateReport(records(), {}));

    // A revision of the report, in its study, of its patient.
    expect(saved.StudyInstanceUID).toBe(stored.StudyInstanceUID);
    expect(saved.StudyDate).toBe(stored.StudyDate);
    expect(saved.PatientID).toBe(stored.PatientID);
    expect(rootItem(saved, 'C2348792')).toBeUndefined();
    expect(codeOf(rootItem(saved, '121049').ConceptCodeSequence).CodeValue).toBe('de');
    for (const uid of uids) {
      const timePoint = toList(groupByTrackingUID(saved, uid).ContentSequence).find(
        item => conceptValue(item) === 'C2348792'
      );
      expect(timePoint?.TextValue).toBe('Baseline');
    }
    const priorGroup = groupsOf(saved).at(-1);
    expect(conceptsOf(priorGroup)).not.toContain('C2348792');
    // The prior image is evidence from outside the report's own study.
    expect(sopsOf(saved.PertinentOtherEvidenceSequence)).toEqual([fx.priorSop(1)]);
    expect(sopsOf(saved.CurrentRequestedProcedureEvidenceSequence)).not.toContain(fx.priorSop(1));
  });

  it('keeps the context of each of two reports with its own findings and content', async () => {
    context = setup();
    const a = await loadCopy(deviceReport({ timePoint: 'Baseline' }), 'sr-a');
    const plain = fx.throughPart10(
      generateReport([fx.lengthAnnotation(fx.ctImageId(4), 'From the other report')], {
        SeriesInstanceUID: `${fx.SR_SERIES}.2`,
      })
    );
    const b = await loadCopy(plain, 'sr-b');

    const saved = fx.throughPart10(generateReport([...a.records(), ...b.records()], {}));

    // The languages differ: the root is the writer's, each report's goes with it.
    expect(codeOf(rootItem(saved, '121049').ConceptCodeSequence).CodeValue).toBe('en');
    expect(rootItem(saved, 'C2348792')).toBeUndefined();
    for (const uid of a.sr.measurements.map(finding => finding.TrackingUniqueIdentifier)) {
      expect(conceptsOf(groupByTrackingUID(saved, uid))).toEqual(
        expect.arrayContaining(['C2348792', '121049'])
      );
    }
    const [other] = b.sr.measurements;
    expect(fx.comparable(groupByTrackingUID(saved, other.TrackingUniqueIdentifier))).toEqual(
      fx.comparable(groupByTrackingUID(b.stored, other.TrackingUniqueIdentifier))
    );
    // The procedures of both, each once; the evaluations of the one report that has them, its context with them.
    expect(
      toList(saved.ContentSequence)
        .filter(item => conceptValue(item) === '121058')
        .map(item => codeOf(item.ConceptCodeSequence).CodeValue)
    ).toEqual(['169069000', '363679005']);
    expect(conceptsOf(rootItem(saved, 'C0034375'))).toEqual(
      expect.arrayContaining(['121012', 'C2348792', '121049', 'RID49488'])
    );
    expect(sopsOf(saved.PredecessorDocumentsSequence).sort()).toEqual(
      [a.stored.SOPInstanceUID, b.stored.SOPInstanceUID].sort()
    );

    // Two reports that each have their own evaluations cannot be one report.
    const withEvaluations = fx.throughPart10(plain);
    withEvaluations.SOPInstanceUID = `${withEvaluations.SOPInstanceUID}.9`;
    withEvaluations.ContentSequence = [
      ...toList(withEvaluations.ContentSequence),
      fx.reportQualitativeEvaluations(fx.codes.response),
    ];
    const c = await loadCopy(withEvaluations, 'sr-c');
    expect(() => generateReport([...a.records(), ...c.records()], {})).toThrow(
      'each hold their own report-level content'
    );
  });

  it('refuses two copies of one finding of a report', async () => {
    context = setup();
    const { sr, records, byTrackingUID } = await loadCopy(vendorExtendedReport(), 'sr-1');
    const length = byTrackingUID(sr.measurements[0].TrackingUniqueIdentifier);
    const copy = JSON.parse(JSON.stringify(length));
    copy.annotationUID = 'copy-of-the-length';
    annotation.state.addAnnotations([copy], { collectionId: length.collectionId });

    expect(() => generateReport(records(), {})).toThrow(
      `copies of one finding of a report, which a report holds once: "Lesion A" ${length.annotationUID} (Length) and "Lesion A" copy-of-the-length (Length)`
    );
  });

  it('takes the study of a referenced image that the report did not list from the studies the viewer loaded', async () => {
    context = setup();
    const report = vendorExtendedReport();
    // The report does not list the image of its pending finding.
    for (const study of toList(report.CurrentRequestedProcedureEvidenceSequence)) {
      for (const series of toList(study.ReferencedSeriesSequence)) {
        series.ReferencedSOPSequence = toList(series.ReferencedSOPSequence).filter(
          sop => sop.ReferencedSOPInstanceUID !== fx.ctSop(9)
        );
      }
    }
    const { records } = await loadCopy(report, 'sr-1');

    expect(() => generateReport(records(), {})).toThrow(
      `whose study and series are not known, which its evidence must list: ${fx.ctSop(9)}`
    );

    DicomMetadataStore.addInstances([
      {
        StudyInstanceUID: fx.STUDY,
        SeriesInstanceUID: fx.CT_SERIES,
        SOPInstanceUID: fx.ctSop(9),
        SOPClassUID: fx.CT_CLASS,
      },
    ]);
    const saved = fx.throughPart10(generateReport(records(), {}));
    expect(sopsOf(saved.CurrentRequestedProcedureEvidenceSequence)).toContain(fx.ctSop(9));
  });

  it('moves a point of another vendor, keeping its values of the lesion, and refuses a value measured at the point', async () => {
    context = setup(['Probe', ...EDITABLE]);
    const report = vendorExtendedReport();
    const measurements = rootItem(report, '126010');
    const kept = '1.2.826.0.1.3680043.8.498.77.92';
    const measuredAtPoint = '1.2.826.0.1.3680043.8.498.77.93';
    measurements.ContentSequence = [
      ...toList(measurements.ContentSequence),
      fx.vendorProbeGroup(kept, fx.ctImageId(2), fx.pointValues.probe),
      fx.vendorProbeGroup(measuredAtPoint, fx.ctImageId(3), fx.pointValues.mean),
    ];
    const { sr, stored, records, byTrackingUID } = await loadCopy(report, 'sr-1');
    const points = sr.measurements.filter(finding =>
      [kept, measuredAtPoint].includes(finding.TrackingUniqueIdentifier)
    );
    expect(points.map(finding => finding.isNative)).toEqual([true, true]);

    const point = byTrackingUID(kept);
    point.data.handles.points[0] = fx.world(fx.ctImageId(2), 20, 21);
    const saved = fx.throughPart10(generateReport(records(), {}));

    const group = groupByTrackingUID(saved, kept);
    const storedGroup = groupByTrackingUID(stored, kept);
    // The point and its value are the adapter's; the vendor's own volume and margin stay.
    expect(conceptsOf(group)).toEqual(['112039', '112040', '111010', '118565006', 'RID5709']);
    expect(fx.comparable(itemsOf(group, '118565006'))).toEqual(
      fx.comparable(itemsOf(storedGroup, '118565006'))
    );
    const [scoord] = toList(itemsOf(group, '111010')[0].ContentSequence);
    expect(fx.comparable(scoord.GraphicData)).not.toEqual([10.5, 12.25]);

    byTrackingUID(measuredAtPoint).data.handles.points[0] = fx.world(fx.ctImageId(3), 3, 4);
    expect(() => generateReport(records(), {})).toThrow(
      'its geometry changed, and the report measured Mean on it, which the viewer does not measure again'
    );
  });

  it('writes a moved 3D point of a report whose volume is not loaded', async () => {
    context = setup(['Probe', ...EDITABLE]);
    const { sr, records, byTrackingUID } = await loadCopy(vendorExtendedReport(), 'sr-1');
    const uid = sr.measurements[6].TrackingUniqueIdentifier;
    expect(sr.measurements[6]).toMatchObject({ isNative: true, is3DMeasurement: true });
    const point = byTrackingUID(uid);
    expect(point.metadata.volumeId).toBeUndefined();
    point.data.handles.points[0] = [-100.25, -80.5, 7.5];
    point.data.handles.textBox = { hasMoved: true, worldPosition: [-90, -70.5, 7.5] };

    const saved = fx.throughPart10(generateReport(records(), {}));

    const group = groupByTrackingUID(saved, uid);
    const graphics = toList(group.ContentSequence)
      .flatMap(item => [item, ...toList(item.ContentSequence)])
      .filter(item => item.ValueType === 'SCOORD3D');
    expect(graphics.map(item => fx.comparable(item.GraphicData))).toEqual([
      [-100.25, -80.5, 7.5],
      [-90, -70.5, 7.5],
    ]);
    for (const scoord of graphics) {
      // 3D coordinates name their frame of reference, and no image.
      expect(scoord.ReferencedFrameOfReferenceUID).toBe(fx.FRAME_OF_REFERENCE);
      expect(scoord.ContentSequence).toBeUndefined();
    }
    expect(saved.SOPClassUID).toBe(fx.COMPREHENSIVE_3D_SR);
  });
});

describe('a new measurement report', () => {
  it('writes the label that the panel gives, not the stored one', () => {
    const length = fx.lengthAnnotation(fx.ctImageId(1), 'Stored');

    const dataset = generateReport([length], {}, [
      { uid: length.annotationUID, label: 'From the panel' },
    ]);

    const [group] = groupsOf(dataset);
    expect(itemsOf(group, '121106').map(item => item.TextValue)).toEqual(['From the panel']);
  });

  it('keeps both the coded finding and the label of an arrow', () => {
    const arrow = fx.arrowAnnotation(fx.ctImageId(3), 'Look here', fx.codes.nodule);

    const dataset = fx.throughPart10(generateReport([arrow], {}));

    const [group] = groupsOf(dataset);
    expect(codeOf(itemsOf(group, '121071')[0].ConceptCodeSequence)).toMatchObject({
      CodeValue: fx.codes.nodule.CodeValue,
      CodingSchemeDesignator: 'SCT',
    });
    expect(itemsOf(group, '121106').map(item => item.TextValue)).toEqual(['Look here']);
  });

  it('refuses a 3D measurement whose volume is not loaded, instead of a cryptic failure', () => {
    const length = fx.lengthAnnotation(fx.ctImageId(1));
    delete length.metadata.referencedImageId;

    expect(() => generateReport([length], {})).toThrow(
      'a 3D measurement whose volume is not loaded'
    );
  });
});

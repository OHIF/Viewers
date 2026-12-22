/**
 * Where the findings of a report are placed when more than one data source
 * holds images with the same UIDs, in the real display set service: the split
 * rules and the SR handler make the rows, the service tags the members of a
 * configured merge, the real Cornerstone 6 annotation store keeps the
 * findings, and the working copies are those of the real segmentation
 * service. Each data source gives its images image ids of its own host. No
 * viewport is mounted.
 */
import { metaData } from '@cornerstonejs/core';
import { annotation } from '@cornerstonejs/tools';
import { DisplaySetService } from '@ohif/core';

import SegmentationService from '../../../cornerstone/src/services/SegmentationService/SegmentationService';
import commandsModule from '../commandsModule';
import getSopClassHandlerModule from '../getSopClassHandlerModule';
import { getStructuredReportSession } from './sessions';
import {
  CT_SOP_CLASS,
  FRAME_OF_REFERENCE,
  imageMetadataProvider,
  lengthGroup,
  measurementReport,
  point3DGroup,
} from './__tests__/reportFixtures';

jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));

metaData.addProvider(imageMetadataProvider, 10000);

const SR_HANDLER_ID = '@ohif/extension-cornerstone-dicom-sr.sopClassHandlerModule.dicom-sr';
const IMAGE_HANDLER_ID = 'test.sopClassHandlerModule.image';

/** What the image handler of the default extension gives a row that SCOORD3D reads. */
const imageHandler = {
  sopClassUids: [CT_SOP_CLASS],
  handlerNames: ['image'],
  extendDisplaySet: (displaySet: Record<string, any>) => {
    displaySet.FrameOfReferenceUID = displaySet.instances?.[0]?.FrameOfReferenceUID;
  },
};

type Row = Record<string, any>;
type Where = { study?: string; series?: string };

/** The image id that a data source gives an image: each archive is a host of its own. */
const imageIdFrom = (
  dataSourceName: string,
  sop: string,
  { study = 'study-1', series = 'ct-series' }: Where = {}
) =>
  `wadors:https://${dataSourceName}.example/studies/${study}/series/${series}/instances/${sop}/frames/1`;

/** A CT image as a data source gives it. */
const ctImage = (dataSourceName: string, sop: string, where: Where = {}) => {
  const { study = 'study-1', series = 'ct-series' } = where;
  const index = Number(sop.replace('sop-', ''));
  return {
    StudyInstanceUID: study,
    SeriesInstanceUID: series,
    SOPInstanceUID: sop,
    SOPClassUID: CT_SOP_CLASS,
    Modality: 'CT',
    SeriesNumber: 1,
    InstanceNumber: index,
    Rows: 16,
    Columns: 16,
    FrameOfReferenceUID: FRAME_OF_REFERENCE,
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    ImagePositionPatient: [0, 0, index],
    imageId: imageIdFrom(dataSourceName, sop, where),
  };
};

/** The extension manager of an app whose active data source is `pacs-a`, or a merge. */
function setup({ merge }: { merge?: string[] } = {}) {
  const dataSource = {
    retrieve: { bulkDataURI: jest.fn() },
    getImageIdsForDisplaySet: jest.fn(() => [] as string[]),
  };
  const activeDataSource = {
    retrieve: { bulkDataURI: jest.fn() },
    getImageIdsForDisplaySet: jest.fn(() => [] as string[]),
  };
  const handlers: Record<string, unknown> = {};
  const extensionManager = {
    getModuleEntry: (id: string) => handlers[id],
    getDataSources: () => [dataSource],
    getActiveDataSource: () => [activeDataSource],
    getActiveDataSourceDefinition: () =>
      merge
        ? { sourceName: 'merge', configuration: { seriesMerge: { dataSourceNames: merge } } }
        : { sourceName: 'pacs-a', configuration: {} },
  };
  const shareCollection = jest.fn();
  const servicesManager: Record<string, any> = {
    services: {
      customizationService: { getCustomization: (): unknown => undefined },
      measurementService: { getSourceMappings: () => [{ annotationType: 'Length' }] },
      viewportGridService: { getCollectionShares: () => [], shareCollection },
    },
  };
  const displaySetService = new DisplaySetService({ servicesManager } as never);
  servicesManager.services.displaySetService = displaySetService;
  const segmentationService = new SegmentationService({ servicesManager } as never);
  segmentationService.onModeEnter();
  servicesManager.services.segmentationService = segmentationService;

  const [srHandler] = getSopClassHandlerModule({ servicesManager, extensionManager } as never);
  handlers[SR_HANDLER_ID] = srHandler;
  handlers[IMAGE_HANDLER_ID] = imageHandler;
  displaySetService.init(extensionManager, [IMAGE_HANDLER_ID, SR_HANDLER_ID]);
  const session = getStructuredReportSession(servicesManager as never, extensionManager as never);
  session.start();
  const { actions } = commandsModule({
    servicesManager,
    extensionManager,
    commandsManager: { runCommand: jest.fn() },
  } as never);

  /** The rows that the split rules make of the instances one data source delivers. */
  const arrive = (dataSourceName: string, instances: Row[]): Row[] =>
    (displaySetService.makeDisplaySets(instances, { dataSourceName }) ?? []) as Row[];
  /** The image row of a data source that holds an instance. */
  const imageRowOf = (dataSourceName: string, sop: string): Row =>
    (displaySetService.getActiveDisplaySets() as Row[]).find(
      row =>
        row.Modality === 'CT' &&
        row.dataSourceName === dataSourceName &&
        row.instances?.some(instance => instance.SOPInstanceUID === sop)
    );
  /** A loaded report row, as a data source delivers the report. */
  const loadedReport = async (dataSourceName: string, groups: unknown[]) => {
    const [row] = arrive(dataSourceName, [measurementReport(groups)]);
    await displaySetService.load(row.displaySetInstanceUID);
    return row;
  };
  const annotationsOf = (collectionId: string) => annotation.state.getAnnotations({ collectionId });

  return {
    actions,
    activeDataSource,
    annotationsOf,
    arrive,
    dataSource,
    displaySetService,
    imageRowOf,
    loadedReport,
    segmentationService,
    session,
    shareCollection,
  };
}

describe('the findings of a report, when data sources hold images with the same UIDs', () => {
  let context: ReturnType<typeof setup>;

  afterEach(() => {
    context.session.end();
    context.displaySetService.onModeExit();
    context.segmentationService.destroy();
    annotation.state.removeAllAnnotations();
  });

  describe('without a merge', () => {
    beforeEach(() => {
      context = setup();
    });

    it('are placed on the images of the report data source, and never on those of another one', async () => {
      const { arrive, imageRowOf, loadedReport, annotationsOf } = context;
      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      arrive('pacs-b', [ctImage('pacs-b', 'sop-1'), ctImage('pacs-b', 'sop-2')]);
      const own = imageRowOf('pacs-a', 'sop-1');
      const other = imageRowOf('pacs-b', 'sop-2');
      expect(other).not.toBe(own);

      const sr = await loadedReport('pacs-a', [
        lengthGroup({ tuid: 'own', sop: 'sop-1' }),
        lengthGroup({ tuid: 'other', sop: 'sop-2' }),
      ]);

      expect(sr.measurements[0]).toMatchObject({
        status: 'shown',
        displaySetInstanceUID: own.displaySetInstanceUID,
        imageId: imageIdFrom('pacs-a', 'sop-1'),
      });
      // The only image with that UID is another archive's: the finding waits.
      expect(sr.measurements[1]).toMatchObject({
        status: 'pending',
        reason: expect.stringContaining('pacs-b'),
      });
      expect(sr.measurements[1].imageId).toBeUndefined();
      expect(sr.measurements[1].displaySetInstanceUID).toBeUndefined();
      const records = annotationsOf(sr.displaySetInstanceUID);
      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(record.metadata.referencedImageId ?? '').not.toContain('pacs-b');
        expect(record.metadata.displaySetId).not.toBe(other.displaySetInstanceUID);
      }
      // The report references the display sets of its own data source only.
      expect(sr.resolveReferences()).toEqual([own.displaySetInstanceUID]);
      await expect(
        context.displaySetService.resolveReferences(sr.displaySetInstanceUID)
      ).resolves.toEqual([own.displaySetInstanceUID]);
    });

    it('are not bound to one of several other archives that hold the image', async () => {
      const { arrive, loadedReport } = context;
      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      arrive('pacs-b', [ctImage('pacs-b', 'sop-5')]);
      arrive('pacs-c', [ctImage('pacs-c', 'sop-5')]);

      const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'other', sop: 'sop-5' })]);

      expect(sr.measurements[0]).toMatchObject({ status: 'pending' });
      expect(sr.measurements[0].reason).toEqual(expect.stringContaining('pacs-b'));
      expect(sr.measurements[0].reason).toEqual(expect.stringContaining('pacs-c'));
      expect(sr.measurements[0].imageId).toBeUndefined();
      expect(sr.resolveReferences()).toEqual([]);
    });

    it('of a frame of reference reference only the display sets of the report data source', async () => {
      const { arrive, imageRowOf, loadedReport, annotationsOf } = context;
      arrive('pacs-b', [ctImage('pacs-b', 'sop-1')]);

      const sr = await loadedReport('pacs-a', [point3DGroup({ tuid: '3d' })]);

      // Only another archive holds the frame of reference: the finding waits.
      expect(sr.measurements[0]).toMatchObject({
        status: 'pending',
        reason: expect.stringContaining('pacs-b'),
      });
      expect(sr.resolveReferences()).toEqual([]);

      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      const own = imageRowOf('pacs-a', 'sop-1');

      expect(sr.measurements[0]).toMatchObject({
        status: 'shown',
        FrameOfReferenceUID: FRAME_OF_REFERENCE,
      });
      expect(sr.resolveReferences()).toEqual([own.displaySetInstanceUID]);
      const [record] = annotationsOf(sr.displaySetInstanceUID);
      expect(record.metadata.FrameOfReferenceUID).toBe(FRAME_OF_REFERENCE);
      expect(record.metadata.displaySetId).toBeUndefined();
    });

    it('wait for an image of the report data source, and are placed on it when it arrives late', async () => {
      const { arrive, imageRowOf, loadedReport, annotationsOf } = context;
      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      const sr = await loadedReport('pacs-a', [
        lengthGroup({ tuid: 'here', sop: 'sop-1' }),
        lengthGroup({ tuid: 'late', sop: 'sop-3', value: [12.5] }),
      ]);
      expect(sr.measurements[1].status).toBe('pending');

      // Another archive delivers an image with that UID: it is not the one.
      arrive('pacs-b', [ctImage('pacs-b', 'sop-3', { series: 'ct-late' })]);
      expect(sr.measurements[1]).toMatchObject({
        status: 'pending',
        reason: expect.stringContaining('pacs-b'),
      });
      expect(sr.measurements[1].imageId).toBeUndefined();
      const pending = annotation.state.getAnnotation(sr.measurements[1].annotationUID);
      expect(pending.data.reason).toBe(sr.measurements[1].reason);
      expect(annotationsOf(sr.displaySetInstanceUID)).toHaveLength(2);

      // The report data source delivers it.
      arrive('pacs-a', [ctImage('pacs-a', 'sop-3', { series: 'ct-late' })]);
      const own = imageRowOf('pacs-a', 'sop-3');
      expect(sr.measurements[1]).toMatchObject({
        status: 'shown',
        isNative: true,
        displaySetInstanceUID: own.displaySetInstanceUID,
        imageId: imageIdFrom('pacs-a', 'sop-3', { series: 'ct-late' }),
      });
      const records = annotationsOf(sr.displaySetInstanceUID);
      expect(records.map(record => record.annotationUID).sort()).toEqual(
        sr.measurements.map(finding => finding.annotationUID).sort()
      );
      const placed = annotation.state.getAnnotation(sr.measurements[1].annotationUID);
      expect(placed.metadata).toMatchObject({
        toolName: 'Length',
        displaySetId: own.displaySetInstanceUID,
        referencedImageId: imageIdFrom('pacs-a', 'sop-3', { series: 'ct-late' }),
      });
      expect(
        placed.data.cachedStats[`imageId:${imageIdFrom('pacs-a', 'sop-3', { series: 'ct-late' })}`]
      ).toMatchObject({ length: 12.5 });
    });

    it('give an editable copy that is shared with the display sets of the report data source only', async () => {
      const { actions, arrive, imageRowOf, loadedReport, annotationsOf, shareCollection } = context;
      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      arrive('pacs-b', [ctImage('pacs-b', 'sop-1')]);
      const own = imageRowOf('pacs-a', 'sop-1');
      const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'own', sop: 'sop-1' })]);

      const copy = await actions.editStructuredReport({
        displaySetInstanceUID: sr.displaySetInstanceUID,
      });

      expect(shareCollection).toHaveBeenCalledTimes(1);
      expect(shareCollection.mock.calls[0][0]).toMatchObject({
        collectionId: copy.collectionId,
        sourceDisplaySetIds: [own.displaySetInstanceUID],
        access: 'edit',
      });
      expect(copy).toMatchObject({
        StudyInstanceUID: 'study-1',
        SeriesInstanceUIDs: ['ct-series'],
      });
      const [edited] = annotationsOf(copy.collectionId);
      expect(edited.metadata).toMatchObject({
        displaySetId: own.displaySetInstanceUID,
        referencedImageId: imageIdFrom('pacs-a', 'sop-1'),
      });
    });

    it('take the image ids of a display set without a data source from the active one', async () => {
      const { activeDataSource, dataSource, displaySetService, loadedReport } = context;
      // A display set that names no data source, whose instances carry no image ids.
      const ownerless: Row = {
        displaySetInstanceUID: 'ownerless',
        StudyInstanceUID: 'study-1',
        SeriesInstanceUID: 'ct-series',
        Modality: 'CT',
        FrameOfReferenceUID: FRAME_OF_REFERENCE,
        instances: [{ ...ctImage('pacs-a', 'sop-7'), imageId: undefined }],
      };
      displaySetService.addDisplaySets(ownerless as never);
      expect(ownerless.dataSourceName).toBeUndefined();
      const activeImageId = imageIdFrom('active', 'sop-7');
      activeDataSource.getImageIdsForDisplaySet.mockReturnValue([activeImageId]);
      dataSource.getImageIdsForDisplaySet.mockReturnValue([imageIdFrom('pacs-a', 'sop-7')]);

      const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'x', sop: 'sop-7' })]);

      expect(sr.measurements[0]).toMatchObject({
        status: 'shown',
        displaySetInstanceUID: 'ownerless',
        imageId: activeImageId,
      });
      expect(dataSource.getImageIdsForDisplaySet).not.toHaveBeenCalled();
    });
  });

  describe('in a merge', () => {
    beforeEach(() => {
      context = setup({ merge: ['pacs-a', 'pacs-b', 'pacs-c'] });
    });

    it('are placed on the images of another member in the study of the report, by its own image ids', async () => {
      const { arrive, imageRowOf, loadedReport, annotationsOf } = context;
      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      arrive('pacs-b', [ctImage('pacs-b', 'sop-1'), ctImage('pacs-b', 'sop-2')]);
      const own = imageRowOf('pacs-a', 'sop-1');
      const member = imageRowOf('pacs-b', 'sop-2');
      expect(member.mergedDataSourceName).toBe('merge');

      const sr = await loadedReport('pacs-a', [
        lengthGroup({ tuid: 'own', sop: 'sop-1' }),
        lengthGroup({ tuid: 'member', sop: 'sop-2' }),
      ]);

      expect(sr.mergedDataSourceName).toBe('merge');
      // The report data source wins where both hold the image.
      expect(sr.measurements[0]).toMatchObject({
        status: 'shown',
        displaySetInstanceUID: own.displaySetInstanceUID,
        imageId: imageIdFrom('pacs-a', 'sop-1'),
      });
      expect(sr.measurements[1]).toMatchObject({
        status: 'shown',
        displaySetInstanceUID: member.displaySetInstanceUID,
        imageId: imageIdFrom('pacs-b', 'sop-2'),
      });
      const record = annotationsOf(sr.displaySetInstanceUID).find(
        item => item.annotationUID === sr.measurements[1].annotationUID
      );
      expect(record.metadata).toMatchObject({
        displaySetId: member.displaySetInstanceUID,
        referencedImageId: imageIdFrom('pacs-b', 'sop-2'),
      });
      expect(sr.resolveReferences()).toEqual([
        own.displaySetInstanceUID,
        member.displaySetInstanceUID,
      ]);
    });

    it('reference the display set of the report data source, not the copy of another member', async () => {
      const { actions, arrive, imageRowOf, loadedReport, shareCollection } = context;
      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      arrive('pacs-b', [ctImage('pacs-b', 'sop-1')]);
      const own = imageRowOf('pacs-a', 'sop-1');
      expect(imageRowOf('pacs-b', 'sop-1').mergedDataSourceName).toBe('merge');

      const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'own', sop: 'sop-1' })]);

      // The finding is drawn on the image of its own data source only.
      expect(sr.measurements[0]).toMatchObject({
        status: 'shown',
        displaySetInstanceUID: own.displaySetInstanceUID,
        imageId: imageIdFrom('pacs-a', 'sop-1'),
      });
      expect(sr.resolveReferences()).toEqual([own.displaySetInstanceUID]);
      await actions.editStructuredReport({ displaySetInstanceUID: sr.displaySetInstanceUID });
      expect(shareCollection.mock.calls[0][0].sourceDisplaySetIds).toEqual([
        own.displaySetInstanceUID,
      ]);
    });

    it('stay off another study and off a data source outside the merge', async () => {
      const { arrive, loadedReport } = context;
      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      arrive('pacs-b', [ctImage('pacs-b', 'sop-3', { study: 'study-2', series: 'ct-prior' })]);
      arrive('pacs-z', [ctImage('pacs-z', 'sop-4')]);

      const sr = await loadedReport('pacs-a', [
        lengthGroup({ tuid: 'other-study', sop: 'sop-3' }),
        lengthGroup({ tuid: 'outside', sop: 'sop-4' }),
      ]);

      expect(sr.measurements.map(finding => finding.status)).toEqual(['pending', 'pending']);
      expect(sr.measurements[0].reason).toEqual(expect.stringContaining('pacs-b'));
      expect(sr.measurements[1].reason).toEqual(expect.stringContaining('pacs-z'));
      expect(sr.resolveReferences()).toEqual([]);
    });

    it('are not bound to one of two other members that hold the image', async () => {
      const { arrive, imageRowOf, loadedReport } = context;
      arrive('pacs-b', [ctImage('pacs-b', 'sop-5')]);
      arrive('pacs-c', [ctImage('pacs-c', 'sop-5')]);

      const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'x', sop: 'sop-5' })]);

      expect(sr.measurements[0]).toMatchObject({ status: 'pending' });
      expect(sr.measurements[0].reason).toEqual(expect.stringContaining('pacs-b, pacs-c'));
      expect(sr.measurements[0].imageId).toBeUndefined();
      expect(sr.resolveReferences()).toEqual([]);

      // The image of the report data source arrives: it is the one.
      arrive('pacs-a', [ctImage('pacs-a', 'sop-5')]);
      expect(sr.measurements[0]).toMatchObject({
        status: 'shown',
        displaySetInstanceUID: imageRowOf('pacs-a', 'sop-5').displaySetInstanceUID,
        imageId: imageIdFrom('pacs-a', 'sop-5'),
      });
      expect(sr.resolveReferences()).toEqual([imageRowOf('pacs-a', 'sop-5').displaySetInstanceUID]);
    });

    it('waits when the same image has different time points in two eligible rows', async () => {
      const { arrive, imageRowOf, loadedReport, displaySetService } = context;
      const images = [1, 2, 3].map(i => ctImage('shared', 'sop-' + i));
      const timePoints = (type: string, imageId: string) => {
        const index = images.findIndex(image => image.imageId === imageId);
        if (index === -1) {
          return;
        }
        if (type === 'TemporalPositionIdentifier') {
          return index + 1;
        }
        if (type === 'imagePlaneModule') {
          return {
            ...imageMetadataProvider(type, imageId),
            imagePositionPatient: [0, 0, 1],
          };
        }
      };
      metaData.addProvider(timePoints, 11000);
      try {
        arrive('pacs-b', images.slice(0, 2));
        arrive('pacs-c', images.slice(1));
        const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'x', sop: 'sop-2' })]);
        expect(sr.measurements[0]).toMatchObject({
          status: 'pending',
          reason: expect.stringContaining('dimension groups'),
        });
        expect(sr.resolveReferences()).toEqual([]);

        displaySetService.deleteDisplaySet(imageRowOf('pacs-c', 'sop-2').displaySetInstanceUID);
        expect(sr.measurements[0]).toMatchObject({
          status: 'shown',
          dimensionGroupNumber: 2,
          imageId: images[1].imageId,
        });
      } finally {
        metaData.removeProvider(timePoints);
      }
    });

    it('places a pending finding when removing a duplicate leaves one eligible series', async () => {
      const { arrive, imageRowOf, loadedReport, annotationsOf, displaySetService } = context;
      arrive('pacs-b', [ctImage('pacs-b', 'sop-5')]);
      arrive('pacs-c', [ctImage('pacs-c', 'sop-5')]);
      const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'x', sop: 'sop-5' })]);
      const placeholder = sr.measurements[0].annotationUID;
      expect(sr.measurements[0].status).toBe('pending');

      displaySetService.deleteDisplaySet(imageRowOf('pacs-b', 'sop-5').displaySetInstanceUID);
      const source = imageRowOf('pacs-c', 'sop-5');
      expect(sr.measurements[0]).toMatchObject({
        status: 'shown',
        displaySetInstanceUID: source.displaySetInstanceUID,
        imageId: imageIdFrom('pacs-c', 'sop-5'),
      });
      expect(annotation.state.getAnnotation(placeholder)).toBeFalsy();
      expect(annotationsOf(sr.displaySetInstanceUID)).toHaveLength(1);
      expect(sr.resolveReferences()).toEqual([source.displaySetInstanceUID]);
    });

    it('are placed when the series of another member arrives late', async () => {
      const { arrive, imageRowOf, loadedReport } = context;
      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'late', sop: 'sop-6' })]);
      expect(sr.measurements[0].status).toBe('pending');

      arrive('pacs-b', [ctImage('pacs-b', 'sop-6', { series: 'ct-late' })]);

      const member = imageRowOf('pacs-b', 'sop-6');
      expect(sr.measurements[0]).toMatchObject({
        status: 'shown',
        displaySetInstanceUID: member.displaySetInstanceUID,
        imageId: imageIdFrom('pacs-b', 'sop-6', { series: 'ct-late' }),
      });
      expect(sr.resolveReferences()).toEqual([member.displaySetInstanceUID]);
    });
  });
});

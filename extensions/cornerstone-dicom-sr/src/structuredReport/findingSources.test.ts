/**
 * Where the findings of a report are placed when more than one data source
 * holds images with the same UIDs, in the real display set service: the split
 * rules and the SR handler make the rows, the service tags the members of a
 * configured merge, and the real Cornerstone 6 annotation store keeps the
 * findings. Each data source gives its images image ids of its own host. No
 * viewport is mounted.
 */
import { Enums, eventTarget, metaData, triggerEvent } from '@cornerstonejs/core';
import { annotation } from '@cornerstonejs/tools';
import { DisplaySetService } from '@ohif/core';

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
jest.mock('@ohif/ui-next', () => ({ DiscardChanges: () => null }));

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
  const servicesManager: Record<string, any> = {
    services: {
      customizationService: { getCustomization: (): unknown => undefined },
      measurementService: { getSourceMappings: () => [{ annotationType: 'Length' }] },
      viewportGridService: {
        getActiveViewportId: () => 'vp',
        get: () => undefined,
        isLocked: () => false,
        open: async () => ({ status: 'opened' }),
        keepReview: () => true,
      },
    },
  };
  const displaySetService = new DisplaySetService({ servicesManager } as never);
  servicesManager.services.displaySetService = displaySetService;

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
    session,
  };
}

describe('the findings of a report, when data sources hold images with the same UIDs', () => {
  let context: ReturnType<typeof setup>;

  afterEach(() => {
    context.session.end();
    context.displaySetService.onModeExit();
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

    it('are edited on the images of the report data source only', async () => {
      const { actions, annotationsOf, arrive, imageRowOf, loadedReport } = context;
      arrive('pacs-a', [ctImage('pacs-a', 'sop-1')]);
      arrive('pacs-b', [ctImage('pacs-b', 'sop-1', { series: 'ct-other' })]);
      const own = imageRowOf('pacs-a', 'sop-1');
      const { displaySetInstanceUID } = await loadedReport('pacs-a', [
        lengthGroup({ tuid: 'own', sop: 'sop-1' }),
      ]);

      await expect(actions.editStructuredReport({ displaySetInstanceUID })).resolves.toEqual({
        collectionId: displaySetInstanceUID,
        StudyInstanceUID: 'study-1',
        SeriesInstanceUIDs: ['ct-series'],
      });

      const [edited] = annotationsOf(displaySetInstanceUID);
      expect(annotation.get(edited.annotationUID).isReadOnly).toBe(false);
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

    it('reference the display set of the report data source, not that of another member', async () => {
      const { arrive, imageRowOf, loadedReport } = context;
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

    describe('while the files, and with them the headers, still arrive', () => {
      const images = [1, 2, 3].map(i => ctImage('shared', 'sop-' + i));
      const arrived = new Set<string>();
      let isTimed: boolean;
      /** As a provider that reads the files: it knows nothing of an image before its file is there. */
      const headers = jest.fn((type: string, imageId: string) => {
        const index = images.findIndex(image => image.imageId === imageId);
        if (index === -1) {
          return undefined;
        }
        if (!arrived.has(imageId)) {
          // `null` is an answer, which ends the chain of providers.
          return ['instance', 'imagePlaneModule', 'TemporalPositionIdentifier'].includes(type)
            ? null
            : undefined;
        }
        if (type === 'TemporalPositionIdentifier') {
          return isTimed ? index + 1 : undefined;
        }
        return type === 'imagePlaneModule'
          ? {
              ...imageMetadataProvider(type, imageId),
              imagePositionPatient: [0, 0, isTimed ? 1 : index],
            }
          : undefined;
      });
      /** The file of an image arrives; without one, that of an image of another series. */
      const receive = (image?: Row) => {
        if (image) {
          arrived.add(image.imageId);
        }
        headers.mockClear();
        triggerEvent(eventTarget, Enums.Events.IMAGE_LOADED, { image: { imageId: 'any' } });
      };

      beforeEach(() => {
        isTimed = true;
        arrived.clear();
        arrived.add(images[0].imageId);
        metaData.addProvider(headers, 11000);
      });
      afterEach(() => metaData.removeProvider(headers));

      it('shows on its image, and gets its time point with the last header', async () => {
        const { arrive, annotationsOf, loadedReport } = context;
        arrive('pacs-b', images.slice(0, 2));
        const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'x', sop: 'sop-1' })]);
        const [finding] = sr.measurements;
        // Not pending: its series has to open for the headers to arrive.
        expect(finding).toMatchObject({ status: 'shown', imageId: images[0].imageId });
        expect(finding.dimensionGroupNumber).toBeUndefined();
        expect(sr.resolveReferences()).toHaveLength(1);

        receive();
        expect(sr.measurements[0].dimensionGroupNumber).toBeUndefined();

        receive(images[1]);
        expect(sr.measurements[0]).toMatchObject({
          annotationUID: finding.annotationUID,
          dimensionGroupNumber: 1,
          viewReference: { dimensionGroupNumber: 1 },
        });
        const [record] = annotationsOf(sr.displaySetInstanceUID);
        expect(record.metadata.dimensionGroupNumber).toBe(1);

        // Nobody waits any more: a later file is not looked at.
        receive();
        expect(headers).not.toHaveBeenCalled();
      });

      it('gets none in a static series, and is not asked again', async () => {
        const { arrive, loadedReport } = context;
        isTimed = false;
        arrive('pacs-b', images.slice(0, 2));
        const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'x', sop: 'sop-1' })]);
        receive(images[1]);
        expect(sr.measurements[0].status).toBe('shown');
        expect(sr.measurements[0].dimensionGroupNumber).toBeUndefined();
        receive();
        expect(headers).not.toHaveBeenCalled();
      });

      it('asks once for each image that loads, however many findings wait', async () => {
        const { arrive, loadedReport } = context;
        arrive('pacs-b', images.slice(0, 2));
        const count = async (findings: number) => {
          await loadedReport(
            'pacs-a',
            Array.from({ length: findings }, (_, i) => lengthGroup({ tuid: `${i}`, sop: 'sop-1' }))
          );
          receive();
          return headers.mock.calls.length;
        };
        const forOne = await count(1);
        expect(forOne).toBeGreaterThan(0);
        expect(await count(20)).toBe(forOne);
      });

      it('leaves no trace of a report that is removed, or that could not load', async () => {
        const { arrive, displaySetService, loadedReport } = context;
        arrive('pacs-b', images.slice(0, 2));
        const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'x', sop: 'sop-1' })]);
        receive();
        expect(headers).toHaveBeenCalled();
        const removeListener = jest.spyOn(eventTarget, 'removeEventListener');
        displaySetService.deleteDisplaySet(sr.displaySetInstanceUID);
        // With the report, and not with the next image that happens to load.
        expect(removeListener).toHaveBeenCalledWith(
          Enums.Events.IMAGE_LOADED,
          expect.any(Function)
        );
        removeListener.mockRestore();
        receive();
        expect(headers).not.toHaveBeenCalled();

        // Nor at the end of the route, after which no event of the catalog comes.
        await loadedReport('pacs-a', [lengthGroup({ tuid: 'z', sop: 'sop-1' })]);
        receive();
        expect(headers).toHaveBeenCalled();
        const removeAtEnd = jest.spyOn(eventTarget, 'removeEventListener');
        context.session.end();
        expect(removeAtEnd).toHaveBeenCalledWith(Enums.Events.IMAGE_LOADED, expect.any(Function));
        removeAtEnd.mockRestore();
        context.session.start();

        const refuse = jest
          .spyOn(annotation.state, 'addAnnotations')
          .mockImplementation(() => [] as never);
        await expect(
          loadedReport('pacs-a', [lengthGroup({ tuid: 'y', sop: 'sop-1' })])
        ).rejects.toThrow('cannot keep these findings');
        refuse.mockRestore();
        receive();
        expect(headers).not.toHaveBeenCalled();
      });

      it('does not touch a finding that the reader deleted, nor another annotation on the image', async () => {
        const { actions, arrive, loadedReport } = context;
        arrive('pacs-b', images.slice(0, 2));
        const sr = await loadedReport('pacs-a', [
          lengthGroup({ tuid: 'kept', sop: 'sop-1' }),
          lengthGroup({ tuid: 'deleted', sop: 'sop-1' }),
        ]);
        const { displaySetInstanceUID } = sr;
        await actions.editStructuredReport({ displaySetInstanceUID });
        const [kept, deleted] = sr.measurements;
        annotation.state.removeAnnotation(deleted.annotationUID);
        const { metadata, data } = annotation.state.getAnnotation(kept.annotationUID);
        annotation.state.addAnnotation({
          annotationUID: 'own',
          metadata: { ...metadata },
          data: { handles: { points: data.handles.points }, cachedStats: {} },
        } as never);

        receive(images[1]);
        expect(sr.measurements[0].dimensionGroupNumber).toBe(1);
        expect(sr.measurements[1].dimensionGroupNumber).toBeUndefined();
        expect(annotation.state.getAnnotation(deleted.annotationUID)).toBeFalsy();
        const own = annotation.state.getAnnotation('own');
        expect(own.metadata['dimensionGroupNumber']).toBeUndefined();
      });

      it.each([false, true])(
        'is not taken for identified when two series give the image different time points (unlocked %s)',
        async isUnlocked => {
          const { actions, annotationsOf, arrive, imageRowOf, loadedReport, displaySetService } =
            context;
          // The second image is time point 2 of one series, and 1 of the other. Its own header is
          // there, but one of the other series is not.
          arrived.add(images[1].imageId);
          arrive('pacs-b', images.slice(0, 2));
          arrive('pacs-c', images.slice(1));
          const sr = await loadedReport('pacs-a', [lengthGroup({ tuid: 'x', sop: 'sop-2' })]);
          const { displaySetInstanceUID } = sr;
          const { annotationUID } = sr.measurements[0];
          expect(sr.measurements[0].status).toBe('shown');
          if (isUnlocked) {
            await actions.editStructuredReport({ displaySetInstanceUID });
          }

          receive(images[2]);
          const reason = expect.stringContaining('dimension groups');
          expect(sr.measurements[0].dimensionGroupNumber).toBeUndefined();
          expect(annotationsOf(displaySetInstanceUID)).toHaveLength(1);
          if (isUnlocked) {
            // The reader's annotation stays on its image. The finding says what is missing.
            expect(sr.measurements[0]).toMatchObject({ status: 'shown', annotationUID, reason });
            return;
          }
          expect(sr.measurements[0]).toMatchObject({ status: 'pending', reason });
          expect(annotation.state.getAnnotation(annotationUID)).toBeFalsy();

          displaySetService.deleteDisplaySet(imageRowOf('pacs-c', 'sop-2').displaySetInstanceUID);
          expect(sr.measurements[0]).toMatchObject({ status: 'shown', dimensionGroupNumber: 2 });
        }
      );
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

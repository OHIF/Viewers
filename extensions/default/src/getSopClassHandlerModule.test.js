jest.mock('./getDisplaySetMessages', () => jest.fn(() => ({ addMessage: jest.fn() })));

jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  return { ...actual, utilities: { ...actual.utilities, getDynamicVolumeInfo: jest.fn() } };
});
import { utilities } from '@cornerstonejs/core';
import {
  createDefaultDisplaySet,
  CommandsManager,
  CustomizationService,
  ExtensionManager,
  HotkeysManager,
  ServiceProvidersManager,
  ServicesManager,
} from '@ohif/core';
import { getImageIdForThumbnail } from './displaySetSplitting/imageDisplaySet';
import { makeDisplaySetFromInstanceGroup } from './displaySetSplitting/makeDisplaySetFromInstanceGroup';
const { getDynamicVolumeInfo } = utilities;
const group = instances => ({
  instances,
  matchedRule: { id: 'img', handler: 'image' },
  splitKey: 's',
});
import getSopClassHandlerModule from './getSopClassHandlerModule';

const makeInstance = () => ({
  imageId: 'dicomfile:blob://local-multiframe',
  url: 'dicomfile:blob://local-multiframe',
  NumberOfFrames: 4,
  Rows: 2,
  Columns: 2,
  PixelSpacing: [1, 1],
  SliceThickness: 1,
  ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
  ImagePositionPatient: [0, 0, 0],
  FrameOfReferenceUID: 'frame-of-reference',
  StudyInstanceUID: 'study',
  SeriesInstanceUID: 'series',
  SOPInstanceUID: 'sop',
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.2.1',
  Modality: 'CT',
  SeriesDescription: 'Local multiframe CT',
  SeriesNumber: 1,
});

describe('getSopClassHandlerModule', () => {
  it('uses one plain record with a stable instance list and no class-only identity', () => {
    const instance = makeInstance();
    const record = createDefaultDisplaySet(group([instance]), { splitNumber: 0 });
    expect(Object.getPrototypeOf(record)).toBe(Object.prototype);
    expect(record.displaySetInstanceUID).toBeTruthy();
    expect(record).not.toHaveProperty('uid');
    expect(record).not.toHaveProperty('setAttribute');
    expect(record.instance).toBe(instance);
    expect(record.instances).toBe(record.images);
    expect(Object.keys(record)).not.toContain('images');
  });

  it.each([undefined, 'other'])(
    'checks dynamic volume grouping with generated multiframe imageIds for source %s',
    dataSourceName => {
      const frameImageIds = [
        'dicomfile:blob://local-multiframe&frame=1',
        'dicomfile:blob://local-multiframe&frame=2',
        'dicomfile:blob://local-multiframe&frame=3',
        'dicomfile:blob://local-multiframe&frame=4',
      ];
      jest
        .mocked(getDynamicVolumeInfo)
        .mockClear()
        .mockReturnValue({
          isDynamicVolume: true,
          dimensionGroups: [frameImageIds.slice(0, 2), frameImageIds.slice(2)],
          splittingTag: null,
        });
      const dataSource = {
        getImageIdsForDisplaySet: jest.fn(imageSet => {
          expect(imageSet.StudyInstanceUID).toBe('study');
          expect(imageSet.SeriesInstanceUID).toBe('series');
          return frameImageIds;
        }),
        retrieve: {
          getGetThumbnailSrc: jest.fn(),
        },
      };
      const commandsManager = new CommandsManager();
      const servicesManager = new ServicesManager(commandsManager);
      servicesManager.registerService(CustomizationService.REGISTRATION);
      const extensionManager = new ExtensionManager({
        commandsManager,
        servicesManager,
        hotkeysManager: new HotkeysManager(commandsManager, servicesManager),
        serviceProvidersManager: new ServiceProvidersManager(),
        appConfig: {},
      });
      extensionManager.getActiveDataSource = () => (dataSourceName ? [] : [dataSource]);
      extensionManager.getDataSources = name => (name === 'other' ? [dataSource] : undefined);
      const appContext = { servicesManager, extensionManager };

      const handler = getSopClassHandlerModule().find(item => item.name === 'image');
      const displaySet = makeDisplaySetFromInstanceGroup(
        group([makeInstance()]),
        { splitNumber: 0, dataSourceName },
        appContext
      );
      handler.extendDisplaySet(displaySet);
      expect(displaySet.SOPClassHandlerId).toBe(
        '@ohif/extension-default.sopClassHandlerModule.image'
      );

      expect(dataSource.retrieve.getGetThumbnailSrc).toHaveBeenCalledTimes(1);
      expect(getDynamicVolumeInfo).toHaveBeenCalledTimes(1);
      expect(getDynamicVolumeInfo).toHaveBeenCalledWith(frameImageIds);
      expect(displaySet.isDynamicVolume).toBe(true);
      expect(getImageIdForThumbnail(displaySet, frameImageIds)).toBe(frameImageIds[3]);
      expect(dataSource.retrieve.getGetThumbnailSrc).toHaveBeenCalledWith(
        expect.anything(),
        frameImageIds[3]
      );
      expect(getImageIdForThumbnail({}, frameImageIds)).toBe(frameImageIds[2]);
    }
  );
});

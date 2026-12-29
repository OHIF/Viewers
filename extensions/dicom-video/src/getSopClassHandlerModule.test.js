import { displaySetRegistry, metaData } from '@cornerstonejs/core';
import { isVideoInstance } from '@cornerstonejs/metadata';
import { ServicesManager, CommandsManager, CustomizationService } from '@ohif/core';
import DisplaySetService from '@ohif/core/src/services/DisplaySetService/DisplaySetService';
import getSopClassHandlerModule from './getSopClassHandlerModule';

const directURL = jest.fn(
  ({ instance }) => `https://media.example.com/${instance.SOPInstanceUID}.mp4`
);
const dataSource = { retrieve: { directURL } };
const extensionManager = { getActiveDataSource: () => [dataSource] };
const [videoHandler] = getSopClassHandlerModule();

const videoInstance = (overrides = {}) => ({
  StudyInstanceUID: '1.2.3',
  SeriesInstanceUID: '1.2.3.4',
  SOPInstanceUID: '1.2.3.4.1',
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.77.1.1.1',
  Modality: 'ES',
  SeriesNumber: 3,
  NumberOfFrames: 120,
  TransferSyntaxUID: '1.2.840.10008.1.2.4.102',
  imageId: 'wadors:/studies/1.2.3/series/1.2.3.4/instances/1.2.3.4.1/frames/1',
  ...overrides,
});

const imageUrlOf = imageId => metaData.get('imageUrlModule', imageId);

const madeDisplaySets = [];

afterEach(() => {
  madeDisplaySets.splice(0).forEach(displaySet => displaySet.release());
  displaySetRegistry.clear();
  directURL.mockClear();
});

/** A display set that the `video` split rule made, extended by the handler. */
function extend(instances) {
  const displaySet = { displaySetInstanceUID: 'video-ds', instances };
  videoHandler.extendDisplaySet(displaySet, { extensionManager });
  madeDisplaySets.push(displaySet);
  return displaySet;
}

describe('dicom-video SOP class handler', () => {
  it('serves the video handler name of the split rules, with no legacy builder', () => {
    expect(videoHandler.handlerNames).toEqual(['video']);
    expect(videoHandler.getDisplaySetsFromSeries).toBeUndefined();
  });

  // dcmjs 1.x naturalizes an empty list-VM element to [], which is truthy: the
  // `isVideo` test of the split rules still finds the video transfer syntax.
  it('leaves a video with an empty AvailableTransferSyntaxUID to the video rule', () => {
    expect(isVideoInstance(videoInstance({ AvailableTransferSyntaxUID: [] }))).toBe(true);
  });

  it('gives the display set the image id the video viewport plays, and requests or registers nothing', () => {
    const instance = videoInstance();

    const displaySet = extend([instance]);

    // DisplaySetService registers it: see below.
    expect(displaySetRegistry.has('video-ds')).toBe(false);
    expect(displaySet).toMatchObject({
      viewportType: 'video',
      imageId: instance.imageId,
      imageIds: [instance.imageId],
      instance,
      SOPInstanceUID: instance.SOPInstanceUID,
      numImageFrames: 120,
      isLoaded: false,
    });
    expect(displaySet).not.toHaveProperty('videoUrl');
    expect(displaySet).not.toHaveProperty('getVideoUrl');
    expect(directURL).not.toHaveBeenCalled();
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
  });

  it('gives the display set a load that registers the URL of its data source, and a release that removes it', async () => {
    const instance = videoInstance();
    const displaySet = extend([instance]);

    await displaySet.load();

    expect(directURL).toHaveBeenCalledWith({
      instance,
      singlepart: 'video',
      tag: 'PixelData',
      url: undefined,
    });
    expect(displaySet.isLoaded).toBe(true);
    expect(imageUrlOf(instance.imageId)).toEqual({
      rendered: 'https://media.example.com/1.2.3.4.1.mp4',
    });
    await displaySet.load();
    expect(directURL).toHaveBeenCalledTimes(1);

    displaySet.release();

    expect(displaySet.isLoaded).toBe(false);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
  });

  it('rejects a load whose signal is already aborted, and asks the data source nothing', async () => {
    const displaySet = extend([videoInstance()]);
    const controller = new AbortController();
    controller.abort();

    await expect(displaySet.load({ signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(directURL).not.toHaveBeenCalled();
    expect(displaySet.isLoaded).toBe(false);
  });

  it('keeps the URL while the display set shows the same instance, and releases it when that changes', async () => {
    const first = videoInstance();
    const displaySet = extend([first]);
    await displaySet.load();

    // The split rule adds an instance that sorts after the shown one.
    displaySet.instances.push(videoInstance({ SOPInstanceUID: '1.2.3.4.2', imageId: 'later' }));
    videoHandler.extendDisplaySet(displaySet, { extensionManager });
    expect(displaySet.isLoaded).toBe(true);
    expect(directURL).toHaveBeenCalledTimes(1);

    // An instance sorts before it: the display set shows that one now.
    const earlier = videoInstance({
      SOPInstanceUID: '1.2.3.4.0',
      imageId: 'wadors:/studies/1.2.3/series/1.2.3.4/instances/1.2.3.4.0/frames/1',
    });
    displaySet.instances.unshift(earlier);
    videoHandler.extendDisplaySet(displaySet, { extensionManager });

    expect(imageUrlOf(first.imageId)).toBeUndefined();
    expect(displaySet.isLoaded).toBe(false);
    await displaySet.load();
    expect(imageUrlOf(earlier.imageId)).toEqual({
      rendered: 'https://media.example.com/1.2.3.4.0.mp4',
    });
  });

  it('gives the display set the date and time of the instance it shows', () => {
    const displaySet = extend([
      videoInstance({
        SeriesDate: '20200101',
        SeriesTime: '080000',
        ContentDate: '20200723',
        ContentTime: '101500',
      }),
    ]);

    expect(displaySet.SeriesDate).toBe('20200723');
    expect(displaySet.SeriesTime).toBe('101500');
  });

  it('has its display set registered by DisplaySetService, which ends the registration with the session', async () => {
    const servicesManager = new ServicesManager(new CommandsManager());
    servicesManager.registerService(CustomizationService.REGISTRATION);
    const service = new DisplaySetService({ servicesManager });
    const handlerId = '@ohif/extension-dicom-video.sopClassHandlerModule.dicom-video';
    service.init(
      {
        ...extensionManager,
        getModuleEntry: id => (id === handlerId ? videoHandler : undefined),
        getDataSources: () => [dataSource],
        getActiveDataSourceDefinition: () => ({ sourceName: 'dicomweb' }),
      },
      [handlerId]
    );
    const instance = videoInstance();

    // The default split rules of @cornerstonejs/metadata.
    const [displaySet] = service.makeDisplaySets([instance]);
    await service.load(displaySet.displaySetInstanceUID);

    expect(displaySet.handler).toBe('video');
    expect(displaySetRegistry.get(displaySet.displaySetInstanceUID)).toBe(displaySet);
    expect(displaySetRegistry.findIds(instance.imageId)).toEqual([
      displaySet.displaySetInstanceUID,
    ]);
    expect(displaySet.isLoaded).toBe(true);
    service.onModeExit();
    expect(displaySetRegistry.has(displaySet.displaySetInstanceUID)).toBe(false);
    expect(displaySet.isLoaded).toBe(false);
    expect(imageUrlOf(instance.imageId)).toBeUndefined();
  });
});

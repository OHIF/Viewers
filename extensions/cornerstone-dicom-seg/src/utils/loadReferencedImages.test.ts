import { cache, imageLoader } from '@cornerstonejs/core';
import { loadReferencedImages } from './loadReferencedImages';

jest.mock('@cornerstonejs/core', () => ({
  cache: { getImage: jest.fn() },
  imageLoader: { loadAndCacheImages: jest.fn() },
}));
jest.mock('@ohif/extension-cornerstone', () => ({
  utils: {
    getSingleLayerExportSource: labelmap => ({
      imageIds: Object.values(labelmap.labelmaps ?? {})[0]?.imageIds ?? labelmap.imageIds ?? [],
    }),
  },
}));

const cachedImages = {
  'seg:1': { referencedImageId: 'ct:1' },
  'seg:2': { referencedImageId: 'ct:2' },
  'ct:1': {},
};
const loadCalls = () => jest.mocked(imageLoader.loadAndCacheImages).mock.calls;

describe('loadReferencedImages', () => {
  beforeEach(() => {
    jest.mocked(cache.getImage).mockImplementation(imageId => cachedImages[imageId]);
    jest
      .mocked(imageLoader.loadAndCacheImages)
      .mockReset()
      .mockImplementation(imageIds => imageIds.map(() => Promise.resolve()) as never);
  });

  it('single layer: loads only the missing references of the exported images', async () => {
    await loadReferencedImages({
      imageIds: ['seg:1', 'seg:2'],
      referencedImageIds: ['ct:1', 'ct:2', 'ct:3'],
    } as never);

    expect(loadCalls()).toEqual([[['ct:2']]]);
  });

  it('multi layer: loads the missing images of the first layer referenced series', async () => {
    await loadReferencedImages({
      referencedImageIds: ['ct:9'],
      labelmaps: {
        a: { imageIds: ['seg:1'], referencedImageIds: ['ct:1', 'ct:2', 'ct:3'] },
        b: { imageIds: ['seg:2'], referencedImageIds: ['ct:1', 'ct:2', 'ct:3'] },
      },
    } as never);

    expect(loadCalls()).toEqual([[['ct:2', 'ct:3']]]);
  });

  it('on a failed load, replaces the info notification with an error and rejects', async () => {
    jest
      .mocked(imageLoader.loadAndCacheImages)
      .mockImplementation(() => [Promise.reject(new Error('404'))] as never);
    const uiNotificationService = { show: jest.fn(() => 'info-id'), hide: jest.fn() };

    await expect(
      loadReferencedImages({ imageIds: ['seg:2'] } as never, uiNotificationService as never)
    ).rejects.toThrow('404');

    expect(uiNotificationService.hide).toHaveBeenCalledWith('info-id');
    expect(uiNotificationService.show).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'error' })
    );
  });

  it('does nothing without labelmap data', async () => {
    await loadReferencedImages(undefined);

    expect(imageLoader.loadAndCacheImages).not.toHaveBeenCalled();
  });
});

/** The command and the service against the real segmentation store and image cache. */
import { cache, imageLoader, metaData } from '@cornerstonejs/core';
import { Enums, segmentation } from '@cornerstonejs/tools';

import SegmentationService from '../services/SegmentationService/SegmentationService';
import segmentationCommands from './segmentation';

jest.mock('@ohif/ui-next', () => ({ DiscardChanges: () => null }));
jest.mock('@ohif/extension-default', () => ({}));
jest.mock('@cornerstonejs/labelmap-interpolation', () => ({ interpolate: jest.fn() }));
jest.mock('../utils/promptDimensionGroupScope', () => ({ promptDimensionGroupScope: jest.fn() }));

const imageIds = ['room:0', 'room:1'];
const plane = (type: string, imageId: string) =>
  type === 'imagePlaneModule' && String(imageId).startsWith('room:')
    ? {
        rows: 4,
        columns: 4,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, Number(imageId.split(':')[1])],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        frameOfReferenceUID: 'FOR',
      }
    : undefined;

describe('a segment without room for the layer that it needs', () => {
  const show = jest.fn();
  const services = {
    uiNotificationService: { show },
    displaySetService: { getDisplaySetByUID: () => undefined },
    cornerstoneViewportService: { getCornerstoneViewport: () => undefined },
  } as Record<string, unknown>;
  const servicesManager = { services } as unknown as AppTypes.ServicesManager;
  const service = new SegmentationService({ servicesManager });
  services.segmentationService = service;
  const { actions } = segmentationCommands({ servicesManager, commandsManager: {} } as never);
  const maxCacheSize = cache.getMaxCacheSize();
  // The command asks for a pane; without a grid the service checks the stored access.
  const add = (segmentationId: string, config?: object) =>
    actions.addSegmentCommand({ segmentationId, config, viewportId: 'none' });
  const id = 'loaded';

  beforeAll(() => {
    metaData.addProvider(plane, 10000);
    service.onModeEnter();
    // The frames of a loaded SEG are 8-bit, and 255 segments use every label of them.
    const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    segmentation.addSegmentations([
      {
        segmentationId: id,
        representation: {
          type: Enums.SegmentationRepresentations.Labelmap,
          data: { imageIds: frames.map(({ imageId }) => imageId), referencedImageIds: imageIds },
        },
        segments: Object.fromEntries(
          Array.from({ length: 255 }, (_, i) => [i + 1, { label: `Segment ${i + 1}` }])
        ),
      },
    ]);
    jest
      .spyOn(service, 'checkAccess')
      .mockImplementation((action, target) =>
        segmentation.get(target.segmentationId)
          ? { allowed: true }
          : { allowed: false, reason: 'noTarget' }
      );
  });
  beforeEach(() => show.mockClear());
  afterAll(() => {
    cache.setMaxCacheSize(maxCacheSize);
    service.removeAllSegmentations();
    service.destroy();
    metaData.removeProvider(plane);
  });

  it.each([
    ['the next free index', undefined],
    ['a valid index of the caller', { segmentIndex: 256 }],
  ])('is refused with a message, with %s, and nothing changes', (_, config) => {
    cache.setMaxCacheSize(cache.getCacheSize());
    expect(add(id, config)).toBe(false);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0][0].id).toBe('cornerstone-refused-representation');
    expect(Object.keys(service.getSegmentation(id).segments)).toHaveLength(255);
  });

  it.each([-1, 1.5, 70000, NaN])(
    'leaves the error of the invalid index %s to the caller',
    index => {
      expect(() => add(id, { segmentIndex: index })).toThrow(RangeError);
      expect(show).not.toHaveBeenCalled();
    }
  );

  it('works once there is room', () => {
    cache.setMaxCacheSize(maxCacheSize);
    expect(add(id, { segmentIndex: 256 })).toBe(256);
    expect(show).not.toHaveBeenCalled();
  });
});

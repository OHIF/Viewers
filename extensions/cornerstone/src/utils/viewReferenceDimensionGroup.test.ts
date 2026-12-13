import { cache } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { giveDimensionGroupToVolume, navigateToReference } from './viewReferenceDimensionGroup';

/** A 4D volume of `numDimensionGroups` dimension groups that shows the first. */
function mockDynamicVolume(numDimensionGroups = 10) {
  const volume = { isDynamicVolume: () => true, numDimensionGroups, dimensionGroupNumber: 1 };
  jest.spyOn(cache, 'getVolume').mockReturnValue(volume as unknown as Types.IImageVolume);
  return volume;
}

const plane = {
  FrameOfReferenceUID: 'frame-1',
  viewPlaneNormal: [0, 0, 1] as Types.Point3,
  cameraFocalPoint: [0, 0, 12] as Types.Point3,
};

afterEach(() => {
  jest.restoreAllMocks();
});

describe('a view reference with a dimension group, as a measurement or a stored position of a 4D pane gives it', () => {
  it('moves the volume that the viewport shows and gives the viewport the reference without it', () => {
    const volume = mockDynamicVolume();
    const viewport = { getVolumeId: () => 'dce', setViewReference: jest.fn() };

    navigateToReference(viewport as unknown as Types.IViewport, {
      ...plane,
      dimensionGroupNumber: 6,
    });

    expect(cache.getVolume).toHaveBeenCalledWith('dce');
    expect(volume.dimensionGroupNumber).toBe(6);
    expect(viewport.setViewReference).toHaveBeenCalledWith(plane);
  });

  it('keeps a local measurement jump on its own pane', () => {
    const volume = mockDynamicVolume(20);
    const viewport = {
      getVolumeId: () => 'pt',
      getViewState: () => ({ dimensionGroupNumber: 10 }),
      setViewReference: jest.fn(),
    };
    const reference = { ...plane, dimensionGroupNumber: 20 };
    navigateToReference(viewport as never, reference);
    expect(viewport.setViewReference).toHaveBeenCalledWith(reference);
    expect(volume.dimensionGroupNumber).toBe(1);
  });

  it('moves the volume that the reference names', () => {
    mockDynamicVolume();

    expect(
      giveDimensionGroupToVolume({ ...plane, volumeId: 'pt', dimensionGroupNumber: 3 }, 'ct')
    ).toEqual({ ...plane, volumeId: 'pt' });
    expect(cache.getVolume).toHaveBeenCalledWith('pt');
  });

  it.each([0, 11, 2.5])(
    'moves nothing for dimension group %p, which the volume does not have',
    number => {
      const volume = mockDynamicVolume(10);

      expect(giveDimensionGroupToVolume({ ...plane, dimensionGroupNumber: number }, 'dce')).toEqual(
        plane
      );
      expect(volume.dimensionGroupNumber).toBe(1);
    }
  );

  it('moves nothing for a volume that is not dynamic', () => {
    const volume = { isDynamicVolume: () => false, dimensionGroupNumber: undefined };
    jest.spyOn(cache, 'getVolume').mockReturnValue(volume as unknown as Types.IImageVolume);

    expect(giveDimensionGroupToVolume({ ...plane, dimensionGroupNumber: 2 }, 'ct')).toEqual(plane);
    expect(volume.dimensionGroupNumber).toBeUndefined();
  });
});

describe('a view reference without a dimension group', () => {
  it('is given to the viewport as it is, and no volume is read', () => {
    const getVolume = jest.spyOn(cache, 'getVolume');
    const viewport = { getVolumeId: () => 'ct', setViewReference: jest.fn() };
    const reference = { referencedImageId: 'image-3' };

    navigateToReference(viewport as unknown as Types.IViewport, reference);

    expect(viewport.setViewReference).toHaveBeenCalledWith(reference);
    expect(getVolume).not.toHaveBeenCalled();
  });
});

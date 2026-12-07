import dcmjs from 'dcmjs';
import addProxyFields from './addProxyFields';

describe('addProxyFields', () => {
  it('reads the shared value, and a denaturalized multiframe dataset has no root copy', () => {
    const instance = addProxyFields({
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.66.4',
      NumberOfFrames: 2,
      SharedFunctionalGroupsSequence: [
        {
          PlaneOrientationSequence: [{ ImageOrientationPatient: [1, 0, 0, 0, 1, 0] }],
          PixelMeasuresSequence: [{ PixelSpacing: [0.5, 0.5], SliceThickness: 1 }],
        },
      ],
    });

    expect(instance.ImageOrientationPatient).toEqual([1, 0, 0, 0, 1, 0]);
    expect(instance.PixelSpacing).toEqual([0.5, 0.5]);

    const dataset = dcmjs.data.DicomMetaDictionary.denaturalizeDataset(instance);
    expect(dataset).not.toHaveProperty('00200037');
    expect(dataset).not.toHaveProperty('00280030');
    expect(dataset).not.toHaveProperty('00200032');
  });
});

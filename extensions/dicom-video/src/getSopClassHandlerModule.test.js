import getSopClassHandlerModule from './getSopClassHandlerModule';

const dataSource = { retrieve: { directURL: () => 'video-url' } };
const extensionManager = { getActiveDataSource: () => [dataSource] };
const [videoHandler] = getSopClassHandlerModule({ extensionManager });
const secondaryCaptureUID = '1.2.840.10008.5.1.4.1.1.7';

describe('dicom-video getDisplaySetsFromSeries', () => {
  it('supports a video with an empty AvailableTransferSyntaxUID and a valid TransferSyntaxUID', () => {
    // Use secondary capture below 90 frames so only the transfer syntax identifies the video.
    const instance = {
      SOPInstanceUID: '1.2.3.1',
      SOPClassUID: secondaryCaptureUID,
      NumberOfFrames: 60,
      // dcmjs 1.x naturalizes an empty list-VM element to [], which is truthy.
      AvailableTransferSyntaxUID: [],
      TransferSyntaxUID: '1.2.840.10008.1.2.4.102',
      imageId: 'video:1',
    };
    expect(videoHandler.getDisplaySetsFromSeries([instance])).toHaveLength(1);
  });

  it.each([
    ['microscopic', '1.2.840.10008.5.1.4.1.1.77.1.2.1'],
    ['photographic', '1.2.840.10008.5.1.4.1.1.77.1.4.1'],
    ['endoscopic', '1.2.840.10008.5.1.4.1.1.77.1.1.1'],
  ])('recognizes %s video without transfer syntax metadata', (_name, SOPClassUID) => {
    const instance = {
      SOPInstanceUID: '1.2.3.2',
      SOPClassUID,
      NumberOfFrames: 60,
      imageId: 'video:2',
    };
    expect(videoHandler.getDisplaySetsFromSeries([instance])).toHaveLength(1);
  });

  it.each([secondaryCaptureUID, '1.2.840.10008.5.1.4.1.1.7.4'])(
    'keeps the 90-frame fallback for secondary capture %s',
    SOPClassUID => {
      const instance = { SOPInstanceUID: '1.2.3.3', SOPClassUID, imageId: 'video:3' };
      const classify = NumberOfFrames =>
        videoHandler.getDisplaySetsFromSeries([{ ...instance, NumberOfFrames }]);

      expect(classify(undefined)).toHaveLength(0);
      expect(classify('89')).toHaveLength(0);
      expect(classify('90')).toHaveLength(1);
    }
  );
});

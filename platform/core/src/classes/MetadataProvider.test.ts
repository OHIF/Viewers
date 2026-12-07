import metadataProvider from './MetadataProvider';
import DicomMetadataStore from '../services/DicomMetadataStore';

beforeEach(() => {
  (
    metadataProvider as unknown as {
      imageURIToUIDs: Map<string, unknown>;
    }
  ).imageURIToUIDs.clear();
});

describe('MetadataProvider', () => {
  it('uses the WADO frame query parameter as the frame number', () => {
    expect(
      metadataProvider.getUIDsFromImageID(
        'dicomweb:http://localhost/wado?requestType=WADO&studyUID=study-wado&seriesUID=series-wado&objectUID=sop-wado&contentType=application/dicom&transferSyntax=*&frame=5'
      )
    ).toEqual({
      StudyInstanceUID: 'study-wado',
      SeriesInstanceUID: 'series-wado',
      SOPInstanceUID: 'sop-wado',
      frameNumber: '5',
    });
  });

  it('uses the frame query parameter for local multiframe imageIds registered by base URL', () => {
    const baseImageId = 'blob:http://localhost/local-multiframe';
    const uids = {
      StudyInstanceUID: 'study-local',
      SeriesInstanceUID: 'series-local',
      SOPInstanceUID: 'sop-local',
    };

    metadataProvider.addImageIdToUIDs(baseImageId, uids);

    expect(metadataProvider.getUIDsFromImageID(`${baseImageId}&frame=3`)).toEqual({
      ...uids,
      frameNumber: '3',
    });
  });

  it('prefers the frame query parameter over stored frame metadata', () => {
    const baseImageId = 'blob:http://localhost/local-multiframe-with-frame-number';
    const uids = {
      StudyInstanceUID: 'study-local-with-frame-number',
      SeriesInstanceUID: 'series-local-with-frame-number',
      SOPInstanceUID: 'sop-local-with-frame-number',
      frameNumber: '1',
    };

    metadataProvider.addImageIdToUIDs(baseImageId, uids);

    expect(metadataProvider.getUIDsFromImageID(`${baseImageId}&frame=4`)).toEqual({
      ...uids,
      frameNumber: '4',
    });
  });

  it('prefers an exact frame imageId mapping before falling back to the base URL', () => {
    const baseImageId = 'blob:http://localhost/local-multiframe-exact-frame';
    metadataProvider.addImageIdToUIDs(baseImageId, {
      StudyInstanceUID: 'study-base',
      SeriesInstanceUID: 'series-base',
      SOPInstanceUID: 'sop-base',
      frameNumber: '1',
    });

    const frameImageId = `${baseImageId}&frame=3`;
    metadataProvider.addImageIdToUIDs(frameImageId, {
      StudyInstanceUID: 'study-frame',
      SeriesInstanceUID: 'series-frame',
      SOPInstanceUID: 'sop-frame',
      frameNumber: '3',
    });

    expect(metadataProvider.getUIDsFromImageID(frameImageId)).toEqual({
      StudyInstanceUID: 'study-frame',
      SeriesInstanceUID: 'series-frame',
      SOPInstanceUID: 'sop-frame',
      frameNumber: '3',
    });
  });

  // The user experience must have this: the frames of a US or XA cine with no
  // position stay distinct, so an RTSTRUCT contour shows on its own frame (#5811).
  it('gives [0, 0, frameNumber] to a frame of a multi-frame image with no position', () => {
    const imageId = 'blob:http://localhost/cine-no-position';
    const instance = { NumberOfFrames: 3, Modality: 'US' };
    jest.spyOn(DicomMetadataStore, 'getInstance').mockReturnValue(instance);
    metadataProvider.addImageIdToUIDs(imageId, {
      StudyInstanceUID: 'study-cine',
      SeriesInstanceUID: 'series-cine',
      SOPInstanceUID: 'sop-cine',
      frameNumber: '2',
    });

    expect(metadataProvider.get('imagePlaneModule', imageId).imagePositionPatient).toEqual([
      0, 0, 2,
    ]);
  });

  // The user experience must have this: an image with a window and a VOI LUT
  // Sequence shows the sequence, because this provider hides the image loader.
  it('gives the VOI LUT Sequence with the window in the VOI LUT module', () => {
    const VOILUTSequence = [{ LUTDescriptor: [4, 0, 16], LUTData: [0, 1, 2, 3] }];
    const voiLut = metadataProvider.getTagFromInstance('voiLutModule', {
      WindowCenter: 40,
      WindowWidth: 400,
      VOILUTSequence,
    });

    expect(voiLut).toMatchObject({
      windowCenter: [40],
      windowWidth: [400],
      voiLUTSequence: VOILUTSequence,
    });
  });

  describe('the module a UID belongs to', () => {
    const instance = {
      SOPInstanceUID: 'sop-general-image',
      SOPClassUID: '1.2.840.10008.5.1.4.1.1.88.33',
      InstanceNumber: '2',
    };

    it('gives the instance number, and no SOP Class UID, for the General Image module', () => {
      // SOPClassUID is not in the General Image module, so this provider must
      // not answer it here. A consumer that reads the pair of UIDs off this
      // module reads the wrong module.
      const generalImage = metadataProvider.getTagFromInstance('generalImageModule', instance);

      expect(generalImage).toMatchObject({
        sopInstanceUID: 'sop-general-image',
        instanceNumber: 2,
      });
      expect(generalImage.sopClassUID).toBeUndefined();
    });

    it('gives both UIDs for the SOP Common module', () => {
      expect(metadataProvider.getTagFromInstance('sopCommonModule', instance)).toEqual({
        sopClassUID: '1.2.840.10008.5.1.4.1.1.88.33',
        sopInstanceUID: 'sop-general-image',
      });
    });
  });
});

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
  it('supports one default across frames without erasing frame-specific metadata', () => {
    const id = (frame: number, study = 'test') =>
      `wadors:https://example.invalid/studies/${study}/series/1/instances/1/frames/${frame}?v=1`;
    metadataProvider.addCustomMetadata(id(1), 'example', 2, { allFrames: true });
    metadataProvider.addCustomMetadata(id(2), 'example', 0);
    expect(metadataProvider.get('example', id(2))).toBe(0);
    expect(metadataProvider.get('example', id(17))).toBe(2);
    expect(metadataProvider.get('example', id(1, 'other'))).toBeUndefined();
  });

  it('resolves a registered instance for an image outside the DICOM store', () => {
    const id = 'dicomfile:missing-seg';
    const instance = { Modality: 'SEG', SOPInstanceUID: '1.2.3.405' };
    metadataProvider.addCustomMetadata(id, 'instance', instance);
    expect(metadataProvider.get('instance', id)).toBe(instance);
  });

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

  // The API must do this: the module gives the window and the VOI LUT Sequence
  // together, because this provider hides the image loader provider.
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

  describe('the Image Plane module of an instance with empty values', () => {
    // A scout often sends these tags empty; `[]` became the z-spacing of its volume.
    const instance = {
      SOPInstanceUID: 'sop-topogram',
      Rows: 512,
      Columns: 512,
      PixelSpacing: [2, 2],
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      ImagePositionPatient: [0, 0, 0],
      // dcmjs 0.x and DICOM JSON
      SliceThickness: [],
      // dcmjs 1.x
      SliceLocation: null,
      SpacingBetweenSlices: '',
    };

    it('reports the empty single-valued attributes as absent', () => {
      const imagePlane = metadataProvider.getTagFromInstance('imagePlaneModule', instance);

      expect(imagePlane.sliceThickness).toBeUndefined();
      expect(imagePlane.sliceLocation).toBeUndefined();
      expect(imagePlane.spacingBetweenSlices).toBeUndefined();
    });

    it('still reads the attributes that carry a value', () => {
      const imagePlane = metadataProvider.getTagFromInstance('imagePlaneModule', {
        ...instance,
        SliceThickness: ['0.6'],
        SliceLocation: '0',
        SpacingBetweenSlices: 0.6,
      });

      expect(imagePlane).toMatchObject({
        rows: 512,
        columns: 512,
        sliceThickness: 0.6,
        sliceLocation: 0,
        spacingBetweenSlices: 0.6,
      });
    });
  });

  describe('the pixel spacing that an image states', () => {
    const plane = (attributes: Record<string, unknown>) =>
      metadataProvider.getTagFromInstance('imagePlaneModule', {
        SOPInstanceUID: 'sop-spacing',
        imageId: 'wadors:/spacing',
        Rows: 8,
        Columns: 8,
        ...attributes,
      });

    it('is there for 1 x 1 mm, also when the position is filled in', () => {
      // Without a position the module says that it has default values. Cornerstone then took 1 x 1
      // for one of them, and measured in pixels.
      expect(plane({ PixelSpacing: [1, 1] })).toMatchObject({
        rowPixelSpacing: 1,
        usingDefaultValues: true,
        hasPixelSpacing: true,
      });
    });

    it('is not there when the 1 x 1 is filled in', () => {
      const position = {
        ImagePositionPatient: [0, 0, 0],
        ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      };
      expect(plane(position)).toMatchObject({ rowPixelSpacing: 1, hasPixelSpacing: false });
      expect(plane({ ...position, PixelSpacing: [] })).toMatchObject({ hasPixelSpacing: false });
    });
  });

  describe('the overlay plane module', () => {
    it('reads an overlay that dcmjs named by keyword', () => {
      // What dcmjs >= 0.50 makes of group 6000 in DICOMweb metadata.
      const instance = {
        OverlayRows: 512,
        OverlayColumns: 256,
        OverlayType: 'G',
        OverlayOrigin: [1, 1],
        OverlayBitsAllocated: 1,
        OverlayBitPosition: 0,
        OverlayData: { BulkDataURI: 'http://localhost/bulk/overlay-6000' },
      };

      const { overlays } = metadataProvider.getTagFromInstance('overlayPlaneModule', instance);

      expect(overlays).toHaveLength(1);
      expect(overlays[0]).toMatchObject({
        rows: 512,
        columns: 256,
        type: 'G',
        x: 1,
        y: 1,
        pixelData: { BulkDataURI: 'http://localhost/bulk/overlay-6000' },
      });
    });

    it('reads each overlay group of the dcmjs 1.x OverlaySequence', () => {
      // A copy of a dcmjs 1.x dataset: the items, without the non-enumerable hex aliases.
      const instance = {
        OverlaySequence: [
          {
            group: '6000',
            OverlayRows: 512,
            OverlayColumns: 256,
            OverlayType: 'G',
            OverlayOrigin: [1, 1],
            OverlayData: { BulkDataURI: 'http://localhost/bulk/overlay-6000' },
          },
          {
            group: '6002',
            OverlayRows: 64,
            OverlayColumns: 32,
            OverlayType: 'R',
            OverlayOrigin: [5, 7],
            OverlayData: { BulkDataURI: 'http://localhost/bulk/overlay-6002' },
          },
        ],
      };

      const { overlays } = metadataProvider.getTagFromInstance('overlayPlaneModule', instance);

      expect(overlays).toMatchObject([
        { rows: 512, columns: 256, type: 'G', x: 1, y: 1 },
        {
          rows: 64,
          columns: 32,
          type: 'R',
          x: 5,
          y: 7,
          pixelData: { BulkDataURI: 'http://localhost/bulk/overlay-6002' },
        },
      ]);
    });

    it('reads overlays that dcmjs kept under their tag', () => {
      // dcmjs < 0.50 keeps the hex tag as the key.
      const instance = {
        '60000010': 512,
        '60000011': 256,
        '60000040': 'G',
        '60000050': [1, 1],
        '60003000': { BulkDataURI: 'http://localhost/bulk/overlay-6000' },
        '60020010': 64,
        '60020011': 32,
        '60020040': 'R',
        '60020050': [5, 7],
        '60023000': { BulkDataURI: 'http://localhost/bulk/overlay-6002' },
      };

      const { overlays } = metadataProvider.getTagFromInstance('overlayPlaneModule', instance);

      expect(overlays).toMatchObject([
        { rows: 512, columns: 256, type: 'G', x: 1, y: 1 },
        { rows: 64, columns: 32, type: 'R', x: 5, y: 7 },
      ]);
    });
  });
});

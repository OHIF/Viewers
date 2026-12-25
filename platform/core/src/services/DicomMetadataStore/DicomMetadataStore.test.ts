import DicomMetadataStore from './DicomMetadataStore';

describe('DicomMetadataStore.updateMetadataForSeries', () => {
  it('keeps local corrections without discarding fresh metadata from the same archive', () => {
    const StudyInstanceUID = 'study-reload';
    const SeriesInstanceUID = 'series-reload';
    const image = {
      StudyInstanceUID,
      SeriesInstanceUID,
      SOPInstanceUID: 'instance-reload',
      imageId:
        'wadors:https://a.example/studies/study-reload/series/series-reload/instances/instance-reload/frames/1',
      PatientWeight: 60,
    };
    DicomMetadataStore.addInstances([{ ...image, SeriesDescription: 'Initial' }]);
    DicomMetadataStore.updateMetadataForSeries(StudyInstanceUID, SeriesInstanceUID, {
      PatientWeight: 61,
    });
    DicomMetadataStore.endSession();
    DicomMetadataStore.addInstances([{ ...image, SeriesDescription: 'Updated' }]);

    expect(
      DicomMetadataStore.getInstance(StudyInstanceUID, SeriesInstanceUID, image.SOPInstanceUID)
    ).toMatchObject({ SeriesDescription: 'Updated', PatientWeight: 61 });
  });

  it('keeps a null value as null on every instance', () => {
    const StudyInstanceUID = 'study-null-merge';
    const SeriesInstanceUID = 'series-null-merge';
    const instance = SOPInstanceUID => ({
      StudyInstanceUID,
      SeriesInstanceUID,
      SOPInstanceUID,
      PatientSex: null,
      PatientWeight: 6,
    });
    DicomMetadataStore.addInstances([instance('1'), instance('2')]);

    DicomMetadataStore.updateMetadataForSeries(StudyInstanceUID, SeriesInstanceUID, {
      PatientSex: null,
      PatientWeight: 31,
    });

    const { instances } = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID);
    expect(instances.map(i => [i.PatientSex, i.PatientWeight])).toEqual([
      [null, 31],
      [null, 31],
    ]);
  });
});

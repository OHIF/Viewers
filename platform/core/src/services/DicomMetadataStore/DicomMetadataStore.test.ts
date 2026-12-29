import DicomMetadataStore from './DicomMetadataStore';

describe('DicomMetadataStore.updateMetadataForSeries', () => {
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

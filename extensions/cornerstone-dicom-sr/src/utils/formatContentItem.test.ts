import dcmjs from 'dcmjs';
import formatContentItemValue from './formatContentItem';

const { naturalizeDataset } = dcmjs.data.DicomMetaDictionary;

describe('formatContentItemValue', () => {
  it('shows the name of a PNAME content item that dcmjs naturalized', () => {
    const contentItem = naturalizeDataset({
      '0040A040': { vr: 'CS', Value: ['PNAME'] },
      '0040A123': { vr: 'PN', Value: [{ Alphabetic: 'Doe^John' }] },
    });

    expect(formatContentItemValue(contentItem)).toBe('Doe, John');
  });
});

describe('formatContentItemValue IMAGE', () => {
  const imageItem = {
    ValueType: 'IMAGE',
    RelationshipType: 'CONTAINS',
    ReferencedSOPSequence: [{ ReferencedSOPInstanceUID: '1.2.3.4' }],
  };

  const displaySetService = {
    getActiveDisplaySets: () => [
      { instances: [{ SOPInstanceUID: '9.9.9', SeriesNumber: 2, InstanceNumber: 1 }] },
      {
        instances: [
          { SOPInstanceUID: '1.2.3.4', SeriesNumber: 1, InstanceNumber: 0, NumberOfFrames: 12 },
        ],
      },
    ],
  };

  it('names the referenced image by series and instance number', () => {
    expect(formatContentItemValue(imageItem, displaySetService)).toBe(
      'Series 1, image 0, 12 frames'
    );
  });

  it.each([
    [undefined, 0, 'Series ?, image 0'],
    [0, null, 'Series 0, image ?'],
    [null, undefined, 'Series ?, image ?'],
    ['', '', 'Series ?, image ?'],
    ['  ', '12', 'Series ?, image 12'],
  ])('formats series %p and image %p', (SeriesNumber, InstanceNumber, expected) => {
    const instance = { SOPInstanceUID: '1.2.3.4', SeriesNumber, InstanceNumber };
    const service = { getActiveDisplaySets: () => [{ instances: [instance] }] };
    expect(formatContentItemValue(imageItem, service)).toBe(expected);
  });

  it('accepts a single reference object as well as an array', () => {
    const item = { ...imageItem, ReferencedSOPSequence: imageItem.ReferencedSOPSequence[0] };
    expect(formatContentItemValue(item, displaySetService)).toBe('Series 1, image 0, 12 frames');
  });

  it('does not match an instance with a missing UID to a missing reference', () => {
    const service = { getActiveDisplaySets: () => [{ instances: [{}] }] };
    expect(formatContentItemValue({ ValueType: 'IMAGE' }, service)).toBe(
      '[referenced image not loaded]'
    );
  });

  it('says so when the referenced image is not loaded', () => {
    expect(formatContentItemValue(imageItem, { getActiveDisplaySets: () => [] })).toBe(
      '[referenced image not loaded]'
    );
  });
});

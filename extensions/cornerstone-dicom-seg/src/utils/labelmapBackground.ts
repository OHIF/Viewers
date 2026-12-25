type Item = Record<string, unknown>;

// DICOM PS3.16, DCM 125040. With no source background, describe the
// unpainted pixels explicitly and exclude them from foreground findings.
const backgroundCode = {
  CodeValue: '125040',
  CodingSchemeDesignator: 'DCM',
  CodeMeaning: 'Background',
};

/**
 * The adapter emits unpainted pixels as 0. Every value written in a
 * LABELMAP needs a Segment Sequence item (PS3.3 C.8.20.2.3). The padding
 * attribute distinguishes those pixels from a real segment numbered zero.
 */
export function writeLabelmapBackground(dataset: Item, original?: Item): void {
  const items: Item[] = [dataset.SegmentSequence].flat().filter(Boolean) as Item[];
  if (items.some(item => Number(item.SegmentNumber) === 0)) {
    throw new Error('A foreground segment cannot use the output padding value.');
  }

  dataset.PixelPaddingValue = 0;
  dataset._vrMap = { ...(dataset._vrMap as Item), PixelPaddingValue: 'US' };
  dataset.SegmentSequence = [
    ...items,
    {
      SegmentLabel: 'Background',
      SegmentAlgorithmType: 'MANUAL',
      SegmentedPropertyCategoryCodeSequence: { ...backgroundCode },
      SegmentedPropertyTypeCodeSequence: { ...backgroundCode },
      ...original,
      SegmentNumber: 0,
    },
  ];
}

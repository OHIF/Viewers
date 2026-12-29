import { DisplaySetMessage } from '@ohif/core';
import getDisplaySetMessages from './getDisplaySetMessages';

const { CODES } = DisplaySetMessage;
const slice = (index: number) => ({
  Modality: 'CT',
  Rows: 512,
  Columns: 512,
  ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
  ImagePositionPatient: [0, 0, index],
});

describe('display set geometry messages', () => {
  it('returns the no-instances warning for an empty list', () => {
    const messages = getDisplaySetMessages([], false, false);
    expect(messages.messages.map(message => message.id)).toEqual([CODES.NO_VALID_INSTANCES]);
  });

  it.each([0, 1, 2, 3])('skips spatial calculations with position missing at index %i', index => {
    const slices = [0, 1, 2, 3].map(slice);
    delete slices[index].ImagePositionPatient;
    const { messages } = getDisplaySetMessages(slices, false, false);
    expect(messages.map(message => message.id)).toEqual([
      CODES.NO_POSITION_INFORMATION,
      CODES.NOT_RECONSTRUCTABLE,
    ]);
  });

  it('keeps the order of a complete volume', () => {
    const slices = [1, 3, 2, 0].map(slice);
    const { messages } = getDisplaySetMessages(slices, true, false);
    expect(messages).toEqual([]);
    expect(slices.map(instance => instance.ImagePositionPatient[2])).toEqual([1, 3, 2, 0]);
  });
});

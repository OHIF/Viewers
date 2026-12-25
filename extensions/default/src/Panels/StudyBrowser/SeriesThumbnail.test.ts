import React from 'react';
import { act, render } from '@testing-library/react';
import { utilities } from '@cornerstonejs/core';
import { SeriesThumbnail } from './SeriesThumbnail';

jest.mock('@cornerstonejs/core', () => ({ utilities: { loadImageToCanvas: jest.fn() } }));
jest.mock('../../displaySetSplitting/imageDisplaySet', () => ({
  getImageIdForThumbnail: (_displaySet, imageIds) => imageIds[1],
}));

function row(uid: string) {
  let resolve: (url: string) => void;
  const pending = new Promise<string>(done => {
    resolve = done;
  });
  const getThumbnailSrc = jest.fn((_options: { signal: AbortSignal }) => pending);
  const displaySet = {
    displaySetInstanceUID: uid,
    getThumbnailSrc,
    imageIds: ['start', 'middle', 'end'],
  };
  return {
    element: React.createElement(SeriesThumbnail, { displaySet: displaySet as never }),
    getThumbnailSrc,
    resolve,
  };
}

const originalRevoke = URL.revokeObjectURL;
beforeEach(() => {
  URL.revokeObjectURL = jest.fn();
});
afterEach(() => {
  URL.revokeObjectURL = originalRevoke;
  jest.restoreAllMocks();
});

test('keeps a thumbnail with its source even when the catalog reuses a display set ID', async () => {
  const first = row('set');
  const second = row('set');
  const third = row('set');
  const { container, rerender, unmount } = render(first.element);
  rerender(second.element);
  expect(first.getThumbnailSrc.mock.calls[0][0].signal.aborted).toBe(true);
  await act(async () => second.resolve('blob:current'));
  await act(async () => first.resolve('blob:old'));
  expect(container.querySelector('img')?.src).toBe('blob:current');
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:old');
  rerender(third.element);
  expect(container.querySelector('img')).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:current');
  await act(async () => third.resolve('blob:last'));
  unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:last');
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3);
});

test('uses the stored image order when a data source has no thumbnail, without mutating the display set', async () => {
  const source = row('set');
  const { container } = render(source.element);
  jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAA');
  await act(async () => source.resolve(null));
  expect(utilities.loadImageToCanvas).toHaveBeenCalledWith(
    expect.objectContaining({
      imageId: 'middle',
      thumbnail: true,
    })
  );
  expect(container.querySelector('img')?.src).toBe('data:image/png;base64,AAA');
  expect(source.element.props.displaySet).not.toHaveProperty('thumbnailSrc');
});

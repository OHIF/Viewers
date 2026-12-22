import { VideoViewport } from '@cornerstonejs/core';
import { videoFrameRate } from './initCineService';

it('starts the player at the nearest whole frame rate for a video', () => {
  const viewport = Object.assign(Object.create(VideoViewport.prototype), {
    getFrameRate: () => 29.97,
  });
  expect(videoFrameRate(viewport)).toBe(30);
  expect(videoFrameRate(undefined)).toBeUndefined();
});

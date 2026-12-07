import {
  expect,
  press,
  readWhenSettled,
  recordViewportRenders,
  test,
  visitStudy,
  waitForViewportNotBlank,
} from './utils';
import { expectViewportNotBlack } from './utils/assertions';

// Ultrasound cine study. Its first display set is a clip of 94 frames, and the cine bar shows
// for ultrasound without a click.
const studyInstanceUID = '1.2.840.113663.1500.1.248223208.1.1.20110323.105903.687';

// A rendered frame of the clip is mostly dark background, so the bar is low. A black frame is 0.
const MIN_NON_BLACK_RATIO = 0.01;

const FIRST_FRAME_TEXT = 'I:1 (1/94)';

test.beforeEach(async ({ page, viewportPageObject }) => {
  await visitStudy(page, studyInstanceUID, 'viewer', 2000);
  const viewport = await viewportPageObject.active;
  await expect(viewport.overlayText.bottomRight.instanceNumber).toHaveText(FIRST_FRAME_TEXT);
  await expect(viewport.cinePlayer.playPause).toBeVisible();
  await waitForViewportNotBlank({ page });
});

test('plays the clip one frame after the other and stops on pause', async ({
  page,
  viewportPageObject,
}) => {
  const viewport = await viewportPageObject.active;
  const { cinePlayer } = viewport;
  const frameText = viewport.overlayText.bottomRight.instanceNumber;

  // The clip's frame time is 18.9 ms, which gives 53 frames a second.
  await expect(cinePlayer.fpsInput).toHaveValue('53');
  // Slow the clip down, so it is paused well before its last frame.
  await cinePlayer.setFps(10);
  await expect(cinePlayer.fpsInput).toHaveValue('10');

  const recording = await recordViewportRenders({ page });
  await cinePlayer.playPause.click();
  // Frames 10 to 29.
  await expect(frameText).toHaveText(/^I:1 \([12]\d\/94\)$/);
  await cinePlayer.playPause.click();
  const renders = await recording.stop();

  const pausedFrame = await readWhenSettled({
    read: () => frameText.textContent(),
    message: 'Expected the clip to stay on one frame after pause',
  });
  await expect(frameText).toHaveText(pausedFrame);

  const frames = renders.map(render => render.imageIndex);
  const playedInOrder = frames.every((frame, i) => i === 0 || frame >= frames[i - 1]);
  expect(playedInOrder, `Expected the frames to play in order, got ${frames}`).toBe(true);
  expect(new Set(frames).size).toBeGreaterThanOrEqual(9);
  const darkestFrame = Math.min(...renders.map(render => render.nonBlackRatio));
  expect(darkestFrame, 'Expected no black frame while playing').toBeGreaterThan(
    MIN_NON_BLACK_RATIO
  );
});

test('hides and shows the cine bar without blanking the image', async ({
  page,
  viewportPageObject,
}) => {
  const viewport = await viewportPageObject.active;
  const { cinePlayer } = viewport;

  // The hotkey applies to the viewport under the mouse.
  await viewport.pane.hover();
  await press({ page, key: 'c' });
  await expect(cinePlayer.playPause).toBeHidden();
  await expectViewportNotBlack({ page });

  await press({ page, key: 'c' });
  await expect(cinePlayer.playPause).toBeVisible();
  await expectViewportNotBlack({ page });
  await expect(viewport.overlayText.bottomRight.instanceNumber).toHaveText(FIRST_FRAME_TEXT);

  await cinePlayer.close.click();
  await expect(cinePlayer.playPause).toBeHidden();
  await expectViewportNotBlack({ page });

  // The hotkey brings back a bar that was closed with its own button.
  await viewport.pane.hover();
  await press({ page, key: 'c' });
  await expect(cinePlayer.playPause).toBeVisible();
  await expectViewportNotBlack({ page });
});

test('plays faster at a higher frame rate and loops after the last frame', async ({
  page,
  viewportPageObject,
}) => {
  const viewport = await viewportPageObject.active;
  const { cinePlayer } = viewport;
  const frameText = viewport.overlayText.bottomRight.instanceNumber;

  // Plays from `startFrame` until the frame text matches `until`, and returns the frames
  // rendered per second in between.
  const measureFrameRate = async ({
    fps,
    startFrame,
    until,
  }: {
    fps: number;
    startFrame: number;
    until: RegExp;
  }) => {
    await cinePlayer.setFps(fps);
    await expect(cinePlayer.fpsInput).toHaveValue(String(fps));
    // The cine bar applies a new frame rate after a short delay. The jump to the start frame
    // takes longer than that.
    await viewport.sliceNavigation.toSlice(startFrame - 1);

    const recording = await recordViewportRenders({ page });
    await cinePlayer.playPause.click();
    await expect(frameText).toHaveText(until);
    await cinePlayer.playPause.click();
    const renders = await recording.stop();

    const first = renders[0];
    const last = renders[renders.length - 1];
    return ((last.imageIndex - first.imageIndex) * 1000) / (last.time - first.time);
  };

  const slowRate = await measureFrameRate({ fps: 5, startFrame: 1, until: /^I:1 \(1[1-9]\/94\)$/ });
  const fastRate = await measureFrameRate({
    fps: 20,
    startFrame: 20,
    until: /^I:1 \([45]\d\/94\)$/,
  });
  expect(slowRate, 'Expected about 5 frames a second').toBeLessThan(8);
  expect(fastRate / slowRate, 'Expected 20 FPS to play about 4 times faster').toBeGreaterThan(2);

  // Play from frame 85 across the last frame: the clip carries on from the first one.
  await viewport.sliceNavigation.toSlice(84);
  await cinePlayer.playPause.click();
  await expect(frameText).toHaveText(/^I:1 \(([1-9]|[12]\d)\/94\)$/);
  await cinePlayer.playPause.click();
});

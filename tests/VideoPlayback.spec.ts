import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import dcmjs from 'dcmjs';
import type { ViewportPageObject } from './pages/ViewportPageObject';
import { expect, test, visitStudyOptions } from './utils';
import { recordNotifications } from './utils/recordNotifications';

type Host = {
  services: AppTypes.ServicesManager['services'];
  cornerstone: typeof import('@cornerstonejs/core');
};
const study = '2.25.182710';
const series = study + '.1';
const sop = series + '.1';
const header = 'Bearer test-video-viewer';

// This study stays local, including the token and all media requests.
// The server renders an MPEG-4 DICOM instance as VP8 for Chromium.
// The two seconds of test frames were made with ffmpeg:
// ffmpeg -f lavfi -i color=red:s=64x48:r=8:d=1 -f lavfi -i color=blue:s=64x48:r=8:d=1
//   -filter_complex '[0][1]concat=n=2:v=1:a=0' -c:v libvpx -threads 1 -g 8
//   -map_metadata -1 -fflags +bitexact -flags:v +bitexact rendered-video.webm
const video = readFileSync(join(__dirname, 'fixtures/rendered-video.webm'));
const instance = dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
  StudyInstanceUID: study,
  SeriesInstanceUID: series,
  SOPInstanceUID: sop,
  StudyDate: '20230101',
  SeriesDate: '20230101',
  PatientID: 'TEST-VIDEO',
  ModalitiesInStudy: ['ES'],
  Modality: 'ES',
  SeriesNumber: 1,
  InstanceNumber: 1,
  NumberOfStudyRelatedSeries: 1,
  NumberOfStudyRelatedInstances: 1,
  NumberOfSeriesRelatedInstances: 1,
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.77.1.1.1',
  AvailableTransferSyntaxUID: '1.2.840.10008.1.2.4.102',
  Rows: 48,
  Columns: 64,
  NumberOfFrames: 16,
  FrameTime: 125,
  CineRate: 8,
  SamplesPerPixel: 3,
  BitsAllocated: 8,
  BitsStored: 8,
  HighBit: 7,
  PixelRepresentation: 0,
  PhotometricInterpretation: 'YBR_PARTIAL_420',
  PlanarConfiguration: 0,
});

/** Answers every request of the study. Returns the authorization of each media request. */
async function serveStudy(page: Page, media: Buffer, protectedVideo = false) {
  const requests: (string | undefined)[] = [];
  await page.route('**/viewer-testdata/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/rendered')) {
      requests.push(route.request().headers().authorization);
      if (protectedVideo && requests.at(-1) !== header) {
        return route.fulfill({ status: 401 });
      }
      const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
      if (!range) {
        return route.fulfill({ body: media, contentType: 'video/webm' });
      }
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1;
      return route.fulfill({
        status: 206,
        body: media.subarray(start, end + 1),
        contentType: 'video/webm',
        headers: {
          'accept-ranges': 'bytes',
          'content-range': `bytes ${start}-${end}/${media.length}`,
        },
      });
    }
    if (path.endsWith('/thumbnail')) {
      return route.fulfill({ status: 204 });
    }
    if (protectedVideo && path.endsWith('/metadata')) {
      await page.evaluate(value => {
        const { services } = window as unknown as Host;
        services.userAuthenticationService.setServiceImplementation({
          getAuthorizationHeader: () => ({ Authorization: value }),
        });
      }, header);
    }
    return route.fulfill({ json: [instance], contentType: 'application/dicom+json' });
  });
  return requests;
}

/**
 * The color of the pixels that the viewport gives, and the frame that it names for them.
 * With `seekTo`, both are read right after that seek starts. Undefined until a video shows.
 */
function readFrame(page: Page, seekTo?: number) {
  return page.evaluate(seekTo => {
    const { services, cornerstone } = window as unknown as Host;
    const id = services?.viewportGridService?.getActiveViewportId();
    const viewport = id && services.cornerstoneViewportService.getCornerstoneViewport(id);
    if (!viewport || !(viewport instanceof cornerstone.VideoViewport)) {
      return undefined;
    }
    if (seekTo) {
      void viewport.setFrameNumber(seekTo);
    }
    const pixels = viewport.getImageData()?.scalarData;
    if (!pixels?.length) {
      return undefined;
    }
    const color = pixels[0] > 200 ? 'red' : pixels[2] > 200 ? 'blue' : 'other';
    return { color, frame: viewport.getViewReference().sliceIndex + 1 };
  }, seekTo);
}

/**
 * The errors that Cornerstone reports from now on. The viewer turns them into a notification, but
 * only a moment later. `stop` ends the recording and gives them.
 */
async function recordCornerstoneErrors(page: Page) {
  const recording = await page.evaluateHandle(() => {
    const { eventTarget, EVENTS } = (window as unknown as Host).cornerstone;
    const errors: { type: string; message: string }[] = [];
    const add = ({ detail }: CustomEvent) =>
      errors.push({ type: detail?.type, message: detail?.message });
    eventTarget.addEventListener(EVENTS.ERROR_EVENT, add);
    return { errors, remove: () => eventTarget.removeEventListener(EVENTS.ERROR_EVENT, add) };
  });
  return {
    stop: () =>
      recording.evaluate(({ errors, remove }) => {
        remove();
        return errors;
      }),
  };
}

/** The color on the screen, by default at the center of the video. Frames 1 to 8 are red, 9 to 16 blue. */
async function shownColor(page: Page, at = { x: 0.5, y: 0.5 }) {
  const { x, y, width, height } = await page.locator('video').boundingBox();
  const clip = { x: x + width * at.x, y: y + height * at.y, width: 1, height: 1 };
  const png = (await page.screenshot({ clip })).toString('base64');
  return page.evaluate(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const context = document.createElement('canvas').getContext('2d');
    context.drawImage(image, 0, 0);
    const [red, , blue] = context.getImageData(0, 0, 1, 1).data;
    return red > 200 ? 'red' : blue > 200 ? 'blue' : 'other';
  }, `data:image/png;base64,${png}`);
}

async function checkControls(page: Page, viewportPageObject: ViewportPageObject) {
  const { pane, cine, overlayText, normalizedDragAt } = await viewportPageObject.active;
  const media = pane.locator('video');
  const read = (key: 'paused' | 'playbackRate') =>
    media.evaluate((element: HTMLVideoElement, name) => element[name], key);
  const width = async () => (await media.boundingBox()).width;
  const expectFrame = async (frame: number, color: string) => {
    await expect(overlayText.bottomRight.instanceNumber).toContainText(`(${frame}/16)`);
    await expect.poll(() => shownColor(page)).toBe(color);
  };

  await page.keyboard.press('Home');
  await expectFrame(1, 'red');

  // At 8 fps the red frame lasts until 1.0 s, even past its midpoint.
  await media.evaluate((element: HTMLVideoElement) => {
    element.currentTime = 0.945;
  });
  await expectFrame(8, 'red');
  await page.keyboard.press('ArrowDown');
  await expectFrame(9, 'blue');
  await page.keyboard.press('ArrowUp');
  await expectFrame(8, 'red');
  await page.keyboard.press('End');
  await expectFrame(16, 'blue');
  await page.keyboard.press('Home');
  await expectFrame(1, 'red');

  // Window/Level is the default left-drag tool. It changes the video filter.
  const filter = () => media.evaluate(element => element.style.filter);
  const original = await filter();
  await normalizedDragAt({ start: { x: 0.4, y: 0.4 }, end: { x: 0.55, y: 0.55 } });
  await expect.poll(filter).not.toBe(original);
  await page.keyboard.press('Space');
  await expect.poll(filter).toBe(original);

  await page.keyboard.press('c');
  const speed = pane.getByTestId('cine-player').getByRole('textbox');
  await expect(speed).toHaveValue('8');
  await cine.playPause.click();
  await expect.poll(() => shownColor(page), { intervals: [100] }).toBe('blue');
  expect(await read('paused')).toBe(false);
  // The number follows the picture during playback. The clip plays the blue half for a second.
  await expect(overlayText.bottomRight.instanceNumber).toContainText(/\((9|1[0-6])\/16\)/);
  expect(await read('paused')).toBe(false);

  // A step pauses the video, so the next click has to play it again.
  await page.keyboard.press('Home');
  await expect.poll(() => read('paused')).toBe(true);
  await expectFrame(1, 'red');
  await cine.playPause.click();
  await expect.poll(() => read('paused')).toBe(false);

  await speed.fill('16');
  await speed.press('Enter');
  await expect.poll(() => read('playbackRate')).toBe(2);
  await speed.blur();
  const fitted = await width();
  await page.keyboard.press('+');
  await expect.poll(width).toBeGreaterThan(fitted);
  await page.keyboard.press('Space');
  await expect.poll(width).toBe(fitted);
  expect(await read('playbackRate')).toBe(2);
  expect(await read('paused')).toBe(false);

  await cine.playPause.click();
  await expect.poll(() => read('paused')).toBe(true);
  await page.keyboard.press('Home');
  await expectFrame(1, 'red');
}

for (const protectedVideo of [false, true]) {
  const name = protectedVideo ? 'authorized video' : 'direct video';
  test(`${name} seeks to the requested pixels and releases its resources`, async ({
    page,
    viewportPageObject,
  }) => {
    const requests = await serveStudy(page, video, protectedVideo);
    await visitStudyOptions(page, study, { datasources: 'e2e', waitForNetworkIdle: false });
    await expect
      .poll(() => readFrame(page), { timeout: 15000 })
      .toEqual({ color: 'red', frame: 1 });
    // Until frame 12 shows, the pixels and their number are those of the picture on the screen.
    expect(await readFrame(page, 12)).toEqual({ color: 'red', frame: 1 });
    await expect.poll(() => readFrame(page)).toEqual({ color: 'blue', frame: 12 });
    if (protectedVideo) {
      expect(requests).toEqual([header]);
    } else {
      // An HTMLVideoElement may make more than one range request.
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every(value => value === undefined)).toBe(true);
      await test.step('the viewer controls play, step, zoom and reset the video', () =>
        checkControls(page, viewportPageObject));
    }

    const released = await page.evaluate(async () => {
      const { services, cornerstone } = window as unknown as Host;
      const [row] = services.displaySetService.getActiveDisplaySets();
      const { imageId } = row;
      const src = cornerstone.metaData.get('imageUrlModule', imageId).rendered;
      services.displaySetService.deleteDisplaySet(row.displaySetInstanceUID);
      const created = src.startsWith('blob:');
      return {
        created,
        revoked:
          created &&
          (await fetch(src).then(
            () => false,
            () => true
          )),
        registered: cornerstone.displaySetRegistry.has(row.displaySetInstanceUID),
        metadata: cornerstone.metaData.get('imageUrlModule', imageId)?.rendered === src,
      };
    });
    expect(released).toEqual({
      created: protectedVideo,
      revoked: protectedVideo,
      registered: false,
      metadata: false,
    });
  });
}

test('a video that stops at a damaged frame says so once and can be mounted again', async ({
  page,
  viewportPageObject,
}) => {
  const uncaught: string[] = [];
  page.on('pageerror', error => uncaught.push(String(error)));
  // The key frame that frames 9 to 16 need holds no picture.
  const damaged = Buffer.from(video);
  damaged.fill(0xff, 660, 719);
  await serveStudy(page, damaged);
  await visitStudyOptions(page, study, { datasources: 'e2e', waitForNetworkIdle: false });
  await expect.poll(() => readFrame(page), { timeout: 15000 }).toEqual({ color: 'red', frame: 1 });

  const { pane, overlayText } = await viewportPageObject.active;
  const message = page.getByTestId('viewport-video-error');
  const instanceNumber = overlayText.bottomRight.instanceNumber;
  // The message in the pane is the only one. Each check below reads every request since here, so a
  // notification that comes later than the message is found too.
  const notifications = await recordNotifications(page);
  const expectOneMessage = async (frame: number) => {
    await expect(message).toHaveCount(1);
    await expect(message).toContainText('Could not display the requested video frame');
    // The picture and its number stay together.
    await expect(instanceNumber).toContainText(`(${frame}/16)`);
    expect(await shownColor(page, { x: 0.5, y: 0.25 })).toBe('red');
    expect(await notifications.read()).toEqual([]);
    await expect(page.getByTestId('viewport-mount-error')).toHaveCount(0);
  };

  await expect(message).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(instanceNumber).toContainText('(2/16)');
  await page.keyboard.press('End');
  await expectOneMessage(2);
  // The browser refuses every further jump, also to a good frame. That is no second message.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expectOneMessage(2);

  // Retry replaces the video that stopped, and goes back to the frame on display.
  const failed = await pane.locator('video').elementHandle();
  await message.getByRole('button', { name: 'Retry' }).click();
  await expect(message).toHaveCount(0);
  await expect.poll(() => readFrame(page)).toEqual({ color: 'red', frame: 2 });
  await expect(instanceNumber).toContainText('(2/16)');
  expect(await shownColor(page, { x: 0.5, y: 0.25 })).toBe('red');
  await expect(pane.locator('video')).toHaveCount(1);
  expect(await failed.evaluate(element => element.isConnected)).toBe(false);
  // The new video takes steps again.
  await page.keyboard.press('ArrowDown');
  await expect(instanceNumber).toContainText('(3/16)');
  expect(await readFrame(page)).toEqual({ color: 'red', frame: 3 });
  await expect(message).toHaveCount(0);
  expect(await notifications.read()).toEqual([]);

  // Playback reaches the same damaged frame, and the player stops with it.
  await page.keyboard.press('c');
  const { cine } = await viewportPageObject.active;
  const cornerstoneErrors = await recordCornerstoneErrors(page);
  await cine.playPause.click();
  await expect(message).toHaveCount(1);
  await expect
    .poll(() => pane.locator('video').evaluate((element: HTMLVideoElement) => element.paused))
    .toBe(true);
  expect(await notifications.read()).toEqual([]);
  // Nor is a notification on its way.
  expect(await cornerstoneErrors.stop()).toEqual([]);
  expect(uncaught).toEqual([]);
});

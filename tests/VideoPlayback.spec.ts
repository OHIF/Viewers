import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import dcmjs from 'dcmjs';
import type { ViewportPageObject } from './pages/ViewportPageObject';
import { expect, test, visitStudyOptions } from './utils';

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

/** The color on the screen at the center of the video. Frames 1 to 8 are red, 9 to 16 blue. */
async function shownColor(page: Page) {
  const { x, y, width, height } = await page.locator('video').boundingBox();
  const clip = { x: x + width / 2, y: y + height / 2, width: 1, height: 1 };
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
          return route.fulfill({ body: video, contentType: 'video/webm' });
        }
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1;
        return route.fulfill({
          status: 206,
          body: video.subarray(start, end + 1),
          contentType: 'video/webm',
          headers: {
            'accept-ranges': 'bytes',
            'content-range': `bytes ${start}-${end}/${video.length}`,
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
    await visitStudyOptions(page, study, { datasources: 'e2e', waitForNetworkIdle: false });
    const frame = () =>
      page.evaluate(() => {
        const { services, cornerstone } = window as unknown as Host;
        const id = services?.viewportGridService?.getActiveViewportId();
        if (!id) return undefined;
        const viewport = services.cornerstoneViewportService.getCornerstoneViewport(id);
        if (!(viewport instanceof cornerstone.VideoViewport)) return undefined;
        const pixels = viewport.getImageData()?.scalarData;
        if (!pixels?.length) return undefined;
        return pixels[0] > 200 ? 'red' : pixels[2] > 200 ? 'blue' : 'other';
      });
    await expect.poll(frame, { timeout: 15000 }).toBe('red');
    const pending = await page.evaluate(() => {
      const { services, cornerstone } = window as unknown as Host;
      const id = services.viewportGridService.getActiveViewportId();
      const viewport = services.cornerstoneViewportService.getCornerstoneViewport(id);
      if (!(viewport instanceof cornerstone.VideoViewport)) {
        throw new Error('No video in the active pane');
      }
      viewport.setFrameNumber(12);
      // Reading during a seek must never label red pixels as frame 12.
      return viewport.getImageData().scalarData[0];
    });
    expect(pending ?? 0).toBeLessThan(50);
    await expect.poll(frame).toBe('blue');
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

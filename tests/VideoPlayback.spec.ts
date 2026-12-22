import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import dcmjs from 'dcmjs';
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

for (const protectedVideo of [false, true]) {
  const name = protectedVideo ? 'authorized video' : 'direct video';
  test(`${name} seeks to the requested pixels and releases its resources`, async ({ page }) => {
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

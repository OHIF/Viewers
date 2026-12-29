// dcmjs is not a root dependency: it resolves to the hoisted copy that the
// workspace packages pin.
import dcmjs from 'dcmjs';
import type { Page } from '@playwright/test';

/**
 * An archive inside the test: it takes what the viewer stores, and serves it
 * back when the viewer opens it. The viewer encodes, sends, fetches and decodes
 * the real file. No server gets it.
 *
 * Not re-exported from `./utils`; import it from `./utils/localArchive`.
 *
 * @returns the stored Part 10 files, by SOP Instance UID
 */
export async function keepStoresLocally(page: Page): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();

  await page.route(/\/studies(\/[\d.]+)?$/, async route => {
    const request = route.request();
    if (request.method() !== 'POST') {
      return route.fallback();
    }
    // One part: its headers, a blank line, the file, and the closing boundary.
    const body = request.postDataBuffer();
    const file = body.subarray(body.indexOf('\r\n\r\n') + 4, body.lastIndexOf('\r\n--'));
    const { dict } = dcmjs.data.DicomMessage.readFile(new Uint8Array(file).buffer);
    files.set(dict['00080018'].Value[0], file);
    await route.fulfill({ status: 200, body: '' });
  });

  await page.route(/\/instances\/[\d.]+$/, async route => {
    const file = files.get(route.request().url().split('/').pop());
    if (!file) {
      return route.fallback();
    }
    const boundary = 'local-archive';
    await route.fulfill({
      contentType: `multipart/related; type="application/dicom"; boundary=${boundary}`,
      body: Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`),
        file,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
  });

  return files;
}

import { test, expect, visitStudy } from './utils';

const study = '1.3.6.1.4.1.25403.345050719074.3824.20170125113417.1';

// The DICOM store below is local to the page. The only file is a synthetic
// preamble and the browser intercepts every request to this fake store.
for (const cancel of [false, true]) {
  test(
    cancel
      ? 'closing the modal prevents a deferred DICOM store from sending'
      : 'an open upload dialog sends a selected file once',
    async ({ page }) => {
      const sent: Buffer[] = [];
      await page.route('**/__local_upload__', async route => {
        sent.push(route.request().postDataBuffer());
        await route.fulfill({ status: 200, body: 'ok' });
      });
      await visitStudy(page, study, 'viewer', 2000);
      const transfer = await page.evaluateHandle(() => {
        const { services } = window as unknown as { services: AppTypes.Services };
        const { uiModalService, customizationService } = services;
        const control = {
          events: [] as string[],
          send: undefined as (() => void) | undefined,
          close: () => uiModalService.hide(),
        };
        const dicom = (file: ArrayBuffer, request: XMLHttpRequest) =>
          new Promise<void>((resolve, reject) => {
            request.onabort = () => {
              control.events.push('abort');
              reject(new Error('Cancelled'));
            };
            request.onload = () => {
              control.events.push('load');
              resolve();
            };
            // A data source can be waiting for credentials while the dialog closes.
            control.send = () => {
              request.open('POST', '/__local_upload__');
              request.send(file);
            };
          });
        uiModalService.show({
          title: 'Upload files',
          content: customizationService.getCustomization('dicomUploadComponent'),
          contentProps: {
            dataSource: { store: { dicom } },
            onStarted: () => {},
            onComplete: () => uiModalService.hide(),
          },
        });
        return control;
      });
      const bytes = Buffer.alloc(150);
      bytes.write('DICM', 128);
      await page
        .getByTestId('upload-files')
        .setInputFiles({ name: 'sample.dcm', mimeType: 'application/dicom', buffer: bytes });
      await expect.poll(() => transfer.evaluate(api => typeof api.send)).toBe('function');
      if (cancel) {
        await transfer.evaluate(api => api.close());
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      await transfer.evaluate(api => api.send());
      await expect
        .poll(() => transfer.evaluate(api => api.events))
        .toEqual([cancel ? 'abort' : 'load']);
      expect(sent).toEqual(cancel ? [] : [bytes]);
      await transfer.dispose();
    }
  );
}

for (const variant of ['default', 'legacy']) {
  test(
    'the ' + variant + ' worklist opens and dismisses an upload from its initialized data source',
    async ({ page }) => {
      await page.route('**/app-config.js*', async route => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          body:
            (await response.text()) +
            `
          window.config.customizationService.push({"workList.variant":{$set:"${variant}"}});
          window.config.defaultDataSourceName='ohif';
          window.config.dataSources.find(ds=>ds.sourceName==='ohif').configuration.dicomUploadEnabled=true;
        `,
        });
      });
      await page.goto('/');
      const upload = page.getByText('Upload', { exact: true });
      await expect(upload).toBeVisible();
      await expect(page.getByTestId('num-studies')).toHaveCount(variant === 'legacy' ? 1 : 0);
      await upload.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('upload-files')).toHaveCount(1);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }
  );
}

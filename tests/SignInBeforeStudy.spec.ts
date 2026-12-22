import { test, expect, addOHIFConfiguration } from './utils';

// The provider is a local intercepted page. No credentials or token exchange.
for (const path of ['/', '/viewer?StudyInstanceUIDs=1.2.3']) {
  test('sign-in starts before the first DICOM request on ' + path, async ({ page, baseURL }) => {
    const provider = new URL('/__test_sign_in__', baseURL).href;
    const requests: string[] = [];
    await page.route('**/viewer-testdata/**', route => {
      requests.push(route.request().url());
      return route.abort();
    });
    await page.route(provider + '**', route =>
      route.fulfill({ contentType: 'text/plain', body: 'Local test sign-in' })
    );
    await addOHIFConfiguration(page, {
      oidc: [
        {
          authority: provider,
          client_id: 'test-viewer',
          response_type: 'code',
          scope: 'openid',
          metadata: { issuer: provider, authorization_endpoint: provider },
        },
      ],
    });
    await page.goto(path);
    await expect(page.getByText('Local test sign-in')).toBeVisible({ timeout: 15000 });
    expect(new URL(page.url()).searchParams.get('client_id')).toBe('test-viewer');
    expect(requests).toEqual([]);
  });
}

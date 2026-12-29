import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// The spec files that show a 3D pane. Without a graphics card one frame of a 3D
// pane keeps its page busy for seconds, and longer when many draw at once.
const DRAWS_3D = new RegExp(
  '[\\\\/](' +
    [
      '3D\\w*',
      'FidelityIndicatorPlacement',
      'PlanarLayerControls',
      'SEGReadOnlyAcrossLayouts',
      'SEGReadOnlyIn3DFourUp',
      'SegAcrossViewportTypes',
      'VolumeCropping',
    ].join('|') +
    ')\\.spec\\.ts$'
);

export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/globalSetup.ts',
  fullyParallel: !!process.env.CI,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  maxFailures: process.env.CI ? 10 : undefined,
  workers: process.env.CI ? 18 : undefined,
  snapshotPathTemplate: './tests/screenshots{/projectName}/{testFilePath}/{arg}{ext}',
  outputDir: './tests/test-results',
  reporter: [['html', { outputFolder: './tests/playwright-report' }]],
  globalTimeout: 800_000,
  timeout: 800_000,
  use: {
    baseURL: 'http://localhost:3335',
    trace: 'on-first-retry',
    video: 'retain-on-failure',
    testIdAttribute: 'data-cy',
    actionTimeout: 10_000,
    launchOptions: {
      // do not hide the scrollbars so that we can assert their look-and-feel
      ignoreDefaultArgs: ['--hide-scrollbars'],
      args: ['--use-gl=egl'],
    },
  },

  projects: [
    // Test files start in the order of their names, so without this limit the 3D
    // files all draw in the first seconds, and clicks run into their time limit.
    // This project comes first: the tests of a later one start only when those of
    // the earlier ones have started, and the slow 3D tests would end up alone.
    {
      name: 'chromium-3d',
      testMatch: DRAWS_3D,
      workers: 4,
      // The pictures of all projects are in one folder.
      snapshotPathTemplate: path.join(
        __dirname,
        'tests/screenshots/chromium/{testFilePath}/{arg}{ext}'
      ),
      use: { ...devices['Desktop Chrome'], deviceScaleFactor: 1 },
    },
    {
      name: 'chromium',
      testIgnore: DRAWS_3D,
      use: { ...devices['Desktop Chrome'], deviceScaleFactor: 1 },
    },
    // TODO: Fix firefox tests
    // {
    //  name: 'firefox',
    //  use: { ...devices['Desktop Firefox'], deviceScaleFactor: 1 },
    // },
    // This is commented out until SharedArrayBuffer is enabled in WebKit
    // See: https://github.com/microsoft/playwright/issues/14043

    //{
    //  name: 'webkit',
    //  use: { ...devices['Desktop Safari'], deviceScaleFactor: 1 },
    //},
  ],
  webServer: {
    command:
      'cross-env APP_CONFIG=config/e2e.js COVERAGE=true OHIF_PORT=3335 OHIF_OPEN=false nyc pnpm --filter @ohif/app exec rsbuild dev --config ../../rsbuild.config.ts',
    url: 'http://localhost:3335',
    reuseExistingServer: !process.env.CI,
    timeout: 360_000,
  },
});

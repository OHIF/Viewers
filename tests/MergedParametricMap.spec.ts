import dcmjs from 'dcmjs';
import { expect, test, visitStudyOptions } from './utils';
import { getDisplaySetUID } from './utils/findings';
import {
  buildParametricMapStudy,
  expectedValue,
  getParametricMapState,
  readMapSlices,
  SLICE_COUNT,
  SLICE_SPACING,
  waitForPaneDisplaySets,
} from './utils/parametricMap';

function multipart(type: string, data: Buffer) {
  const boundary = 'OHIF-test-part';
  return {
    contentType: `multipart/related; type="${type}"; boundary=${boundary}`,
    body: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: ${type}\r\n\r\n`),
      data,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

/**
 * The default server loads only requested series. A second server returns
 * whole-study metadata, including a duplicate of the MR and its ADC map.
 * All files, pixels and endpoints are synthetic and local to the page.
 */
test('a merged map uses its own server and the highest-priority MR series', async ({
  page,
  leftPanelPageObject,
}) => {
  const study = buildParametricMapStudy({ id: 38 });
  const { files, map, source } = study;
  const frames = new Map<string, Buffer>();
  const instances = files.map(file => {
    const { dict } = dcmjs.data.DicomMessage.readFile(Uint8Array.from(file.buffer).buffer);
    if (dict['7FE00010']) {
      frames.set(dict['00080018'].Value[0], Buffer.from(dict['7FE00010'].Value[0]));
    }
    delete dict['7FE00010'];
    delete dict['7FE00008'];
    return dict;
  });
  const mr = instances.slice(0, -1);
  const mapBytes = files.at(-1).buffer;
  const reads: { source: string; type: string }[] = [];

  await page.route('**/app-config.js*', async route => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body:
        (await response.text()) +
        `
        const base = window.config.dataSources.find(ds => ds.sourceName === 'e2e');
        for (const sourceName of ['images', 'maps']) {
          const root = '/__merge_' + sourceName;
          window.config.dataSources.push({
            ...base, sourceName,
            configuration: {
              ...base.configuration, name: sourceName,
              wadoRoot: root, qidoRoot: root, wadoUriRoot: root,
              staticWado: false, enableStudyLazyLoad: sourceName === 'images',
            },
          });
        }
        window.config.dataSources.push({
          namespace: '@ohif/extension-default.dataSourcesModule.merge',
          sourceName: 'combined',
          configuration: {
            name: 'combined',
            seriesMerge: { defaultDataSourceName: 'images', dataSourceNames: ['maps','images'] },
          },
        });
      `,
    });
  });
  await page.route('**/__merge_*/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const server = path.split('/')[1].slice('__merge_'.length);
    if (path.endsWith('/thumbnail')) {
      return route.fulfill({ status: 204 });
    }
    const frame = path.match(/instances\/([^/]+)\/frames\/1$/);
    if (frame) {
      reads.push({ source: server, type: 'frame' });
      const data = frames.get(frame[1]);
      return data
        ? route.fulfill(multipart('application/octet-stream', data))
        : route.fulfill({ status: 404 });
    }
    if (path.endsWith('/instances/' + map.sopInstanceUID)) {
      reads.push({ source: server, type: 'map' });
      return route.fulfill(multipart('application/dicom', mapBytes));
    }
    const json = path.endsWith('/metadata') ? (server === 'images' ? mr : instances) : [mr[0]];
    await route.fulfill({ json, contentType: 'application/dicom+json' });
  });

  await visitStudyOptions(page, study.studyInstanceUID, {
    datasources: 'combined',
    waitForNetworkIdle: false,
  });
  const rows = () =>
    page.evaluate(() => {
      const { services } = window as unknown as { services: AppTypes.Services };
      return services?.displaySetService
        .getActiveDisplaySets()
        .map(row => [row.Modality, row.dataSourceName, row.instances.length])
        .sort();
    });
  await expect.poll(rows, { timeout: 20000 }).toEqual([
    ['MR', 'images', SLICE_COUNT],
    ['PMAP', 'maps', 1],
  ]);
  const mrId = await getDisplaySetUID(page, { modality: 'MR' });
  const mapId = await getDisplaySetUID(page, { modality: 'PMAP' });
  await waitForPaneDisplaySets(page, 'default', [mrId]);
  await leftPanelPageObject.loadSeriesByModality('PMAP');
  await waitForPaneDisplaySets(page, 'default', [mrId, mapId]);
  expect(await getParametricMapState(page, mapId)).toMatchObject({
    isLoaded: true,
    registered: true,
    referencedDisplaySetInstanceUID: mrId,
  });
  const slices = await readMapSlices(page, mapId);
  expect(slices).toHaveLength(SLICE_COUNT);
  for (const { sopInstanceUID, z, values } of slices) {
    const slice = z / SLICE_SPACING;
    expect(sopInstanceUID).toBe(source.sopInstanceUIDs[slice]);
    expect(values.bottomRight).toBeCloseTo(expectedValue(slice, 'bottomRight'), 5);
  }
  expect(reads.filter(r => r.type === 'map')).toEqual([{ source: 'maps', type: 'map' }]);
  expect([...new Set(reads.filter(r => r.type === 'frame').map(r => r.source))]).toEqual([
    'images',
  ]);
});

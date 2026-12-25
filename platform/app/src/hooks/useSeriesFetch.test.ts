import { act, renderHook } from '@testing-library/react';
import type { StudyRow } from '@ohif/ui-next';
import { useSeriesFetch } from './useSeriesFetch';

const mockAppConfig = { maxNumRequests: { thumbnail: 2 } };

jest.mock('@state', () => ({ useAppConfig: () => [mockAppConfig] }), { virtual: true });
jest.mock('@ohif/core', () => ({
  utils: { thumbnailNoImageModalities: [], sortBySeriesDate: rows => rows },
}));
jest.mock('@ohif/ui-next', () =>
  jest.requireActual('../../../ui-next/src/components/StudyList/types/types')
);

type Row = { seriesInstanceUid: string; description: string };

function pending<T>() {
  let resolve: (value: T) => void;
  let reject: (reason: Error) => void;
  const promise = new Promise<T>((fulfill, fail) => {
    resolve = fulfill;
    reject = fail;
  });
  return {
    promise,
    finish: (value: T) => act(async () => resolve(value)),
    fail: () => act(async () => reject(new Error('offline'))),
  };
}

// The browser's store of blob URLs: a URL is live until it is revoked.
const liveUrls = new Set<string>();

/** A data source that answers only when the test tells it to. */
function createDataSource() {
  const searches: ReturnType<typeof pending<Row[]>>[] = [];
  const thumbnails: { seriesUID: string; arrive: (url: string) => Promise<void> }[] = [];
  return {
    searches,
    thumbnails,
    query: {
      series: {
        search: () => {
          const search = pending<Row[]>();
          searches.push(search);
          return search.promise;
        },
      },
    },
    retrieve: {
      getGetThumbnailSrc:
        ({ SeriesInstanceUID }) =>
        () => {
          const { promise, finish } = pending<string>();
          thumbnails.push({
            seriesUID: SeriesInstanceUID,
            arrive: url => {
              liveUrls.add(url);
              return finish(url);
            },
          });
          return promise;
        },
    },
  };
}

type Selection = { dataSource: ReturnType<typeof createDataSource>; selected: StudyRow | null };

/** Renders the hook and keeps what every render returned, not only the committed ones. */
function openPreview(initialProps: Selection) {
  const renders: (Selection & { series: unknown[] })[] = [];
  const view = renderHook(
    (selection: Selection) => {
      const value = useSeriesFetch(selection);
      renders.push({ ...selection, series: value.series });
      return value;
    },
    { initialProps }
  );
  return {
    select: view.rerender,
    close: view.unmount,
    onImageError: () => view.result.current.onThumbnailImageError,
    /** `[description, thumbnail]` of each row, where a revoked URL reads as 'revoked'. */
    shown: () =>
      view.result.current.series.map(({ description, thumbnailStatus: { status, src } }: any) => [
        description,
        src ? (liveUrls.has(src) ? src : 'revoked') : status,
      ]),
    /** The rows of every render with this selection. */
    renderedFor: ({ dataSource, selected }: Selection) =>
      renders
        .filter(render => render.dataSource === dataSource && render.selected === selected)
        .flatMap(render => render.series),
  };
}

const study = (studyInstanceUid: string, patientName: string) =>
  ({ studyInstanceUid, patientName }) as StudyRow;
const series = (seriesInstanceUid: string, description: string): Row => ({
  seriesInstanceUid,
  description,
});

const originalRevoke = URL.revokeObjectURL;
let first: Selection;

beforeEach(() => {
  liveUrls.clear();
  URL.revokeObjectURL = url => void liveUrls.delete(url);
  first = { dataSource: createDataSource(), selected: study('1', 'Alice') };
});

afterEach(() => {
  URL.revokeObjectURL = originalRevoke;
  jest.restoreAllMocks();
});

it.each<[string, () => Selection]>([
  ['another study', () => ({ ...first, selected: study('2', 'Bob') })],
  ['a new row with the same study UID', () => ({ ...first, selected: study('1', 'Bob') })],
  ['the same study in another source', () => ({ ...first, dataSource: createDataSource() })],
])('never renders the previous rows for %s', async (_name, getNext) => {
  const preview = openPreview(first);
  await first.dataSource.searches[0].finish([series('ct', 'Alice CT')]);
  await first.dataSource.thumbnails[0].arrive('blob:alice');
  expect(preview.shown()).toEqual([['Alice CT', 'blob:alice']]);

  const next = getNext();
  preview.select(next);
  expect(preview.renderedFor(next)).toEqual([]);
  expect([...liveUrls]).toEqual([]);

  await next.dataSource.searches.at(-1).finish([series('ct', 'Next CT')]);
  expect(preview.shown()).toEqual([['Next CT', 'loading']]);
});

it('ignores searches that settle after their study was replaced', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { dataSource } = first;
  const preview = openPreview(first);
  for (const uid of ['2', '3', '4']) {
    preview.select({ dataSource, selected: study(uid, 'Bob') });
  }
  const [early, failed, late, current] = dataSource.searches;

  await early.finish([series('ct', 'Old CT')]);
  await failed.fail();
  expect(preview.shown()).toEqual([]);
  await current.finish([series('ct', 'Current CT')]);
  await late.finish([series('ct', 'Old CT')]);
  expect(preview.shown()).toEqual([['Current CT', 'loading']]);
  expect(dataSource.thumbnails).toHaveLength(1);
  expect(warn).not.toHaveBeenCalled();
});

it('starts empty again when a study is deselected and selected again', async () => {
  const { dataSource } = first;
  const preview = openPreview(first);
  await dataSource.searches[0].finish([series('ct', 'Alice CT')]);
  await dataSource.thumbnails[0].arrive('blob:first visit');
  const firstVisitError = preview.onImageError();

  const none = { dataSource, selected: null };
  preview.select(none);
  expect(preview.renderedFor(none)).toEqual([]);
  preview.select(first);
  expect(preview.shown()).toEqual([]);

  await dataSource.searches[1].finish([series('ct', 'Alice CT')]);
  await dataSource.thumbnails[1].arrive('blob:second visit');
  act(() => firstVisitError('ct'));
  expect(preview.shown()).toEqual([['Alice CT', 'blob:second visit']]);
});

it('revokes a thumbnail that arrives after the panel closed', async () => {
  const preview = openPreview(first);
  await first.dataSource.searches[0].finish([series('ct', 'Alice CT')]);
  preview.close();
  await first.dataSource.thumbnails[0].arrive('blob:late');
  expect([...liveUrls]).toEqual([]);
});

it('revokes late thumbnails of a replaced selection and keeps the current one', async () => {
  const rows = [series('ct', 'CT'), series('mr', 'MR'), series('pt', 'PT')];
  const preview = openPreview(first);
  await first.dataSource.searches[0].finish(rows);

  // The same study and series UIDs, so only the selection tells the results apart.
  const next = { ...first, dataSource: createDataSource() };
  preview.select(next);
  await next.dataSource.searches[0].finish(rows);
  await next.dataSource.thumbnails[0].arrive('blob:current');
  for (const thumbnail of first.dataSource.thumbnails) {
    await thumbnail.arrive(`blob:late ${thumbnail.seriesUID}`);
  }

  // Two at a time: the replaced selection never asks for its third thumbnail.
  expect(first.dataSource.thumbnails.map(({ seriesUID }) => seriesUID)).toEqual(['ct', 'mr']);
  expect(next.dataSource.thumbnails.map(({ seriesUID }) => seriesUID)).toEqual(['ct', 'mr', 'pt']);
  expect([...liveUrls]).toEqual(['blob:current']);
  expect(preview.shown()).toEqual([
    ['CT', 'blob:current'],
    ['MR', 'loading'],
    ['PT', 'loading'],
  ]);

  preview.close();
  expect([...liveUrls]).toEqual([]);
});

it('applies an image error only to the image that failed', async () => {
  const preview = openPreview(first);
  await first.dataSource.searches[0].finish([series('ct', 'CT')]);
  await first.dataSource.thumbnails[0].arrive('blob:previous');
  const onPreviousImageError = preview.onImageError();

  const next = { ...first, dataSource: createDataSource() };
  preview.select(next);
  await next.dataSource.searches[0].finish([series('ct', 'CT'), series('mr', 'MR')]);
  await next.dataSource.thumbnails[0].arrive('blob:ct');
  await next.dataSource.thumbnails[1].arrive('blob:mr');

  act(() => onPreviousImageError('ct'));
  expect(preview.shown()).toEqual([
    ['CT', 'blob:ct'],
    ['MR', 'blob:mr'],
  ]);
  act(() => preview.onImageError()('ct'));
  expect(preview.shown()).toEqual([
    ['CT', 'notAvailable'],
    ['MR', 'blob:mr'],
  ]);
  expect([...liveUrls]).toEqual(['blob:mr']);
});

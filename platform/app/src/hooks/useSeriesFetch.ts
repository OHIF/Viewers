import { useEffect, useState } from 'react';

import { useAppConfig } from '@state';
import { utils } from '@ohif/core';
import {
  PreviewThumbnailStatusState,
  type PreviewThumbnailStatus,
  type StudyRow,
} from '@ohif/ui-next';

const { thumbnailNoImageModalities } = utils;

// A series row carries arbitrary DICOM fields plus the thumbnail status this
// panel tracks. Only the latter is typed; the rest stays open.
type PreviewSeries = Record<string, any> & { thumbnailStatus: PreviewThumbnailStatus };

/** Series rows, with the study row and data source they were loaded for. */
type LoadedSeries = {
  dataSource: any;
  selected: StudyRow | null;
  series: PreviewSeries[];
};

// One shared array, so renders without rows return the same reference.
const NO_SERIES: PreviewSeries[] = [];

// Series rows may carry the UID under either casing depending on the data
// source; read it through one place so callers can't forget a variant.
function getSeriesUID(row: Record<string, any>): string | undefined {
  return row.seriesInstanceUid || row.SeriesInstanceUID;
}

/** Releases a blob URL. Any other thumbnail URL belongs to the server. */
function revokeBlobUrl(src: string | null): void {
  if (!src?.startsWith('blob:')) {
    return;
  }
  try {
    URL.revokeObjectURL(src);
  } catch {}
}

/**
 * Runs `worker` over `items` with at most `maxParallel` in flight at once,
 * stopping early if `signal` aborts. A shared cursor hands each worker the
 * next item, so a slow fetch doesn't hold up the rest.
 */
async function runThumbnailPool<T>(
  items: T[],
  maxParallel: number,
  signal: AbortSignal,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let nextIndex = 0;
  const runWorker = async () => {
    while (!signal.aborted) {
      const idx = nextIndex++;
      if (idx >= items.length) {
        return;
      }
      await worker(items[idx]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(maxParallel, items.length) }, runWorker));
}

type SetSeries = (next: PreviewSeries[] | ((prev: PreviewSeries[]) => PreviewSeries[])) => void;

/**
 * Loads the series list for the selected study and fills in thumbnails, pushing
 * updates through `setSeries` as they arrive.
 *
 * Module scope on purpose: this body's optional chaining and ternaries sit inside
 * a try/catch, a combination the React Compiler cannot yet lower ("value blocks
 * within a try/catch"). Inlined in the hook it bails the whole thing; plain
 * functions are never compiled, so the limitation does not apply here.
 */
async function loadPreviewSeries({
  selected,
  dataSource,
  signal,
  sortBySeriesDate,
  maxParallelRequests,
  setSeries,
  ownedBlobUrls,
}: {
  selected: StudyRow | null;
  dataSource: any;
  signal: AbortSignal;
  sortBySeriesDate: ((rows: any[]) => any[]) | undefined;
  maxParallelRequests: number;
  setSeries: SetSeries;
  ownedBlobUrls: string[];
}): Promise<void> {
  const studyInstanceUID = (selected as any)?.studyInstanceUid;
  if (!studyInstanceUID) {
    return;
  }

  try {
    const seriesList = await dataSource.query.series.search(studyInstanceUID);
    if (signal.aborted) {
      return;
    }

    const sortedSeriesList = sortBySeriesDate?.(seriesList) ?? [];
    const normalizedSeriesList = sortedSeriesList.map(row => {
      const modality = String(row.modality || row.Modality || '').toUpperCase();
      const thumbnailStatus: PreviewThumbnailStatus = thumbnailNoImageModalities.includes(modality)
        ? { status: PreviewThumbnailStatusState.NotApplicable }
        : { status: PreviewThumbnailStatusState.Loading };
      return {
        ...row,
        thumbnailStatus,
      };
    });

    setSeries(normalizedSeriesList);

    const fetchTargets = normalizedSeriesList.filter((row: PreviewSeries) => {
      if (!getSeriesUID(row)) {
        return false;
      }
      return row.thumbnailStatus?.status !== PreviewThumbnailStatusState.NotApplicable;
    });

    const fetchThumbnail = async (row: (typeof fetchTargets)[number]) => {
      const seriesUID = getSeriesUID(row);
      let src: string | null = null;
      try {
        const getThumbnailSrc = dataSource?.retrieve?.getGetThumbnailSrc?.(
          { StudyInstanceUID: studyInstanceUID, SeriesInstanceUID: seriesUID },
          undefined
        );
        src = (await getThumbnailSrc?.({ signal })) ?? null;
      } catch {
        src = null;
      }
      if (signal.aborted) {
        // The cleanup of this run is over, so nothing else would revoke the URL.
        revokeBlobUrl(src);
        return;
      }
      if (src?.startsWith('blob:')) {
        ownedBlobUrls.push(src);
      }
      setSeries(prev =>
        prev.map(seriesItem => {
          if (getSeriesUID(seriesItem) !== seriesUID) {
            return seriesItem;
          }
          return {
            ...seriesItem,
            thumbnailStatus: src
              ? { status: PreviewThumbnailStatusState.Ready, src }
              : { status: PreviewThumbnailStatusState.NotAvailable },
          };
        })
      );
    };

    await runThumbnailPool(fetchTargets, maxParallelRequests, signal, fetchThumbnail);
  } catch (e) {
    if (!signal.aborted) {
      console.warn('Failed to load preview series/thumbnails for selected study.', e);
      setSeries([]);
    }
  }
}

/**
 * Fetches the series for the selected study and, where applicable, their
 * thumbnails, exposing the resulting list and an image-error handler.
 *
 * The list is empty until the search for the current study and data source
 * returns, so rows never appear next to a study they do not belong to.
 *
 * Owns the blob-URL lifecycle for thumbnails produced by the `fetch` strategy:
 * every created `blob:` URL is revoked on study change / unmount, or on arrival
 * when it comes in after that, and `onThumbnailImageError` revokes a single
 * failed thumbnail's URL.
 */
export function useSeriesFetch({
  dataSource,
  selected,
}: {
  dataSource: any;
  selected: StudyRow | null;
}): {
  series: PreviewSeries[];
  onThumbnailImageError: (seriesUID: string) => void;
} {
  const [loaded, setLoaded] = useState<LoadedSeries | null>(null);
  const [appConfig] = useAppConfig();
  const { sortBySeriesDate } = utils as any;

  useEffect(() => {
    // Drives cancellation when the selection changes or the panel unmounts: stops the
    // worker pool from scheduling new fetches and aborts in-flight requests that honor
    // AbortSignal (the `fetch` thumbnail strategy; the bulkDataURI XHR path cannot abort).
    const abortController = new AbortController();
    const { signal } = abortController;

    // Bound parallel thumbnail fetches so studies with many series don't
    // saturate the connection and stall later viewer navigation. Mirrors
    // CS3D's imageLoadPoolManager.maxNumRequests.thumbnail.
    const maxParallelRequests = Math.max(1, appConfig?.maxNumRequests?.thumbnail ?? 5);

    // Blob URLs this run received (via the `fetch` thumbnail strategy). Without
    // revoking them, every fetched series leaks one blob worth of memory. Each
    // run has its own list, so ending one leaves the URLs of the next alone.
    const ownedBlobUrls: string[] = [];

    void loadPreviewSeries({
      selected,
      dataSource,
      signal,
      sortBySeriesDate,
      maxParallelRequests,
      setSeries: next =>
        setLoaded(prev => ({
          dataSource,
          selected,
          series: typeof next === 'function' ? next(prev?.series ?? NO_SERIES) : next,
        })),
      ownedBlobUrls,
    });

    return () => {
      abortController.abort();
      // Drop the rows with their URLs. Otherwise selecting this study again
      // would show them with dead images until its new search returns.
      setLoaded(null);
      ownedBlobUrls.forEach(revokeBlobUrl);
    };
  }, [dataSource, selected, sortBySeriesDate, appConfig?.maxNumRequests?.thumbnail]);

  // Hide stale rows on the first render, before the effect cleans up. Two
  // data sources can hold the same study and each new row starts a search.
  const series =
    loaded && loaded.dataSource === dataSource && loaded.selected === selected
      ? loaded.series
      : NO_SERIES;

  const onThumbnailImageError = (seriesUID: string) => {
    // Each search makes fresh rows, even on a return visit to the same study.
    // Handle a late error only for the row that rendered the failed image.
    const failed = series.find(row => getSeriesUID(row) === seriesUID);
    if (!failed) {
      return;
    }
    if (failed.thumbnailStatus.status === PreviewThumbnailStatusState.Ready) {
      revokeBlobUrl(failed.thumbnailStatus.src);
    }
    setLoaded(prev => {
      if (!prev?.series.includes(failed)) {
        return prev;
      }
      const thumbnailStatus = { status: PreviewThumbnailStatusState.NotAvailable };
      return {
        ...prev,
        series: prev.series.map(row => (row === failed ? { ...row, thumbnailStatus } : row)),
      };
    });
  };

  return { series, onThumbnailImageError };
}

import { DicomMetadataStore, derivedDisplaySets, log, utils, Enums } from '@ohif/core';
import getStudies from './studiesList';
import isSeriesFilterUsed from '../../utils/isSeriesFilterUsed';

const { getSplitParam } = utils;

export type SeriesRequest = {
  metadata: unknown;
  start: () => Promise<unknown>;
};

function isSeriesRequest(result: unknown): result is SeriesRequest {
  return (
    !!result &&
    typeof result === 'object' &&
    'start' in result &&
    typeof result.start === 'function'
  );
}

export type StudyDataSource = {
  retrieve: {
    series: {
      metadata: (options: {
        StudyInstanceUID: string;
        filters?: Record<string, string[]>;
        returnPromises: true;
        signal?: AbortSignal;
        sortCriteria: unknown;
      }) => Promise<unknown>;
    };
  };
};

type RouteOptions = {
  servicesManager: AppTypes.ServicesManager;
  studyInstanceUIDs: string[];
  dataSource: StudyDataSource;
  filters?: Record<string, string[]>;
  signal?: AbortSignal;
};

/** An entry owns the catalog subscription even while the first study is loading. */
export async function defaultRouteInit(
  { servicesManager, studyInstanceUIDs, dataSource, filters, signal }: RouteOptions,
  hangingProtocolId,
  stageIndex
) {
  const { displaySetService, hangingProtocolService, uiNotificationService, customizationService } =
    servicesManager.services;
  /**
   * Function to apply the hanging protocol when the minimum number of display sets were
   * received or all display sets retrieval were completed
   * @returns
   */
  function applyHangingProtocol() {
    const displaySets = displaySetService.getActiveDisplaySets();
    if (!displaySets || !displaySets.length) {
      return;
    }
    const studies = getStudies(studyInstanceUIDs, displaySets);

    // study being displayed, and is thus the "active" study.
    const activeStudy = studies[0];

    // run the hanging protocol matching on the displaySets with the predefined
    // hanging protocol in the mode configuration
    hangingProtocolService.run({ studies, activeStudy }, hangingProtocolId, {
      stageIndex,
    });
  }

  if (signal?.aborted) {
    return [];
  }
  const issuedWarningSeries = [];
  const { unsubscribe: instanceAddedUnsubscribe } = DicomMetadataStore.subscribe(
    DicomMetadataStore.EVENTS.INSTANCES_ADDED,
    function ({ StudyInstanceUID, SeriesInstanceUID, madeInClient = false }) {
      if (signal?.aborted) {
        return;
      }
      const seriesMetadata = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID);

      // checks if the series filter was used, if it exists
      const seriesInstanceUIDs = filters?.seriesInstanceUID;
      if (
        seriesInstanceUIDs?.length &&
        !isSeriesFilterUsed(seriesMetadata.instances, filters) &&
        !issuedWarningSeries.includes(seriesInstanceUIDs[0])
      ) {
        // stores the series instance filter so it shows only once the warning
        issuedWarningSeries.push(seriesInstanceUIDs[0]);
        uiNotificationService.show({
          title: 'Series filter',
          message: `Each of the series in filter: ${seriesInstanceUIDs} are not part of the current study. The entire study is being displayed`,
          type: 'error',
          duration: 7000,
        });
      }

      displaySetService.makeDisplaySets(seriesMetadata.instances, { madeInClient });
    }
  );

  let disposed = false;
  function dispose() {
    if (!disposed) {
      disposed = true;
      signal?.removeEventListener('abort', dispose);
      instanceAddedUnsubscribe();
    }
  }
  signal?.addEventListener('abort', dispose, { once: true });

  try {
    log.time(Enums.TimingEnum.STUDY_TO_DISPLAY_SETS);
    log.time(Enums.TimingEnum.STUDY_TO_FIRST_IMAGE);
    // A third-party source can throw before returning a promise, or never
    // settle one. A failed study does not hold up other studies, and the
    // route can always finish on exit.
    const studies = await derivedDisplaySets.raceAbort(
      Promise.allSettled(
        studyInstanceUIDs.map(async StudyInstanceUID =>
          dataSource.retrieve.series.metadata({
            StudyInstanceUID,
            filters,
            returnPromises: true,
            signal,
            sortCriteria: customizationService.getCustomization('sortingCriteria'),
          })
        )
      ),
      signal
    );
    if (signal?.aborted) {
      return [];
    }
    log.timeEnd(Enums.TimingEnum.STUDY_TO_DISPLAY_SETS);
    log.time(Enums.TimingEnum.DISPLAY_SETS_TO_FIRST_IMAGE);
    log.time(Enums.TimingEnum.DISPLAY_SETS_TO_ALL_IMAGES);

    // A deep link can point into any series, even one the protocol would defer.
    const params = new URLSearchParams(window.location.search);
    const explicitTarget =
      getSplitParam('initialseriesinstanceuid', params) ||
      getSplitParam('initialsopinstanceuid', params);
    const required: SeriesRequest[] = [];
    const remaining: SeriesRequest[] = [];
    for (const result of studies) {
      if (result.status === 'rejected') {
        console.error('Could not load study metadata', result.reason);
        continue;
      }
      // A source can have already delivered some or all of its instances.
      // Only deferred deliveries consume a slot in the hanging protocol.
      const requests = Array.isArray(result.value) ? result.value.filter(isSeriesRequest) : [];
      if (!requests.length) {
        continue;
      }
      if (explicitTarget) {
        required.push(...requests);
      } else {
        const plan = hangingProtocolService.filterSeriesRequiredForRun(hangingProtocolId, requests);
        required.push(...plan.requiredSeries);
        remaining.push(...plan.remaining);
      }
    }

    const loadSeries = async (request: SeriesRequest) => {
      if (signal?.aborted) {
        return;
      }
      try {
        await request.start();
      } catch (error) {
        if (!signal?.aborted) {
          console.error('Could not load series metadata', error);
        }
      }
    };

    await derivedDisplaySets.raceAbort(Promise.all(required.map(loadSeries)), signal);
    if (signal?.aborted) {
      return [];
    }
    try {
      applyHangingProtocol();
    } finally {
      // Deliver later series to the catalog without hanging a second time over
      // a layout the reader may already have changed.
      remaining.forEach(request => void loadSeries(request));
    }
    return [dispose];
  } catch (error) {
    dispose();
    if (signal?.aborted) {
      return [];
    }
    throw error;
  }
}

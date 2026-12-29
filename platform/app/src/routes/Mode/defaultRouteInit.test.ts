import { DicomMetadataStore } from '@ohif/core';
import { defaultRouteInit } from './defaultRouteInit';

jest.mock('@ohif/core', () => ({
  // Only this module: the root of the package loads Cornerstone3D and vtk.js too.
  derivedDisplaySets: jest.requireActual(
    '../../../../core/src/services/DisplaySetService/derivedDisplaySets'
  ),
  DicomMetadataStore: {
    EVENTS: { INSTANCES_ADDED: 'instancesAdded' },
    subscribe: jest.fn(() => ({ unsubscribe: jest.fn() })),
    getSeries: jest.fn(),
  },
  log: { time: jest.fn(), timeEnd: jest.fn() },
  utils: { getSplitParam: jest.fn(() => undefined) },
  Enums: {
    TimingEnum: {
      STUDY_TO_DISPLAY_SETS: 'studyToDisplaySets',
      STUDY_TO_FIRST_IMAGE: 'studyToFirstImage',
      DISPLAY_SETS_TO_FIRST_IMAGE: 'displaySetsToFirstImage',
      DISPLAY_SETS_TO_ALL_IMAGES: 'displaySetsToAllImages',
    },
  },
}));

jest.mock('./studiesList', () => ({
  __esModule: true,
  default: jest.fn(() => [{ StudyInstanceUID: 'study' }]),
}));

function setup({ run = jest.fn(), studyInstanceUIDs = ['study'] } = {}) {
  const order: string[] = [];
  const series = ['required', 'remaining1', 'remaining2'].map(name => ({
    start: jest.fn(() => {
      order.push(`start ${name}`);
      return Promise.resolve();
    }),
  }));
  const hangingProtocolService = {
    run: jest.fn((...args) => {
      order.push('run');
      return run(...args);
    }),
    // The protocol needs the first series only.
    filterSeriesRequiredForRun: (_protocolId, promises) => ({
      requiredSeries: promises.slice(0, 1),
      remaining: promises.slice(1),
    }),
  };
  const services = {
    displaySetService: {
      getActiveDisplaySets: () => [{ displaySetInstanceUID: 'ds1', StudyInstanceUID: 'study' }],
      makeDisplaySets: jest.fn(),
    },
    hangingProtocolService,
    uiNotificationService: { show: jest.fn() },
    customizationService: { getCustomization: () => () => 0 },
  };
  const dataSource = {
    retrieve: { series: { metadata: jest.fn((): Promise<unknown> => Promise.resolve(series)) } },
  };
  const init = (signal?: AbortSignal) =>
    defaultRouteInit(
      {
        servicesManager: { services },
        studyInstanceUIDs,
        dataSource,
        filters: {},
        signal,
      } as never,
      'protocol',
      0
    );
  return { init, order, hangingProtocolService, series, dataSource };
}

describe('defaultRouteInit', () => {
  it('schedules only requests that can deliver instances, ignoring already loaded summaries', async () => {
    const { dataSource, series, init, order } = setup();
    dataSource.retrieve.series.metadata.mockResolvedValueOnce([
      { SeriesInstanceUID: 'already-loaded' },
      undefined,
      ...series,
    ]);
    const [dispose] = await init();
    expect(order).toEqual(['start required', 'run', 'start remaining1', 'start remaining2']);
    dispose();
  });

  it('a synchronous metadata failure does not discard a second study', async () => {
    const { dataSource, init, order } = setup({ studyInstanceUIDs: ['missing', 'study'] });
    const error = new Error('study is unavailable');
    dataSource.retrieve.series.metadata.mockImplementationOnce(() => {
      throw error;
    });
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const [dispose] = await init();
      expect(order).toContain('start required');
      expect(log).toHaveBeenCalledWith('Could not load study metadata', error);
      dispose();
    } finally {
      log.mockRestore();
    }
  });

  it('runs the hanging protocol once, on the series it needs, then loads the others', async () => {
    const { init, order, hangingProtocolService } = setup();
    await init();
    expect(hangingProtocolService.run).toHaveBeenCalledTimes(1);
    // Selecting a layout later must see series that arrived after the initial hang.
    expect(hangingProtocolService.run.mock.calls[0][0]).not.toHaveProperty('displaySets');
    expect(hangingProtocolService.run).toHaveBeenCalledWith(
      expect.objectContaining({ activeStudy: { StudyInstanceUID: 'study' } }),
      'protocol',
      { stageIndex: 0 }
    );
    expect(order).toEqual(['start required', 'run', 'start remaining1', 'start remaining2']);
  });

  it('loads the other series when the protocol fails', async () => {
    const { init, series } = setup({
      run: jest.fn(() => {
        throw new Error('no protocol applies');
      }),
    });
    await expect(init()).rejects.toThrow('no protocol applies');
    expect(series[1].start).toHaveBeenCalled();
    expect(series[2].start).toHaveBeenCalled();
  });
});

describe('mode exit while loading', () => {
  const lastUnsubscribe = () =>
    (DicomMetadataStore.subscribe as jest.Mock).mock.results.at(-1).value.unsubscribe;

  it.each(['study', 'series'])(
    'finishes on exit even when the %s ignores cancellation',
    async stage => {
      const controller = new AbortController();
      const { dataSource, series, init, hangingProtocolService } = setup();
      let started: () => void;
      const pending = new Promise<void>(resolve => {
        started = resolve;
      });
      const hang = () => {
        started();
        return new Promise<void>(() => {});
      };
      if (stage === 'study') {
        dataSource.retrieve.series.metadata.mockImplementationOnce(hang);
      } else {
        series[0].start.mockImplementationOnce(hang);
      }
      const entry = init(controller.signal);
      await pending;
      controller.abort();
      await expect(entry).resolves.toEqual([]);
      expect(hangingProtocolService.run).not.toHaveBeenCalled();
      expect(lastUnsubscribe()).toHaveBeenCalledTimes(1);
    },
    1500
  );

  it('unsubscribes immediately even while study metadata is outstanding', async () => {
    const controller = new AbortController();
    const { init, order } = setup();
    const entry = init(controller.signal);
    const unsubscribe = lastUnsubscribe();
    controller.abort();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await expect(entry).resolves.toEqual([]);
    expect(order).toEqual([]);
  });

  it('never hangs a replacement mode or loads deferred series after exit', async () => {
    const controller = new AbortController();
    const { init, series, order } = setup();
    series[0].start.mockImplementation(() => {
      order.push('required series from old study');
      controller.abort();
      return Promise.resolve();
    });
    await expect(init(controller.signal)).resolves.toEqual([]);
    expect(order).toEqual(['required series from old study']);
    expect(lastUnsubscribe()).toHaveBeenCalledTimes(1);
  });

  it('cleans up exactly once on a normal exit or a failed protocol', async () => {
    const controller = new AbortController();
    const [dispose] = await setup().init(controller.signal);
    const unsubscribe = lastUnsubscribe();
    controller.abort();
    dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    const { init } = setup({
      run: jest.fn(() => {
        throw new Error('failed');
      }),
    });
    await expect(init()).rejects.toThrow('failed');
    expect(lastUnsubscribe()).toHaveBeenCalledTimes(1);
  });
});

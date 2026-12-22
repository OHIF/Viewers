import CommandsManager from '../../classes/CommandsManager';
import ServicesManager from '../ServicesManager';
import HangingProtocolService from './HangingProtocolService';
import ViewportGridService from '../ViewportGridService/ViewportGridService';

const testProtocol = {
  id: 'test',
  name: 'Default',
  protocolMatchingRules: [
    {
      attribute: 'StudyDescription',
      constraint: {
        contains: 'PETCT',
      },
    },
  ],
  displaySetSelectors: {
    displaySetSelector: {
      seriesMatchingRules: [
        {
          weight: 1,
          attribute: 'Modality',
          constraint: {
            equals: 'CT',
          },
          required: true,
        },
        {
          weight: 1,
          attribute: 'numImageFrames',
          constraint: {
            greaterThan: 10,
          },
        },
      ],
      studyMatchingRules: [],
    },
  },
  stages: [
    {
      name: 'default',
      viewportStructure: {
        layoutType: 'grid',
        properties: {
          rows: 1,
          columns: 1,
        },
      },
      viewports: [
        {
          viewportOptions: {
            viewportId: 'ctAXIAL',
            viewportType: 'planar',
            orientation: 'axial',
            toolGroupId: 'ctToolGroup',
            customViewportOptions: {
              initialScale: 2.5,
            },
            initialImageOptions: {
              // index: 5,
              preset: 'first', // 'first', 'last', 'middle'
            },
            syncGroups: [
              {
                type: 'cameraPosition',
                id: 'axialSync',
                source: true,
                target: true,
              },
            ],
          },
          displaySets: [
            {
              id: 'displaySetSelector',
            },
          ],
        },
      ],
    },
  ],
  numberOfPriorsReferenced: -1,
};

function testProtocolGenerator(context) {
  context.servicesManager.services.TestService.toCall();

  return {
    protocol: testProtocol,
  };
}

const studyMatch = {
  StudyInstanceUID: 'studyMatch',
  StudyDescription: 'A PETCT study type',
};

const displaySet1 = {
  ...studyMatch,
  SeriesInstanceUID: 'ds1',
  displaySetInstanceUID: 'displaySet1',
  numImageFrames: 11,
  instances: [],
  excludeFromHangingProtocol: false,
  Modality: 'CT',
};

const displaySet2 = {
  ...displaySet1,
  SeriesInstanceUID: 'ds2',
  displaySetInstanceUID: 'displaySet2',
  Modality: 'PT',
};

const displaySet3 = {
  ...displaySet1,
  numImageFrames: 3,
  displaySetInstanceUID: 'displaySet3',
};

const studyMatchDisplaySets = [displaySet3, displaySet2, displaySet1];

function checkHpsBestMatch(hps) {
  hps.run({ studies: [studyMatch], displaySets: studyMatchDisplaySets });
  const { viewportMatchDetails } = hps.getMatchDetails();
  expect(viewportMatchDetails.size).toBe(1);
  expect(viewportMatchDetails.get('ctAXIAL')).toMatchObject({
    viewportOptions: {
      viewportId: 'ctAXIAL',
      viewportType: 'planar',
      orientation: 'axial',
      toolGroupId: 'ctToolGroup',
    },
    // Matches ds1 because it matches 2 rules, a required and an optional
    // ds2 fails to match required and ds3 fails to match an optional.
    displaySetsInfo: [
      {
        displaySetInstanceUID: 'displaySet1',
        displaySetOptions: {
          id: 'displaySetSelector',
          options: {},
        },
      },
    ],
  });
}

describe('HangingProtocolService', () => {
  const mockedFunction = jest.fn();
  const commandsManager = new CommandsManager();
  commandsManager.run = mockedFunction;
  const servicesManager = new ServicesManager(commandsManager);
  const setLayout = jest.fn();
  Object.assign(servicesManager.services, {
    viewportGridService: { setLayout },
    TestService: {
      toCall: mockedFunction,
    },
    customizationService: {
      hasCustomization: () => false,
      getCustomization: () => undefined,
    },
  });
  const hangingProtocolService = new HangingProtocolService(commandsManager, servicesManager);

  afterEach(() => {
    mockedFunction.mockClear();
  });

  it('keeps invalid plugin protocols out of the layout menu and preserves a valid registration', () => {
    const service = new HangingProtocolService(commandsManager, servicesManager);
    service.addProtocol(testProtocol.id, testProtocol);
    const invalid = { ...testProtocol, displaySetSelectors: { ct: {} } };
    service.addProtocol('plugin', { ...invalid, id: 'plugin' });
    service.addProtocol(testProtocol.id, invalid);

    expect([...service.protocols.keys()]).toEqual([testProtocol.id]);
    expect(service.getProtocolById(testProtocol.id)).toBe(testProtocol);
  });

  describe('with a static protocol', () => {
    beforeAll(() => {
      hangingProtocolService.addProtocol(testProtocol.id, testProtocol);
    });

    it('has one protocol', () => {
      expect(hangingProtocolService.getProtocols().length).toBe(1);
    });

    describe('run', () => {
      it('matches best image match', () => {
        checkHpsBestMatch(hangingProtocolService);
        expect(setLayout).toHaveBeenCalledTimes(1);
        const [layout] = setLayout.mock.calls[0];
        expect(layout.isHangingProtocolLayout).toBe(true);
        expect(layout.findOrCreateViewport(0)).toMatchObject({
          displaySetInstanceUIDs: ['displaySet1'],
          viewportOptions: { viewportId: 'ctAXIAL', viewportType: 'planar', orientation: 'axial' },
          displaySetOptions: [{ id: 'displaySetSelector' }],
        });
      });
    });
  });

  it('fills extra cells from one selector ranking without replacing the active protocol or its matches', () => {
    const hps = new HangingProtocolService(commandsManager, servicesManager);
    hps.addProtocol(testProtocol.id, testProtocol);
    hps.run({ studies: [studyMatch], displaySets: studyMatchDisplaySets });
    const prior = hps.getState();
    const match = hps.getMatchDetails().displaySetMatchDetails.get('displaySetSelector');
    const score = jest.fn(row => row.numImageFrames);
    hps.addCustomAttribute('frameCount', 'Frame count', score);
    hps.addProtocol('default', {
      ...testProtocol,
      id: 'default',
      displaySetSelectors: {
        displaySetSelector: {
          seriesMatchingRules: [
            {
              weight: 1,
              attribute: 'frameCount',
              constraint: { greaterThan: 0 },
            },
          ],
        },
      },
      defaultViewport: {
        viewportOptions: { viewportId: 'repeated', viewportType: 'planar', toolGroupId: 'default' },
        displaySets: [{ id: 'displaySetSelector', matchedDisplaySetsIndex: -1 }],
      },
    });
    const next = hps.createViewportMatcher();
    expect(score).not.toHaveBeenCalled();
    const second = next(['displaySet1', 'displaySet3']);
    expect(second.displaySetInstanceUIDs).toEqual(['displaySet2']);
    expect(second.viewportOptions).toEqual({ viewportType: 'planar', toolGroupId: 'default' });
    expect(next(['displaySet1', 'displaySet2', 'displaySet3']).displaySetInstanceUIDs).toEqual([]);
    // The second cell must reuse the first ranking. Every series is scored once.
    expect(score.mock.calls.map(([row]) => row.displaySetInstanceUID).sort()).toEqual([
      'displaySet1',
      'displaySet2',
      'displaySet3',
    ]);
    expect(hps.getState()).toEqual(prior);
    expect(hps.getMatchDetails().displaySetMatchDetails.get('displaySetSelector')).toBe(match);
    expect(hps.createViewportMatcher({ useActiveProtocol: true })([])).toEqual({});
  });

  describe('with protocol generator', () => {
    beforeAll(() => {
      hangingProtocolService.addProtocol(testProtocol.id, testProtocolGenerator);
    });

    it('has one protocol', () => {
      expect(hangingProtocolService.getProtocols().length).toBe(1);
    });

    describe('run', () => {
      it('matches best image match', () => {
        checkHpsBestMatch(hangingProtocolService);
      });
    });
  });

  describe('areRequiredSelectorsValid', () => {
    it('gives the required series rules the same options as the series matching', () => {
      hangingProtocolService.addProtocol(testProtocol.id, testProtocol);
      hangingProtocolService.run({ studies: [studyMatch], displaySets: studyMatchDisplaySets });
      hangingProtocolService.addCustomAttribute(
        'studyHasPT',
        'Study has PT',
        (_ds, options) =>
          Array.isArray(options?.displaySets) &&
          options.displaySets.some(it => it.Modality === 'PT')
      );
      const selector = {
        seriesMatchingRules: [
          { attribute: 'studyHasPT', constraint: { equals: true }, required: true },
          {
            attribute: 'StudyInstanceUID',
            from: 'current',
            constraint: { equals: 'studyMatch' },
            required: true,
          },
        ],
      };

      expect(hangingProtocolService.areRequiredSelectorsValid([selector], displaySet1)).toBe(true);
    });
  });
});

describe('protocol navigation and grid history', () => {
  const studyB = { ...studyMatch, StudyInstanceUID: 'other' };
  const otherImage = { ...displaySet1, ...studyB, displaySetInstanceUID: 'other-image' };
  const displaySets = [...studyMatchDisplaySets, otherImage];

  function setup(catalog, requirePT = false) {
    const services = {
      displaySetService: {
        getDisplaySets: () => [...catalog],
        getDisplaySetByUID: id => displaySets.find(ds => ds.displaySetInstanceUID === id),
        getActiveDisplaySets: () => displaySets,
      },
      customizationService: { hasCustomization: () => false, getCustomization: () => undefined },
    };
    const commands = new CommandsManager();
    const manager = new ServicesManager(commands);
    Object.assign(manager.services, services);
    const grid = new ViewportGridService({ servicesManager: manager });
    const hps = new HangingProtocolService(commands, manager);
    Object.assign(manager.services, { viewportGridService: grid, hangingProtocolService: hps });
    for (const id of ['default', 'second']) {
      const template = JSON.parse(JSON.stringify(testProtocol));
      const stage = template.stages[0];
      template.displaySetSelectors.pt = {
        seriesMatchingRules: [
          { weight: 1, attribute: 'Modality', constraint: { equals: 'PT' }, required: true },
        ],
      };
      const stageActivation = requirePT
        ? { passive: { displaySetSelectorsMatched: ['pt'] } }
        : undefined;
      hps.addProtocol(id, {
        ...template,
        id,
        numberOfPriorsReferenced: -1,
        defaultViewport: {
          viewportOptions: { viewportType: 'planar', toolGroupId: id },
          displaySets: [{ id: 'displaySetSelector', matchedDisplaySetsIndex: -1 }],
        },
        stages: [
          { ...stage, id: 'first' },
          { ...stage, id: 'later', stageActivation },
        ],
      });
    }
    const run = () =>
      hps.run(
        {
          studies: [studyMatch, studyB],
          activeStudy: studyMatch,
          displaySets: catalog ? undefined : displaySets,
        },
        'default'
      );
    run();
    return { grid, hps, run };
  }

  it('reads the current catalog when filling new cells or changing stages, without re-hanging the grid on arrival', () => {
    const catalog = [displaySet1];
    const { hps, grid } = setup(catalog);
    const previous = grid.getState();
    catalog.push(
      { ...displaySet1, displaySetInstanceUID: 'chart', excludeFromHangingProtocol: true },
      displaySet3
    );
    expect(grid.getState()).toBe(previous);
    grid.resizeLayout({ numRows: 1, numCols: 2 });
    expect([...grid.getState().viewports.values()].map(p => p.assignment.source)).toEqual([
      'displaySet1',
      'displaySet3',
    ]);
    expect(hps.displaySets.map(ds => ds.displaySetInstanceUID)).toEqual([
      'displaySet1',
      'displaySet3',
    ]);
    catalog.shift();
    expect(hps.changeStage(1)).toBe(true);
    expect(grid.get('ctAXIAL').source).toBe('displaySet3');
    expect(hps.changeStage(1)).toBe(false);
  });

  it.each([false, true])(
    'fills a larger grid by itself, from the active protocol only when asked (%s)',
    isHangingProtocolLayout => {
      const { hps, grid } = setup();
      hps.setProtocol('second');
      grid.resizeLayout({ numRows: 1, numCols: 2, isHangingProtocolLayout });
      const [kept, added] = [...grid.getState().viewports.values()];
      expect(kept.assignment.source).toBe('displaySet1');
      expect(added.assignment.source).toBe('displaySet3');
      expect(added.viewportOptions.toolGroupId).toBe(
        isHangingProtocolLayout ? 'second' : 'default'
      );
      expect(hps.getState().protocolId).toBe('second');
    }
  );

  it('leaves new viewports empty when no protocol can fill them', () => {
    const { hps, grid } = setup();
    hps.setProtocol('second');
    hps.protocols.delete('default');
    grid.resizeLayout({ numRows: 1, numCols: 2 });
    expect([...grid.getState().viewports.values()].map(p => p.assignment?.source)).toEqual([
      'displaySet1',
      undefined,
    ]);
  });

  it('rechecks stages when new instances complete the same display set in place', () => {
    const pt = { ...displaySet2, Modality: 'OT' };
    const { hps } = setup([displaySet1, pt], true);
    expect(hps.changeStage(1)).toBe(false);
    pt.Modality = 'PT';
    expect(hps.changeStage(1)).toBe(true);
    expect(hps.getState().stageId).toBe('later');
  });

  it('rechecks disabled stages after a late series, including after a resize read the new catalog', () => {
    const catalog = [displaySet1];
    const { hps, grid } = setup(catalog, true);
    expect(hps.changeStage(1)).toBe(false);
    catalog.push(displaySet2);
    grid.resizeLayout({ numRows: 1, numCols: 2 });
    expect(hps.changeStage(1)).toBe(true);
    expect(hps.getState().stageId).toBe('later');
    catalog.pop();
    hps.setProtocol('default', { stageIndex: 1 });
    expect(hps.getState().stageId).toBe('first');
  });

  it('returns directly to the remembered stage and its full custom grid, even when saved from one-up', () => {
    const { hps, grid } = setup();
    hps.setProtocol('default', { stageId: 'later' });
    grid.resizeLayout({ numRows: 1, numCols: 2 });
    const before = grid.getState();
    grid.toggleOneUp();
    hps.setProtocol('second');
    const apply = jest.spyOn(grid, 'setLayout');
    const restore = jest.spyOn(grid, 'restoreLayout');
    hps.setProtocol('default');
    expect(hps.getState().stageId).toBe('later');
    expect(restore).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
    expect([...grid.getState().viewports.keys()]).toEqual([...before.viewports.keys()]);
    expect(grid.getState().isHangingProtocolLayout).toBe(false);
  });

  it('keeps a custom layout at the protocol dimensions and forgets it on reset', () => {
    const { hps, grid } = setup();
    grid.setLayout({
      numRows: 1,
      numCols: 1,
      findOrCreateViewport: () => ({
        viewportId: 'manual',
        displaySetInstanceUIDs: ['displaySet3'],
      }),
    });
    hps.setProtocol('second');
    hps.setProtocol('default');
    expect(grid.get('manual').source).toBe('displaySet3');
    hps.setProtocol('default', { reset: true });
    hps.setProtocol('second');
    hps.setProtocol('default');
    expect(grid.get('ctAXIAL').source).toBe('displaySet1');
    expect(grid.get('manual')).toBeUndefined();
  });

  it('isolates a layout, stage and selector choices by study and re-matches on study change', () => {
    const { hps, grid } = setup();
    hps.setProtocol('default', { stageIndex: 1 });
    grid.resizeLayout({ numRows: 2, numCols: 1 });
    hps.setProtocol('default', { activeStudyUID: 'other' });
    expect(hps.getState()).toMatchObject({ activeStudyUID: 'other', stageIndex: 0 });
    expect(grid.getState().viewports.size).toBe(1);
    expect(grid.get('ctAXIAL').source).toBe('other-image');
    hps.setProtocol('default', { activeStudyUID: studyMatch.StudyInstanceUID });
    expect(grid.getState().viewports.size).toBe(2);
    expect(grid.get('ctAXIAL').source).toBe('displaySet1');
    expect(hps.getState().stageIndex).toBe(1);
  });

  it('toggles to a specified stage and back and never reuses the previous mode’s layout', () => {
    const { hps, grid, run } = setup();
    hps.setProtocol('default', { stageIndex: 1 });
    grid.resizeLayout({ numRows: 2, numCols: 2 });
    hps.toggleProtocol('second', 1);
    expect(hps.getState()).toMatchObject({ protocolId: 'second', stageIndex: 1 });
    hps.toggleProtocol('second', 1);
    expect(hps.getState()).toMatchObject({ protocolId: 'default', stageIndex: 1 });
    expect(grid.getState().viewports.size).toBe(4);
    hps.toggleProtocol('second', 1);
    hps.onModeExit();
    expect(hps.getState()).toBeUndefined();
    expect(hps.displaySets).toEqual([]);
    expect(hps.activeStudy).toBeUndefined();
    grid.onModeExit();
    run();
    hps.setProtocol('second');
    hps.setProtocol('default');
    expect(hps.getState().stageIndex).toBe(0);
    expect(grid.getState().viewports.size).toBe(1);
  });
});

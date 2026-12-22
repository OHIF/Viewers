import HangingProtocolService from './HangingProtocolService';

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
            viewportType: 'volume',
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

function testProtocolGenerator({ servicesManager }) {
  servicesManager.services.TestService.toCall();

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
      viewportType: 'volume',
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
  const commandsManager = {
    run: mockedFunction,
  };
  const servicesManager = {
    services: {
      TestService: {
        toCall: mockedFunction,
      },
      customizationService: {
        hasCustomization: () => false,
        getCustomization: () => undefined,
      },
    },
  };
  const hangingProtocolService = new HangingProtocolService(commandsManager, servicesManager);
  let initialScaling;

  afterEach(() => {
    mockedFunction.mockClear();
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
      });
    });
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

  describe('setProtocol with a display set selector map', () => {
    const displaySetService = {
      getDisplaySetByUID: uid => studyMatchDisplaySets.find(ds => ds.displaySetInstanceUID === uid),
    };
    const service = new HangingProtocolService(commandsManager, {
      services: { ...servicesManager.services, displaySetService },
    });

    beforeAll(() => {
      service.addProtocol(testProtocol.id, testProtocol);
      service.run({ studies: [studyMatch], displaySets: studyMatchDisplaySets });
    });

    it('applies the protocol when a selector was cleared to null', () => {
      expect(() =>
        service.setProtocol(testProtocol.id, {
          displaySetSelectorMap: {
            'studyMatch:activeDisplaySet:0': null,
            'studyMatch:displaySetSelector:0': ['displaySet1'],
          },
        })
      ).not.toThrow();
    });

    it('still rejects a display set that does not exist', () => {
      expect(() =>
        service.setProtocol(testProtocol.id, {
          displaySetSelectorMap: { 'studyMatch:displaySetSelector:0': ['missing'] },
        })
      ).toThrow('missing');
    });
  });

  describe('areRequiredSelectorsValid', () => {
    it('gives the required series rules the same options as the series matching', () => {
      hangingProtocolService.addProtocol(testProtocol.id, testProtocol);
      hangingProtocolService.run({ studies: [studyMatch], displaySets: studyMatchDisplaySets });
      hangingProtocolService.addCustomAttribute('studyHasPT', 'Study has PT', (_ds, options) =>
        options?.displaySets?.some(it => it.Modality === 'PT')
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

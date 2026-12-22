import HangingProtocolService from './HangingProtocolService';

const study = { StudyInstanceUID: 'study', StudyDescription: 'PET CT' };

const displaySet = (displaySetInstanceUID: string, Modality: string, SeriesNumber: number) => ({
  ...study,
  displaySetInstanceUID,
  SeriesInstanceUID: `series-${displaySetInstanceUID}`,
  SeriesNumber,
  Modality,
  numImageFrames: 100,
  instances: [],
});

const displaySets = [
  displaySet('ct1', 'CT', 1),
  displaySet('pt1', 'PT', 2),
  displaySet('ct2', 'CT', 3),
  displaySet('pt2', 'PT', 4),
  displaySet('mr1', 'MR', 5),
];

const required = (Modality: string) => [
  { attribute: 'Modality', constraint: { equals: Modality }, required: true },
];

function createProtocol() {
  return {
    id: 'petCtMpr',
    numberOfPriorsReferenced: -1,
    protocolMatchingRules: [],
    displaySetSelectors: {
      ctDisplaySet: { seriesMatchingRules: required('CT') },
      ptDisplaySet: { seriesMatchingRules: required('PT') },
    },
    stages: [
      {
        name: 'mpr',
        viewportStructure: { layoutType: 'grid', properties: { rows: 1, columns: 3 } },
        viewports: [
          {
            viewportOptions: {
              viewportId: 'axial',
              viewportType: 'planar',
              orientation: 'axial',
              initialImageOptions: { custom: 'ctIndex' },
            },
            displaySets: [{ id: 'ctDisplaySet' }],
          },
          {
            viewportOptions: {
              viewportId: 'sagittal',
              viewportType: 'planar',
              orientation: 'sagittal',
            },
            displaySets: [{ id: 'ctDisplaySet' }],
          },
          {
            viewportOptions: { viewportId: 'fusion', viewportType: 'planar', orientation: 'axial' },
            displaySets: [
              { id: 'ctDisplaySet' },
              { id: 'ptDisplaySet', options: { colormap: { name: 'hsv', opacity: 0.5 } } },
            ],
          },
        ],
      },
    ],
  };
}

function setup({ gridViewports }: { gridViewports?: Map<string, unknown> } = {}) {
  const byUID = new Map(displaySets.map(ds => [ds.displaySetInstanceUID, ds]));
  const servicesManager = {
    services: {
      displaySetService: { getDisplaySetByUID: (uid: string) => byUID.get(uid) },
      customizationService: { hasCustomization: () => false, getCustomization: () => undefined },
      viewportGridService: gridViewports
        ? { getLayoutState: () => ({ viewports: gridViewports }), setLayout: jest.fn() }
        : undefined,
    },
  };
  const hangingProtocolService = new HangingProtocolService(
    { run: jest.fn(), runCommand: jest.fn() } as never,
    servicesManager as never
  );
  hangingProtocolService.addCustomAttribute('ctIndex', 'The index of the CT', () => 7);
  const protocol = createProtocol();
  hangingProtocolService.addProtocol(protocol.id, protocol as never);
  hangingProtocolService.run({ studies: [study], displaySets, activeStudy: study }, protocol.id);
  return { hangingProtocolService, protocol };
}

describe('HangingProtocolService.getViewportsRequireUpdate', () => {
  it('updates every viewport that shows the selector, and keeps the other display sets', () => {
    const { hangingProtocolService } = setup();
    const ptMatch = hangingProtocolService
      .getMatchDetails()
      .displaySetMatchDetails.get('ptDisplaySet').displaySetInstanceUID;

    const updates = hangingProtocolService.getViewportsRequireUpdate('axial', 'ct2', true);

    expect(updates.map(update => update.viewportId)).toEqual(['axial', 'sagittal', 'fusion']);
    expect(updates[0]).toMatchObject({
      displaySetInstanceUIDs: ['ct2'],
      viewportOptions: { viewportId: 'axial', orientation: 'axial', initialImageOptions: 7 },
    });
    expect(updates[2].displaySetInstanceUIDs).toEqual(['ct2', ptMatch]);
    expect(updates[2].displaySetOptions).toEqual([
      { id: 'ctDisplaySet', options: {} },
      { id: 'ptDisplaySet', options: { colormap: { name: 'hsv', opacity: 0.5 } } },
    ]);
  });

  it('replaces the PET of a fusion viewport, and only there', () => {
    const { hangingProtocolService } = setup();
    const updates = hangingProtocolService.getViewportsRequireUpdate('fusion', 'pt2', true);
    expect(updates).toHaveLength(1);
    expect(updates[0].viewportId).toBe('fusion');
    expect(updates[0].displaySetInstanceUIDs[1]).toBe('pt2');
    expect(updates[0].displaySetInstanceUIDs[0]).toMatch(/^ct/);
  });

  it('keeps the display sets that the grid shows for the other selectors', () => {
    const gridViewports = new Map([
      [
        'fusion',
        {
          displaySetInstanceUIDs: ['ct1', 'pt2'],
          displaySetOptions: [{ id: 'ctDisplaySet' }, { id: 'ptDisplaySet' }],
        },
      ],
    ]);
    const { hangingProtocolService } = setup({ gridViewports });
    const updates = hangingProtocolService.getViewportsRequireUpdate('axial', 'ct2', true);
    expect(updates.find(update => update.viewportId === 'fusion').displaySetInstanceUIDs).toEqual([
      'ct2',
      'pt2',
    ]);
  });

  it('rejects a display set that no selector of the viewport takes', () => {
    const { hangingProtocolService } = setup();
    expect(() => hangingProtocolService.getViewportsRequireUpdate('axial', 'mr1', true)).toThrow(
      /required seriesMatching criteria/
    );
  });

  it('changes only the given viewport outside a hanging protocol layout', () => {
    const { hangingProtocolService } = setup();
    expect(hangingProtocolService.getViewportsRequireUpdate('axial', 'mr1', false)).toEqual([
      { viewportId: 'axial', displaySetInstanceUIDs: ['mr1'] },
    ]);
  });

  it('does not change the protocol', () => {
    const { hangingProtocolService } = setup();
    hangingProtocolService.getViewportsRequireUpdate('axial', 'ct2', true);
    const { protocol } = hangingProtocolService.getActiveProtocol();
    expect(protocol.stages[0].viewports[0].viewportOptions.initialImageOptions).toEqual({
      custom: 'ctIndex',
    });
  });
});

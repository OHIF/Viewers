import { getViewportSegmentations } from './useViewportSegmentations';

const mockDecisions = new Map<string, { allowed: boolean; reason?: string }>();

jest.mock('@ohif/core', () => ({
  useSystem: jest.fn(),
  utils: { roundNumber: (value: number) => String(value) },
}));
const representation = (segmentationId: string, extra: Record<string, unknown> = {}) => ({
  id: `${segmentationId}-pane`,
  viewportId: 'pane',
  segmentationId,
  type: 'Labelmap',
  active: false,
  eye: true,
  visible: true,
  mode: 'edit',
  readOnly: false,
  locked: false,
  segments: {
    1: { segmentIndex: 1, color: [1, 2, 3, 255], opacity: 255, visible: true, locked: false },
  },
  ...extra,
});

function setup({
  modality = 'CT',
  display = {},
  underReview = true,
}: { modality?: string; display?: object; underReview?: boolean } = {}) {
  const segmentations = {
    seg: {
      segmentationId: 'seg',
      collectionId: 'seg',
      label: 'Organs',
      activeSegmentIndex: 1,
      segments: { 1: { segmentIndex: 1, label: 'Liver', locked: false, cachedStats: {} } },
    },
    edited: {
      segmentationId: 'edited',
      collectionId: 'edited',
      label: 'Organs',
      segments: { 1: { segmentIndex: 1, label: 'Liver', locked: false, cachedStats: {} } },
    },
    scratch: {
      segmentationId: 'scratch',
      collectionId: 'default',
      label: 'Mine',
      segments: { 1: { segmentIndex: 1, label: 'A', locked: false, cachedStats: {} } },
    },
    gone: {
      segmentationId: 'gone',
      collectionId: 'default',
      label: 'Left out',
      segments: {},
    },
  };
  const services = {
    viewportGridService: {
      get: () => ({ viewportId: 'pane', source: 'ct', display }),
      isReviewed: () => underReview,
      isLocked: () => !underReview,
    },
    displaySetService: { getDisplaySetByUID: () => ({ Modality: modality }) },
    customizationService: {
      getCustomization: (key: string) => (key.endsWith('readableText') ? { mean: 'Mean' } : false),
    },
    cornerstoneViewportService: { getCornerstoneViewport: () => ({ isDestroyed: false }) },
    segmentationService: {
      checkAccess: (_action: string, { segmentationId }) =>
        mockDecisions.get(segmentationId) ?? { allowed: true },
      getSegmentationRepresentations: () => [
        representation('seg', { readOnly: true, mode: 'view', active: true }),
        representation('edited', {
          segments: {
            1: { segmentIndex: 1, color: [0, 0, 0, 255], visible: true, locked: true },
          },
        }),
        representation('scratch'),
      ],
      getSegmentation: (id: string) => segmentations[id],
      getSegmentations: () => Object.values(segmentations),
      getImport: (id: string) =>
        id === 'seg' ? { segmentationId: 'seg', Modality: 'SEG' } : undefined,
      getSaveState: (id: string) =>
        id === 'edited' || id === 'scratch' ? { dirty: true } : undefined,
      getStyle: ({ segmentationId }) =>
        segmentationId === 'scratch' ? { fillAlpha: 0.3, renderOutline: false, other: 1 } : {},
      getRenderInactiveSegmentations: () => false,
    },
  };
  return services as never;
}

describe('getViewportSegmentations', () => {
  beforeEach(() => mockDecisions.clear());

  it('shows the current save state after another segmentation takes a released id', () => {
    const services: AppTypes.Services = setup();
    const before = getViewportSegmentations(services, 'pane');
    expect(before.segmentationsWithRepresentations[1].segmentation.saveState?.dirty).toBe(true);
    services.segmentationService.getSaveState = () => undefined;
    const after = getViewportSegmentations(services, 'pane');
    expect(after.segmentationsWithRepresentations[1].segmentation.saveState).toBeUndefined();
  });

  it('lists what the pane shows, with provenance, changes and what the pane can edit', () => {
    mockDecisions.set('seg', { allowed: false, reason: 'readOnly' });

    const result = getViewportSegmentations(setup(), 'pane');
    const [record, edited, scratch] = result.segmentationsWithRepresentations;

    expect(result.activeSegmentationId).toBe('seg');
    expect(result.renderInactiveSegmentations).toBe(false);

    expect(record.segmentation.record).toEqual({ segmentationId: 'seg', Modality: 'SEG' });
    expect(record.segmentation).toMatchObject({ canLoad: true });
    expect(record.segmentation.editable).toBe(false);
    expect(record.segmentation.notEditableReason).toBe('readOnly');
    expect(record.representation.readOnly).toBe(true);
    // Cornerstone keeps the selected segment on the segmentation.
    expect(record.segmentation.segments[1].active).toBe(true);

    expect(edited.segmentation.saveState).toMatchObject({ dirty: true });
    expect(edited.segmentation.canLoad).toBe(false);
    expect(edited.segmentation.editable).toBe(true);
    // The effective lock of the pane's list.
    expect(edited.segmentation.segments[1].locked).toBe(true);

    expect(scratch.segmentation.record).toBeUndefined();
    expect(scratch.segmentation.saveState).toMatchObject({ dirty: true });
    expect(scratch.representation.styles).toEqual({ fillAlpha: 0.3, renderOutline: false });
  });

  it('lists a stored record that the viewer keeps as loaded', () => {
    const [record] = getViewportSegmentations(
      setup({ underReview: false }),
      'pane'
    ).segmentationsWithRepresentations;
    expect(record.segmentation.record).toBeDefined();
    expect(record.segmentation.canLoad).toBe(false);
  });

  it('leaves out what the viewport content removed, and offers it again', () => {
    const result = getViewportSegmentations(
      setup({
        display: {
          collections: { edited: 'hide' },
          scope: { exclude: [{ segmentationId: 'gone' }] },
        },
      }),
      'pane'
    );

    expect(
      result.segmentationsWithRepresentations.map(row => row.segmentation.segmentationId)
    ).toEqual(['seg', 'scratch']);
    expect(result.removedSegmentations).toEqual([
      { segmentationId: 'edited', label: 'Organs' },
      { segmentationId: 'gone', label: 'Left out' },
    ]);
  });

  it('offers each hidden segmentation independently', () => {
    const removed = (display: object) =>
      getViewportSegmentations(setup({ display }), 'pane').removedSegmentations.map(
        item => item.segmentationId
      );
    expect(removed({ collections: { seg: 'hide' } })).toEqual(['seg']);
    // The reader removed both.
    expect(removed({ collections: { seg: 'hide', edited: 'hide' } })).toEqual(['seg', 'edited']);
  });

  it('is disabled for a pane of a series that segmentations do not apply to', () => {
    const result = getViewportSegmentations(setup({ modality: 'SM' }), 'pane');
    expect(result.disabled).toBe(true);
    expect(result.segmentationsWithRepresentations).toEqual([]);
  });

  it('lists nothing for an empty pane', () => {
    expect(getViewportSegmentations(setup(), undefined).segmentationsWithRepresentations).toEqual(
      []
    );
  });
});

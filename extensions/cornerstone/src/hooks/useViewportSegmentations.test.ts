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
    copy: {
      segmentationId: 'copy',
      collectionId: 'copy',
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
      getAssignment: () => ({ viewportId: 'pane', source: 'ct', display }),
      isReviewed: () => underReview,
      isLocked: () => !underReview,
    },
    displaySetService: { getDisplaySetByUID: () => ({ Modality: modality }) },
    customizationService: { getCustomization: () => ({ mean: 'Mean' }) },
    cornerstoneViewportService: { getCornerstoneViewport: () => ({ isDestroyed: false }) },
    segmentationService: {
      checkAccess: (_action: string, { segmentationId }) =>
        mockDecisions.get(segmentationId) ?? { allowed: true },
      getSegmentationRepresentations: () => [
        representation('seg', { readOnly: true, mode: 'view', active: true }),
        representation('copy', {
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
      getWorkingCopy: (id: string) =>
        id === 'copy'
          ? { id: 'copy', kind: 'segmentation', dirty: true, provenance: { sourceId: 'seg' } }
          : undefined,
      isWorkingCopyOf: (id: string, stored?: { segmentationId: string }) =>
        id === 'copy' && stored?.segmentationId === 'seg',
      getStyle: ({ segmentationId }) =>
        segmentationId === 'scratch' ? { fillAlpha: 0.3, renderOutline: false, other: 1 } : {},
      getRenderInactiveSegmentations: () => false,
    },
  };
  return services as never;
}

describe('getViewportSegmentations', () => {
  beforeEach(() => mockDecisions.clear());

  it('does not label a working copy with a later import using the same id', () => {
    const services: AppTypes.Services = setup();
    const { segmentationService } = services;
    const copy = segmentationService.getWorkingCopy('copy');
    const getWorkingCopy = segmentationService.getWorkingCopy;
    segmentationService.getWorkingCopy = id =>
      id === 'copy'
        ? {
            ...copy,
            provenance: {
              ...copy.provenance,
              displaySetInstanceUID: 'seg',
              SOPInstanceUID: 'old-sop',
            },
          }
        : getWorkingCopy(id);

    const result = getViewportSegmentations(services, 'pane');
    expect(result.segmentationsWithRepresentations[1].segmentation.copyOf).toBe('seg');
  });

  it('lists what the pane shows, with provenance, changes and what the pane can edit', () => {
    mockDecisions.set('seg', { allowed: false, reason: 'readOnly' });

    const result = getViewportSegmentations(setup(), 'pane');
    const [record, copy, scratch] = result.segmentationsWithRepresentations;

    expect(result.activeSegmentationId).toBe('seg');
    expect(result.renderInactiveSegmentations).toBe(false);

    expect(record.segmentation.record).toEqual({ segmentationId: 'seg', Modality: 'SEG' });
    expect(record.segmentation).toMatchObject({ underReview: true, viewOnly: false });
    expect(record.segmentation.editable).toBe(false);
    expect(record.segmentation.notEditableReason).toBe('readOnly');
    expect(record.representation.readOnly).toBe(true);
    // Cornerstone keeps the selected segment on the segmentation.
    expect(record.segmentation.segments[1].active).toBe(true);

    expect(copy.segmentation.workingCopy).toMatchObject({ dirty: true });
    expect(copy.segmentation.underReview).toBe(false);
    expect(copy.segmentation.copyOf).toBe('Organs');
    expect(copy.segmentation.editable).toBe(true);
    // The effective lock of the pane's list.
    expect(copy.segmentation.segments[1].locked).toBe(true);

    expect(scratch.segmentation.record).toBeUndefined();
    expect(scratch.segmentation.workingCopy).toBeUndefined();
    expect(scratch.representation.styles).toEqual({ fillAlpha: 0.3, renderOutline: false });
  });

  it('lists a stored record that the viewer keeps as loaded', () => {
    const [record] = getViewportSegmentations(
      setup({ underReview: false }),
      'pane'
    ).segmentationsWithRepresentations;
    expect(record.segmentation.record).toBeDefined();
    expect(record.segmentation.underReview).toBe(false);
    expect(record.segmentation.viewOnly).toBe(true);
  });

  it('leaves out what the pane assignment removed, and offers it again', () => {
    const result = getViewportSegmentations(
      setup({
        display: {
          collections: { copy: 'hide' },
          scope: { exclude: [{ segmentationId: 'gone' }] },
        },
      }),
      'pane'
    );

    expect(
      result.segmentationsWithRepresentations.map(row => row.segmentation.segmentationId)
    ).toEqual(['seg', 'scratch']);
    expect(result.removedSegmentations).toEqual([
      { segmentationId: 'copy', label: 'Organs' },
      { segmentationId: 'gone', label: 'Left out' },
    ]);
  });

  it('does not offer the stored object that its working copy replaces in the pane', () => {
    const removed = (display: object) =>
      getViewportSegmentations(setup({ display }), 'pane').removedSegmentations.map(
        item => item.segmentationId
      );
    expect(removed({ collections: { seg: 'hide' } })).toEqual([]);
    // The reader removed both.
    expect(removed({ collections: { seg: 'hide', copy: 'hide' } })).toEqual(['seg', 'copy']);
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

import {
  assignmentFromDisplaySetIds,
  explicitDisplayOf,
  getAssignmentDisplaySetIds,
  getCornerstoneDisplay,
  mergeOptions,
  normalizeAssignment,
  viewFromViewportOptions,
  withSharedCollections,
} from './paneAssignments';

const roles = {
  ct: 'source',
  pt: 'source',
  seg: 'collection',
  pmap: 'layer',
} as const;
const getRole = (id: string) => roles[id] ?? 'source';

describe('paneAssignments', () => {
  it('mergeOptions merges plain objects and replaces arrays', () => {
    expect(
      mergeOptions(
        { a: { b: 1, c: 2 }, list: [1, 2], keep: true },
        { a: { b: 3 }, list: [9], skip: undefined }
      )
    ).toEqual({ a: { b: 3, c: 2 }, list: [9], keep: true });
  });

  it('viewFromViewportOptions maps the orientation, the image index and the view reference', () => {
    expect(
      viewFromViewportOptions({
        orientation: 'coronal',
        initialImageOptions: { index: 4 },
        viewReference: { sliceIndex: 2 },
      })
    ).toEqual({
      orientation: 'coronal',
      initialImageIdIndex: 4,
      initialViewReference: { sliceIndex: 2 },
    });
    expect(viewFromViewportOptions({ initialImageOptions: { preset: 'middle' } })).toBeUndefined();
  });

  it('normalizeAssignment drops a layer that is the source and duplicate layers', () => {
    expect(
      normalizeAssignment({
        viewportId: 'v',
        source: 'ct',
        opened: 'ct',
        layers: [{ displaySetId: 'ct' }, { displaySetId: 'pt' }, { displaySetId: 'pt' }],
        display: { editing: undefined },
      })
    ).toEqual({ viewportId: 'v', source: 'ct', layers: [{ displaySetId: 'pt' }] });
  });

  it('keeps an entry of the source that sets its appearance, which adds no layer', () => {
    const assignment = normalizeAssignment({
      viewportId: 'v',
      source: 'ct',
      layers: [
        { displaySetId: 'ct', appearance: { voiRange: { lower: -160, upper: 240 } } },
        { displaySetId: 'pt', appearance: { colormap: { name: 'hsv' } } },
      ],
    });
    expect(assignment.layers).toHaveLength(2);
    expect(getAssignmentDisplaySetIds(assignment)).toEqual(['ct', 'pt']);
  });

  describe('withSharedCollections', () => {
    it('leaves a pane without a map and without a share alone', () => {
      expect(withSharedCollections({ editing: false }, {})).toEqual({
        display: { editing: false },
        sharedCollectionIds: [],
      });
    });

    it('starts the map that it makes with the default collection', () => {
      expect(withSharedCollections(undefined, { seg: 'view' })).toEqual({
        display: { collections: { default: 'edit', seg: 'view' } },
        sharedCollectionIds: ['default', 'seg'],
      });
    });

    it('lets the entry of the caller win, hide included', () => {
      expect(
        withSharedCollections(
          { collections: { seg: 'hide', other: 'view' } },
          {
            seg: 'view',
            rt: 'view',
          }
        )
      ).toEqual({
        display: { collections: { default: 'edit', seg: 'hide', other: 'view', rt: 'view' } },
        sharedCollectionIds: ['default', 'rt'],
      });
    });

    it('leaves the default collection to a caller that names it', () => {
      expect(withSharedCollections({ collections: { default: 'hide', bob: 'edit' } }, {})).toEqual({
        display: { collections: { default: 'hide', bob: 'edit' } },
        sharedCollectionIds: [],
      });
    });
  });

  describe('explicitDisplayOf', () => {
    const effective = {
      collections: { default: 'edit', seg: 'view', mine: 'edit' },
      editing: false,
    } as const;

    it('takes back the collections that the grid added', () => {
      expect(explicitDisplayOf(effective, effective, ['default', 'seg'])).toEqual({
        collections: { mine: 'edit' },
        editing: false,
      });
    });

    it('keeps an entry that a caller changed', () => {
      expect(
        explicitDisplayOf({ collections: { default: 'edit', seg: 'hide' } }, effective, [
          'default',
          'seg',
        ])
      ).toEqual({ collections: { seg: 'hide' } });
    });
  });

  it('getCornerstoneDisplay leaves out the hidden collections and a destination that is not edited', () => {
    expect(
      getCornerstoneDisplay({
        collections: { default: 'edit', seg: 'hide', rt: 'view' },
        editing: false,
        drawTo: 'rt',
        scope: { annotation: { dimensionGroup: 'same' } },
      })
    ).toEqual({
      collections: { default: 'edit', rt: 'view' },
      editing: false,
      scope: { annotation: { dimensionGroup: 'same' } },
    });
    expect(getCornerstoneDisplay(undefined)).toEqual({});
  });

  describe('assignmentFromDisplaySetIds', () => {
    it('makes the first source the source, layers of the others, and collections of a SEG', () => {
      expect(
        assignmentFromDisplaySetIds({
          viewportId: 'v',
          displaySetIds: ['ct', 'pt', 'seg', 'pmap'],
          getRole,
          view: { orientation: 'axial' },
        })
      ).toEqual({
        viewportId: 'v',
        source: 'ct',
        layers: [{ displaySetId: 'pt' }, { displaySetId: 'pmap' }],
        view: { orientation: 'axial' },
        display: { collections: { seg: 'view' } },
      });
    });

    it('returns nothing for a list without a source', () => {
      expect(
        assignmentFromDisplaySetIds({ viewportId: 'v', displaySetIds: ['seg'], getRole })
      ).toBeUndefined();
    });

    it('keeps what the pane opened, its display and its loading layers when the source stays', () => {
      const previous = {
        viewportId: 'v',
        source: 'ct',
        opened: 'seg',
        layers: [{ displaySetId: 'pt', appearance: { opacity: 0.5 } }, { displaySetId: 'pmap' }],
        display: { collections: { seg: 'view' as const }, editing: false },
      };
      expect(
        assignmentFromDisplaySetIds({
          viewportId: 'v',
          displaySetIds: ['ct', 'pt'],
          getRole,
          previous,
          mountedIds: ['ct', 'pt'],
        })
      ).toEqual(previous);
    });

    it('starts again when the source changes', () => {
      expect(
        assignmentFromDisplaySetIds({
          viewportId: 'v',
          displaySetIds: ['pt'],
          getRole,
          previous: { viewportId: 'v', source: 'ct', opened: 'seg', display: { editing: false } },
        })
      ).toEqual({ viewportId: 'v', source: 'pt' });
    });
  });
});

import { usePositionPresentationStore } from './usePositionPresentationStore';

const { getPresentationId } = usePositionPresentationStore.getState();

/** A grid pane as the grid gives it to a presentation id provider. */
function pane(
  viewportId: string,
  displaySetInstanceUIDs: string[],
  {
    orientation,
    positionPresentationId,
  }: { orientation?: unknown; positionPresentationId?: string } = {}
) {
  return {
    viewportId,
    displaySetInstanceUIDs,
    displaySetOptions: displaySetInstanceUIDs.map(() => ({})),
    viewportOptions: {
      viewportId,
      ...(orientation !== undefined && { orientation }),
      ...(positionPresentationId && { presentationIds: { positionPresentationId } }),
    },
  };
}

/**
 * The id the grid asks for a pane, with the panes of the grid: a pane that
 * changes is in them as it was before the change.
 */
function idOf(viewport, panes = []) {
  const viewports = new Map([viewport, ...panes].map(entry => [entry.viewportId, entry]));
  return getPresentationId('positionPresentationId', {
    viewport,
    viewports,
    isUpdatingSameViewport: false,
  });
}

describe('position presentation ids', () => {
  it('belong to the source in its plane: a layer over it keeps the position of the pane', () => {
    const alone = idOf(pane('left', ['ct']));
    expect(alone).toBe('acquisition&ct&0');

    // The grid asks again when the pane gets a layer, with the pane as it was.
    const before = pane('left', ['ct'], { positionPresentationId: alone });
    expect(idOf(pane('left', ['ct', 'pt']), [before])).toBe(alone);
    expect(idOf(pane('left', ['mr', 'pt']), [before])).toBe('acquisition&mr&0');
    expect(idOf(pane('left', ['ct'], { orientation: 'sagittal' }), [before])).toBe('sagittal&ct&0');
  });

  it('tell apart the panes that show the same source in the same plane', () => {
    const left = pane('left', ['ct'], { positionPresentationId: 'acquisition&ct&0' });
    expect(idOf(pane('right', ['ct', 'pt']), [left])).toBe('acquisition&ct&1');

    // A pane keeps its own id while it changes, whatever the panes around it.
    const right = pane('right', ['ct', 'pt'], { positionPresentationId: 'acquisition&ct&1' });
    expect(idOf(pane('right', ['ct']), [right])).toBe('acquisition&ct&1');
    expect(idOf(pane('left', ['ct', 'dose']), [left, right])).toBe('acquisition&ct&0');
  });

  it('name a plane that a view reference turned the pane to by its normal', () => {
    const orientation = { viewPlaneNormal: [0.99999999, 0, 0], viewUp: [0, 0, 1] };
    expect(idOf(pane('left', ['ct'], { orientation }))).toBe('plane(1,0,0)&ct&0');
  });

  it('give the first index without the panes of a grid', () => {
    expect(
      usePositionPresentationStore.getState().getPositionPresentationId(pane('left', ['ct', 'pt']))
    ).toBe('acquisition&ct&0');
  });
});

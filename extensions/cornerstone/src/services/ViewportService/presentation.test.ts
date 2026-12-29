import { useLutPresentationStore } from '../../stores/useLutPresentationStore';
import { usePositionPresentationStore } from '../../stores/usePositionPresentationStore';
import { readPresentation, writePresentation } from './presentation';

type Appearances = Record<string, Record<string, unknown>>;

/** The ids that the grid gives a pane of the CT in a plane, with the layers over the CT. */
const pane = (plane: string, ...layers: string[]) => ({
  positionPresentationId: `${plane}&ct&0`,
  lutPresentationId: ['default', 'ct', ...layers, 0].join('&'),
});

const leave = (ids: ReturnType<typeof pane>, properties: Appearances) =>
  writePresentation(ids, { positionPresentation: {}, lutPresentation: { properties } });
const returnTo = (ids: ReturnType<typeof pane>) => readPresentation(ids)?.appearances;

const WINDOW = { voiRange: { lower: 0, upper: 80 }, invert: true };
const SLAB = { slabThickness: 200, blendMode: 1 };

beforeEach(() => {
  useLutPresentationStore.getState().clearLutPresentationStore();
  usePositionPresentationStore.getState().clearPositionPresentationStore();
});

describe('the appearance that a pane keeps', () => {
  it('has a slab in its own plane only, and the window in every plane', () => {
    // The panes of an MPR layout share one look, and leave the layout in this order.
    leave(pane('axial'), { ct: WINDOW });
    leave(pane('sagittal'), { ct: { ...WINDOW, slabThickness: 90 } });
    leave(pane('coronal'), { ct: { ...WINDOW, ...SLAB } });

    expect(returnTo(pane('acquisition'))).toEqual({ ct: WINDOW });
    expect(returnTo(pane('axial'))).toEqual({ ct: WINDOW });
    expect(returnTo(pane('sagittal'))).toEqual({ ct: { ...WINDOW, slabThickness: 90 } });
    expect(returnTo(pane('coronal'))).toEqual({ ct: { ...WINDOW, ...SLAB } });
  });

  it('has the slab of a plane also when a pane without one leaves last', () => {
    leave(pane('sagittal'), { ct: SLAB });
    expect(returnTo(pane('acquisition'))).toEqual({});
    leave(pane('coronal'), {});

    expect(returnTo(pane('sagittal'))).toEqual({ ct: SLAB });
    expect(returnTo(pane('coronal'))).toEqual({});
  });

  it('has no slab once the reader took it back', () => {
    leave(pane('coronal'), { ct: { ...WINDOW, ...SLAB } });
    leave(pane('coronal'), { ct: WINDOW });

    expect(returnTo(pane('coronal'))).toEqual({ ct: WINDOW });
  });

  it('has the slab of a layer that comes back over the source', () => {
    leave(pane('axial', 'pt'), { ct: SLAB, pt: SLAB });
    leave(pane('axial'), { ct: SLAB });

    expect(returnTo(pane('axial', 'pt'))).toEqual({ ct: SLAB, pt: SLAB });
  });
});

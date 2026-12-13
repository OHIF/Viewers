import { useSegmentationPresentationStore } from '../../stores/useSegmentationPresentationStore';
import { getViewportPresentations } from './getViewportPresentations';

afterEach(() => useSegmentationPresentationStore.getState().clearSegmentationPresentationStore());

it('does not restore a presentation if the new pane has no key', () => {
  expect(getViewportPresentations({})).toEqual({
    positionPresentation: null,
    lutPresentation: null,
    segmentationPresentation: null,
  });
});

it('keeps inactive masks, selection, both eyes and scope local to the pane that saved them', () => {
  const saved = {
    activeSegmentationId: 'B',
    renderInactiveSegmentations: false,
    scope: { labelmap: ['dimensionGroup'] },
    overrides: [
      { target: { segmentationId: 'A' }, visible: false },
      { target: { segmentationId: 'B', segmentIndex: 3 }, visible: false },
    ],
  };
  const { setSegmentationPresentation: set } = useSegmentationPresentationStore.getState();
  set('left', saved);
  set('right', { activeSegmentationId: 'A' });
  const read = (id: string) =>
    getViewportPresentations({
      presentationIds: { segmentationPresentationId: id } as AppTypes.PresentationIds,
    }).segmentationPresentation;
  expect(read('left')).toEqual(saved);
  expect(read('right')).toEqual({ activeSegmentationId: 'A' });
  expect(read('new')).toBeNull();
});

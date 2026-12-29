import { usePositionPresentationStore } from '../stores/usePositionPresentationStore';
import { createFrameViewImage, frameView } from './frameView';

const gridOf = ({ viewportStructure }: (typeof frameView.stages)[number]) => {
  const { rows, columns } = viewportStructure.properties;
  return `${rows} rows, ${columns} columns`;
};

it('keeps the stages in their order, with the sizes they have always had', () => {
  expect(frameView.stages.map(stage => [stage.id, gridOf(stage)])).toEqual([
    ['4x4', '4 rows, 4 columns'],
    ['3x3', '3 rows, 3 columns'],
    ['3x2', '2 rows, 3 columns'],
    ['2x2', '2 rows, 2 columns'],
    ['1x3', '1 rows, 3 columns'],
    ['1x2', '1 rows, 2 columns'],
  ]);
});

it.each(frameView.stages.map(stage => [stage.id, stage] as const))(
  'opens each pane of %s on the image that it keeps while scrolling',
  (_id, { viewports, viewportStructure }) => {
    const { rows, columns } = viewportStructure.properties;
    const places = Array.from({ length: rows * columns }, (_, index) => index);
    const offsetOf = ({ viewportOptions }: (typeof viewports)[number]) =>
      viewportOptions.syncGroups.find(group => 'type' in group && group.type === 'frameview');

    expect(viewports.map(pane => pane.viewportOptions.initialImageOptions)).toEqual(
      places.map(index => ({ custom: 'frameViewImage', defaultValue: { index, useOnce: true } }))
    );
    expect(viewports.map(offsetOf)).toEqual(
      places.map(viewportIndex => expect.objectContaining({ options: { viewportIndex } }))
    );
  }
);

it('names the panes of the first stage only, row by row', () => {
  const [first, ...others] = frameView.stages.map(stage =>
    stage.viewports.map(pane => pane.viewportOptions.viewportId)
  );
  expect(first.slice(3, 5)).toEqual(['custom_R0_C3', 'custom_R1_C0']);
  expect(new Set(first).size).toBe(16);
  expect(others.flat().every(id => id === undefined)).toBe(true);
});

it('shares no options between panes', () => {
  const panes = frameView.stages.flatMap(stage => stage.viewports);
  const objects = panes.flatMap(pane => [
    pane.viewportOptions,
    pane.viewportOptions.initialImageOptions,
    ...pane.viewportOptions.syncGroups,
    ...pane.displaySets,
  ]);
  expect(new Set(objects).size).toBe(objects.length);
});

it('counts the images of one time point, also when a later one of a 4D series is on display', () => {
  const dimensionGroups = [1, 2].map(group => ['a', 'b', 'c', 'd'].map(name => `${name}${group}`));
  const { getPositionPresentationId, setPositionPresentation, clearPositionPresentationStore } =
    usePositionPresentationStore.getState();
  const id = getPositionPresentationId({ viewportOptions: {}, displaySetInstanceUIDs: ['4d'] });
  setPositionPresentation(id, { viewReference: { referencedImageId: 'b2' } } as never);
  const viewportGridService = { getState: () => ({ viewports: new Map() }) };
  const getImage = createFrameViewImage({ services: { viewportGridService } } as never);
  const displaySet = {
    displaySetInstanceUID: '4d',
    imageIds: dimensionGroups.flat(),
    dynamicVolumeInfo: { dimensionGroups },
  };
  const { defaultValue } = frameView.stages[0].viewports[2].viewportOptions.initialImageOptions as {
    defaultValue: { index: number };
  };
  expect(getImage.call({ defaultValue }, [displaySet as never])).toEqual({
    index: 3,
    useOnce: true,
  });
  clearPositionPresentationStore();
  expect(getImage.call({ defaultValue }, [displaySet as never])).toBeUndefined();
});

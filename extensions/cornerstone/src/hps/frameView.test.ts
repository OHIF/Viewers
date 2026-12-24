import { frameView } from './frameView';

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
      places.map(index => ({ index }))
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

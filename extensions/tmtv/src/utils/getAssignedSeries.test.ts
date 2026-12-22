import { getAssignedSeries } from './getAssignedSeries';

function servicesFor(...sources: string[][]) {
  const sets = new Map(
    ['PT-raw', 'PT-corrected', 'CT-1'].map(id => [
      id,
      { Modality: id.split('-')[0], displaySetInstanceUID: id },
    ])
  );
  const viewports = new Map(
    sources.map(([source, ...layers], index) => [
      String(index),
      { assignment: source && { source, layers: layers.map(displaySetId => ({ displaySetId })) } },
    ])
  );
  return {
    viewportGridService: { getLayoutState: () => ({ viewports }) },
    displaySetService: { getDisplaySetByUID: id => sets.get(id) },
  } as unknown as Parameters<typeof getAssignedSeries>[0];
}

it('uses the acquisition on the grid even when another PET is catalogued first', () => {
  const services = servicesFor([], ['CT-1'], ['CT-1', 'PT-corrected'], ['PT-corrected']);
  expect(getAssignedSeries(services, 'PT')?.displaySetInstanceUID).toBe('PT-corrected');
  expect(getAssignedSeries(services, 'CT')?.displaySetInstanceUID).toBe('CT-1');
});
it('includes fusion layers and declines missing and ambiguous sources', () => {
  expect(getAssignedSeries(servicesFor(['CT-1', 'PT-raw']), 'PT')?.displaySetInstanceUID).toBe(
    'PT-raw'
  );
  expect(
    getAssignedSeries(servicesFor(['CT-1', 'PT-raw'], ['PT-corrected']), 'PT')
  ).toBeUndefined();
  expect(getAssignedSeries(servicesFor(['PT-raw']), 'CT')).toBeUndefined();
});

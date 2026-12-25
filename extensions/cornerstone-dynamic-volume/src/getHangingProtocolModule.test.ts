import getHangingProtocolModule, {
  SEGMENTATIONS_CHART_VIEWPORT_ID,
} from './getHangingProtocolModule';

type Pane = {
  viewportOptions: Record<string, unknown> & {
    viewportId: string;
    toolGroupId?: string;
    syncGroups?: Array<{ type: string }>;
    display?: unknown;
  };
  displaySets: Array<{ id: string; options?: Record<string, unknown> }>;
};

const [{ protocol }] = getHangingProtocolModule();
const panes = protocol.stages.flatMap(stage => stage.viewports) as unknown as Pane[];
const imagePanes = panes.filter(
  pane => pane.viewportOptions.viewportId !== SEGMENTATIONS_CHART_VIEWPORT_ID
);

describe('the 4D hanging protocol', () => {
  it('mounts every image pane as a planar viewport', () => {
    for (const pane of imagePanes) {
      expect(pane.viewportOptions.viewportType).toBe('planar');
    }
  });

  it('shows annotations across the CT and the PT within one dimension group', () => {
    for (const pane of imagePanes) {
      expect(pane.viewportOptions.display).toEqual({
        scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } },
      });
    }
  });

  it('shares segmentations through the pane scope, with no hydrateseg synchronizer', () => {
    for (const pane of panes) {
      const types = (pane.viewportOptions.syncGroups ?? []).map(group => group.type);
      expect(types).not.toContain('hydrateseg');
    }
  });

  it('gives the PT its opacity by value as a colormap opacity mapping', () => {
    for (const pane of imagePanes) {
      const pt = pane.displaySets.find(displaySet => displaySet.id === 'ptDisplaySet');
      if (!pt) {
        continue;
      }
      const colormap = pt.options.colormap as Record<string, unknown>;
      expect(colormap).not.toHaveProperty('opacity');
      expect(colormap.opacityMapping).toEqual([
        { value: 0, opacity: 0 },
        { value: 0.1, opacity: pane.viewportOptions.toolGroupId === 'dynamic4D-fusion' ? 0.8 : 1 },
        { value: 1, opacity: pane.viewportOptions.toolGroupId === 'dynamic4D-fusion' ? 0.8 : 1 },
      ]);
    }
  });

  it('leaves the chart pane of the kinetic analysis to the chart command', () => {
    const kinetic = protocol.stages.find(stage => stage.id === 'kineticAnalysis');
    const chart = (kinetic.viewports as unknown as Pane[]).find(
      pane => pane.viewportOptions.viewportId === SEGMENTATIONS_CHART_VIEWPORT_ID
    );
    // The chart is made after the stage applies; a selector would never match it.
    expect(chart.displaySets).toEqual([]);
    expect(protocol.displaySetSelectors).not.toHaveProperty('chartDisplaySet');
  });

  it('names no image load strategy, as the interleaved strategies are gone', () => {
    expect(protocol).not.toHaveProperty('imageLoadStrategy');
  });
});

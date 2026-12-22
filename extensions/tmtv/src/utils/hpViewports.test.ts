import getHangingProtocolModule from '../getHangingProtocolModule';
import {
  ctAXIAL,
  ctCORONAL,
  ctSAGITTAL,
  fusionAXIAL,
  fusionCORONAL,
  fusionSAGITTAL,
  mipSAGITTAL,
  petCtPaneDisplay,
  ptAXIAL,
  ptCORONAL,
  ptSAGITTAL,
} from './hpViewports';

type Pane = {
  viewportOptions: Record<string, unknown> & {
    viewportId: string;
    syncGroups?: Array<{ type: string }>;
    display?: unknown;
  };
  displaySets: Array<{ id: string; options?: Record<string, unknown> }>;
};

const [{ protocol }] = getHangingProtocolModule();
const stagePanes = protocol.stages.flatMap(stage => stage.viewports) as unknown as Pane[];
const petCtPanes = [
  ctAXIAL,
  ctSAGITTAL,
  ctCORONAL,
  ptAXIAL,
  ptSAGITTAL,
  ptCORONAL,
  fusionAXIAL,
  fusionSAGITTAL,
  fusionCORONAL,
] as unknown as Pane[];
const fusionPanes = [fusionAXIAL, fusionSAGITTAL, fusionCORONAL] as unknown as Pane[];

describe('the TMTV hanging protocol', () => {
  it('shows a CT annotation on the PET and the fusion panes, in the same dimension group', () => {
    expect(petCtPaneDisplay).toEqual({
      scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } },
    });
    for (const pane of petCtPanes) {
      expect(pane.viewportOptions.display).toBe(petCtPaneDisplay);
    }
  });

  it('keeps the MIP on the default scope, as it draws no annotation', () => {
    expect((mipSAGITTAL as unknown as Pane).viewportOptions.display).toBeUndefined();
  });

  it('mounts every pane as a planar viewport', () => {
    for (const pane of stagePanes) {
      expect(pane.viewportOptions.viewportType).toBe('planar');
    }
  });

  it('shares segmentations through the pane scope, with no hydrateseg synchronizer', () => {
    for (const pane of stagePanes) {
      const types = (pane.viewportOptions.syncGroups ?? []).map(group => group.type);
      expect(types).not.toContain('hydrateseg');
    }
  });

  it('keeps zero activity transparent in every PET fusion with independent layer opacity', () => {
    for (const pane of fusionPanes) {
      const pt = pane.displaySets.find(displaySet => displaySet.id === 'ptDisplaySet');
      expect(pt.options.opacity).toBe(0.25);
      expect(pt.options.colormap).toMatchObject({
        name: 'hsv',
        opacityMapping: expect.arrayContaining([
          { value: 0, opacity: 0 },
          { value: 1, opacity: 1 },
        ]),
      });
      expect(pt.options.colormap).not.toHaveProperty('opacity');
    }
  });

  it('names no image load strategy, as the interleaved strategies are gone', () => {
    expect(protocol).not.toHaveProperty('imageLoadStrategy');
  });
});

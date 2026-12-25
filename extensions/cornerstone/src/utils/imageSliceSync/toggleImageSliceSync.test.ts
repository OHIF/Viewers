import toggleImageSliceSync from './toggleImageSliceSync';

const FRAME_VIEW = { id: 'frameViewSync', type: 'frameview' };
const IMAGE_SLICE = { id: 'IMAGE_SLICE_SYNC', type: 'imageSlice' };

function setup(synchronizersByViewport) {
  const viewportIds = Object.keys(synchronizersByViewport);
  const syncGroupService = {
    getSynchronizersForViewport: viewportId => synchronizersByViewport[viewportId],
    getSynchronizerType: synchronizer => synchronizer.type,
    addViewportToSyncGroup: jest.fn(),
    removeViewportFromSyncGroup: jest.fn(),
  };
  const viewports = new Map(
    viewportIds.map(viewportId => [
      viewportId,
      { viewportOptions: { viewportId }, displaySetInstanceUIDs: ['ds'] },
    ])
  );
  const servicesManager = {
    services: {
      syncGroupService,
      viewportGridService: { getState: () => ({ viewports }) },
      displaySetService: { getDisplaySetByUID: () => ({ isReconstructable: true }) },
      cornerstoneViewportService: {
        getCornerstoneViewport: id => ({ id, getRenderingEngine: () => ({ id: 'engine' }) }),
      },
    },
  };
  return { servicesManager, syncGroupService };
}

const viewportIdsOf = (mock: jest.Mock) => mock.mock.calls.map(([viewportId]) => viewportId);

describe('toggleImageSliceSync', () => {
  it('adds stack viewports to the image slice sync', () => {
    const { servicesManager, syncGroupService } = setup({ a: [], b: [] });

    toggleImageSliceSync({ servicesManager });

    expect(viewportIdsOf(syncGroupService.addViewportToSyncGroup)).toEqual(['a', 'b']);
  });

  it('leaves out viewports that Frame View already keeps in step', () => {
    const { servicesManager, syncGroupService } = setup({
      a: [FRAME_VIEW],
      // The type keeps the case that the hanging protocol gave it.
      b: [{ ...FRAME_VIEW, type: 'frameView' }],
      c: [],
    });

    toggleImageSliceSync({ servicesManager });

    expect(viewportIdsOf(syncGroupService.addViewportToSyncGroup)).toEqual(['c']);
  });

  it('removes the viewports when the sync is already on', () => {
    const { servicesManager, syncGroupService } = setup({ a: [IMAGE_SLICE], b: [IMAGE_SLICE] });

    toggleImageSliceSync({ servicesManager });

    expect(syncGroupService.addViewportToSyncGroup).not.toHaveBeenCalled();
    expect(viewportIdsOf(syncGroupService.removeViewportFromSyncGroup)).toEqual(['a', 'b']);
  });
});

import { PlanarViewport } from '@cornerstonejs/core';
import defaultWindowLevelPresets from '../components/WindowLevelActionMenu/defaultWindowLevelPresets';
import viewportCommands from './viewports';

jest.mock('../utils/CornerstoneViewportDownloadForm', () => jest.fn());
jest.mock('@ohif/i18n', () => ({}));

function scene() {
  const viewport = Object.assign(Object.create(PlanarViewport.prototype), {
    getDisplaySets: () => [{ displaySetId: 'ct' }, { displaySetId: 'pt' }],
    getSourceDisplaySetId: () => 'ct',
    getEffectiveDisplaySetAppearance: () => ({ opacity: 1 }),
    getVOILUTState: id => ({ VOILUTFunction: id === 'pt' ? 'LINEAR_EXACT' : 'LINEAR' }),
    setDisplaySetAppearance: jest.fn(),
    getSliceIndex: () => 6,
    getNumberOfSlices: () => 40,
    getCurrentImageIdIndex: () => 182,
    scroll: jest.fn(),
    canRenderOrientation: orientation => orientation === 'sagittal',
    setOrientation: jest.fn(),
    render: jest.fn(),
  });
  Object.defineProperty(viewport, 'id', { value: 'pane' });
  const setAssignments = jest.fn();
  const services = {
    displaySetService: {
      getDisplaySetByUID: id => ({ Modality: id.toUpperCase(), imageIds: [id] }),
    },
    customizationService: { getCustomization: () => defaultWindowLevelPresets },
    viewportGridService: {
      getActiveViewportId: () => 'pane',
      getAssignment: () => ({ viewportId: 'pane', source: 'ct' }),
      setAssignments,
    },
    cornerstoneViewportService: { getCornerstoneViewport: () => viewport },
  };
  const { actions } = viewportCommands({ servicesManager: { services } } as never);
  return { viewport, actions, setAssignments };
}

it('sets exact window level on the requested fusion layer and preserves zero opacity', () => {
  const { actions, viewport } = scene();
  const target = { viewportId: 'pane', displaySetInstanceUID: 'pt' };
  actions.setViewportWindowLevel({ ...target, windowWidth: 400, windowCenter: 40 });
  expect(viewport.setDisplaySetAppearance).toHaveBeenCalledWith('pt', {
    voiRange: { lower: -160, upper: 240 },
  });
  actions.setViewportColormap({ ...target, colormap: { name: 'hot' }, opacity: 0 });
  expect(viewport.setDisplaySetAppearance).toHaveBeenLastCalledWith('pt', {
    colormap: { name: 'hot' },
    opacity: 0,
  });
  expect(viewport.render).toHaveBeenCalledTimes(2);
});

it('does not let stale menus change the base layer', () => {
  const { actions, viewport } = scene();
  const target = { viewportId: 'pane', displaySetInstanceUID: 'removed' };
  actions.setViewportWindowLevel({ ...target, windowWidth: 400, windowCenter: 40 });
  actions.setViewportColormap({ ...target, colormap: { name: 'hot' }, opacity: 0.2 });
  expect(viewport.setDisplaySetAppearance).not.toHaveBeenCalled();
  expect(viewport.render).not.toHaveBeenCalled();
});

it('navigates a reconstructed plane by displayed slice, including negative indices', () => {
  const { actions, viewport } = scene();
  for (const imageIndex of [0, -1, 40, -41, NaN]) {
    actions.jumpToImage({ imageIndex, viewportId: 'pane', viewport: undefined });
  }
  expect(viewport.scroll.mock.calls).toEqual([[-6], [33]]);
});

it('checks orientation capability on the planar viewport', () => {
  const { actions, setAssignments } = scene();
  actions.setViewportOrientation({ viewportId: 'pane', orientation: 'coronal' });
  expect(setAssignments).not.toHaveBeenCalled();
  actions.setViewportOrientation({ viewportId: 'pane', orientation: 'sagittal' });
  expect(setAssignments).toHaveBeenCalledWith([
    { viewportId: 'pane', source: 'ct', view: { orientation: 'sagittal' } },
  ]);
});

it('does not apply SUV thresholds to an unscaled PET layer', () => {
  const { actions, viewport } = scene();
  actions.setWindowLevelPreset({
    presetName: 'pt-suv-3',
    presetIndex: 1,
    displaySetInstanceUID: 'pt',
  });
  expect(viewport.setDisplaySetAppearance).not.toHaveBeenCalled();
});

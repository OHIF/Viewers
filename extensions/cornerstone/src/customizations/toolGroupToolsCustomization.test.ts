import getToolGroupToolsCustomization from './toolGroupToolsCustomization';
import { setNextViewportsEnabled } from '../utils/nextViewports';

jest.mock('../initCornerstoneTools', () => ({
  toolNames: { OrientationController: 'OrientationControllerTool' },
}));
jest.mock('./segmentationToolbarCustomization', () => ({}));

const getEnabledCubeTools = () =>
  getToolGroupToolsCustomization({ commandsManager: {} })[
    'cornerstone.orientationControllerTools'
  ].enabled.map(({ toolName }) => toolName);

describe('cornerstone.orientationControllerTools', () => {
  afterEach(() => setNextViewportsEnabled(false));

  it('enables the orientation cube', () => {
    expect(getEnabledCubeTools()).toEqual(['OrientationControllerTool']);
  });

  it('has no tool with the next viewports, where the CS3D tool throws', () => {
    setNextViewportsEnabled(true);
    expect(getEnabledCubeTools()).toEqual([]);
  });
});

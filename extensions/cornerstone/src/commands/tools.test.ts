import { cancelActiveManipulations, context } from '@cornerstonejs/tools';
import getActiveViewportEnabledElement from '../utils/getActiveViewportEnabledElement';
import toolsCommands from './tools';

jest.mock('../utils/getActiveViewportEnabledElement', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('../utils/toggleSynchronization', () => ({ toggleSynchronization: jest.fn() }));
jest.mock('@cornerstonejs/tools', () => {
  const cancel = jest.fn();
  return {
    Enums: {},
    annotation: {},
    cancelActiveManipulations: jest.fn(),
    context: { forViewport: jest.fn(() => ({ cancel })) },
  };
});

const viewport = { id: 'a', element: document.createElement('div') };
const { actions } = toolsCommands({ servicesManager: { services: {} } } as never);
const cancel = context.forViewport(viewport as never).cancel as jest.Mock;

describe('cancelMeasurement', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (getActiveViewportEnabledElement as jest.Mock).mockReturnValue({ viewport });
  });

  it('cancels a drawing first, and leaves a running edit alone then', () => {
    (cancelActiveManipulations as jest.Mock).mockReturnValue('drawn');
    actions.cancelMeasurement();
    expect(cancelActiveManipulations).toHaveBeenCalledWith(viewport.element);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('cancels an edit that is still being calculated when nothing is drawn', () => {
    (cancelActiveManipulations as jest.Mock).mockReturnValue(undefined);
    actions.cancelMeasurement();
    expect(context.forViewport).toHaveBeenCalledWith(viewport);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('does nothing without an active viewport', () => {
    (getActiveViewportEnabledElement as jest.Mock).mockReturnValue(undefined);
    actions.cancelMeasurement();
    expect(cancelActiveManipulations).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });
});

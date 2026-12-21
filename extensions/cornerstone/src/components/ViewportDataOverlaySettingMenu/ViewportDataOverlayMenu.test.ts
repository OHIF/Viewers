import { createElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

let mockColorbarVisible = false;
const mockListeners = new Set<() => void>();

const setMockColorbarVisible = (next: boolean) => {
  mockColorbarVisible = next;
  mockListeners.forEach(listener => listener());
};

const mockToggleColorbar = jest.fn(() => {
  setMockColorbarVisible(!mockColorbarVisible);
});

const mockGetButton = jest.fn((id: string) =>
  id === 'AdvancedRenderingControls' || id === 'opacityMenu' ? { id } : undefined
);

jest.mock('@ohif/core', () => ({
  useSystem: () => ({
    commandsManager: { run: jest.fn(), runCommand: jest.fn() },
    servicesManager: {
      services: {
        hangingProtocolService: { getViewportsRequireUpdate: jest.fn(() => []) },
        toolbarService: { getButton: mockGetButton },
      },
    },
  }),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('@ohif/ui-next', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Switch } = require('../../../../../platform/ui-next/src/components/Switch/Switch');
  const Passthrough = ({ children }: { children?: React.ReactNode }) =>
    React.createElement('div', null, children);
  const Icon = () => React.createElement('span');

  return {
    Button: ({ children, onClick, disabled }: any) =>
      React.createElement('button', { type: 'button', onClick, disabled }, children),
    Icons: {
      Plus: Icon,
      LayerSegmentation: Icon,
      LayerForeground: Icon,
      LayerBackground: Icon,
      More: Icon,
    },
    DropdownMenu: Passthrough,
    DropdownMenuTrigger: Passthrough,
    DropdownMenuContent: Passthrough,
    DropdownMenuItem: Passthrough,
    Select: Passthrough,
    SelectContent: Passthrough,
    SelectItem: Passthrough,
    SelectTrigger: Passthrough,
    SelectValue: Passthrough,
    Switch,
  };
});

const mockDisplaySetsResult = {
  backgroundDisplaySet: { displaySetInstanceUID: 'bg-1', SeriesDescription: 'CT' },
  potentialOverlayDisplaySets: [],
  potentialForegroundDisplaySets: [],
  potentialBackgroundDisplaySets: [],
  overlayDisplaySets: [],
  foregroundDisplaySets: [{ displaySetInstanceUID: 'fg-1', label: 'PT' }],
};

jest.mock('../../hooks/useViewportDisplaySets', () => ({
  useViewportDisplaySets: () => mockDisplaySetsResult,
}));

jest.mock('../SelectItemWithModality', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../../hooks', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  return {
    useViewportRendering: () => {
      const [hasColorbar, setHasColorbar] = React.useState(() => mockColorbarVisible);

      React.useEffect(() => {
        const listener = () => setHasColorbar(mockColorbarVisible);
        mockListeners.add(listener);
        return () => {
          mockListeners.delete(listener);
        };
      }, []);

      return {
        hasColorbar,
        toggleColorbar: mockToggleColorbar,
      };
    },
  };
});

import ViewportDataOverlayMenu from './ViewportDataOverlayMenu';

describe('ViewportDataOverlayMenu threshold & opacity switch', () => {
  beforeEach(() => {
    mockColorbarVisible = false;
    mockListeners.clear();
    mockToggleColorbar.mockClear();
    mockGetButton.mockClear();
  });

  it('stays in sync with colorbar state across closing and reopening the menu', () => {
    const { unmount } = render(createElement(ViewportDataOverlayMenu, { viewportId: 'vp-1' }));

    const initialSwitch = screen.getByRole('switch', { name: /control threshold & opacity/i });
    expect(initialSwitch.getAttribute('aria-checked')).toBe('false');

    // Turn colorbar on via switch
    fireEvent.click(initialSwitch);
    expect(mockToggleColorbar).toHaveBeenCalledTimes(1);
    expect(mockColorbarVisible).toBe(true);
    expect(initialSwitch.getAttribute('aria-checked')).toBe('true');

    // Simulate closing and reopening the Data Overlay popover
    unmount();
    render(createElement(ViewportDataOverlayMenu, { viewportId: 'vp-1' }));

    const reopenedSwitch = screen.getByRole('switch', { name: /control threshold & opacity/i });
    expect(reopenedSwitch.getAttribute('aria-checked')).toBe('true');

    // Turn colorbar off after reopen — switch and colorbar stay aligned
    fireEvent.click(reopenedSwitch);
    expect(mockToggleColorbar).toHaveBeenCalledTimes(2);
    expect(mockColorbarVisible).toBe(false);
    expect(reopenedSwitch.getAttribute('aria-checked')).toBe('false');
  });

  it('toggles the colorbar once when clicking the label without desyncing state', () => {
    render(createElement(ViewportDataOverlayMenu, { viewportId: 'vp-1' }));

    const switchEl = screen.getByRole('switch', { name: /control threshold & opacity/i });
    const label = screen.getByText('Control threshold & opacity');

    fireEvent.click(label);
    expect(mockToggleColorbar).toHaveBeenCalledTimes(1);
    expect(mockColorbarVisible).toBe(true);
    expect(switchEl.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(label);
    expect(mockToggleColorbar).toHaveBeenCalledTimes(2);
    expect(mockColorbarVisible).toBe(false);
    expect(switchEl.getAttribute('aria-checked')).toBe('false');
  });

  it('reflects external colorbar state changes while the menu is open', () => {
    render(createElement(ViewportDataOverlayMenu, { viewportId: 'vp-1' }));

    const switchEl = screen.getByRole('switch', { name: /control threshold & opacity/i });
    expect(switchEl.getAttribute('aria-checked')).toBe('false');

    act(() => {
      setMockColorbarVisible(true);
    });
    expect(switchEl.getAttribute('aria-checked')).toBe('true');

    act(() => {
      setMockColorbarVisible(false);
    });
    expect(switchEl.getAttribute('aria-checked')).toBe('false');
  });
});

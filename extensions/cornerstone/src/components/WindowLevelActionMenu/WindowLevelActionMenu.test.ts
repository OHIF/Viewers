/**
 * The Color LUT and Modality Window Presets menus of a Cornerstone 6 planar pane
 * write to one image layer of the pane: the source, or a layer fused over it.
 * They open on the top layer, never write to a layer the pane no longer shows,
 * and a preview gives back the appearance the layer had before.
 *
 * `useViewportRendering` is replaced at its boundary by a scene of layers whose
 * appearance changes merge as Cornerstone's `setDisplaySetAppearance` does.
 */
import { createElement } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import colorbarCustomization from '../../customizations/colorbarCustomization';
import defaultWindowLevelPresets from './defaultWindowLevelPresets';

type Appearance = {
  voiRange?: { lower: number; upper: number };
  colormap?: Record<string, unknown>;
  opacity?: number;
};
type Layer = { displaySetInstanceUID: string; Modality: string };

const mockScene: {
  layers: Layer[];
  overrides: Record<string, Appearance>;
  writes: Array<{ displaySetId: string; change: Appearance }>;
} = { layers: [], overrides: {}, writes: [] };

jest.mock('../../hooks/useViewportRendering', () => ({
  useViewportRendering: (viewportId: string, options?: { displaySetInstanceUID?: string }) =>
    mockUseViewportRendering(options),
}));
jest.mock('@ohif/core', () => ({
  useSystem: () => ({ servicesManager: { services: {} }, commandsManager: {} }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
jest.mock('i18next', () => ({ t: (key: string) => key }));
jest.mock('@ohif/ui-next', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  const h = React.createElement;
  const TabsContext = React.createContext(null);
  const children = ({ children }) => h(React.Fragment, null, children);
  return {
    AllInOneMenu: {
      Menu: children,
      ItemPanel: children,
      DividerItem: () => null,
      SubMenu: ({ itemLabel, children }) => h('section', { 'aria-label': itemLabel }, children),
      Item: ({ label, onClick, onMouseEnter, onMouseLeave }) =>
        h('button', { role: 'menuitem', onClick, onMouseEnter, onMouseLeave }, label),
    },
    ScrollArea: children,
    Switch: ({ checked, onCheckedChange }) =>
      h('input', {
        type: 'checkbox',
        role: 'switch',
        checked,
        onChange: event => onCheckedChange(event.target.checked),
      }),
    Tabs: ({ value, onValueChange, children }) =>
      h(TabsContext.Provider, { value: { value, onValueChange } }, children),
    TabsList: ({ children }) => h('div', { role: 'tablist' }, children),
    TabsTrigger: ({ value, children }) => {
      const tabs = React.useContext(TabsContext);
      return h(
        'button',
        {
          role: 'tab',
          'aria-selected': tabs.value === value,
          onClick: () => tabs.onValueChange(value),
        },
        children
      );
    },
    Icons: { VolumeRendering: () => null, ByName: () => null },
  };
});

import { Colormap } from './Colormap';
import { WindowLevel } from './WindowLevel';
import { WindowLevelActionMenuContent } from './WindowLevelActionMenu';

/** Cornerstone's merge: a key given as undefined is removed, a colormap merges one level deep. */
function mockMerge(stored: Appearance, change: Appearance): Appearance {
  const next = { ...stored, ...change };
  if (stored.colormap && change.colormap) {
    next.colormap = { ...stored.colormap, ...change.colormap };
  }
  const drop = (value: object) =>
    Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
  if (next.colormap) {
    next.colormap = drop(next.colormap);
  }
  return drop(next);
}

/** The appearance calls of a Cornerstone planar viewport that shows the layers of the scene. */
const mockViewport = {
  getDisplaySetAppearance: (id: string) => ({ ...mockScene.overrides[id] }),
  getEffectiveDisplaySetAppearance: (id: string) =>
    mockScene.layers.some(layer => layer.displaySetInstanceUID === id)
      ? { opacity: 1, ...mockScene.overrides[id] }
      : undefined,
  setDisplaySetAppearance: (id: string, change: Appearance) => {
    mockScene.writes.push({ displaySetId: id, change });
    mockScene.overrides[id] = mockMerge(mockScene.overrides[id] ?? {}, change);
  },
  render: () => undefined,
};

function mockUseViewportRendering(options?: { displaySetInstanceUID?: string }) {
  const { layers } = mockScene;
  // The top layer, as the hook does when no layer is asked for.
  const active = options?.displaySetInstanceUID ?? layers.at(-1)?.displaySetInstanceUID;
  const write = (change: Appearance) => mockViewport.setDisplaySetAppearance(active, change);
  const allWindowLevelPresets = layers
    .filter(layer => defaultWindowLevelPresets[layer.Modality])
    .map(layer => ({
      displaySetInstanceUID: layer.displaySetInstanceUID,
      modality: layer.Modality,
      presets: defaultWindowLevelPresets[layer.Modality],
    }));
  return {
    activeDisplaySetInstanceUID: active,
    viewportDisplaySets: layers,
    is3DVolume: false,
    hasColorbar: false,
    toggleColorbar: () => undefined,
    viewport: mockViewport,
    colorbarProperties: colorbarCustomization['cornerstone.colorbar'],
    allWindowLevelPresets,
    windowLevelPresets:
      allWindowLevelPresets.find(entry => entry.displaySetInstanceUID === active)?.presets ?? [],
    volumeRenderingPresets: [],
    volumeRenderingQualityRange: { min: 1, max: 4, step: 1 },
    // As the setViewportColormap command: the opacity only when one is given.
    setColormap: ({ colormap, opacity }: Appearance) =>
      write({ colormap, ...(opacity != null && { opacity }) }),
    setVOIRange: voiRange => write({ voiRange }),
  };
}

const ct = { displaySetInstanceUID: 'ct', Modality: 'CT' };
const pt = { displaySetInstanceUID: 'pt', Modality: 'PT' };
const fusedPT = { colormap: { name: 'hsv', threshold: 0.3 }, opacity: 0.25 };

const tab = (name: string) => screen.getByRole('tab', { name });
const item = (name: string) => screen.getByRole('menuitem', { name });
const changes = () => mockScene.writes.map(({ displaySetId, change }) => [displaySetId, change]);

function scene(layers: Layer[], overrides: Record<string, Appearance> = {}) {
  mockScene.layers = layers;
  mockScene.overrides = JSON.parse(JSON.stringify(overrides));
  mockScene.writes = [];
}

function turnPreviewOn() {
  fireEvent.click(screen.getByRole('switch'));
  expect(screen.getByRole('switch')).toHaveProperty('checked', true);
}

describe('Color LUT', () => {
  it('lists the colormaps of the colorbar customization', () => {
    scene([ct]);
    render(createElement(Colormap, { viewportId: 'pane' }));

    const names = screen.getAllByRole('menuitem').map(button => button.textContent);
    expect(names).toEqual(colorbarCustomization['cornerstone.colorbar'].colormaps.map(c => c.Name));
    expect(names.slice(0, 2)).toEqual(['Grayscale', 'X Ray']);
  });

  it('opens on the PT over a CT and blends a color map of it at half opacity', () => {
    scene([ct, pt], { pt: fusedPT });
    render(createElement(Colormap, { viewportId: 'pane' }));

    expect(tab('PT').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(item('hot_iron'));
    fireEvent.click(item('Grayscale'));

    // Only the name: the threshold of the fused PT stays.
    expect(changes()).toEqual([
      ['pt', { colormap: { name: 'hot_iron' }, opacity: 0.5 }],
      ['pt', { colormap: { name: 'Grayscale' }, opacity: 1 }],
    ]);
    expect(mockScene.overrides.pt).toEqual({
      colormap: { name: 'Grayscale', threshold: 0.3 },
      opacity: 1,
    });
  });

  it('leaves the opacity of the source layer alone', () => {
    scene([ct, pt], { pt: fusedPT });
    render(createElement(Colormap, { viewportId: 'pane' }));

    fireEvent.click(tab('CT'));
    fireEvent.click(item('hot_iron'));

    expect(changes()).toEqual([['ct', { colormap: { name: 'hot_iron' } }]]);
  });

  it('writes to the new top layer after the pane stops showing the picked one', () => {
    scene([ct, pt]);
    const view = render(createElement(Colormap, { viewportId: 'pane' }));
    fireEvent.click(tab('CT'));

    scene([{ displaySetInstanceUID: 'mr', Modality: 'MR' }, pt]);
    view.rerender(createElement(Colormap, { viewportId: 'pane' }));
    expect(tab('PT').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(item('hot_iron'));

    expect(changes()).toEqual([['pt', { colormap: { name: 'hot_iron' }, opacity: 0.5 }]]);
  });

  it('gives back the colormap and opacity of the layer after a preview', () => {
    scene([ct, pt], { pt: fusedPT });
    render(createElement(Colormap, { viewportId: 'pane' }));
    turnPreviewOn();

    fireEvent.mouseEnter(item('hot_iron'));
    expect(mockScene.overrides.pt.colormap.name).toBe('hot_iron');
    // From one colormap to the next: one event leaves the first and enters the second.
    fireEvent.mouseOut(item('hot_iron'), { relatedTarget: item('red_hot') });
    expect(mockScene.overrides.pt.colormap.name).toBe('red_hot');
    fireEvent.mouseOut(item('red_hot'), { relatedTarget: document.body });

    expect(mockScene.overrides).toEqual({ pt: fusedPT });
  });

  it('removes the colormap and opacity that a preview gave a layer without them', () => {
    scene([ct, pt]);
    render(createElement(Colormap, { viewportId: 'pane' }));
    turnPreviewOn();

    fireEvent.mouseEnter(item('hot_iron'));
    fireEvent.mouseOut(item('hot_iron'), { relatedTarget: document.body });

    expect(mockScene.overrides).toEqual({ pt: {} });
  });

  it('gives a preview back to its own layer after the pane gets a new top layer', () => {
    scene([ct, pt], { pt: fusedPT });
    const view = render(createElement(Colormap, { viewportId: 'pane' }));
    turnPreviewOn();
    fireEvent.mouseEnter(item('hot_iron'));

    const map = { displaySetInstanceUID: 'map', Modality: 'OT' };
    mockScene.layers = [ct, pt, map];
    view.rerender(createElement(Colormap, { viewportId: 'pane' }));
    expect(tab('OT').getAttribute('aria-selected')).toBe('true');
    fireEvent.mouseOut(item('hot_iron'), { relatedTarget: document.body });

    expect(mockScene.overrides).toEqual({ pt: fusedPT });
  });

  it('gives a preview back when the menu closes over a colormap', () => {
    scene([ct, pt], { pt: fusedPT });
    const view = render(createElement(Colormap, { viewportId: 'pane' }));
    turnPreviewOn();
    fireEvent.mouseEnter(item('red_hot'));

    // Escape closes the menu with the pointer still on the colormap.
    view.unmount();

    expect(mockScene.overrides).toEqual({ pt: fusedPT });
  });

  it('keeps a colormap clicked during a preview', () => {
    scene([ct, pt], { pt: fusedPT });
    render(createElement(Colormap, { viewportId: 'pane' }));
    turnPreviewOn();

    fireEvent.mouseEnter(item('hot_iron'));
    fireEvent.click(item('hot_iron'));
    fireEvent.mouseOut(item('hot_iron'), { relatedTarget: document.body });

    expect(mockScene.overrides.pt).toEqual({
      colormap: { name: 'hot_iron', threshold: 0.3 },
      opacity: 0.5,
    });
  });
});

describe('Modality Window Presets', () => {
  it('opens on the PT over a CT and windows only the layer of the picked tab', () => {
    scene([ct, pt]);
    render(createElement(WindowLevel, { viewportId: 'pane' }));

    expect(tab('PT').getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByRole('menuitem')[0].textContent).toBe('Default');
    fireEvent.click(tab('CT'));
    fireEvent.click(item('Lung'));

    expect(changes()).toEqual([['ct', { voiRange: { lower: -1350, upper: 149 } }]]);
  });

  it('opens on the CT when the layer over it has no presets, and the menu offers them', () => {
    const dose = { displaySetInstanceUID: 'dose', Modality: 'RTDOSE' };
    scene([ct, dose]);
    render(createElement(WindowLevelActionMenuContent, { viewportId: 'pane' }));

    const presets = screen.getByRole('region', { name: 'Modality Window Presets' });
    // One layer with presets: no tabs.
    expect(within(presets).queryByRole('tab')).toBeNull();
    fireEvent.click(within(presets).getByRole('menuitem', { name: 'Bone' }));

    expect(changes()).toEqual([['ct', { voiRange: { lower: -770, upper: 1729 } }]]);
  });

  it('gives back the window of the image after a preview over a layer that followed it', () => {
    scene([ct]);
    render(createElement(WindowLevel, { viewportId: 'pane' }));
    turnPreviewOn();

    fireEvent.mouseEnter(item('Lung'));
    fireEvent.mouseOut(item('Lung'), { relatedTarget: item('Bone') });
    expect(mockScene.overrides.ct.voiRange).toEqual({ lower: -770, upper: 1729 });
    fireEvent.mouseOut(item('Bone'), { relatedTarget: document.body });

    // No override: the window follows the image on display again.
    expect(mockScene.overrides).toEqual({ ct: {} });
  });

  it('gives back a window that the reader set before the preview', () => {
    const window = { lower: -100, upper: 300 };
    scene([ct], { ct: { voiRange: window } });
    render(createElement(WindowLevel, { viewportId: 'pane' }));
    turnPreviewOn();

    fireEvent.mouseEnter(item('Brain'));
    fireEvent.mouseOut(item('Brain'), { relatedTarget: document.body });
    expect(mockScene.overrides.ct).toEqual({ voiRange: window });

    // A click ends the preview and keeps the preset, also when the menu closes.
    const clicked = { voiRange: { lower: 0, upper: 79 } };
    fireEvent.mouseEnter(item('Brain'));
    fireEvent.click(item('Brain'));
    fireEvent.mouseOut(item('Brain'), { relatedTarget: document.body });
    expect(mockScene.overrides.ct).toEqual(clicked);
  });

  it('gives a preview back when the menu closes over a preset, and not a clicked one', () => {
    scene([ct]);
    const first = render(createElement(WindowLevel, { viewportId: 'pane' }));
    turnPreviewOn();
    fireEvent.mouseEnter(item('Lung'));
    first.unmount();
    expect(mockScene.overrides).toEqual({ ct: {} });

    const second = render(createElement(WindowLevel, { viewportId: 'pane' }));
    turnPreviewOn();
    fireEvent.mouseEnter(item('Lung'));
    fireEvent.click(item('Lung'));
    second.unmount();
    expect(mockScene.overrides).toEqual({ ct: { voiRange: { lower: -1350, upper: 149 } } });
  });
});

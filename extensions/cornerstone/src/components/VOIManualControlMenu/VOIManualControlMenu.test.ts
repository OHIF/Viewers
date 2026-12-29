/**
 * The advanced window menu of a Cornerstone 6 planar pane opens on the top
 * layer, writes only to a layer that the pane shows, and its sliders cover the
 * values that Cornerstone draws the layer from, in steps that fit them.
 *
 * `useViewportRendering` is replaced at its boundary by a scene of layers.
 */
import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { utilities } from '@cornerstonejs/core';

type Range = { lower: number; upper: number };
type Layer = { displaySetInstanceUID: string; Modality: string; SeriesDescription?: string };
type NumericProps = {
  mode: string;
  min: number;
  max: number;
  step: number;
  value?: number;
  values?: [number, number];
  onChange: (value: number | [number, number]) => void;
};

const mockScene: {
  layers: Layer[];
  scalarRanges: Record<string, [number, number]>;
  windows: Record<string, Range>;
  writes: Array<[string, object]>;
} = { layers: [], scalarRanges: {}, windows: {}, writes: [] };
const mockNumeric: NumericProps[] = [];

jest.mock('../../hooks/useViewportRendering', () => ({
  useViewportRendering: (viewportId: string, options?: { displaySetInstanceUID?: string }) =>
    mockUseViewportRendering(options),
}));
jest.mock('@ohif/ui-next', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react');
  const h = React.createElement;
  const SelectContext = React.createContext(null);
  const children = ({ children }) => h(React.Fragment, null, children);
  return {
    Tabs: children,
    TabsList: children,
    TabsTrigger: children,
    TabsContent: children,
    Numeric: {
      Container: props => {
        mockNumeric.push(props);
        return h('div', null, props.children);
      },
      DoubleRange: () => null,
      SingleRange: () => null,
      Label: children,
    },
    Select: ({ value, onValueChange, children }) =>
      h(SelectContext.Provider, { value: { value, onValueChange } }, children),
    SelectTrigger: ({ children }) => h('div', { role: 'combobox' }, children),
    SelectValue: children,
    SelectContent: ({ children }) => h('div', { role: 'listbox' }, children),
    SelectItem: ({ value, children }) => {
      const select = React.useContext(SelectContext);
      return h(
        'button',
        {
          role: 'option',
          'aria-selected': select.value === value,
          onClick: () => select.onValueChange(value),
        },
        children
      );
    },
  };
});

import VOIManualControlMenu, { getSliderBounds, getSliderStep } from './VOIManualControlMenu';

function mockUseViewportRendering(options?: { displaySetInstanceUID?: string }) {
  const { layers } = mockScene;
  // The top layer, as the hook does when no layer is asked for.
  const active = options?.displaySetInstanceUID ?? layers.at(-1)?.displaySetInstanceUID;
  const voiRange = mockScene.windows[active];
  const scalarRange = mockScene.scalarRanges[active];
  return {
    activeDisplaySetInstanceUID: active,
    viewportDisplaySets: layers,
    voiRange,
    windowLevel: voiRange
      ? utilities.windowLevel.toWindowLevel(voiRange.lower, voiRange.upper)
      : { windowWidth: null, windowCenter: null },
    pixelValueRange: scalarRange
      ? { min: scalarRange[0], max: scalarRange[1] }
      : { min: 0, max: 255 },
    setVOIRange: (range: Range) => mockScene.writes.push([active, { voiRange: range }]),
    setWindowLevel: (windowLevel: object) => mockScene.writes.push([active, windowLevel]),
  };
}

const ct = { displaySetInstanceUID: 'ct', Modality: 'CT', SeriesDescription: 'CT WB' };
const pt = { displaySetInstanceUID: 'pt', Modality: 'PT', SeriesDescription: ' PET AC ' };

/** The sliders of the last render: the min/max range, then W, then L. */
function sliders() {
  const [range, width, level] = mockNumeric.slice(-3);
  return { range, width, level };
}

beforeEach(() => {
  mockNumeric.length = 0;
  mockScene.layers = [ct, pt];
  mockScene.scalarRanges = { ct: [-1024, 3071], pt: [0, 12.5] };
  mockScene.windows = { ct: { lower: -160, upper: 239 }, pt: { lower: 0, upper: 5 } };
  mockScene.writes = [];
});

describe('slider bounds', () => {
  it('steps by 1 over CT numbers and by a hundredth of a small range', () => {
    expect(getSliderStep(4095)).toBe(1);
    expect(getSliderStep(100)).toBe(1);
    expect(getSliderStep(12.5)).toBe(0.1);
    expect(getSliderStep(5)).toBe(0.01);
    expect(getSliderStep(0)).toBe(1);
  });

  it('covers the values of the layer, and a window that reaches past them', () => {
    const window = { windowWidth: 400, windowCenter: 40 };
    expect(getSliderBounds({ min: -1024, max: 3071 }, { lower: -160, upper: 239 }, window)).toEqual(
      { min: -1024, max: 3071, step: 1, width: { min: 1, max: 4095 } }
    );
    expect(
      getSliderBounds(
        { min: 0, max: 12.5 },
        { lower: -2, upper: 20 },
        { windowWidth: 22, windowCenter: 9 }
      )
    ).toEqual({ min: -2, max: 20, step: 0.1, width: { min: 0.1, max: 22 } });
  });
});

describe('VOIManualControlMenu', () => {
  it('opens on the PT over a CT, with sliders over the values of the PT', () => {
    render(createElement(VOIManualControlMenu, { viewportId: 'pane' }));

    expect(screen.getByRole('combobox').textContent).toBe('PET AC');
    expect(screen.getByRole('option', { name: 'PET AC' }).getAttribute('aria-selected')).toBe(
      'true'
    );
    const { range, width, level } = sliders();
    expect(range).toMatchObject({
      mode: 'doubleRange',
      min: 0,
      max: 12.5,
      step: 0.1,
      values: [0, 5],
    });
    expect(width).toMatchObject({ min: 0.1, max: 12.5, step: 0.1 });
    expect(level).toMatchObject({ min: 0, max: 12.5, step: 0.1 });

    range.onChange([1, 4]);
    // No window of width 0.
    range.onChange([2, 2]);
    width.onChange(0);
    width.onChange(3);

    expect(mockScene.writes).toEqual([
      ['pt', { voiRange: { lower: 1, upper: 4 } }],
      ['pt', { windowWidth: 3, windowCenter: level.value }],
    ]);
  });

  it('writes to the picked CT, then to the top layer once the pane no longer shows the CT', () => {
    const view = render(createElement(VOIManualControlMenu, { viewportId: 'pane' }));

    fireEvent.click(screen.getByRole('option', { name: 'CT WB' }));
    expect(sliders().range).toMatchObject({ min: -1024, max: 3071, step: 1 });
    sliders().range.onChange([-100, 300]);

    mockScene.layers = [{ displaySetInstanceUID: 'mr', Modality: 'MR' }, pt];
    view.rerender(createElement(VOIManualControlMenu, { viewportId: 'pane' }));
    sliders().range.onChange([1, 4]);

    expect(mockScene.writes).toEqual([
      ['ct', { voiRange: { lower: -100, upper: 300 } }],
      ['pt', { voiRange: { lower: 1, upper: 4 } }],
    ]);
  });

  it('names a layer without a series description by its modality', () => {
    mockScene.layers = [{ ...ct, SeriesDescription: '' }, pt];
    render(createElement(VOIManualControlMenu, { viewportId: 'pane' }));

    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
      'CT',
      'PET AC',
    ]);
  });
});

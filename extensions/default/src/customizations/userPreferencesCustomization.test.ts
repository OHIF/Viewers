import { createElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { HotkeysManager, hotkeys } from '@ohif/core';
import i18n from '@ohif/i18n';
import customization from './userPreferencesCustomization';

let mockSystem;

jest.mock('@ohif/core', () => ({
  ...jest.requireActual('@ohif/core'),
  useSystem: () => mockSystem,
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { exists: () => false, language: 'en-US' },
  }),
}));
jest.mock('@ohif/i18n', () => ({
  __esModule: true,
  default: {
    availableLanguages: [{ value: 'en-US' }, { value: 'fr' }],
    defaultLanguage: { value: 'en-US' },
    currentLanguage: () => ({ value: 'en-US' }),
    changeLanguage: jest.fn(),
  },
}));
// The real hotkey fields, with native controls for the footer and the menus.
jest.mock('@ohif/ui-next', () => {
  const { Children, createElement: h } = require('react');
  const Pass = ({ children }) => h('div', null, children);
  const Button = ({ children, onClick }) => h('button', { onClick }, children);
  const SelectTrigger = () => null;
  return {
    UserPreferencesModal: jest.requireActual(
      '@ohif/ui-next/src/components/OHIFModals/UserPreferencesModal'
    ).UserPreferencesModal,
    FooterAction: Object.assign(Pass, {
      Left: Pass,
      Right: Pass,
      Auxiliary: Button,
      Primary: Button,
      Secondary: Button,
    }),
    Select: ({ children, value, defaultValue, onValueChange }) => {
      const parts = Children.toArray(children);
      return h(
        'select',
        {
          'aria-label': parts.find(part => part.type === SelectTrigger).props['aria-label'],
          value,
          defaultValue,
          onChange: event => onValueChange(event.target.value),
        },
        parts.filter(part => part.type !== SelectTrigger)
      );
    },
    SelectTrigger,
    SelectValue: () => null,
    SelectContent: ({ children }) => children,
    SelectItem: ({ value }) => h('option', { value }, value),
  };
});

const right = { commandName: 'rotateViewportCW' };
const left = { commandName: 'rotateViewportCCW' };
const stored = () => JSON.parse(localStorage.getItem('user-preferred-keys') || '{}');
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const shown = () => [field('Rotate Right').value, field('Rotate Left').value];

function open(services = {}) {
  const hotkeysManager = new HotkeysManager({ runCommand: jest.fn() } as never, {} as never);
  mockSystem = { hotkeysManager, servicesManager: { services } };
  const hide = jest.fn();
  render(createElement(customization['ohif.userPreferencesModal'], { hide }));
  return { hotkeysManager, hide };
}

function record(label: string, key: string) {
  const keyCode = key.toUpperCase().charCodeAt(0);
  fireEvent.focus(field(label));
  fireEvent.keyDown(field(label), { key, keyCode, which: keyCode });
  fireEvent.keyUp(field(label), { key, keyCode, which: keyCode });
  act(() => jest.runOnlyPendingTimers());
  fireEvent.blur(field(label));
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  hotkeys.reset();
  localStorage.clear();
});

it('shows the stored keys outside a mode, and changes and binds nothing by itself', () => {
  const user = new HotkeysManager({} as never, {} as never);
  user.setUserHotkeys([
    { ...right, keys: 'l' },
    { ...left, keys: 'r' },
  ]);
  const before = stored();
  const bind = jest.spyOn(hotkeys, 'bind');

  const { hotkeysManager, hide } = open();
  expect(shown()).toEqual(['L', 'R']);
  click('Save');
  expect(hide).toHaveBeenCalled();
  expect(stored()).toEqual(before);

  click('Reset to defaults');
  expect(shown()).toEqual(['R', 'L']);
  expect(stored()).toEqual({});
  expect(hotkeysManager.hotkeyDefinitions).toEqual({});
  expect(bind).not.toHaveBeenCalled();
  bind.mockRestore();
});

it('drops the edits on cancel, and stores only the edited commands on save', () => {
  const { hotkeysManager } = open();
  record('Rotate Right', 'y');
  expect(shown()).toEqual(['Y', 'L']);
  click('Cancel');
  expect(stored()).toEqual({});
  click('Save');
  expect(stored()).toEqual({ [hotkeysManager.generateHash(right)]: 'y' });
});

it('stores the hotkeys and the crosshair key before a new language reloads the page', () => {
  const toolGroupService = {
    getToolBindings: () => [{ mouseButton: 1, modifierKey: 16 }],
    setToolBindings: jest.fn(),
    applyToolBindings: jest.fn(),
    persistToolBindings: jest.fn(),
  };
  open({ toolGroupService });
  let atReload;
  (i18n.changeLanguage as jest.Mock).mockImplementation(() => {
    atReload = [Object.values(stored()), toolGroupService.persistToolBindings.mock.calls];
  });
  // jsdom reports that it cannot reload.
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

  record('Rotate Right', 'y');
  fireEvent.change(screen.getByLabelText('CrosshairsModifier'), { target: { value: '17' } });
  fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'fr' } });
  click('Save');
  expect(i18n.changeLanguage).toHaveBeenCalledWith('fr');
  expect(atReload).toEqual([['y'], [['mpr', 'Crosshairs', [{ mouseButton: 1, modifierKey: 17 }]]]]);
  error.mockRestore();
});

import hotkeys from '../utils/hotkeys';
import HotkeysManager from './HotkeysManager';

const right = { commandName: 'rotateRight', context: 'VIEWER', label: 'Right', keys: ['r'] };
const left = { commandName: 'rotateLeft', context: 'VIEWER', label: 'Left', keys: ['l'] };

/** The manager over the real key library, with the commands that the typed keys ran. */
function setup() {
  const runCommand = jest.fn();
  const manager = new HotkeysManager({ runCommand } as never, { services: {} } as never);
  const type = (keys: string) => {
    runCommand.mockClear();
    for (const key of keys) {
      const which = key.charCodeAt(0);
      document.body.dispatchEvent(
        new KeyboardEvent('keypress', { key, charCode: which, which, bubbles: true })
      );
    }
    return runCommand.mock.calls.map(([name, , context]) => `${context}:${name}`);
  };
  return { manager, type };
}

const stored = () => JSON.parse(localStorage.getItem('user-preferred-keys') || '{}');

afterEach(() => {
  hotkeys.reset();
  localStorage.clear();
});

it.each(['setUserHotkeys', 'setHotkeys'] as const)(
  '%s swaps two keys at once, for this mode and the next',
  save => {
    const { manager, type } = setup();
    manager.setDefaultHotKeys([right, left]);
    manager[save]([
      { ...right, keys: 'l' },
      { ...left, keys: 'r' },
    ]);
    expect(type('lr')).toEqual(['VIEWER:rotateRight', 'VIEWER:rotateLeft']);

    manager.destroy();
    expect(type('lr')).toEqual([]);
    manager.setDefaultHotKeys([right, left]);
    expect(type('lr')).toEqual(['VIEWER:rotateRight', 'VIEWER:rotateLeft']);
  }
);

it('gives a key that two commands shared to the one that still has it', () => {
  const { manager, type } = setup();
  manager.setDefaultHotKeys([{ ...right, keys: 'l' }, left]);
  expect(type('l')).toEqual(['VIEWER:rotateLeft']);
  manager.setUserHotkeys([{ ...left, keys: 'x' }]);
  expect(type('lx')).toEqual(['VIEWER:rotateRight', 'VIEWER:rotateLeft']);
});

it('stores keys outside a mode without binding them, and the next mode applies them', () => {
  const { manager, type } = setup();
  manager.setUserHotkeys([{ ...right, keys: 'x' }]);
  expect(type('rx')).toEqual([]);
  expect(manager.hotkeyDefinitions).toEqual({});
  manager.setDefaultHotKeys([right, left]);
  expect(type('rxl')).toEqual(['VIEWER:rotateRight', 'VIEWER:rotateLeft']);
});

it('does not store the keys of a mode as a choice of the user', () => {
  const { manager, type } = setup();
  // A mode appends a definition to give a command of the shared list its own key.
  manager.setDefaultHotKeys([right, left, { ...right, keys: ['q'] }]);
  expect(type('rq')).toEqual(['VIEWER:rotateRight']);
  expect(stored()).toEqual({});
  manager.destroy();
  manager.setDefaultHotKeys([right, left]);
  expect(type('rq')).toEqual(['VIEWER:rotateRight']);
});

it('keeps a command that the user left without a key unbound', () => {
  const { manager, type } = setup();
  manager.setDefaultHotKeys([right, left]);
  manager.setUserHotkeys([{ ...right, keys: '' }]);
  expect(type('rl')).toEqual(['VIEWER:rotateLeft']);
  manager.destroy();
  manager.setDefaultHotKeys([right, left]);
  expect(type('rl')).toEqual(['VIEWER:rotateLeft']);
});

it('returns every mode to its own keys after a reset', () => {
  const { manager, type } = setup();
  manager.setDefaultHotKeys([right, left]);
  manager.setUserHotkeys([
    { ...right, keys: 'l' },
    { ...left, keys: 'r' },
  ]);
  manager.restoreDefaultBindings();
  expect(type('rl')).toEqual(['VIEWER:rotateRight', 'VIEWER:rotateLeft']);
  expect(stored()).toEqual({});

  // The worklist resets the stored keys, and still binds nothing.
  manager.destroy();
  manager.setUserHotkeys([{ ...right, keys: 'x' }]);
  manager.restoreDefaultBindings([right, left]);
  expect(type('rxl')).toEqual([]);
  manager.setDefaultHotKeys([{ ...right, keys: ['q'] }, left]);
  expect(type('rxql')).toEqual(['VIEWER:rotateRight', 'VIEWER:rotateLeft']);
});

it('binds only the commands whose keys changed', () => {
  const { manager } = setup();
  manager.setDefaultHotKeys([right, left]);
  const bind = jest.spyOn(hotkeys, 'bind');
  manager.setHotkeys([
    { ...right, keys: [...right.keys] },
    { ...left, keys: 'x' },
  ]);
  expect(bind.mock.calls.map(([keys]) => keys)).toEqual(['x']);
  expect(Object.values(stored())).toEqual(['x']);
  bind.mockRestore();
});

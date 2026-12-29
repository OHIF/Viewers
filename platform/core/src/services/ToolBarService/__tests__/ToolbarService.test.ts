import type { ButtonProps } from '../types';
import ToolbarService from '../ToolbarService';
import { PubSubService } from '../../_shared/pubSubServiceInterface';

const CustomOptions = (_props: { viewportId?: string }) => null;

const BUTTON_UI_TYPE = 'ohif.radioGroup';

function createService(services = {}) {
  const commandsManager = { run: jest.fn() };
  const extensionManager = {
    getModulesByType: (type: string) =>
      type === 'toolbarModule'
        ? [
            {
              module: [
                { name: BUTTON_UI_TYPE, defaultComponent: () => null },
                { name: 'custom.Options', defaultComponent: CustomOptions },
              ],
            },
          ]
        : [],
  };
  const servicesManager = { services };

  return {
    commandsManager,
    service: new ToolbarService(
      commandsManager as never,
      extensionManager as never,
      servicesManager as never
    ),
  };
}

/** A single-button section whose one option the service will wrap. */
function addButtonWithOption(service, option) {
  service.register([
    {
      id: 'brush',
      uiType: BUTTON_UI_TYPE,
      props: { id: 'brush', options: [option] },
    },
  ]);
  service.updateSection('primary', ['brush']);
}

function firstOption({ options }: ButtonProps) {
  if (!Array.isArray(options)) {
    throw new Error('Expected an array of toolbar options');
  }
  return options[0];
}

function currentOption(service) {
  return service.getButtonSection('primary')[0].componentProps.options[0];
}

/**
 * A nested button whose child carries the option. The child id is deliberately
 * not registered as a top-level button, which is how the segmentation toolbox
 * is built — `getButtonProps(item.id)` finds nothing for it.
 */
function addNestedButtonWithOption(service, option) {
  service.register([
    {
      id: 'toolbox',
      uiType: BUTTON_UI_TYPE,
      props: {
        id: 'toolbox',
        items: [{ id: 'brush', options: [option] }],
      },
    },
  ]);
  service.updateSection('primary', ['toolbox']);
}

function currentNestedOption(service) {
  return service.getButtonSection('primary')[0].componentProps.items[0].options[0];
}

describe('ToolbarService option enhancement', () => {
  it('writes onChange values to the live option after repeated refreshes', () => {
    const { service } = createService();
    addButtonWithOption(service, { id: 'radius', value: 5, commands: [] });

    // A stale wrapper from an earlier refresh must also write to the live option.
    const stale = currentOption(service);
    currentOption(service);
    currentOption(service);
    stale.onChange(42);

    expect(firstOption(service.getButtonProps('brush')).value).toBe(42);
    expect(currentOption(service).value).toBe(42);
  });

  it('keeps live values an evaluate function wrote onto the button props', () => {
    const { service } = createService();
    addButtonWithOption(service, { id: 'radius', value: 25, commands: [] });

    currentOption(service);
    // Evaluate functions run before the options are wrapped and write live tool
    // state onto whatever option object is on the button props at that moment
    // (see evaluate.cornerstone.segmentation.synchronizeDrawingRadius). The next
    // wrap has to carry that value through, not reset it to the definition's.
    firstOption(service.getButtonProps('brush')).value = 19;

    expect(currentOption(service).value).toBe(19);
  });

  it('keeps live values on nested buttons too', () => {
    const { service } = createService();
    addNestedButtonWithOption(service, { id: 'radius', value: 25, commands: [] });

    currentNestedOption(service);
    firstOption(service.getButtonProps('toolbox').items[0]).value = 19;

    expect(currentNestedOption(service).value).toBe(19);
  });

  it('still runs the option commands and broadcasts the state change', () => {
    const { service, commandsManager } = createService();
    const option = { id: 'radius', value: 5, commands: ['setBrushSize'] };
    addButtonWithOption(service, option);

    const onStateModified = jest.fn();
    service.subscribe(service.EVENTS.TOOL_BAR_STATE_MODIFIED, onStateModified);

    currentOption(service).onChange(9);

    expect(commandsManager.run).toHaveBeenCalledWith(
      'setBrushSize',
      expect.objectContaining({ value: 9, id: 'radius' })
    );
    expect(onStateModified).toHaveBeenCalled();
  });

  it('runs the option commands of a nested button that is not registered on its own', () => {
    const { service, commandsManager } = createService();
    addNestedButtonWithOption(service, { id: 'radius', value: 5, commands: ['setBrushSize'] });

    currentNestedOption(service).onChange(9);

    expect(firstOption(service.getButtonProps('toolbox').items[0]).value).toBe(9);
    expect(commandsManager.run).toHaveBeenCalledWith(
      'setBrushSize',
      expect.objectContaining({ value: 9, id: 'radius' })
    );
  });
});

it('keeps a registered options component with props intact on every refresh', () => {
  const { service } = createService();
  service.register([
    { id: 'custom', uiType: BUTTON_UI_TYPE, props: { options: 'custom.Options' } },
  ]);
  service.updateSection('primary', ['custom']);
  for (let i = 0; i < 2; i++) {
    const button = service.getButtonSection('primary')[0];
    expect(button.componentProps.options).toBe(CustomOptions);
  }
});

describe('toolbar event lifetime', () => {
  function setup() {
    const grid = Object.assign(
      new PubSubService({
        ACTIVE_VIEWPORT_ID_CHANGED: 'active',
        VIEWPORTS_READY: 'ready',
      }),
      { getActiveViewportId: () => 'selected' }
    );
    const { service, commandsManager } = createService({ viewportGridService: grid });
    return { service, commandsManager, grid };
  }

  it('uses the current definitions once after replacement, removal and mode switches', () => {
    const { service, commandsManager, grid } = setup();
    const button = (id: string, command: string) => ({
      id,
      uiType: BUTTON_UI_TYPE,
      props: { listeners: { active: command } },
    });
    const emit = () => grid._broadcastEvent('active', { viewportId: 'clicked' });
    service.onModeEnter();
    service.register([button('old', 'stale')]);
    service.register([button('old', 'current')], true);
    service.register([button('alias', 'current')]);
    emit();
    expect(commandsManager.run.mock.calls).toEqual([['current', { viewportId: 'clicked' }]]);
    service.removeButton('old');
    service.removeButton('alias');
    emit();
    service.register([
      {
        id: 'group',
        uiType: BUTTON_UI_TYPE,
        props: { buttonSection: true, items: [{ listeners: { ready: 'nested' } }] },
      },
    ]);
    grid._broadcastEvent('ready', {});
    expect(commandsManager.run).toHaveBeenLastCalledWith('nested', { viewportId: 'selected' });
    service.onModeExit();
    grid._broadcastEvent('ready', {});
    service.onModeEnter();
    grid._broadcastEvent('ready', {});
    expect(commandsManager.run).toHaveBeenCalledTimes(2);
    service.register([button('again', 'current')]);
    emit();
    expect(commandsManager.run).toHaveBeenCalledTimes(3);
  });

  it('listens to toolbar refresh events only once per session and detaches on exit', () => {
    const { service } = setup();
    const source = new PubSubService({ UPDATED: 'updated' });
    const target = new EventTarget();
    const update = jest
      .spyOn(service, 'refreshToolbarState')
      .mockImplementation(() => service.state);
    const fire = () => {
      source._broadcastEvent('updated', {});
      target.dispatchEvent(new Event('changed'));
    };
    service.registerEventForToolbarUpdate(source, ['updated']);
    service.registerEventForToolbarUpdate(target, ['changed']);
    fire();
    expect(update).not.toHaveBeenCalled();
    for (let session = 1; session <= 2; session++) {
      service.onModeEnter();
      service.registerEventForToolbarUpdate(source, ['updated']);
      fire();
      service.onModeExit();
      fire();
      expect(update).toHaveBeenCalledTimes(2 * session);
      expect(update).toHaveBeenLastCalledWith({ viewportId: 'selected' });
    }
  });
});

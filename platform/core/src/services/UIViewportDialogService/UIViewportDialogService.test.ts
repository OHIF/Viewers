import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import UIViewportDialogService from './UIViewportDialogService';
import type { ViewportDialogAction } from './types';
import ViewportDialogProvider, {
  useViewportDialog,
} from '../../../../ui-next/src/contextProviders/ViewportDialogProvider';

const enter = { key: 'Enter' } as React.KeyboardEvent;

const trackActions: ViewportDialogAction[] = [
  { type: 'cancel', text: 'No', value: 0 },
  { type: 'primary', text: 'Yes', value: 3 },
];

/** The measurement tracking prompt: Enter accepts, a click outside cancels. */
function showTrackPrompt(service: UIViewportDialogService, viewportId: string) {
  const answers: unknown[] = [];
  const onSubmit = jest.fn((value: unknown) => {
    service.hide();
    answers.push(value);
  });
  const onOutsideClick = jest.fn(() => {
    service.hide();
    answers.push(0);
  });
  service.show({
    viewportId,
    type: 'info',
    message: 'Track measurements for this series?',
    actions: trackActions,
    onSubmit,
    onOutsideClick,
    onKeyPress: event => {
      if (event.key === 'Enter') {
        onSubmit(3);
      }
    },
  });
  return { answers, onSubmit, onOutsideClick, prompt: service.getState() };
}

describe('UIViewportDialogService', () => {
  let service: UIViewportDialogService;

  beforeEach(() => {
    service = new UIViewportDialogService();
  });

  it('answers through the shown prompt, which may hide itself first', () => {
    const { answers, prompt } = showTrackPrompt(service, 'default');
    prompt.onKeyPress(enter);
    expect(answers).toEqual([3]);
    expect(service.getState()).toBeNull();
  });

  it('replaces every option of the earlier prompt, so none of its handlers or actions remain', () => {
    const earlier = showTrackPrompt(service, 'default');
    const discard = jest.fn();
    service.show({
      viewportId: 'default',
      type: 'warning',
      message: 'Discard?',
      onSubmit: discard,
    });
    expect(service.getState()).toEqual({
      viewportId: 'default',
      id: undefined,
      type: 'warning',
      message: 'Discard?',
      actions: undefined,
      onSubmit: expect.any(Function),
      onOutsideClick: undefined,
      onKeyPress: undefined,
    });
    earlier.prompt.onKeyPress(enter);
    earlier.prompt.onSubmit(3);
    earlier.prompt.onOutsideClick();
    expect(earlier.onSubmit).not.toHaveBeenCalled();
    expect(earlier.onOutsideClick).not.toHaveBeenCalled();
    expect(service.getState().message).toBe('Discard?');
    service.getState().onSubmit(1);
    expect(discard).toHaveBeenCalledWith(1);
  });

  it('clears the prompt on mode exit without answering it, and a pane of the next mode with the same id never reaches its handlers', () => {
    const notify = jest.fn();
    service.subscribeToState(notify);
    const exited = showTrackPrompt(service, 'default');
    service.onModeExit();
    expect(service.getState()).toBeNull();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(exited.onSubmit).not.toHaveBeenCalled();
    expect(exited.onOutsideClick).not.toHaveBeenCalled();

    const next = showTrackPrompt(service, 'default');
    exited.prompt.onKeyPress(enter);
    exited.prompt.onOutsideClick();
    expect(exited.onSubmit).not.toHaveBeenCalled();
    expect(exited.onOutsideClick).not.toHaveBeenCalled();
    expect(service.getState()).toBe(next.prompt);
    expect(next.answers).toEqual([]);
  });

  it('does not let a replaced prompt hide the prompt of another pane', () => {
    const left = showTrackPrompt(service, 'left');
    const right = showTrackPrompt(service, 'right');
    left.prompt.onOutsideClick();
    left.prompt.onKeyPress(enter);
    expect(left.answers).toEqual([]);
    expect(service.getState()).toBe(right.prompt);
  });

  it('keeps prompts per service and its methods work as kept references', () => {
    const other = new UIViewportDialogService();
    const { show, hide, getState } = service;
    show({ viewportId: 'a', message: 'Here' });
    expect(getState().viewportId).toBe('a');
    expect(other.getState()).toBeNull();
    hide();
    expect(service.getState()).toBeNull();
    expect(service.show).toBe(show);
  });

  it('notifies each state subscription until it alone is removed, also after reset()', () => {
    const notify = jest.fn();
    const unsubscribeFirst = service.subscribeToState(notify);
    service.subscribeToState(notify);
    unsubscribeFirst();
    unsubscribeFirst();
    service.reset();
    service.show({ viewportId: 'a', message: 'Here' });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('lets another renderer follow the prompt, and a stale release keeps the newer renderer', () => {
    const first = { show: jest.fn(), hide: jest.fn() };
    const second = { show: jest.fn(), hide: jest.fn() };
    const releaseFirst = service.setServiceImplementation(first);
    const releaseSecond = service.setServiceImplementation(second);
    releaseFirst();
    service.show({ viewportId: 'a', message: 'Here' });
    expect(first.show).not.toHaveBeenCalled();
    expect(second.show).toHaveBeenCalledWith(service.getState());
    service.onModeExit();
    expect(second.hide).toHaveBeenCalledTimes(1);
    releaseSecond();
    service.show({ viewportId: 'a', message: 'Again' });
    expect(second.show).toHaveBeenCalledTimes(1);
    expect(service.getState().message).toBe('Again');
  });
});

/** Shows the provider's prompt the way OHIFCornerstoneViewport does. */
function Pane({ viewportId }: { viewportId: string }) {
  const [state] = useViewportDialog();
  if (state.viewportId !== viewportId) {
    return null;
  }
  return React.createElement(
    'div',
    { role: 'alertdialog', tabIndex: 0, onKeyDown: state.onKeyPress },
    String(state.message)
  );
}

describe('ViewportDialogProvider', () => {
  it('shows the prompt in its pane only, and not in the pane of the next mode that reuses the id', () => {
    const service = new UIViewportDialogService();
    const tree = (pane: string) =>
      React.createElement(ViewportDialogProvider, {
        service,
        children: [
          React.createElement(Pane, { key: pane, viewportId: 'default' }),
          React.createElement(Pane, { key: 'other', viewportId: 'other' }),
        ],
      });
    const { rerender } = render(tree('first mode'));
    let exited: ReturnType<typeof showTrackPrompt>;
    act(() => {
      exited = showTrackPrompt(service, 'default');
    });
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);

    act(() => service.onModeExit());
    rerender(tree('next mode'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(exited.answers).toEqual([]);
  });

  it('does not keep the key handler of the earlier prompt', () => {
    const service = new UIViewportDialogService();
    render(
      React.createElement(ViewportDialogProvider, {
        service,
        children: React.createElement(Pane, { viewportId: 'default' }),
      })
    );
    let earlier: ReturnType<typeof showTrackPrompt>;
    act(() => {
      earlier = showTrackPrompt(service, 'default');
    });
    act(() => {
      service.show({ viewportId: 'default', type: 'warning', message: 'Discard?' });
    });
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Enter' });
    expect(earlier.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog').textContent).toBe('Discard?');
  });

  it('gives the service methods as the context actions', () => {
    const service = new UIViewportDialogService();
    let actions: ReturnType<typeof useViewportDialog>[1];
    function Reader() {
      actions = useViewportDialog()[1];
      return null;
    }
    render(
      React.createElement(ViewportDialogProvider, {
        service,
        children: React.createElement(Reader),
      })
    );
    expect(actions.show).toBe(service.show);
    expect(actions.hide).toBe(service.hide);
  });
});

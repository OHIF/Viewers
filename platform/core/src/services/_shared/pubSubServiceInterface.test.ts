import { PubSubService } from './pubSubServiceInterface';

describe('PubSubService listener lifetimes', () => {
  const event = 'viewport-changed';
  let service: PubSubService;

  beforeEach(() => {
    jest.useFakeTimers();
    service = new PubSubService({ CHANGED: event });
  });
  afterEach(() => {
    service.reset();
    jest.useRealTimers();
  });

  it('cancels only the detached subscriber when two panes debounce a shared event', () => {
    const closed = jest.fn();
    const active = jest.fn();
    const subscription = service.subscribeDebounced(event, closed);
    service.subscribeDebounced(event, active);
    service._broadcastEvent(event, { viewportId: 'right' });
    subscription.unsubscribe();
    subscription.unsubscribe();
    jest.runAllTimers();
    expect(closed).not.toHaveBeenCalled();
    expect(active).toHaveBeenCalledTimes(1);
    expect(active).toHaveBeenCalledWith({ viewportId: 'right' });
  });

  it('cancels pending calls on mode exit, including after the service starts again', () => {
    const stale = jest.fn();
    const current = jest.fn();
    const previous = service.subscribeDebounced(event, stale);
    service._broadcastEvent(event, 'old');
    service.reset();
    service.subscribeDebounced(event, current);
    service._broadcastEvent(event, 'new');
    previous.unsubscribe();
    jest.runAllTimers();
    expect(stale).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledWith('new');
  });

  it('does not deliver an old event to the next mode or to a pane removed during dispatch', () => {
    const stale = jest.fn();
    const next = jest.fn();
    service.subscribe(event, () => {
      service.reset();
      service.subscribe(event, next);
    });
    service.subscribe(event, stale);
    service._broadcastEvent(event, 'old');
    expect(stale).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    service._broadcastEvent(event, 'new');
    expect(next).toHaveBeenCalledWith('new');
  });

  it('allows a DOM subscriber to release the mode before the service notifies its listeners', () => {
    const listener = jest.fn();
    service.subscribe(event, listener);
    document.body.addEventListener(event, () => service.reset(), { once: true });
    service._broadcastEvent(event, {});
    expect(listener).not.toHaveBeenCalled();
  });
});

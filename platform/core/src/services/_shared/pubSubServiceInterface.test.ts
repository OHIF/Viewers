import pubSubServiceInterface, { PubSubService } from './pubSubServiceInterface';

describe('PubSubService duplicate subscriptions', () => {
  let service: PubSubService;

  beforeEach(() => {
    service = new PubSubService({ UPDATED: 'updated', DELETED: 'deleted' });
  });

  it('calls the same callback only once per event', () => {
    const callback = jest.fn();

    service.subscribe('updated', callback);
    service.subscribe('updated', callback);
    service._broadcastEvent('updated', { value: 42 });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith({ value: 42 });
  });

  it('allows different callbacks for the same event', () => {
    const first = jest.fn();
    const second = jest.fn();

    service.subscribe('updated', first);
    service.subscribe('updated', second);
    service._broadcastEvent('updated', {});

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('allows the same callback for different events', () => {
    const callback = jest.fn();

    service.subscribe('updated', callback);
    service.subscribe('deleted', callback);
    service._broadcastEvent('updated', {});
    service._broadcastEvent('deleted', {});

    expect(callback).toHaveBeenCalledTimes(2);
  });

  it('keeps the callback active until all subscriptions are removed', () => {
    const callback = jest.fn();
    const first = service.subscribe('updated', callback);
    const second = service.subscribe('updated', callback);

    first.unsubscribe();
    service._broadcastEvent('updated', {});
    expect(callback).toHaveBeenCalledTimes(1);

    second.unsubscribe();
    service._broadcastEvent('updated', {});
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('handles repeated unsubscribe calls safely and allows resubscribing', () => {
    const callback = jest.fn();
    const first = service.subscribe('updated', callback);
    const second = service.subscribe('updated', callback);

    first.unsubscribe();
    first.unsubscribe();
    service._broadcastEvent('updated', {});
    expect(callback).toHaveBeenCalledTimes(1);

    second.unsubscribe();
    service.subscribe('updated', callback);
    second.unsubscribe();
    service._broadcastEvent('updated', {});
    expect(callback).toHaveBeenCalledTimes(2);
  });

  it('clears subscriptions on reset and isolates handles from older registrations', () => {
    const callback = jest.fn();
    const old = service.subscribe('updated', callback);

    service.reset();
    service._broadcastEvent('updated', {});
    expect(callback).not.toHaveBeenCalled();

    service.subscribe('updated', callback);
    old.unsubscribe();
    service._broadcastEvent('updated', {});
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('rejects unsupported events', () => {
    expect(() => service.subscribe('unknown', jest.fn())).toThrow('Event unknown not supported.');
  });

  it('deduplicates callbacks when using the shared mixin', () => {
    const mixinService = {
      EVENTS: { UPDATED: 'updated' },
      listeners: {},
      ...pubSubServiceInterface,
    };
    const callback = jest.fn();

    mixinService.subscribe('updated', callback);
    mixinService.subscribe('updated', callback);
    mixinService._broadcastEvent('updated', {});

    expect(callback).toHaveBeenCalledTimes(1);
  });
});

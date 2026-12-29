import { PlanarViewport, type Types } from '@cornerstonejs/core';
import { ToolGroupManager } from '@cornerstonejs/tools';
import { CAPTURE_VIEWPORT_ID, renderCapture } from './captureViewport';

function fixture() {
  const viewport = (id: string) =>
    Object.create(PlanarViewport.prototype, {
      id: { value: id },
      type: { value: 'planar' },
      defaultOptions: { value: {} },
      renderingEngineId: { value: 'engine' },
      getDisplaySets: { value: () => [] },
    });
  const source = viewport('source');
  const target = viewport(CAPTURE_VIEWPORT_ID);
  let enabled = false;
  const engine = {
    getViewport: (id: string) => (id === source.id ? source : enabled ? target : undefined),
    enableElement: jest.fn(() => {
      enabled = true;
    }),
    disableElement: jest.fn(() => {
      enabled = false;
    }),
    hasBeenDestroyed: false,
  };
  const controller = new AbortController();
  // This project's jsdom predates AbortSignal.throwIfAborted.
  controller.signal.throwIfAborted ??= () => {
    if (controller.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
  };
  const capture = () =>
    renderCapture(
      engine as unknown as Types.IRenderingEngine,
      source.id,
      document.createElement('div'),
      true,
      controller.signal
    );
  return { engine, controller, capture };
}

describe('capture ownership', () => {
  beforeEach(() => {
    const group = ToolGroupManager.createToolGroup('reading');
    // The unit test has no RenderingEngine. Keep native group creation and destruction.
    jest.spyOn(Object.getPrototypeOf(group), 'addViewport').mockImplementation(() => undefined);
    group.viewportsInfo.push({ viewportId: 'source', renderingEngineId: 'engine' });
  });

  afterEach(() => {
    ToolGroupManager.destroy();
    jest.restoreAllMocks();
  });

  it('does not enable a preview when the caller has already closed it', async () => {
    const { engine, controller, capture } = fixture();
    controller.abort();
    await expect(capture()).rejects.toMatchObject({ name: 'AbortError' });
    expect(engine.enableElement).not.toHaveBeenCalled();
  });

  it('disposes an incomplete preview immediately and only once', async () => {
    const { engine, controller, capture } = fixture();
    await expect(capture()).rejects.toThrow('empty');
    expect(ToolGroupManager.getToolGroup(CAPTURE_VIEWPORT_ID)).toBeUndefined();
    expect(engine.disableElement).toHaveBeenCalledWith(CAPTURE_VIEWPORT_ID);
    controller.abort();
    expect(engine.disableElement).toHaveBeenCalledTimes(1);
  });

  it('releases its group even if the engine was destroyed by mode exit', async () => {
    const { engine, controller, capture } = fixture();
    const result = capture();
    engine.hasBeenDestroyed = true;
    controller.abort();
    await expect(result).rejects.toThrow();
    expect(engine.disableElement).not.toHaveBeenCalled();
    expect(ToolGroupManager.getToolGroup(CAPTURE_VIEWPORT_ID)).toBeUndefined();
    expect(ToolGroupManager.getToolGroup('reading')).toBeDefined();
  });
});

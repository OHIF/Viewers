import { LegacyViewportBackend } from './LegacyViewportBackend';

describe('LegacyViewportBackend.mountStack', () => {
  const setup = () => {
    const drawImage = jest.fn();
    let finishLoading: () => void;

    class StackViewport {
      id = 'viewport-1';
      isDisabled = false;
      setProperties = jest.fn();
      successCallback(imageId: string) {
        drawImage(this.id, imageId);
      }
      setStack(imageIds: string[], index: number) {
        return new Promise<void>(resolve => {
          finishLoading = () => {
            this.successCallback(imageIds[index]);
            resolve();
          };
        });
      }
    }

    const service = {
      setPresentations: jest.fn(),
      _addOverlayRepresentations: jest.fn().mockResolvedValue(undefined),
    };
    const viewport = new StackViewport();
    const backend = new LegacyViewportBackend(service as never);
    const mount = () =>
      backend.mountStack(
        viewport as never,
        {
          imageIds: ['image-1'],
          initialImageIndex: 0,
          properties: {},
          presentations: {},
          overlayProcessingResults: [],
        } as never
      );

    return { drawImage, finishLoading: () => finishLoading(), mount, service, viewport };
  };

  it('draws the image and applies the presentations', async () => {
    const { drawImage, finishLoading, mount, service, viewport } = setup();

    const mounted = mount();
    finishLoading();
    await mounted;

    expect(drawImage).toHaveBeenCalledWith('viewport-1', 'image-1');
    expect(viewport.setProperties).toHaveBeenCalled();
    expect(service.setPresentations).toHaveBeenCalledWith('viewport-1', {});
    expect(service._addOverlayRepresentations).toHaveBeenCalled();
  });

  it('does not touch the viewport that replaced it while the image loaded', async () => {
    const { drawImage, finishLoading, mount, service, viewport } = setup();

    const mounted = mount();
    viewport.isDisabled = true;
    finishLoading();
    await mounted;

    expect(drawImage).not.toHaveBeenCalled();
    expect(viewport.setProperties).not.toHaveBeenCalled();
    expect(service.setPresentations).not.toHaveBeenCalled();
    expect(service._addOverlayRepresentations).not.toHaveBeenCalled();
  });

  it('draws an image once after the same viewport is mounted twice', async () => {
    const { drawImage, finishLoading, mount } = setup();

    for (let i = 0; i < 2; i++) {
      const mounted = mount();
      finishLoading();
      await mounted;
    }

    expect(drawImage).toHaveBeenCalledTimes(2);
  });
});

import CornerstoneCacheService from './CornerstoneCacheService';

describe('CornerstoneCacheService createViewportData', () => {
  it('loads a video display set before the viewport uses it', async () => {
    const { create } = CornerstoneCacheService.REGISTRATION;
    const cacheService = create({
      servicesManager: {
        services: { userAuthenticationService: { getAuthorizationHeader: () => ({}) } },
      },
    } as never);

    let isLoaded = false;
    const displaySet = {
      displaySetInstanceUID: 'video',
      viewportType: 'video',
      imageIds: ['video:1'],
      load: async () => {
        await Promise.resolve();
        isLoaded = true;
      },
    };

    const viewportData = await cacheService.createViewportData(
      [displaySet] as never,
      { viewportType: 'video' } as never,
      {} as never
    );

    expect(isLoaded).toBe(true);
    expect(viewportData.data).toEqual([displaySet]);
  });
});

export const reduce3DViewportSize = async (page: any) => {
  await page.evaluate(
    ({ cornerstone }: AppTypes.Test) => {
      const viewport = cornerstone
        .getEnabledElements()
        .find(element => element.viewport instanceof cornerstone.VolumeViewport3D)?.viewport;
      if (!(viewport instanceof cornerstone.VolumeViewport3D)) {
        throw new Error('The 3D viewport is missing');
      }
      viewport.setZoom(0.5);
      viewport.render();
    },
    await page.evaluateHandle('window')
  );
};

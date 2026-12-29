type scrollViewportType = {
  viewportId: string;
  delta: number;
};

const scrollViewport = async (page, viewportId, delta) => {
  await page.evaluate(
    ({ services, viewportId, delta }: withTestTypes<scrollViewportType>) => {
      const { cornerstoneViewportService } = services;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId) as any;
      viewport.scroll(delta);
    },
    { viewportId, delta, services: await page.evaluateHandle('window.services') }
  );
};

export { scrollViewport };

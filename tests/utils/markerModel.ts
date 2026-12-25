import { expect } from 'playwright-test-coverage';
import type { Page } from '@playwright/test';

/**
 * A stand-in for the SAM model of Marker Guided Labelmap: it selects a square around each
 * include marker and answers when told, so nothing is downloaded and no test depends on the
 * speed or the opinion of a real model. Clicks, markers, previews and undo are the real ones.
 *
 * It clicks the Marker Guided Labelmap button itself, once the real model can no longer load.
 */
export async function startMarkerModel(page: Page, markers: { click: () => Promise<void> }) {
  // Requests for the real model never answer.
  await page.route(/huggingface\.co/, () => undefined);
  await markers.click();
  const hasController = () =>
    page.evaluate(() => {
      const { cornerstoneTools, services } = window as any;
      return !!cornerstoneTools.ToolGroupManager.getToolGroupForViewport(
        services.viewportGridService.getActiveViewportId()
      )?.getToolInstance('MarkerLabelmap')?.segmentAI;
    });
  await expect.poll(hasController, { message: 'Expected the marker tool to start' }).toBe(true);

  await page.evaluate(async () => {
    const win = window as any;
    const { cornerstoneTools, services, commandsManager } = win;
    const group = cornerstoneTools.ToolGroupManager.getToolGroupForViewport(
      services.viewportGridService.getActiveViewportId()
    );
    const tool = group.getToolInstance('MarkerLabelmap');
    const model = (win.__markerModel = {
      requests: 0,
      encoded: 0,
      gate: undefined as Promise<void> | undefined,
      open: undefined as (() => void) | undefined,
      controller: undefined as object | undefined,
    });
    const Controller: new (options: object) => object = tool.segmentAI.constructor;
    class StandIn extends Controller {
      async loadModels(_models: unknown, session: any) {
        Object.assign((this as any).getConfig(), { encoder: {}, decoder: {} });
        session.encoder = {
          run: async () => {
            model.encoded++;
            return { embeddings: { type: 'float32', data: [0], dims: [1] } };
          },
        };
        session.decoder = {
          run: async ({ point_coords: points, point_labels: labels }: any) => {
            model.requests++;
            await model.gate;
            const size = (this as any).maxWidth;
            const mask = new ImageData(size, size);
            const clamp = (value: number) => Math.min(size, Math.max(0, Math.round(value)));
            Array.from(labels.data as number[]).forEach((label, i) => {
              if (label !== 1) {
                return;
              }
              const [x, y] = [points.data[2 * i], points.data[2 * i + 1]];
              for (let row = clamp(y - 90); row < clamp(y + 90); row++) {
                const start = 4 * (row * size + clamp(x - 90));
                mask.data.fill(255, start, 4 * (row * size + clamp(x + 90)));
              }
            });
            return { masks: { toImageData: () => mask } };
          },
        };
      }
    }
    const { models, modelName } = tool.configuration;
    tool.segmentAI = model.controller = new StandIn({ models, modelName });
    tool.configuration.enabled = true;
    await tool._init();
    if (group.getToolInstance('MarkerInclude').mode !== 'Active') {
      commandsManager.run('setToolActiveToolbar', { toolName: 'MarkerInclude' });
    }
    tool.segmentAI.viewport.render();
  });
  await expect
    .poll(() => page.evaluate(() => (window as any).__markerModel.encoded), {
      message: 'Expected the stand-in to read the image',
    })
    .toBeGreaterThan(0);

  return {
    /** Keeps the answers back until `release`. */
    hold: () =>
      page.evaluate(() => {
        const model = (window as any).__markerModel;
        model.gate = new Promise<void>(open => (model.open = open));
      }),
    /** Lets the model answer, and ends when the answer was used or dropped. */
    release: async () => {
      await page.evaluate(() => {
        const model = (window as any).__markerModel;
        model.open?.();
        model.gate = undefined;
      });
      await page.waitForFunction(() => !(window as any).__markerModel.controller.isGpuInUse);
    },
    /** What the active viewport has open, and how often the model was asked. */
    state: () =>
      page.evaluate(() => {
        const { cornerstoneTools, services, __markerModel } = window as any;
        const viewport = services.cornerstoneViewportService.getCornerstoneViewport(
          services.viewportGridService.getActiveViewportId()
        );
        const { segmentAI } = cornerstoneTools.ToolGroupManager.getToolGroupForViewport(
          viewport.id
        ).getToolInstance('MarkerLabelmap');
        return {
          markers: segmentAI.getPromptAnnotations(viewport).length as number,
          preview: !!cornerstoneTools.segmentation.getPreview(viewport),
          requests: __markerModel.requests as number,
        };
      }),
  };
}

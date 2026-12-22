import type { Page } from '@playwright/test';
import { expect, test, visitStudyOptions } from './utils';
import { getDisplaySetUID } from './utils/findings';
import { Preclinical4DPageObject } from './pages/Preclinical4DPageObject';

/**
 * A preclinical PET/CT whose PET has 40 dimension groups of 235 slices of
 * 112 x 112 (0.4 mm); the CT has 763 slices of 486 x 486.
 */
const STUDY_UID = '2.25.232704420736447710317909004159492840763';
const ORIENTATIONS = ['Axial', 'Sagittal', 'Coronal'];

/**
 * The hottest voxel of the dimension group that the 4D volume shows, in the
 * middle of the PET (frames 60 to 175, away from the first 40 frames), in
 * world space.
 */
async function getHottestVoxel(page: Page) {
  return page.evaluate(() => {
    const { cornerstone } = window as any;
    const volume = cornerstone.cache.getVolumes().find(candidate => candidate.isDynamicVolume?.());
    const columns = volume.dimensions[0];
    const imageIds = volume.getDimensionGroupImageIds(volume.dimensionGroupNumber);
    let hottest = { value: -Infinity, ijk: [0, 0, 0] };
    for (let frame = 60; frame <= 175; frame++) {
      const values = cornerstone.cache.getImage(imageIds[frame]).voxelManager.getScalarData();
      for (let i = 0; i < values.length; i++) {
        if (values[i] > hottest.value) {
          hottest = { value: values[i], ijk: [i % columns, Math.floor(i / columns), frame] };
        }
      }
    }
    return {
      value: hottest.value as number,
      world: Array.from(volume.imageData.indexToWorld(hottest.ijk)) as number[],
    };
  });
}

/** Moves a pane's slice through a world point, in the orientation that it has. */
async function moveTo(page: Page, viewportId: string, world: number[]) {
  await page.evaluate(
    ({ viewportId, world }) => {
      const viewport = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(
        viewportId
      );
      viewport.setViewReference({
        FrameOfReferenceUID: viewport.getViewReference().FrameOfReferenceUID,
        cameraFocalPoint: world,
        viewPlaneNormal: viewport.getResolvedView().toICamera().viewPlaneNormal,
      });
      viewport.render();
    },
    { viewportId, world }
  );
}

/**
 * The hot pixels that a pane draws (red clearly above green and blue, the
 * colormap of the PET): their count and the world point of their centroid,
 * weighted by red.
 */
async function getHotPixels(page: Page, viewportId: string) {
  return page.evaluate(viewportId => {
    const viewport = (window as any).services.cornerstoneViewportService.getCornerstoneViewport(
      viewportId
    );
    const source = viewport.getCanvas() as HTMLCanvasElement;
    const copy = document.createElement('canvas');
    copy.width = source.width;
    copy.height = source.height;
    const context = copy.getContext('2d');
    context.drawImage(source, 0, 0);
    const { data } = context.getImageData(0, 0, copy.width, copy.height);
    const devicePixels = source.width / source.clientWidth;
    let count = 0;
    let weight = 0;
    let x = 0;
    let y = 0;
    for (let row = 0; row < copy.height; row++) {
      for (let column = 0; column < copy.width; column++) {
        const i = (row * copy.width + column) * 4;
        const [red, green, blue] = [data[i], data[i + 1], data[i + 2]];
        if (red > green + 48 && red > blue + 48) {
          count++;
          weight += red;
          x += column * red;
          y += row * red;
        }
      }
    }
    return {
      count,
      world: count
        ? (Array.from(
            viewport.canvasToWorld([x / weight / devicePixels, y / weight / devicePixels])
          ) as number[])
        : undefined,
    };
  }, viewportId);
}

test.describe('the fusion of the 4D PET of 40 dimension groups over its CT', () => {
  test.setTimeout(10 * 60_000);

  test.beforeEach(async ({ page }) => {
    await visitStudyOptions(page, STUDY_UID, { mode: 'dynamic-volume', waitForNetworkIdle: false });
    // The panel mounts before it has a PET source. Wait only for that source,
    // so the test can select a group while the 9,400 frames are still streaming.
    await page.waitForFunction(
      () =>
        (window as any).cornerstone?.cache
          .getVolumes()
          .some(volume => volume.isDynamicVolume?.() && volume.numDimensionGroups === 40),
      undefined,
      { timeout: 60_000, polling: 100 }
    );
  });

  /**
   * Fails on Cornerstone 6.0.0-beta.20: a 4D volume counts its dimension
   * groups as its frames (`ImageVolume._getNumFrames`), so it records the
   * arrival of frame k as one of frame (k of all groups) % 40, and an overlay,
   * which draws a frame only once its arrival is recorded
   * (`getPlanarOverlayFrameState`), draws no frame past the 40th: nothing of
   * the PET in the fusion panes past the first 40 axial slices, nor in a
   * sagittal or coronal fusion. The PET panes, whose source it is, draw it.
   */
  test('draws the dimension group that the PET panes show over the CT, where they draw it', async ({
    page,
  }) => {
    const pt4d = await getDisplaySetUID(page, { modality: 'PT' });
    // The first four time points of this study are all zero. Select a time
    // point with signal through the same control used in the analysis workflow.
    const group = 20;
    const fourD = new Preclinical4DPageObject(page);
    await fourD.panel.setDimensionGroup(group);
    await page.waitForFunction(
      group => {
        const volume = (window as any).cornerstone.cache
          .getVolumes()
          .find(candidate => candidate.isDynamicVolume?.());
        return volume?.dimensionGroupNumber === group && volume.isDimensionGroupLoaded(group);
      },
      group,
      { timeout: 300_000, polling: 500 }
    );

    // The step of the workflow service, not its menu: this checks the drawing.
    // Preclinical4DWorkflow.spec.ts goes through the steps from the menu.
    await page.evaluate(() =>
      (window as any).services.workflowStepsService.setActiveWorkflowStep('registration')
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as any).services.viewportGridService
              .getState()
              .viewports.get('fusionAxial')
              ?.assignment?.layers?.map(layer => layer.displaySetId) as string[]
        )
      )
      .toEqual([pt4d]);
    const hottest = await getHottestVoxel(page);
    expect(hottest.value).toBeGreaterThan(1);

    for (const orientation of ORIENTATIONS) {
      await moveTo(page, `pt${orientation}`, hottest.world);
      await moveTo(page, `fusion${orientation}`, hottest.world);
      const pet = () => getHotPixels(page, `pt${orientation}`);
      const fusion = () => getHotPixels(page, `fusion${orientation}`);
      await expect.poll(async () => (await pet()).count).toBeGreaterThan(1000);
      await expect
        .poll(async () => (await fusion()).count, {
          message: `fusion${orientation} draws the PET where pt${orientation} draws it`,
        })
        .toBeGreaterThan((await pet()).count / 2);
      const [a, b] = [(await pet()).world, (await fusion()).world];
      expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])).toBeLessThan(2.5);
    }
  });
});

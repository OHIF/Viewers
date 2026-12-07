import type { Page } from '@playwright/test';

type WaitForAnyViewportNeedsRenderOptions = {
  timeout?: number;
};

type WaitForViewportsRenderedOptions = {
  timeout?: number;
  /**
   * If true (default), also waits for any volume actors referenced by the
   * viewports to report loaded.
   */
  waitVolumeLoad?: boolean;
  /**
   * If true (default), also waits until every viewport that reports fidelity
   * shows its final data: `shownState` is not `loading`, and no
   * transient (interaction or load) reduction is active. A standing lossy
   * state, for example a device texture limit, does not block. Volume
   * viewports must also have at least one actor.
   */
  waitFidelity?: boolean;
  /**
   * If true (default), inserts a post-rendered "settle" step that waits two
   * animation frames and a short idle window so the GPU has presented the
   * final paint before screenshots are taken.
   */
  settle?: boolean;
};

type WaitForRenderCycleToCompleteOptions = {
  /**
   * Timeout for waiting until at least one viewport reaches `needsRender`.
   */
  needsRenderTimeout?: number;
  /**
   * Timeout for waiting until all viewports are `rendered`
   * (and optionally volume-loaded).
   */
  renderedTimeout?: number;
  /**
   * If true (default), also waits for any volume actors referenced by the
   * viewports to report loaded during the rendered phase.
   */
  waitVolumeLoad?: boolean;
  /**
   * If true (default), inserts a post-rendered "settle" step before resolving.
   */
  settle?: boolean;
};

/**
 * Waits for a full render cycle:
 * 1) any viewport requests render (`needsRender`)
 * 2) all viewports finish rendering (`rendered`)
 */
const waitForViewportRenderCycle = async (
  page: Page,
  options: WaitForRenderCycleToCompleteOptions = {}
) => {
  const {
    needsRenderTimeout = 5000,
    renderedTimeout = 15000,
    waitVolumeLoad = true,
    settle = true,
  } = options;
  await waitForAnyViewportNeedsRender(page, { timeout: needsRenderTimeout });
  await waitForViewportsRendered(page, { timeout: renderedTimeout, waitVolumeLoad, settle });
};

/** Runs `action` inside a render-cycle wait started first, so its render can't be missed. */
const waitForRenderCycleForAction = async (
  page: Page,
  action: () => Promise<unknown>,
  options: WaitForRenderCycleToCompleteOptions = {}
) => {
  await Promise.all([waitForViewportRenderCycle(page, options), action()]);
};

/**
 * Runs an action that changes the layout and waits for the new viewports to render. The waits
 * are longer than the defaults, because a layout with volume viewports loads its volume first.
 */
const switchLayout = async (page: Page, selectLayout: () => Promise<unknown>) => {
  await waitForRenderCycleForAction(page, selectLayout, {
    needsRenderTimeout: 20000,
    renderedTimeout: 60000,
  });
};

/**
 * Waits until at least one viewport enters the 'needsRender' state, indicating
 * that a render has been requested but not yet started.
 */
const waitForAnyViewportNeedsRender = async (
  page: Page,
  options: WaitForAnyViewportNeedsRenderOptions = {}
) => {
  const { timeout = 5000 } = options;
  await page.waitForFunction(
    () => {
      const cornerstone = (window as any).cornerstone;
      if (!cornerstone?.getRenderingEngines) {
        return false;
      }

      const renderingEngines = cornerstone.getRenderingEngines();
      const viewports = renderingEngines.flatMap(engine =>
        engine.getViewports ? engine.getViewports() : []
      );

      if (!viewports.length) {
        return false;
      }

      const needsRender = viewports.some(viewport => viewport?.viewportStatus === 'needsRender');

      return needsRender;
    },
    {},
    { timeout }
  );
};

/**
 * Stabilize tests by waiting for a short tick, network idle, then viewport render completion.
 * To use this method safely, you may need to make changes to OHIF and/or CS3D
 * methods handling clicks (SHOULD be commands modules only).  These should set the
 * state to needs render synchronously so that this method can safely wait for the render to complete.
 * Examples such as changing the hanging protocol currently don't set such a state
 * and thus can't be rendered without a delay.
 *
 * If options.waitVolumeLoad is not false, then this method will wait for all volumes
 * associated with viewports to be loaded.
 *
 * If options.waitFidelity is not false, then this method also waits for each viewport
 * to show its final data (see `WaitForViewportsRenderedOptions.waitFidelity`). A
 * progressive or lossy first image can otherwise change the pixels, or a measurement
 * computed from them, after the wait returns. On a timeout, the error names each
 * viewport that is not ready and the reason.
 */
const waitForViewportsRendered = async (
  page: Page,
  options: WaitForViewportsRenderedOptions = {}
) => {
  const { timeout = 15000, waitVolumeLoad = true, waitFidelity = true, settle = true } = options;
  const args = { waitVolumeLoad, waitFidelity };

  try {
    await page.waitForFunction(notReadyReasons, { ...args, describe: false }, { timeout });
  } catch (error) {
    if ((error as Error)?.name !== 'TimeoutError') {
      throw new Error(`waitForViewportsRendered failed: ${(error as Error)?.message}`, {
        cause: error,
      });
    }
    const reasons = (await page
      .evaluate(notReadyReasons, { ...args, describe: true })
      .catch(() => [])) as string[];
    throw new Error(
      `waitForViewportsRendered timed out after ${timeout} ms: ${reasons.join('; ')}`,
      { cause: error }
    );
  }

  if (settle) {
    await waitForPaintToSettle(page);
  }
};

/**
 * Runs in the page. With `describe`, returns one reason for each viewport that is not
 * ready; without it, returns true when all viewports are ready. It must not use anything
 * outside its body, because Playwright sends only its source to the page.
 */
function notReadyReasons({
  waitVolumeLoad,
  waitFidelity,
  describe,
}: {
  waitVolumeLoad: boolean;
  waitFidelity: boolean;
  describe: boolean;
}): string[] | boolean {
  const cornerstone = (window as any).cornerstone;
  const viewports = cornerstone?.getRenderingEngines
    ? cornerstone
        .getRenderingEngines()
        .flatMap(engine => (engine.getViewports ? engine.getViewports() : []))
    : [];

  if (!viewports.length) {
    return describe ? ['no viewports'] : false;
  }

  const reasons: string[] = [];
  for (const viewport of viewports) {
    const name = `${viewport?.id} (${viewport?.type})`;
    if (viewport?.viewportStatus !== 'rendered') {
      reasons.push(`${name} status is ${viewport?.viewportStatus}`);
      continue;
    }

    const actors = viewport.getActors ? viewport.getActors() : [];
    if (waitVolumeLoad) {
      for (const actorEntry of actors) {
        const id = actorEntry?.referencedId || actorEntry?.uid;
        let volume: any;
        try {
          volume = id && cornerstone.cache?.getVolume?.(id);
        } catch {
          continue;
        }
        if (volume?.loadStatus?.loaded === false) {
          reasons.push(`${name} volume ${id} is not loaded`);
        }
      }
    }

    if (!waitFidelity) {
      continue;
    }

    if ((viewport.type === 'orthographic' || viewport.type === 'volume3d') && !actors.length) {
      reasons.push(`${name} has no actors`);
      continue;
    }

    if (viewport.canReportFidelity?.() && viewport.getFidelityState) {
      const { shownState, transient } = viewport.getFidelityState();
      // 'hidden' also means "no quality data", which a plain image can report forever.
      if (shownState === 'loading' || transient) {
        reasons.push(`${name} fidelity is ${shownState}${transient ? ' (transient)' : ''}`);
      }
    }
  }

  return describe ? reasons : reasons.length === 0;
}

/**
 * After the render-cycle predicate has resolved, give the browser two animation
 * frames (RAF fires *before* the paint commits, so we wait for two consecutive
 * frames plus a microtask) followed by a short idle window. This drains the
 * tail of any progressive texture uploads that landed in the same tick the
 * `loadStatus.loaded` flag was flipped, so screenshots capture the final paint
 * rather than a mid-stream frame. Mirrors the `scheduleAfterPaint` deferral in
 * BaseStreamingImageVolume on the cs3d side.
 */
const waitForPaintToSettle = async (page: Page) => {
  await page.evaluate(
    () =>
      new Promise<void>(resolve => {
        const raf = (cb: FrameRequestCallback) =>
          typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame(cb)
            : (setTimeout(cb, 16) as unknown as number);
        raf(() =>
          raf(() => {
            Promise.resolve().then(resolve);
          })
        );
      })
  );
  // Final guard against stragglers (e.g. label-outline edge detection that
  // queues an extra render via requestAnimationFrame from inside an event
  // handler).
  await page.waitForTimeout(150);
};

export {
  waitForViewportsRendered,
  waitForAnyViewportNeedsRender,
  waitForViewportRenderCycle,
  waitForRenderCycleForAction,
  switchLayout,
  waitForPaintToSettle,
};

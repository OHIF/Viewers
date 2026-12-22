import { eventTarget } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { batch, context, Enums as ToolsEnums, segmentation } from '@cornerstonejs/tools';

import { stableStringify } from './resolveViewportRequest';
import { ViewportGridService } from '@ohif/core';
import type { ViewportDisplayPolicy } from './types';

/** The collection map of a pane that names none: the working collection, editable. */
const DEFAULT_COLLECTIONS: Record<string, 'view' | 'edit'> = { default: 'edit' };

type DisplaySettings = {
  collections: Record<string, 'view' | 'edit'>;
  editing: boolean;
  drawTo?: string;
};

/**
 * Applies the findings policy of an assignment to a live viewport, as the
 * change from the policy this viewport instance has: a field that did not
 * change is not written, so an update never resets eyes, styles, the scope's
 * exceptions or the view. The edit target is separate
 * (`applyActiveSegmentation`), as Cornerstone refuses a whole change that
 * names a segmentation that has not loaded yet.
 *
 * The collection map replaces the pane's. An omitted collection stays hidden
 * even when the records arrive after the initial mount.
 *
 * @returns whether anything was written
 */
export function applyDisplayPolicy(
  viewport: Types.IViewport,
  next: ViewportDisplayPolicy | undefined,
  previous: ViewportDisplayPolicy | undefined,
  initial = false
): boolean {
  if (
    !initial &&
    stableStringify(withoutTarget(next)) === stableStringify(withoutTarget(previous))
  ) {
    return false;
  }

  const view = context.forViewport(viewport);
  const settings = toSettings(next);
  const clearsDrawTo = !!previous?.drawTo && !next?.drawTo;

  const scopeChanged = initial || stableStringify(next?.scope) !== stableStringify(previous?.scope);
  const clearTarget =
    !!previous?.activeSegmentationId &&
    previous.activeSegmentationId !== next?.activeSegmentationId;
  try {
    // A single configure returns false for both a no-op and a refusal. The
    // batch result distinguishes them and avoids committing half a policy.
    const result = batch(
      () => {
        if (clearsDrawTo) {
          const { drawTo: _drawTo, ...snapshot } = view.snapshot();
          view.restore({ ...snapshot, ...settings });
        } else {
          view.configure(settings);
        }
        if (clearTarget) {
          view.configure({ activeSegmentationId: undefined });
        }
        if (scopeChanged) {
          applyScope(view, next?.scope);
        }
      },
      { viewport }
    );
    if (result.ok === false) {
      throw new Error(`The viewport refused its findings policy (${result.reason})`);
    }
  } catch (error) {
    // Fail closed even if the previous assignment was editable. The failed
    // request is retryable and must not be recorded as the applied policy.
    view.configure({ editing: false });
    throw error;
  }

  return true;
}

/**
 * Chooses the edit target once the segmentation exists: now, or when
 * Cornerstone adds it. A newer request, or the teardown of the pane, aborts
 * the wait through `signal`.
 */
export function applyActiveSegmentation(
  viewport: Types.IViewport,
  segmentationId: string | undefined,
  signal: AbortSignal
): void {
  if (!segmentationId || signal.aborted) {
    return;
  }

  const apply = (): boolean => {
    if (signal.aborted || viewport.isDestroyed) {
      return true;
    }
    if (!exists(segmentationId)) {
      return false;
    }
    try {
      context.forViewport(viewport).configure({ activeSegmentationId: segmentationId });
    } catch (error) {
      console.warn('[CornerstoneViewportService] The edit target was refused', error);
    }
    return true;
  };

  if (apply()) {
    return;
  }

  const onAdded = (evt: Event) => {
    const { segmentationId: added } =
      (evt as CustomEvent<{ segmentationId?: string }>).detail ?? {};
    if (added === segmentationId && apply()) {
      stop();
    }
  };
  const stop = () => {
    eventTarget.removeEventListener(ToolsEnums.Events.SEGMENTATION_ADDED, onAdded);
    signal.removeEventListener('abort', stop);
  };

  eventTarget.addEventListener(ToolsEnums.Events.SEGMENTATION_ADDED, onAdded);
  signal.addEventListener('abort', stop);
}

export function toSettings(policy: ViewportDisplayPolicy | undefined): DisplaySettings {
  const settings = ViewportGridService.getCornerstoneDisplay(policy);
  const collections = settings.collections ?? DEFAULT_COLLECTIONS;
  return {
    collections,
    editing: settings.editing ?? Object.values(collections).includes('edit'),
    ...(settings.drawTo ? { drawTo: settings.drawTo } : {}),
  };
}

/** Reset exceptions only for a new policy. A caller can override either
 * source category independently. Only shared annotations cross series by default.
 */
function applyScope(
  view: ReturnType<typeof context.forViewport>,
  scope: ViewportDisplayPolicy['scope']
): void {
  const { exclude, ...rules } = scope ?? {};
  view.scope.reset();
  view.scope.configure({
    annotation: rules.default ?? { ohifEligible: 'shared', dimensionGroup: 'same' },
    segmentation: { ohifEligible: true, dimensionGroup: 'same' },
    ...rules,
  });
  for (const target of exclude ?? []) {
    view.scope.exclude(target);
  }
}

function withoutTarget(policy: ViewportDisplayPolicy | undefined) {
  if (!policy) {
    return undefined;
  }
  const { activeSegmentationId: _target, ...rest } = policy;
  return rest;
}

function exists(segmentationId: string): boolean {
  try {
    return !!segmentation.get(segmentationId);
  } catch {
    return false;
  }
}

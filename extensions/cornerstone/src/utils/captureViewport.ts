import isMeasurementTool from './isMeasurementTool';
import { EVENTS, PlanarViewport, VolumeViewport3D, type Types } from '@cornerstonejs/core';
import { ToolGroupManager, context, Enums, type Types as ToolTypes } from '@cornerstonejs/tools';

export const CAPTURE_VIEWPORT_ID = 'cornerstone-viewport-download-form';
type ImageViewport = PlanarViewport | VolumeViewport3D;

/**
 * Use a separate group so capturing never changes the reader's bindings or
 * hides the orientation cube in the source. Only presentation tools belong
 * on a preview. It has no drawing, navigation or editing bindings.
 */
function enableAnnotations(
  original: ToolTypes.IToolGroup,
  group: ToolTypes.IToolGroup,
  target: ImageViewport
) {
  for (const name of Object.keys(original.getToolInstances())) {
    const tool = original.getToolInstance(name);
    if (
      tool.mode === Enums.ToolModes.Disabled ||
      typeof tool.renderAnnotation !== 'function' ||
      !isMeasurementTool(name, tool.constructor)
    ) {
      continue;
    }
    const configuration = { ...tool.configuration };
    const parent = tool.constructor.toolName;
    if (parent && parent !== name) {
      group.addToolInstance(name, parent, configuration);
    } else {
      group.addTool(name, configuration);
    }
    group.setToolEnabled(name);
  }
  group.addViewport(target.id, target.renderingEngineId);
}

/**
 * A superseded setDisplaySets can resolve without committing. Only the event
 * followed by a render of this scene makes the image available for export.
 */
export async function copyScene(source: ImageViewport, target: ImageViewport, signal: AbortSignal) {
  const displaySets = source.getDisplaySets({ includeSegmentations: false });
  if (!displaySets.length) {
    throw new Error('The source viewport is empty.');
  }
  const { element } = target;
  let committed = false;
  function onCommit() {
    committed = true;
  }

  const settings = context.forViewport(source).snapshot('effective');
  const capture = context.forViewport(target);
  if (!capture.restore({ ...settings, editing: false })) {
    throw new Error('Could not restore the display of the source findings.');
  }

  element.addEventListener(EVENTS.DISPLAY_SETS_CHANGED, onCommit);
  try {
    if (source instanceof PlanarViewport && target instanceof PlanarViewport) {
      const reference = source.getViewReference();
      const framing = source.getViewFraming();
      const orientation = source.getViewState().orientation;
      const entries = source
        .getDisplaySets({ includeSegmentations: false })
        .map(({ displaySetId, options }, index) => ({
          displaySetId,
          options: {
            ...options,
            ...(!index && {
              orientation,
              initialImageIdIndex: undefined,
              initialViewReference: reference,
            }),
            appearance: source.getEffectiveDisplaySetAppearance(displaySetId),
          },
        }));
      await target.setDisplaySets(...entries);
      signal.throwIfAborted();
      if (committed && framing) {
        target.setViewFraming(framing);
      }
    } else if (source instanceof VolumeViewport3D && target instanceof VolumeViewport3D) {
      const framing = source.getViewFraming();
      const entries = source
        .getDisplaySets({ includeSegmentations: false })
        .map(({ displaySetId, options }) => ({
          displaySetId,
          options: {
            ...options,
            appearance: source.getEffectiveDisplaySetAppearance(displaySetId),
          },
        }));
      await target.setDisplaySets(...entries);
      signal.throwIfAborted();
      if (committed && framing) {
        target.setViewFraming(framing);
      }
    } else {
      throw new Error('The source and preview types differ.');
    }
  } finally {
    element.removeEventListener(EVENTS.DISPLAY_SETS_CHANGED, onCommit);
  }

  const shown = target.getDisplaySets({ includeSegmentations: false });
  if (
    !committed ||
    shown.length !== displaySets.length ||
    shown.some(({ displaySetId }, index) => displaySetId !== displaySets[index].displaySetId)
  ) {
    throw new Error('The requested capture was superseded.');
  }

  await new Promise<void>((resolve, reject) => {
    function stop() {
      element.removeEventListener(EVENTS.IMAGE_RENDERED, rendered);
      signal.removeEventListener('abort', aborted);
    }
    function aborted() {
      stop();
      reject(signal.reason);
    }
    function rendered() {
      stop();
      // The annotation engine draws its SVG on the frame after the image.
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }
    element.addEventListener(EVENTS.IMAGE_RENDERED, rendered);
    signal.addEventListener('abort', aborted);
    try {
      target.render();
    } catch (error) {
      stop();
      reject(error);
    }
  });
  signal.throwIfAborted();
}

export async function renderCapture(
  engine: Types.IRenderingEngine,
  sourceId: string,
  element: HTMLDivElement,
  showAnnotations: boolean,
  signal: AbortSignal
) {
  signal.throwIfAborted();
  const source = engine.getViewport(sourceId);
  if (!(source instanceof PlanarViewport || source instanceof VolumeViewport3D)) {
    throw new Error('This viewport cannot be captured.');
  }
  const viewportId = CAPTURE_VIEWPORT_ID;
  if (engine.getViewport(viewportId) || ToolGroupManager.getToolGroup(viewportId)) {
    throw new Error('A capture is already in progress.');
  }
  engine.enableElement({
    viewportId,
    element,
    type: source.type,
    defaultOptions: { background: source.defaultOptions.background },
  });
  const target = engine.getViewport(viewportId);
  let group: ToolTypes.IToolGroup | undefined;

  function dispose() {
    signal.removeEventListener('abort', dispose);
    try {
      if (target && !engine.hasBeenDestroyed && engine.getViewport(viewportId) === target) {
        engine.disableElement(viewportId);
      }
    } finally {
      // The engine and this preview can be torn down in either order on mode exit.
      if (group && ToolGroupManager.getToolGroup(viewportId) === group) {
        ToolGroupManager.destroyToolGroup(viewportId);
      }
      group = undefined;
    }
  }

  signal.addEventListener('abort', dispose, { once: true });
  try {
    signal.throwIfAborted();
    if (!(target instanceof PlanarViewport || target instanceof VolumeViewport3D)) {
      throw new Error('The preview could not be enabled.');
    }
    if (showAnnotations) {
      const original = ToolGroupManager.getToolGroupForViewport(
        source.id,
        source.renderingEngineId
      );
      if (original) {
        group = ToolGroupManager.createToolGroup(viewportId);
        enableAnnotations(original, group, target);
      }
    }
    await copyScene(source, target, signal);
  } catch (error) {
    dispose();
    throw error;
  }
}

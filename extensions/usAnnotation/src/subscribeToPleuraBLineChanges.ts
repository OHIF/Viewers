import { eventTarget } from '@cornerstonejs/core';
import { Enums as csToolsEnums, UltrasoundPleuraBLineTool } from '@cornerstonejs/tools';

const { Events } = csToolsEnums;

/** The events that name the annotations they change in their detail. */
const ANNOTATION_EVENTS = [
  Events.ANNOTATION_ADDED,
  Events.ANNOTATIONS_ADDED,
  Events.ANNOTATION_COMPLETED,
  Events.ANNOTATION_MODIFIED,
  Events.ANNOTATION_REMOVED,
];

/**
 * The events that change what a viewport shows: the eye of an annotation, or
 * the collections, the scope or the style of a viewport. A viewport counts
 * only the pleura lines and B-lines that it shows, so these change its
 * percentage and its annotated frames too.
 */
const DISPLAY_EVENTS = [Events.ANNOTATION_VISIBILITY_CHANGE, Events.DISPLAY_MODIFIED];

type AnnotationLike = { metadata?: { toolName?: string } };

function isPleuraBLine(annotation?: AnnotationLike): boolean {
  return annotation?.metadata?.toolName === UltrasoundPleuraBLineTool.toolName;
}

/**
 * Calls `callback` after each change that can change the pleura lines and
 * B-lines that a viewport shows: one of them is added, drawn, edited or
 * removed (an undo and a redo included), an eye changes, or the display of a
 * viewport changes.
 * @returns the function that stops the calls
 */
export function subscribeToPleuraBLineChanges(callback: () => void): () => void {
  const onAnnotation = (event: Event) => {
    const { annotation, annotations } = ((event as CustomEvent).detail ?? {}) as {
      annotation?: AnnotationLike;
      annotations?: AnnotationLike[];
    };
    if (
      isPleuraBLine(annotation) ||
      (Array.isArray(annotations) && annotations.some(isPleuraBLine))
    ) {
      callback();
    }
  };
  const onDisplay = () => callback();

  ANNOTATION_EVENTS.forEach(name => eventTarget.addEventListener(name, onAnnotation));
  DISPLAY_EVENTS.forEach(name => eventTarget.addEventListener(name, onDisplay));
  return () => {
    ANNOTATION_EVENTS.forEach(name => eventTarget.removeEventListener(name, onAnnotation));
    DISPLAY_EVENTS.forEach(name => eventTarget.removeEventListener(name, onDisplay));
  };
}

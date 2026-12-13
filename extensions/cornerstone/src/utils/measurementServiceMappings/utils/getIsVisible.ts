import { annotation } from '@cornerstonejs/tools';

export const getIsVisible = (annotationUID: string) =>
  annotation.state.getAnnotation(annotationUID)?.isVisible ?? true;

import { annotation } from '@cornerstonejs/tools';

export const getIsLocked = (annotationUID: string) =>
  annotation.state.getAnnotation(annotationUID)?.isLocked ?? false;

import React from 'react';
import { useViewportGrid } from '@ohif/ui-next';
import ViewportWindowLevel from '../ViewportWindowLevel';

export default function ActiveViewportWindowLevel() {
  const [{ activeViewportId }] = useViewportGrid();
  return activeViewportId ? <ViewportWindowLevel viewportId={activeViewportId} /> : null;
}

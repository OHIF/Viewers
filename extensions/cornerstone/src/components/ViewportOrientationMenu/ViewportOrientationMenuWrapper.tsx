import React, { ReactNode } from 'react';
import { useCustomization } from '@ohif/core';
import ViewportOrientationMenu from './ViewportOrientationMenu';
import Viewport3DCompassMenu from './Viewport3DCompassMenu';
import { useViewportDisplaySets } from '../../hooks/useViewportDisplaySets';
import { VolumeViewport3D, PlanarViewport } from '@cornerstonejs/core';

export function ViewportOrientationMenuWrapper(
  props: withAppTypes<{
    viewportId: string;
    location: string;
    isOpen?: boolean;
    onOpen?: () => void;
    onClose?: () => void;
    iconSize?: number;
    disabled?: boolean;
  }>
): ReactNode {
  const { viewportId } = props;
  const { viewport, viewportDisplaySets } = useViewportDisplaySets(viewportId);
  const showVolume3DCompass = useCustomization<boolean>('cornerstone.showVolume3DCompass');

  if (!viewportDisplaySets.length) {
    return null;
  }

  if (viewport instanceof VolumeViewport3D) {
    // The toolbar evaluator knows the active viewport only, so each viewport hides its own menu here.
    return showVolume3DCompass ? <Viewport3DCompassMenu {...props} /> : null;
  }

  return viewport instanceof PlanarViewport ? <ViewportOrientationMenu {...props} /> : null;
}

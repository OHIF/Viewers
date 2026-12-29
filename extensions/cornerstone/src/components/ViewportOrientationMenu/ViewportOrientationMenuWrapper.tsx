import React, { ReactNode } from 'react';
import { useCustomization, useSystem } from '@ohif/core';
import ViewportOrientationMenu from './ViewportOrientationMenu';
import Viewport3DCompassMenu from './Viewport3DCompassMenu';
import { useViewportDisplaySets } from '../../hooks/useViewportDisplaySets';
import { getViewportAdapter } from '../../services/ViewportService/adapter';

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
  const { viewportDisplaySets } = useViewportDisplaySets(viewportId);
  const { servicesManager } = useSystem();
  const showVolume3DCompass = useCustomization<boolean>('cornerstone.showVolume3DCompass');

  if (!viewportDisplaySets.length) {
    return null;
  }

  const viewport = servicesManager.services.cornerstoneViewportService.getCornerstoneViewport(
    viewportId
  );
  if (viewport && getViewportAdapter(viewport).getShape() === 'volume3d') {
    // The toolbar evaluator knows the active viewport only, so each viewport hides its own menu here.
    return showVolume3DCompass ? <Viewport3DCompassMenu {...props} /> : null;
  }

  return (
    <ViewportOrientationMenu
      {...props}
      displaySets={viewportDisplaySets}
    />
  );
}

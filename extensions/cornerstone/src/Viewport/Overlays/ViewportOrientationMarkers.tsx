import React from 'react';
import classNames from 'classnames';
import { utilities } from '@cornerstonejs/tools';
import type { ImageSliceData } from './sliceState';
import './ViewportOrientationMarkers.css';

const { getOrientationStringLPS, invertOrientationStringLPS } = utilities.orientation;

export default function ViewportOrientationMarkers({
  directions,
  isLight,
  orientationMarkers = ['top', 'left'],
}: {
  directions: ImageSliceData['directions'];
  isLight: boolean;
  orientationMarkers?: ('top' | 'left' | 'bottom' | 'right')[];
}) {
  if (!directions) {
    return null;
  }
  const right = getOrientationStringLPS([directions.row[0], directions.row[1], directions.row[2]]);
  const bottom = getOrientationStringLPS([
    directions.column[0],
    directions.column[1],
    directions.column[2],
  ]);
  const markers = {
    right,
    bottom,
    left: invertOrientationStringLPS(right),
    top: invertOrientationStringLPS(bottom),
  };

  return (
    <div className="ViewportOrientationMarkers select-none">
      {orientationMarkers.map(side => (
        <div
          key={side}
          className={classNames(
            'overlay-text orientation-marker text-base leading-5',
            `${side}-mid`,
            isLight ? 'text-neutral-dark/70 shadow-light' : 'text-neutral-light/70 shadow-dark'
          )}
        >
          <div className="orientation-marker-value">{markers[side]}</div>
        </div>
      ))}
    </div>
  );
}

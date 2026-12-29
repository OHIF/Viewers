import { colormaps } from '../utils/colormaps';
import {
  ColorbarPositionType,
  PositionStylesMapType,
  PositionTickStylesMapType,
  ContainerStyleType,
  TickStyleType,
  ColorbarProperties,
} from '../types/Colorbar';

const defaultPosition: ColorbarPositionType = 'bottom';
const DefaultColormap = 'Grayscale';

const positionStyles: PositionStylesMapType = {
  left: { width: '15px' },
  right: { width: '15px' },
  bottom: { height: '15px' },
};

// The ticks of each colorbar position, on the side that faces the image.
const positionTickStyles = {
  bottom: {
    position: 'top',
    style: {
      labelOffset: 5,
      labelMargin: 13,
    },
  },
  right: {
    position: 'left',
    style: {
      labelMargin: 5,
    },
  },
  left: {
    position: 'right',
    style: {
      labelMargin: 5,
    },
  },
  top: {
    position: 'bottom',
    style: {
      labelMargin: 5,
    },
  },
} satisfies PositionTickStylesMapType;

// Container styles for colorbar
const containerStyles: ContainerStyleType = {
  cursor: 'initial',
};

// Tick styling
const tickStyles: TickStyleType = {
  font: '12px Arial',
  color: '#fff',
  maxNumTicks: 6,
  tickSize: 5,
  tickWidth: 1,
};

const colorbarConfig: ColorbarProperties = {
  colorbarTickPosition: positionTickStyles[defaultPosition].position,
  colormaps,
  colorbarContainerPosition: defaultPosition,
  colorbarInitialColormap: DefaultColormap,
  positionStyles,
  positionTickStyles,
  containerStyles,
  tickStyles,
};

export default {
  'cornerstone.colorbar': colorbarConfig,
};

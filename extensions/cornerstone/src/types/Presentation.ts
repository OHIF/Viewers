import type { Types } from '@cornerstonejs/core';

/**
 * Where a pane looks, kept across layout changes: the slice and plane (a view
 * reference) and the framing (zoom, pan, rotation, flips, display area). The
 * window is not here, it is the appearance of a display set.
 */
export type PositionPresentation = {
  /** The Cornerstone viewport type that stored it: 'planar', 'volume3d', ... */
  viewportType?: string;
  /** The slice and plane on display, `viewport.getViewReference()`. */
  viewReference?: Types.ViewReference;
  /** The framing of the view, `viewport.getViewFraming()`. */
  viewPresentation?: Types.ViewFraming;
  initialImageIndex?: number;
  /** The pane that stored it. */
  viewportId?: string;
};

/**
 * The explicit appearance overrides of one display set in a pane, as
 * `viewport.getDisplaySetAppearance(displaySetId)` gives them: a window, an
 * inversion, a colormap, an opacity, a slab. Defaults of the data are left out.
 */
export type DisplaySetAppearance = Record<string, unknown>;

/** The appearance of each display set of a pane, keyed by display set id. */
export type LutPresentationProperties = Record<string, DisplaySetAppearance>;

/**
 * The look of the display sets of a pane. It belongs to the display sets, so a
 * display set keeps its window when its pane changes plane or layout.
 */
export interface LutPresentation {
  viewportType?: string;
  properties: LutPresentationProperties;
  /**
   * In the store, the slab of each display set and its blend mode, which
   * belong to one plane: by the position presentation id of the pane. The
   * presentation of a live pane has them in `properties`.
   */
  projections?: Record<string, LutPresentationProperties>;
  /** PET windows only apply in the units in which the reader set them. */
  petUnits?: Record<string, 'SUV' | 'native'>;
}

type Presentation = PositionPresentation | LutPresentation;

export type Presentations = {
  positionPresentation?: PositionPresentation;
  lutPresentation?: LutPresentation;
};

export default Presentation;

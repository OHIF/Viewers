import type {
  PlanarDisplaySetAppearance,
  PlanarViewFraming,
  Volume3DDisplaySetAppearance,
  Volume3DProjectionFraming,
  Types,
} from '@cornerstonejs/core';
import type { Types as ToolsTypes } from '@cornerstonejs/tools';

/**
 * The appearance of one display set of a planar or a 3D viewport that a mount
 * gives and a LUT presentation stores: what a user set on it (the overrides
 * of `getDisplaySetAppearance`), or what the options of a hanging protocol
 * give its first draw.
 */
export type DisplaySetAppearanceOverrides = Partial<
  PlanarDisplaySetAppearance & Volume3DDisplaySetAppearance
>;

/**
 * Represents a position presentation in a viewport. This is basically
 * viewport specific camera position and zoom, and not the display set.
 *
 * `viewFraming` is what `viewport.getViewFraming()` gives: the zoom, pan,
 * rotation, flips and display area against the fit, with the scale mode and
 * the scale of a planar view (`scaleMode`, `fitScale`), so a viewport of
 * another size shows the same fit; for a 3D viewport the camera, with the
 * zoom and the pan against the fit for its direction.
 */
export type PositionPresentation = {
  /** Current phase of an independently advancing pane. */
  dimensionGroupNumber?: number;
  viewportType: string;
  // The view reference has the basic information as to what image orientation/slice is shown
  viewReference: Types.ViewReference;
  viewFraming?: PlanarViewFraming | Volume3DProjectionFraming;
  /**
   * Optionals
   */
  initialImageIndex?: number;
  // viewportId helps when hydrating SR or SEG - we can use it to filter
  // presentations to get the one prior to the current viewport and reuse it
  // for viewReference and viewFraming
  viewportId?: string;
};

/**
 * Represents a LUT presentation in a viewport, and is really related
 * to displaySets and not the viewport itself: what a user set on the
 * appearance of each display set of the viewport (window, invert, colormap,
 * opacity), keyed by the UID of the display set. These are the overrides
 * (`getDisplaySetAppearance`), none of the defaults of the data, so a window
 * that the user did not set is not stored.
 */
export interface LutPresentation {
  viewportType: string;
  appearances: Record<string, DisplaySetAppearanceOverrides>;
}

/** Save presentation overrides only. A remount computes the pane's reading
 * permissions again from its current display sets and the active mode. */
export type SegmentationPresentation = Omit<ToolsTypes.DisplaySettings, 'collections' | 'drawTo'>;

/**
 * Presentation can be a PositionPresentation or a LutPresentation.
 */
type Presentation = PositionPresentation | LutPresentation | SegmentationPresentation;

/**
 * Viewport presentations object that can contain a positionPresentation
 * and or a lutPresentation.
 */
export type Presentations = {
  positionPresentation?: PositionPresentation;
  lutPresentation?: LutPresentation;
  segmentationPresentation?: SegmentationPresentation;
};

export default Presentation;

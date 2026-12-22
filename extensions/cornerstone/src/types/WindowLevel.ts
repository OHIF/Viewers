/** A DICOM window is a width and center. An absolute range has two endpoints. */
export type WindowLevelPreset = {
  id?: string;
  description: string;
  requiresSUV?: boolean;
} & (
  | { window: string | number; level: string | number; voiRange?: never }
  | { voiRange: { lower: number; upper: number }; window?: never; level?: never }
);

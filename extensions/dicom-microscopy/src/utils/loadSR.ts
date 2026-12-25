import { getContentItems, getMeasurementGroups } from './contentItems';
import DCM_CODE_VALUES from './dcmCodeValues';
import toArray from './toArray';

/** The scoord3d classes of the slide viewer, by the Graphic Type of the regions they draw. */
const SHAPES = {
  ELLIPSE: 'Ellipse',
  POINT: 'Point',
  POLYGON: 'Polygon',
  POLYLINE: 'Polyline',
};

/**
 * Prepares the regions of a stored report for its slide, each with the label of
 * its own measurement group. A finding that cannot be drawn does not reject the
 * others: the user is told which findings are not shown.
 */
// Define as async so that it returns a promise, expected by the ViewportGrid
export default async function loadSR(
  microscopyService,
  microscopySRDisplaySet,
  referencedDisplaySet
) {
  const { instance } = microscopySRDisplaySet;
  if (
    toArray(instance.ContentTemplateSequence)[0]?.TemplateIdentifier !== '1500' ||
    !getContentItems(instance, DCM_CODE_VALUES.IMAGING_MEASUREMENTS).length
  ) {
    throw new Error('Only the imaging measurements of a TID 1500 report can be shown on a slide.');
  }
  const frame =
    microscopySRDisplaySet.ReferencedFrameOfReferenceUID ??
    referencedDisplaySet.FrameOfReferenceUID;
  // Each level of a slide can have its own frame of reference.
  const slideFrames = [referencedDisplaySet, ...(referencedDisplaySet.instances ?? [])].map(
    level => level.FrameOfReferenceUID
  );
  // Does a dynamic import to prevent the bundler from rebuilding the library
  const DICOMMicroscopyViewer = await microscopyService.importDicomMicroscopyViewer();

  const rois = [];
  const labels = [];
  const notShown: string[] = [];
  getMeasurementGroups(instance).forEach((group, index) => {
    const [finding] = getContentItems(group, DCM_CODE_VALUES.FINDING);
    // An undefined label would ask the user to label the stored region.
    const label = finding?.ConceptCodeSequence?.CodeValue ?? '';
    const name = `"${label || `Finding ${index + 1}`}"`;
    const regions = getContentItems(group, DCM_CODE_VALUES.IMAGE_REGION);
    if (!regions.length) {
      notShown.push(`${name} (no region)`);
    }
    regions.forEach(region => {
      const { ReferencedFrameOfReferenceUID: regionFrame } = region;
      try {
        if (regionFrame && !slideFrames.includes(regionFrame)) {
          throw new Error('region on another slide');
        }
        rois.push(createROI(DICOMMicroscopyViewer, group, region, regionFrame || frame));
        labels.push(label);
      } catch (error) {
        notShown.push(`${name} (${error.message})`);
      }
    });
  });

  if (notShown.length) {
    const message = `The viewer cannot show these findings on the slide: ${notShown.join('; ')}.`;
    console.warn(message);
    microscopyService.servicesManager.services.uiNotificationService?.show({
      title: 'Microscopy findings not shown',
      message,
      type: 'warning',
    });
  }
  return { rois, labels };
}

/** @throws when the slide viewer cannot draw the region. */
function createROI({ roi, scoord3d }, group, region, frameOfReferenceUID: string) {
  const { GraphicData, GraphicType, ValueType } = region;
  const shape = SHAPES[GraphicType];
  // A 2D region is in the pixels of one image, not in slide coordinates.
  if (!shape || ValueType === 'SCOORD') {
    throw new Error(`unsupported ${ValueType} ${GraphicType} region`);
  }
  // A missing value is null in DICOM JSON, and Number(null) is a coordinate: 0.
  const numbers = Array.from(GraphicData ?? [], value => {
    if (typeof value === 'number') {
      return value;
    }
    return typeof value === 'string' && value.trim() ? Number(value) : NaN;
  });
  if (!numbers.length || numbers.length % 3 || !numbers.every(Number.isFinite)) {
    throw new Error('region with missing coordinates');
  }
  const points: number[][] = [];
  for (let i = 0; i < numbers.length; i += 3) {
    points.push(numbers.slice(i, i + 3));
  }

  const [tracking] = getContentItems(group, DCM_CODE_VALUES.TRACKING_UNIQUE_IDENTIFIER);
  const presentationState = getPresentationState(tracking?.TextValue);
  const measurements = getContentItems(
    group,
    DCM_CODE_VALUES.LENGTH,
    DCM_CODE_VALUES.AREA,
    DCM_CODE_VALUES.SHORT_AXIS,
    DCM_CODE_VALUES.LONG_AXIS,
    DCM_CODE_VALUES.ELLIPSE_AREA
  );
  return new roi.ROI({
    scoord3d: new scoord3d[shape]({
      coordinates: shape === 'Point' ? numbers : points,
      frameOfReferenceUID,
    }),
    // Do not pass the tracking name as an evaluation. The slide viewer takes a
    // region with an evaluation and no measurements for a text, and hides its shape.
    properties: {
      ...(presentationState && { presentationState, marker: presentationState.marker }),
      // The slide viewer reads the concept name as a list.
      measurements: measurements.map(item => ({
        ...item,
        ConceptNameCodeSequence: toArray(item.ConceptNameCodeSequence),
      })),
    },
  });
}

/**
 * OHIF stored the presentation state of a region at the end of its tracking
 * name, as in `ROI #1({"marker":"arrow"})`. Other parentheses are part of the name.
 */
function getPresentationState(trackingName: string) {
  const [, json] = /\((\{.*\})\)$/s.exec(trackingName) ?? [];
  try {
    return json && JSON.parse(json);
  } catch {
    return undefined;
  }
}

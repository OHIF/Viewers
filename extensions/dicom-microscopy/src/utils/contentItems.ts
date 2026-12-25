import DCM_CODE_VALUES from './dcmCodeValues';
import toArray from './toArray';

/** The children of an SR content item with one of these concepts. A child can have no concept name. */
export function getContentItems(parent, ...codeValues: string[]) {
  return toArray(parent?.ContentSequence).filter(item =>
    codeValues.includes(item?.ConceptNameCodeSequence?.CodeValue)
  );
}

/** The measurement groups of a report, in report order. A group can have several regions, or none. */
export function getMeasurementGroups(report) {
  return getContentItems(report, DCM_CODE_VALUES.IMAGING_MEASUREMENTS).flatMap(container =>
    getContentItems(container, DCM_CODE_VALUES.MEASUREMENT_GROUP)
  );
}

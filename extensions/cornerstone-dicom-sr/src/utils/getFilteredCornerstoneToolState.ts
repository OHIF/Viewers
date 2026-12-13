import { annotation } from '@cornerstonejs/tools';
import { NO_IMAGE_ID } from '@cornerstonejs/adapters';

/** SR display sub-types have no SR adapter of their own; export them as the base tool. */
const EXPORT_TOOL_TYPE = {
  SRPoint: 'Probe',
  SRRectangleROI: 'RectangleROI',
};

function getFilteredCornerstoneToolState(measurementData, additionalFindingTypes) {
  const filteredToolState = {};

  function addToFilteredToolState(annotation, toolType, measurementDataI) {
    const imageId = annotation.metadata?.referencedImageId ?? NO_IMAGE_ID;

    if (!filteredToolState[imageId]) {
      filteredToolState[imageId] = {};
    }

    const imageIdSpecificToolState = filteredToolState[imageId];

    if (!imageIdSpecificToolState[toolType]) {
      imageIdSpecificToolState[toolType] = {
        data: [],
      };
    }

    const toolData = imageIdSpecificToolState[toolType].data;

    let { finding } = measurementDataI;
    const findingSites = [];

    // NOTE -> We use the CORNERSTONEJS coding schemeDesignator which we have
    // defined in the @cornerstonejs/adapters
    if (measurementDataI.label) {
      if (additionalFindingTypes.includes(toolType)) {
        finding = {
          CodeValue: 'CORNERSTONEFREETEXT',
          CodingSchemeDesignator: 'CORNERSTONEJS',
          CodeMeaning: measurementDataI.label,
        };
      } else {
        findingSites.push({
          CodeValue: 'CORNERSTONEFREETEXT',
          CodingSchemeDesignator: 'CORNERSTONEJS',
          CodeMeaning: measurementDataI.label,
        });
      }
    }

    if (measurementDataI.findingSites) {
      findingSites.push(...measurementDataI.findingSites);
    }

    const measurement = Object.assign({}, annotation, {
      finding,
      findingSites,
    });

    toolData.push(measurement);
  }

  // Export exactly the selected rows, even when a different pane is active.
  const seen = new Set();
  for (const measurement of measurementData) {
    if (seen.has(measurement.uid)) continue;
    const record = annotation.state.getAnnotation(measurement.uid);
    if (!record) continue;
    seen.add(measurement.uid);
    const tool = record.metadata.toolName;
    addToFilteredToolState(record, EXPORT_TOOL_TYPE[tool] ?? tool, measurement);
  }
  return filteredToolState;
}

export default getFilteredCornerstoneToolState;

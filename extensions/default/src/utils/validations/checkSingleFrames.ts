import areAllImageDimensionsEqual from './areAllImageDimensionsEqual';
import areAllImageComponentsEqual from './areAllImageComponentsEqual';
import areAllImagePositionsEqual from './areAllImagePositionsEqual';
import areAllImageSpacingEqual from './areAllImageSpacingEqual';
import { DisplaySetMessage, DisplaySetMessageList, utils } from '@ohif/core';

const { areAllImageOrientationsEqual, hasImagePositions, sortInstancesByPosition } = utils;

/**
 * Runs various checks in a single frame series
 * @param {*} instances
 * @param {*} warnings
 */
export default function checkSingleFrames(
  instances: Array<any>,
  messages: DisplaySetMessageList
): void {
  const canMeasureSpacing = hasImagePositions(instances);
  if (!canMeasureSpacing) {
    messages.addMessage(DisplaySetMessage.CODES.NO_POSITION_INFORMATION);
  }

  if (instances.length > 2) {
    if (!areAllImageDimensionsEqual(instances)) {
      messages.addMessage(DisplaySetMessage.CODES.INCONSISTENT_DIMENSIONS);
    }

    if (!areAllImageComponentsEqual(instances)) {
      messages.addMessage(DisplaySetMessage.CODES.INCONSISTENT_COMPONENTS);
    }

    if (!areAllImageOrientationsEqual(instances)) {
      messages.addMessage(DisplaySetMessage.CODES.INCONSISTENT_ORIENTATIONS);
    }

    if (!canMeasureSpacing) {
      return;
    }
    const ordered = sortInstancesByPosition(instances);
    if (!areAllImagePositionsEqual(ordered)) {
      messages.addMessage(DisplaySetMessage.CODES.INCONSISTENT_POSITION_INFORMATION);
    }
    areAllImageSpacingEqual(ordered, messages);
  }
}

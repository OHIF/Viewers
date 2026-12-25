import { vec3 } from 'gl-matrix';
import { DisplaySetMessage, DisplaySetMessageList, utils } from '@ohif/core';

const { getSpacingIssue, reconstructionIssues, toNumber } = utils;

/**
 * Checks if series has spacing issues
 * @param {*} instances
 * @param {*} warnings
 */
export default function areAllImageSpacingEqual(
  instances: Array<any>,
  messages: DisplaySetMessageList
): void {
  if (!instances?.length) {
    return;
  }
  const firstImagePositionPatient = toNumber(instances[0].ImagePositionPatient);
  if (!firstImagePositionPatient) {
    return;
  }
  const lastIpp = toNumber(instances[instances.length - 1].ImagePositionPatient);
  if (!lastIpp) {
    return;
  }
  const averageSpacingBetweenFrames =
    vec3.distance(firstImagePositionPatient, lastIpp) / (instances.length - 1);

  let previousImagePositionPatient = firstImagePositionPatient;

  const issuesFound = [];
  for (let i = 1; i < instances.length; i++) {
    const instance = instances[i];
    const imagePositionPatient = toNumber(instance.ImagePositionPatient);

    const spacingBetweenFrames = vec3.distance(imagePositionPatient, previousImagePositionPatient);

    const spacingIssue = getSpacingIssue(spacingBetweenFrames, averageSpacingBetweenFrames);

    if (spacingIssue) {
      const issue = spacingIssue.issue;

      // avoid multiple warning of the same thing
      if (!issuesFound.includes(issue)) {
        issuesFound.push(issue);
        if (issue === reconstructionIssues.MISSING_FRAMES) {
          messages.addMessage(DisplaySetMessage.CODES.MISSING_FRAMES);
        } else if (issue === reconstructionIssues.IRREGULAR_SPACING) {
          messages.addMessage(DisplaySetMessage.CODES.IRREGULAR_SPACING);
        }
      }
      // we just want to find issues not how many
      if (issuesFound.length > 1) {
        break;
      }
    }
    previousImagePositionPatient = imagePositionPatient;
  }
}

import { display } from '@cornerstonejs/tools';

declare module '@cornerstonejs/tools' {
  interface SourceScopeKeys {
    ohifEligible: true | 'shared';
  }
}

/** Keep the opening and display decisions on the same metadata rule.
 * Cornerstone also checks the spatial reference, plane and dimension group.
 */
export function registerEligibility(
  grid: Pick<AppTypes.Services['viewportGridService'], 'isEligible' | 'isCollectionShared'>
) {
  return display.addScopeKey('ohifEligible', {
    validate: value => value === true || value === 'shared',
    matches({ reference, target, sameSource, collectionId }, setting) {
      // A 3D SR point may have only a frame of reference. Preserve the
      // native displaySet: 'same' decision for these points and local drawings.
      if (sameSource || (setting === 'shared' && sameSource === undefined)) {
        return true;
      }
      if (setting === 'shared' && (!collectionId || !grid.isCollectionShared(collectionId))) {
        return false;
      }
      const from = reference.displaySetId;
      const to = target.displaySetId;
      return !!from && !!to && grid.isEligible(from, to);
    },
  });
}

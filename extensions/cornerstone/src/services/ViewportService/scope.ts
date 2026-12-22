import { display } from '@cornerstonejs/tools';

declare module '@cornerstonejs/tools' {
  interface SourceScopeKeys {
    ohifEligible: true;
  }
}

/** Keep the opening and display decisions on the same metadata rule.
 * Cornerstone also checks the spatial reference, plane and dimension group.
 */
export function registerEligibility(
  grid: Pick<AppTypes.Services['viewportGridService'], 'isEligible'>
) {
  return display.addScopeKey('ohifEligible', {
    validate: value => value === true,
    matches({ reference, target, sameSource }) {
      if (sameSource) {
        return true;
      }
      const from = reference.displaySetId;
      const to = target.displaySetId;
      return !!from && !!to && grid.isEligible(from, to);
    },
  });
}

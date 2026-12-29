type SourceServices = Pick<AppTypes.Services, 'viewportGridService' | 'displaySetService'>;

/**
 * The series currently assigned to the TMTV layout, including fusion layers
 * and panes hidden by one-up. A study can contain multiple PET acquisitions.
 * Decline an ambiguous layout instead of picking a series by insertion order.
 */
export function getAssignedSeries(
  { viewportGridService, displaySetService }: SourceServices,
  modality: 'PT' | 'CT'
): AppTypes.DisplaySet | undefined {
  let match: AppTypes.DisplaySet | undefined;
  for (const { content } of viewportGridService.getLayoutState().viewports.values()) {
    if (!content) {
      continue;
    }
    const ids = [content.source, ...(content.layers ?? []).map(layer => layer.displaySetId)];
    for (const id of ids) {
      const displaySet = displaySetService.getDisplaySetByUID(id);
      if (displaySet?.Modality !== modality) {
        continue;
      }
      if (match && match.displaySetInstanceUID !== id) {
        return;
      }
      match = displaySet;
    }
  }
  return match;
}

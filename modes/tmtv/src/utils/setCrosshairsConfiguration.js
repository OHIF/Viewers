import { toolGroupIds } from '../initToolGroups';

/**
 * Limits the slab of the crosshairs of the fusion panes to the CT, the source
 * of each fusion pane: a thick slab makes a projection of the CT, and the PET
 * over it stays a slice. Read from the grid, so it follows a CT that the user
 * opens in a fusion pane.
 */
export default function setCrosshairsConfiguration({
  toolNames,
  toolGroupService,
  viewportGridService,
}) {
  const toolGroup = toolGroupService.getToolGroup(toolGroupIds.Fusion);
  if (!toolGroup?.hasTool(toolNames.Crosshairs)) {
    return;
  }

  const sources = toolGroup
    .getViewportIds()
    .map(viewportId => viewportGridService.getAssignment(viewportId)?.source)
    .filter(Boolean);
  const slabDisplaySetIds = Array.from(new Set(sources));

  const toolConfig = toolGroup.getToolConfiguration(toolNames.Crosshairs);
  const current = toolConfig?.filterActorUIDsToSetSlabThickness ?? [];
  if (
    current.length === slabDisplaySetIds.length &&
    current.every(id => slabDisplaySetIds.includes(id))
  ) {
    return;
  }

  toolGroup.setToolConfiguration(toolNames.Crosshairs, {
    filterActorUIDsToSetSlabThickness: slabDisplaySetIds,
  });
}

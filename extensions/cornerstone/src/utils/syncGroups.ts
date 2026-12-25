type Sync = AppTypes.ViewportGrid.SyncGroup | string;

export function syncGroupId(group: Sync): string {
  return typeof group === 'string' ? group : (group.id ?? group.type);
}

/**
 * The group that a viewport joins for a group of its layout. A group by modality
 * has one synchronizer for each modality, so a viewport that changes from CT to
 * PET never feeds PET values into the CT windows.
 *
 * @param modality - of the source, undefined for a viewport that is not planar
 * @returns undefined when the viewport stays out of the group
 */
export function groupForSource(group: Sync, modality: string | undefined): Sync | undefined {
  if (typeof group === 'string' || group.groupBy !== 'modality') {
    return group;
  }
  return modality ? { ...group, id: `${syncGroupId(group)}_${modality}` } : undefined;
}

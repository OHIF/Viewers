/**
 * True when the instance metadata holds PerFrameFunctionalGroupsSequence items.
 * A BulkDataURI in place of the items does not count. `length` also covers the
 * dcmjs 1.x form of a one-item sequence, which is an object and not an array.
 */
export function hasPerFrameFunctionalGroups(instance: Record<string, unknown>): boolean {
  const perFrame = instance?.PerFrameFunctionalGroupsSequence as
    | { BulkDataURI?: string; length?: number }
    | undefined;
  return !!perFrame && !perFrame.BulkDataURI && (perFrame.length ?? 0) > 0;
}

/** Move in presentation order, including sparse segment numbers and measurement UIDs. */
export function cycle<T>(items: readonly T[], current: T | undefined, step: number): T | undefined {
  const count = items.length;
  if (!count) {
    return;
  }
  const index = current === undefined ? -1 : items.indexOf(current);
  if (index < 0) {
    return items[step < 0 ? count - 1 : 0];
  }
  return items[(((index + step) % count) + count) % count];
}

/** Use the order from the segmentation, ignoring background and removed segments. */
export function segmentIndices({
  segments,
  segmentOrder,
}: {
  segments: Record<number, unknown>;
  segmentOrder?: readonly number[];
}): number[] {
  const order = segmentOrder ?? Object.keys(segments).map(Number);
  return order.filter(index => index > 0 && segments[index] !== undefined);
}

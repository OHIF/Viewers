/**
 * calculate-suv reads RadiopharmaceuticalStartDateTime whenever it is present, so an edited
 * start time only takes effect once it is copied into the date-time (keeping its date and offset).
 * `startTime` is a DICOM TM value (HHMMSS.FFFFFF); this does not validate it.
 */
export default function syncStartDateTime(
  startDateTime: string | undefined,
  startTime: string
): string | undefined {
  if (!startDateTime || !startTime) {
    return startDateTime;
  }
  const offset = startDateTime.match(/[+-]\d{4}$/)?.[0] ?? '';
  return startDateTime.slice(0, 8) + startTime + offset;
}

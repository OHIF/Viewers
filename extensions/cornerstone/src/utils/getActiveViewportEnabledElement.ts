import { getEnabledElementByViewportId, type Types } from '@cornerstonejs/core';

export default function getActiveViewportEnabledElement(
  viewportGridService
): Types.IEnabledElement {
  const { activeViewportId } = viewportGridService.getState();
  return getEnabledElementByViewportId(activeViewportId);
}

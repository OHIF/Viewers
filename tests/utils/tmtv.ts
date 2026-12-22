import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** The study has two PET series, only one of which is on the grid. */
export async function waitForPetVolume(page: Page) {
  const readPet = () =>
    page.evaluate(() => {
      const { services, cornerstone } = window as any;
      // The network can go idle while the viewer is still starting.
      const id = services?.viewportGridService?.getAssignment('ptAXIAL')?.source;
      const pet = id && services.displaySetService.getDisplaySetByUID(id);
      const volume = pet?.volumeId && cornerstone?.cache.getVolume(pet.volumeId);
      return (
        volume?.loadStatus?.loaded &&
        volume.imageIds.every(
          (_, index) =>
            volume.getImageQuality(index) === cornerstone.Enums.ImageQualityStatus.FULL_RESOLUTION
        )
      );
    });
  await expect.poll(readPet, { timeout: 30000 }).toBe(true);
}

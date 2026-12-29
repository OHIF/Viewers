/**
 * A browser gives up on a video at a frame that it cannot decode or load: the
 * old frame stays, and every later jump fails until the video is mounted again.
 */
export function hasFailedVideo(element: HTMLElement | null): boolean {
  return Array.from(element?.querySelectorAll('video') ?? []).some(video => video.error);
}

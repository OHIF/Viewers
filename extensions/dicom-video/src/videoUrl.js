import { utilities as csUtils } from '@cornerstonejs/core';

/** Aborts at the exit of the mode, which ends the use of its video URLs. */
let modeAbortController = new AbortController();

/** Sets the URL that the Cornerstone video viewport gives to its video element. */
export function registerRenderedUrl(imageId, rendered) {
  csUtils.genericMetadataProvider.add(imageId, {
    type: 'imageUrlModule',
    metadata: { rendered },
  });
}

/**
 * Creates the `load` operation of a video display set.
 *
 * A video element requests its `src` without the authorization header of the
 * data source. `getVideoUrl` makes that request with the header when there is
 * one, and gives an object URL that the video element can play as it is.
 *
 * @param {string} imageId - the image id of the video
 * @param {function} getVideoUrl - resolves to `{ url, revoke }`, see `retrieve.renderedURL`
 * @returns {function} the load operation, memoized until it fails or the mode exits
 */
export function createVideoLoad(imageId, getVideoUrl) {
  let loading;

  const reset = () => {
    loading = undefined;
  };

  const load = async signal => {
    const { url, revoke } = await getVideoUrl({ signal });

    if (signal.aborted) {
      revoke?.();
      return;
    }

    if (!url) {
      throw new Error('Unable to retrieve the video');
    }

    if (revoke) {
      signal.addEventListener('abort', revoke, { once: true });
    }
    registerRenderedUrl(imageId, url);
  };

  return () => {
    if (!loading) {
      const { signal } = modeAbortController;
      signal.addEventListener('abort', reset, { once: true });
      loading = load(signal).catch(error => {
        reset();
        throw error;
      });
    }
    return loading;
  };
}

/** Cancels the pending video requests and revokes the object URLs of the loaded videos. */
export function releaseVideoUrls() {
  modeAbortController.abort();
  modeAbortController = new AbortController();
}

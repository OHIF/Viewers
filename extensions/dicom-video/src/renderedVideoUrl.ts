import { Enums as csEnums, metaData } from '@cornerstonejs/core';
import { derivedDisplaySets, getDisplaySetDataSource } from '@ohif/core';

/**
 * The rendered URL that a video display set plays.
 *
 * The Cornerstone video viewport reads it when it mounts a display set:
 * `loadVideoStreamMetadata(imageId)` takes the `rendered` string of the
 * `imageUrlModule` of the display set's image id, at once. The `load` of the
 * display set asks its data source for the URL and registers it for that
 * image id; its `release` removes that registration and revokes the object
 * URL that the display set owns. Nothing else is answered or removed.
 */

const { createAbortError, throwIfAborted } = derivedDisplaySets;

const IMAGE_URL = csEnums.MetadataModules.IMAGE_URL;

/**
 * Above the OHIF providers (9999 and below) and the provider of the image
 * loader, which derives an unauthorized `/rendered` URL from a WADO-RS image id.
 */
const PROVIDER_PRIORITY = 10000;

type Instance = Record<string, unknown> & { imageId?: string; url?: string };

type VideoUrlParams = { instance: Instance; singlepart: 'video'; tag: 'PixelData'; url?: string };

type VideoDataSource = {
  retrieve?: {
    /** A URL, or a promise of one: a WADO-RS URL, the instance's `url`, or an object URL. */
    directURL?: (params: VideoUrlParams) => unknown;
    /** `{ url, revoke? }`: `revoke` comes with an object URL that the caller owns. */
    renderedURL?: (params: VideoUrlParams, options: { signal: AbortSignal }) => unknown;
  };
};

type ExtensionManagerLike = {
  getDataSources?: (name: string) => unknown[] | undefined;
  getActiveDataSource?: () => unknown[] | undefined;
};

type VideoDisplaySet = {
  displaySetInstanceUID?: string;
  dataSourceName?: string;
  load?: (options?: { signal?: AbortSignal }) => Promise<void>;
  release?: () => void;
};

/** A URL that one display set registered for its image id. */
type Registration = {
  imageId: string;
  /** What the provider answers: one object for each registration. */
  module: Readonly<{ rendered: string }>;
  /** Revokes the object URL that the display set owns; absent when it owns none. */
  revoke?: () => void;
};

/** The registration that answers for each image id. */
const answers = new Map<string, Registration>();

function renderedVideoUrlProvider(type: string, imageId: unknown) {
  return type === IMAGE_URL && typeof imageId === 'string'
    ? answers.get(imageId)?.module
    : undefined;
}

const isAnswered = (registration: Registration) =>
  metaData.get(IMAGE_URL, registration.imageId) === registration.module;

/**
 * Makes a registration the one that answers for its image id.
 *
 * @returns false when another metadata provider answers before this one.
 */
function answer(registration: Registration): boolean {
  // Adding the same provider again does nothing. Adding it here restores it
  // after `metaData.removeAllProviders()`.
  metaData.addProvider(renderedVideoUrlProvider, PROVIDER_PRIORITY);
  answers.set(registration.imageId, registration);
  return isAnswered(registration);
}

const isUrl = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** The instance whose video each display set plays, and the release of its URL. */
const attached = new WeakMap<
  object,
  { instance: Instance; imageId: unknown; release: () => void }
>();

/**
 * Gives a video display set what plays the video of `instance`:
 *
 * - `load({ signal })` asks the data source of the display set once for the
 *   URL via `retrieve.renderedURL`, or borrows `retrieve.directURL`, and
 *   registers it. Later loads reuse this URL until release. A load
 *   rejects with the abort reason when `signal` aborts or the display set is
 *   released first, and registers nothing then; an object URL that comes later
 *   is revoked.
 * - `release()`, which DisplaySetService calls when the row leaves the
 *   catalog, stops the loads, removes the registration of this display set,
 *   and revokes the object URL that it owns. A row added back loads again.
 * - `isLoaded`: the viewport reads the URL of this display set now.
 *
 * When the handler runs again for the display set, the URL stays while it
 * shows the same instance; else it is released.
 */
export function attachRenderedVideoUrl(
  displaySet: VideoDisplaySet,
  instance: Instance,
  extensionManager: ExtensionManagerLike
): void {
  const { imageId } = instance;
  const previous = attached.get(displaySet);
  if (previous?.instance === instance && previous.imageId === imageId) {
    return;
  }
  previous?.release();

  const params: VideoUrlParams = {
    instance,
    singlepart: 'video',
    tag: 'PixelData',
    url: instance.url,
  };
  const loads = new Set<AbortController>();
  let registration: Registration | undefined;

  const id = () => displaySet.displaySetInstanceUID ?? String(imageId);

  /** The URL of an answer of the data source, and the revoke of what the display set owns. */
  const own = (result: unknown): { url?: string; revoke?: () => void } => {
    const { url, revoke } = (
      result !== null && typeof result === 'object' ? result : { url: result }
    ) as { url?: unknown; revoke?: unknown };
    if (!isUrl(url)) {
      return {};
    }
    return {
      url,
      revoke: typeof revoke === 'function' ? (revoke as () => void) : undefined,
    };
  };

  /**
   * Asks the data source once for the URL, and registers it in the same step
   * that checks `signal`. Rejects with the abort reason when `signal` aborts
   * first; an answer that comes after that is revoked.
   */
  const request = (signal: AbortSignal, key: string) =>
    new Promise<void>((resolve, reject) => {
      const dataSource = getDisplaySetDataSource(displaySet, extensionManager) as
        | VideoDataSource
        | undefined;
      const retrieve = dataSource?.retrieve;
      const onAbort = () => reject(signal.reason ?? createAbortError());
      signal.addEventListener('abort', onAbort, { once: true });
      new Promise<unknown>(answerWith => {
        if (typeof retrieve?.renderedURL === 'function') {
          // It resolves the direct URL itself.
          answerWith(retrieve.renderedURL(params, { signal }));
        } else if (typeof retrieve?.directURL === 'function') {
          answerWith(retrieve.directURL(params));
        } else {
          throw new Error(`The data source of the video "${id()}" gives no URL.`);
        }
      }).then(
        result => {
          signal.removeEventListener('abort', onAbort);
          const { url, revoke } = own(result);
          if (signal.aborted) {
            revoke?.();
            onAbort();
          } else if (!url) {
            reject(new Error(`The video "${id()}" could not be retrieved.`));
          } else {
            if (registration) {
              // A load that ran at the same time registered first.
              revoke?.();
            } else {
              registration = { imageId: key, module: Object.freeze({ rendered: url }), revoke };
            }
            if (answer(registration)) {
              resolve();
            } else {
              reject(shadowed());
            }
          }
        },
        error => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        }
      );
    });

  const shadowed = () =>
    new Error(`Another metadata provider answers imageUrlModule for "${String(imageId)}".`);

  const load = async ({ signal }: { signal?: AbortSignal } = {}): Promise<void> => {
    throwIfAborted(signal);
    if (!isUrl(imageId)) {
      throw new Error(`The video display set "${id()}" has no image id.`);
    }
    if (registration) {
      // A display set of the same image id may answer now, or none after the
      // providers were removed: this one answers again.
      if (!answer(registration)) {
        throw shadowed();
      }
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    loads.add(controller);
    try {
      await request(controller.signal, imageId);
    } finally {
      signal?.removeEventListener('abort', abort);
      loads.delete(controller);
    }
  };

  const release = () => {
    const reason = createAbortError(`The video display set "${id()}" was released.`);
    loads.forEach(controller => controller.abort(reason));
    loads.clear();
    const current = registration;
    registration = undefined;
    if (current) {
      if (answers.get(current.imageId) === current) {
        answers.delete(current.imageId);
      }
      current.revoke?.();
    }
  };

  displaySet.load = load;
  displaySet.release = release;
  Object.defineProperty(displaySet, 'isLoaded', {
    configurable: true,
    enumerable: true,
    get: () => !!registration && isAnswered(registration),
  });
  attached.set(displaySet, { instance, imageId, release });
}

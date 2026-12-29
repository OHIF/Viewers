import { utils } from '@ohif/core';

import getBulkdataValue from './getBulkdataValue';
import createRenderedRetrieve from './createRenderedRetrieve';

export type DirectResource = string | Blob | undefined;
export type DirectParams = {
  instance: Record<string, unknown>;
  tag?: string;
  defaultType?: string;
  defaultPath?: string;
  singlepart?: string | boolean;
  url?: string;
};

export type DirectConfig = {
  wadoRoot?: string;
  singlepart?: boolean | string | string[];
};

type BulkValue = {
  DirectRetrieveURL?: string;
  InlineBinary?: string;
  Value?: BlobPart;
  retrieveBulkData?: (options: { mediaType: string }) => Promise<BlobPart | undefined>;
};

// A DICOMweb client can finish after the last pane closes. An immediate
// reopen can share that request. Each consumer gets its own object URL.
const downloads = new WeakMap<BulkValue, Map<string, Promise<Blob | undefined>>>();

function multipart(value: BulkValue, mediaType: string): Promise<Blob | undefined> {
  const pending = downloads.get(value) ?? new Map<string, Promise<Blob | undefined>>();
  const shared = pending.get(mediaType);
  if (shared) {
    return shared;
  }

  // retrieveBulkData caches the resolved bytes on the element.
  const bytes = value.Value;
  if (bytes && (bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes))) {
    return Promise.resolve(new Blob([bytes], { type: mediaType }));
  }
  const download = value
    .retrieveBulkData({ mediaType })
    .then(data => (data ? new Blob([data], { type: mediaType }) : undefined))
    .finally(() => pending.delete(mediaType));
  pending.set(mediaType, download);
  downloads.set(value, pending);
  return download;
}

/** Resolve the payload without storing a temporary object URL on DICOM metadata. */
export function getDirectResource(
  config: DirectConfig,
  params: DirectParams
): DirectResource | Promise<DirectResource> {
  const { singlepart } = config;
  const {
    instance,
    tag = 'PixelData',
    defaultType = 'video/mp4',
    singlepart: fetchPart = 'video',
    url,
  } = params;
  const value = instance[tag] as BulkValue | undefined;

  if (url || value?.DirectRetrieveURL) {
    return url || value.DirectRetrieveURL;
  }
  if (value?.InlineBinary) {
    return utils.b64toBlob(value.InlineBinary, defaultType);
  }
  if (value && singlepart !== true && (!singlepart || !singlepart.includes(String(fetchPart)))) {
    if (value.retrieveBulkData) {
      return multipart(value, defaultType);
    }
    console.warn('Unable to retrieve', tag);
    return;
  }
  return createRenderedRetrieve(config, params) || getBulkdataValue(config, params);
}

/** For direct consumers, any object URL we create belongs to the caller. */
export function asDirectURL(resource: DirectResource): string | undefined {
  return typeof resource === 'string' ? resource : resource && URL.createObjectURL(resource);
}

export default function getDirectURL(config: DirectConfig, params: DirectParams) {
  const resource = getDirectResource(config, params);
  return resource instanceof Promise ? resource.then(asDirectURL) : asDirectURL(resource);
}

export type RenderedURLResult = {
  url: string | null;
  revoke?: () => void;
};

/** Only the creator of an object URL can give a consumer permission to revoke it. */
export function renderedResource(
  resource: DirectResource,
  { signal }: { signal?: AbortSignal } = {}
): RenderedURLResult {
  if (!resource || signal?.aborted) {
    return { url: null };
  }
  if (typeof resource === 'string') {
    return { url: resource };
  }
  const url = URL.createObjectURL(resource);
  let released = false;
  return {
    url,
    revoke() {
      if (!released) {
        released = true;
        URL.revokeObjectURL(url);
      }
    },
  };
}

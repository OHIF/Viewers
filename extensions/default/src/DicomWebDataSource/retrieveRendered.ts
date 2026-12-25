import type { Types } from '@ohif/core';
import {
  getDirectResource,
  renderedResource,
  type DirectParams,
  type RenderedURLResult,
} from '../utils/getDirectURL';

type HeadersInterface = Types.HeadersInterface;

type RenderedURLConfig = {
  wadoRoot?: string;
  singlepart?: boolean | string;
};

type UserAuthenticationService = {
  handleUnauthenticated?: () => unknown;
};

type GetRenderedURLDeps = {
  config: RenderedURLConfig;
  getAuthorizationHeader: () => HeadersInterface;
  userAuthenticationService?: UserAuthenticationService;
};

type RenderedURLOptions = {
  signal?: AbortSignal;
};

type FetchRenderedURLOptions = RenderedURLOptions & {
  url?: string | null;
  wadoRoot?: string;
  headers?: HeadersInterface;
  userAuthenticationService?: UserAuthenticationService;
};

export function getRenderedURL({
  config,
  getAuthorizationHeader,
  userAuthenticationService,
}: GetRenderedURLDeps) {
  return async function renderedURL(
    params: DirectParams,
    options: RenderedURLOptions = {}
  ): Promise<RenderedURLResult> {
    if (options.signal?.aborted) {
      return { url: null };
    }
    const resource = await getDirectResource(config, params);
    if (typeof resource !== 'string') {
      return renderedResource(resource, options);
    }
    return fetchRenderedURL({
      url: resource,
      wadoRoot: config.wadoRoot,
      headers: getAuthorizationHeader(),
      signal: options.signal,
      userAuthenticationService,
    });
  };
}

export async function fetchRenderedURL({
  url,
  wadoRoot,
  headers,
  signal,
  userAuthenticationService,
}: FetchRenderedURLOptions): Promise<RenderedURLResult> {
  if (!url || signal?.aborted) {
    return { url: null };
  }

  if (!headers?.Authorization || !isTrustedWadoURL(url, wadoRoot)) {
    return { url };
  }

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: headers as Record<string, string>,
      signal,
    });

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        userAuthenticationService?.handleUnauthenticated?.();
      }
      console.warn(`rendered media fetch failed with status ${response.status}`);
      return { url: null };
    }

    const result = renderedResource(await response.blob());
    if (signal?.aborted) {
      result.revoke?.();
      return { url: null };
    }
    return result;
  } catch (error) {
    if ((error as { name?: string })?.name === 'AbortError') {
      return { url: null };
    }

    console.warn('rendered media fetch failed', error);
    return { url: null };
  }
}

export function isTrustedWadoURL(url: string, wadoRoot?: string): boolean {
  if (!wadoRoot) {
    return false;
  }

  try {
    const parsedUrl = new URL(url, window.location.href);
    const parsedWadoRoot = new URL(wadoRoot, window.location.href);
    const isHttpUrl = parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';
    const isHttpWadoRoot =
      parsedWadoRoot.protocol === 'http:' || parsedWadoRoot.protocol === 'https:';

    return isHttpUrl && isHttpWadoRoot && parsedUrl.origin === parsedWadoRoot.origin;
  } catch {
    return false;
  }
}

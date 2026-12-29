/**
 * Returns the given redirect target only when it resolves to the provided
 * origin; otherwise returns undefined so callers fall back to the configured
 * post-logout destination.
 */
export function sanitizeSameOriginRedirect(
  value: string | null,
  origin: string
): string | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

/** A redirect is optional. Old tabs may have a missing or malformed entry. */
export function readViewerRedirect(): { pathname: string; search: string } | undefined {
  try {
    const stored = JSON.parse(sessionStorage.getItem('ohif-redirect-to') ?? 'null');
    if (typeof stored?.pathname !== 'string' || !stored.pathname.startsWith('/')) {
      return;
    }
    const target = sanitizeSameOriginRedirect(stored.pathname, window.location.origin);
    if (target) {
      return {
        pathname: new URL(target).pathname,
        search: typeof stored.search === 'string' ? stored.search : '',
      };
    }
  } catch {
    return;
  }
}

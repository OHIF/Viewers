/**
 * Lets the GPU failure UI suppress the generic ErrorBoundary toast that
 * otherwise fires on WebGL context-loss / related uncaught errors.
 * Kept in ui-next so cornerstone can set it without a circular package dep.
 */
let gpuFailureHandling = false;

export function setGpuFailureErrorBoundarySuppress(active: boolean): void {
  gpuFailureHandling = active;
}

export function isGpuFailureErrorBoundarySuppress(): boolean {
  return gpuFailureHandling;
}

/** Heuristic for WebGL / GPU errors that arrive before the failure UI flag is set. */
export function looksLikeGpuWebGlError(error: unknown): boolean {
  const parts: string[] = [];
  if (typeof error === 'string') {
    parts.push(error);
  } else if (error instanceof Error) {
    parts.push(error.name, error.message, error.stack ?? '');
  } else if (error && typeof error === 'object') {
    const maybe = error as { message?: unknown; reason?: unknown; type?: unknown };
    if (maybe.message != null) {
      parts.push(String(maybe.message));
    }
    if (maybe.reason != null) {
      parts.push(String(maybe.reason));
    }
    if (maybe.type != null) {
      parts.push(String(maybe.type));
    }
  }

  const text = parts.join(' ').toLowerCase();
  if (!text) {
    return false;
  }

  return (
    /webgl/.test(text) ||
    /context\s*lost/.test(text) ||
    /gpu\s*memory/.test(text) ||
    /out\s*of\s*memory/.test(text) ||
    /cornerstone_gpu_memory_failure/.test(text) ||
    /cornerstone_webgl_context_lost/.test(text)
  );
}

export function shouldSuppressErrorBoundaryError(error: unknown): boolean {
  return isGpuFailureErrorBoundarySuppress() || looksLikeGpuWebGlError(error);
}

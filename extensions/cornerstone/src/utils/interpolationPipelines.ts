import { utilities } from '@cornerstonejs/core';

/** The folder that rsbuild.config.ts copies the pipeline to. Other builds may not even have `process`. */
function getShippedPath(): string | undefined {
  try {
    return process.env.INTERPOLATION_PIPELINES_PATH;
  } catch {
    return undefined;
  }
}

/**
 * Where Cornerstone's worker loads the ITK pipeline of the labelmap
 * interpolation from. The viewer ships it with its own assets, so a site needs
 * no access to a public server. A build that does not ship it gets the default
 * of the library.
 */
export function getInterpolationConfiguration() {
  const path = getShippedPath();
  return path ? { pipelinesBaseUrl: utilities.resolveApplicationUrl(path) } : undefined;
}
